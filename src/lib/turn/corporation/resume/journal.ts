/**
 * Shell for the corporation turn plan journal. With the resilience stage below 2
 * every call applies its ops directly, exactly as before. At stage 2 the computed
 * plan is stored in chunks before the first write and each chunk is marked applied,
 * so an interrupted turn applies the stored plan instead of recomputing it.
 */
import { runInLanes } from "@/lib/turn/settlementLanes";
import { bulkOperationId } from "../partitionedBulkWrite";
import { workerConfig } from "@/lib/config/worker";
import { BSON, type Db, type Document } from "mongodb";

const { EJSON } = BSON;
import { corporationTurnJournalCollection } from "@/lib/db/repositories/corporationTurnJournal";
import {
  remainingChunks,
  decodeOutput,
  encodeOutput,
  isStorableOutput,
  stampPlan,
  stepAction,
  type CorporationTurnJournal,
  type StartedPolicy,
  type CorporationTurnStep,
} from "./rules";

/** Rehearsal override for the chunk size, so a small world still spans several chunks. */
const MAX_OPS_PER_CHUNK =
  Number(workerConfig.corpTurnChunk()) > 0 ? Number(workerConfig.corpTurnChunk()) : 2000;
const MAX_BYTES_PER_CHUNK = 8 * 1024 * 1024;
const TURNS_KEPT = 3;

/**
 * Rehearsal fault: AHD_CORP_TURN_FAULT=<point>:<mode> where mode is `throw` or `kill`.
 * Points: `<step>` (after the step ran, before its done mark) and `<step>@<chunk>`
 * (after that plan chunk applied, before its mark). Only honoured at stage 2.
 */
function faultAt(ctx: JournalContext, point: string): void {
  const spec = workerConfig.corpTurnFault();
  if (!spec || ctx.stage < 2) return;
  const [target, mode] = spec.split(":");
  if (target !== point) return;
  if (mode === "kill") process.kill(process.pid, "SIGKILL");
  throw new Error(`rehearsal fault at ${point}`);
}

export interface JournalContext {
  db: Db;
  stage: number;
  turn: number;
  worldEpoch?: string | null;
}

interface HeaderDoc extends CorporationTurnJournal {
  _id: string;
  kind: "header";
}

interface ChunkDoc extends Document {
  _id: string;
  kind: "chunk";
  turn: number;
  step: CorporationTurnStep;
  index: number;
  payload: string;
}

/** Journal rows are keyed by string ids, unlike the default ObjectId document. */
interface JournalRow extends Document {
  _id: string;
}

function rows(db: Db) {
  return corporationTurnJournalCollection<JournalRow>(db);
}

interface PendingChunk<Op> {
  index: number;
  ops: Op[];
}

async function applyPendingChunks<Op extends object>(
  ctx: JournalContext,
  journal: ReturnType<typeof rows>,
  key: string,
  step: CorporationTurnStep,
  chunks: PendingChunk<Op>[],
  apply: (chunk: Op[]) => Promise<void>,
  parallelById: boolean
): Promise<void> {
  const waves = parallelById && !workerConfig.corpTurnFault() ? disjointChunkWaves(chunks) : null;
  if (waves) {
    for (const wave of waves) {
      await runInLanes(wave, 12, ({ ops }) => apply(ops));
      await markAppliedChunks(
        journal,
        key,
        step,
        wave.map(({ index }) => index)
      );
    }
    return;
  }
  for (const { index, ops } of chunks) {
    await apply(ops);
    faultAt(ctx, `${step}@${index}`);
    await markAppliedChunks(journal, key, step, [index]);
  }
}

function disjointChunkWaves<Op extends object>(
  chunks: readonly PendingChunk<Op>[]
): PendingChunk<Op>[][] | null {
  const waves: PendingChunk<Op>[][] = [];
  const lastWaveById = new Map<string, number>();
  for (const chunk of chunks) {
    let waveIndex = 0;
    const ids = new Set<string>();
    for (const op of chunk.ops) {
      const id = bulkOperationId(op);
      if (id === null) return null;
      ids.add(id);
      waveIndex = Math.max(waveIndex, (lastWaveById.get(id) ?? -1) + 1);
    }
    (waves[waveIndex] ??= []).push(chunk);
    for (const id of ids) lastWaveById.set(id, waveIndex);
  }
  return waves;
}

async function markAppliedChunks(
  journal: ReturnType<typeof rows>,
  key: string,
  step: CorporationTurnStep,
  indexes: number[]
): Promise<void> {
  await journal.updateOne(
    { _id: key },
    {
      $addToSet: {
        [`steps.${step}.applied`]: indexes.length === 1 ? indexes[0] : { $each: indexes },
      },
    }
  );
}

export function journalKey(ctx: Pick<JournalContext, "turn" | "worldEpoch">): string {
  return `${ctx.worldEpoch ?? "legacy"}:${ctx.turn}`;
}

const chunkId = (key: string, step: CorporationTurnStep, index: number) =>
  `${key}:${step}:${index}`;

export async function readJournal(ctx: JournalContext): Promise<CorporationTurnJournal | null> {
  const header = await corporationTurnJournalCollection<HeaderDoc & JournalRow>(ctx.db).findOne({
    _id: journalKey(ctx),
  });
  return header
    ? { turn: header.turn, steps: header.steps ?? {}, phases: header.phases ?? {} }
    : null;
}

export type JournaledApplyResult = "direct" | "planned" | "replayed" | "unreplayable";

/**
 * Apply `ops` through the journal. `apply` writes one chunk of ops.
 * `stamp` adds the per-turn guard to every updateOne; pass false for ops that
 * already carry their own per-turn stamp.
 */
export async function applyJournaledOps<Op extends object>(
  ctx: JournalContext,
  step: CorporationTurnStep,
  ops: readonly Op[],
  apply: (chunk: Op[]) => Promise<void>,
  options: { stamp?: boolean; parallelById?: boolean } = {}
): Promise<JournaledApplyResult> {
  if (ctx.stage < 2) {
    if (ops.length > 0) await apply([...ops]);
    return "direct";
  }
  const journal = rows(ctx.db);
  const key = journalKey(ctx);
  const existing = await readJournal(ctx);
  const stored = existing?.turn === ctx.turn ? existing.steps[step] : undefined;
  if (stored) {
    if (stored.replayable === false) return "unreplayable";
    const pending = remainingChunks(existing!, step);
    if (pending.length === 0) return "replayed";
    const storedChunks = await journal
      .find(
        { _id: { $in: pending.map((index) => chunkId(key, step, index)) } },
        { projection: { payload: 1 } }
      )
      .toArray();
    const payloadById = new Map(storedChunks.map((doc) => [doc._id, String(doc.payload)]));
    const chunks = pending.map((index) => {
      const payload = payloadById.get(chunkId(key, step, index));
      if (payload === undefined)
        throw new Error(`corporation turn plan chunk ${step}:${index} is missing`);
      return { index, ops: EJSON.parse(payload, { relaxed: true }) as Op[] };
    });
    await applyPendingChunks(ctx, journal, key, step, chunks, apply, options.parallelById === true);
    return "replayed";
  }
  if (ops.length === 0) return "direct";

  const stamped =
    options.stamp === false ? { ops: [...ops], unstamped: 0 } : stampPlan(ops, step, ctx.turn);
  const docs: ChunkDoc[] = [];
  const pendingChunks: PendingChunk<Op>[] = [];
  let currentOps: Op[] = [];
  let currentTexts: string[] = [];
  let currentBytes = 0;
  const flushChunk = () => {
    const index = docs.length;
    docs.push({
      _id: chunkId(key, step, index),
      kind: "chunk",
      turn: ctx.turn,
      step,
      index,
      payload: `[${currentTexts.join(",")}]`,
    });
    pendingChunks.push({ index, ops: currentOps });
    currentOps = [];
    currentTexts = [];
    currentBytes = 0;
  };
  for (let i = 0; i < stamped.ops.length; i++) {
    const op = stamped.ops[i]!;
    // Relaxed EJSON encodes plain numbers directly and round-trips identically
    // through EJSON.parse(..., { relaxed: true }) while keeping chunk docs smaller.
    const text = EJSON.stringify(op, { relaxed: true });
    const size = text.length;
    if (
      currentOps.length > 0 &&
      (currentOps.length >= MAX_OPS_PER_CHUNK || currentBytes + size > MAX_BYTES_PER_CHUNK)
    ) {
      flushChunk();
    }
    currentOps.push(op);
    currentTexts.push(text);
    currentBytes += size;
  }
  if (currentOps.length > 0) flushChunk();

  await journal.updateOne(
    { _id: key },
    {
      $setOnInsert: { kind: "header", turn: ctx.turn, createdAt: new Date() },
    },
    { upsert: true }
  );
  // Chunk documents first, header entry last: a header entry proves every chunk exists.
  if (existing) await journal.deleteMany({ turn: ctx.turn, step, kind: "chunk" });
  if (docs.length > 0) await journal.insertMany(docs);
  await journal.updateOne(
    { _id: key },
    {
      $set: {
        [`steps.${step}`]: {
          chunks: docs.length,
          applied: [],
          replayable: stamped.unstamped === 0,
        },
      },
    }
  );

  await applyPendingChunks(
    ctx,
    journal,
    key,
    step,
    pendingChunks,
    apply,
    options.parallelById === true && stamped.unstamped === 0
  );
  return "planned";
}

/** Drop journals of turns no resume can still need. Cheap: the collection holds a few turns. */
export async function pruneJournal(ctx: JournalContext): Promise<void> {
  if (ctx.stage < 2) return;
  await rows(ctx.db).deleteMany({
    turn: { $lt: ctx.turn - TURNS_KEPT },
  });
}

export class CorporationTurnStepRefusedError extends Error {
  constructor(readonly step: string) {
    super(
      `corporationTurn step ${step} was interrupted and is not proven safe to repeat; the turn stops for repair`
    );
    this.name = "CorporationTurnStepRefusedError";
  }
}

const outputId = (key: string, name: string) => `${key}:out:${name}`;

async function setPhase(ctx: JournalContext, name: string, status: "started" | "done") {
  await rows(ctx.db).updateOne(
    { _id: journalKey(ctx) },
    {
      $set: { [`phases.${name}`]: status },
      $setOnInsert: { kind: "header", turn: ctx.turn, createdAt: new Date() },
    },
    { upsert: true }
  );
}

/**
 * Run a whole-call step once per turn. Below stage 2 this is just `fn()`. At stage 2
 * the step is marked started, then done; a resume skips a done step and applies
 * `onStarted` to one that was interrupted. Only use for steps whose result the
 * caller does not need when skipped.
 */
export async function runJournaledStep(
  ctx: JournalContext,
  name: string,
  onStarted: StartedPolicy,
  fn: () => Promise<unknown>
): Promise<void> {
  if (ctx.stage < 2) {
    await fn();
    return;
  }
  const existing = await readJournal(ctx);
  const action = stepAction(existing?.phases?.[name], onStarted);
  if (action === "skip") return;
  if (action === "refuse") throw new CorporationTurnStepRefusedError(name);
  if (action === "run") await setPhase(ctx, name, "started");
  await fn();
  faultAt(ctx, name);
  await setPhase(ctx, name, "done");
}

/**
 * Like runJournaledStep for a step whose result later steps read. The result is
 * stored with the done marker and restored on resume. A result that cannot survive
 * storage (Maps, class instances) is not stored, and a resume then refuses.
 */
export async function runJournaledStepWithOutput<T>(
  ctx: JournalContext,
  name: string,
  onStarted: StartedPolicy | (() => Promise<StartedPolicy>),
  fn: () => Promise<T>
): Promise<T> {
  if (ctx.stage < 2) return fn();
  const journal = rows(ctx.db);
  const key = journalKey(ctx);
  const existing = await readJournal(ctx);
  const status = existing?.phases?.[name];
  const policy =
    typeof onStarted === "function"
      ? status === "started"
        ? await onStarted()
        : "refuse"
      : onStarted;
  const action = stepAction(status, policy);
  if (action === "skip") {
    const row = await journal.findOne({ _id: outputId(key, name) });
    if (!row || typeof row.payload !== "string")
      throw new CorporationTurnStepRefusedError(`${name} (output not stored)`);
    return decodeOutput(EJSON.parse(row.payload, { relaxed: true })) as T;
  }
  if (action === "refuse") throw new CorporationTurnStepRefusedError(name);
  if (action === "run") await setPhase(ctx, name, "started");
  const result = await fn();
  faultAt(ctx, name);
  if (isStorableOutput(result)) {
    await journal.updateOne(
      { _id: outputId(key, name) },
      {
        $set: {
          kind: "output",
          turn: ctx.turn,
          payload: EJSON.stringify(encodeOutput(result) as Document, { relaxed: false }),
        },
      },
      { upsert: true }
    );
    await setPhase(ctx, name, "done");
  }
  // An unstorable result leaves the step `started`: a resume refuses (or reruns
  // when the caller declared the step safe to repeat).
  return result;
}

/** A fresh start of a turn number drops any journal left from an earlier run of that number. */
export async function clearJournalForTurn(ctx: JournalContext): Promise<void> {
  await corporationTurnJournalCollection<Document>(ctx.db).deleteMany({ turn: ctx.turn });
}
