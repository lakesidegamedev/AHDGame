/**
 * One proof job in one process. It runs the engine of the checkout it is started
 * in, so the same file drives the current code and the proposed code.
 *
 *   PROOF_MONGO_URI=... tsx scripts/economy-proof/worker.ts '<job json>'
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MongoClient, type Db } from "mongodb";
import { isLocalMongoUri, isProofDatabase } from "./rules/captureRules";
import { readTurnReading } from "./readings";
import type { TurnReading } from "./rules/types";
import { readSolvedMarket, solveMarket, type SolvedMarket } from "./marketSolve";
import {
  copyOf,
  marketTurnOf,
  readMarketTurn,
  writeMarketTurn,
  type MarketInput,
  type MarketResult,
  type MarketTurn,
} from "./marketTurn";
import { changeMarket, type MarketChange } from "./rules/marketChangeRules";
import { followMarket, type PathStep } from "./marketPath";
import type { BuildOrderRow } from "./rules/pathRules";
import { RUN_STAGES, type RunStages } from "./rules/runPlanRules";

export type ProofJob =
  | { kind: "seed"; database: string; preset: string; regionMode: "full" | "rp"; out: string }
  | {
      kind: "turns";
      database: string;
      turns: number;
      out: string;
      /** Same salt in every arm, so all arms draw the same random numbers. */
      salt: string;
      /** gameConfig changes under test, applied before the first turn. */
      config?: Record<string, unknown>;
      /** Relative wallet nudge for a placebo arm. 0 or absent leaves the world alone. */
      nudge?: { size: number; key: string };
    }
  /** Plays one turn up to the market and saves everything the market solver was handed. */
  | {
      kind: "capture";
      database: string;
      out: string;
      config?: Record<string, unknown>;
      horizon: number;
      /** Turns in a row whose markets are saved. Only the first is read on its own. */
      markets: number;
    }
  /** Solves saved market turns again with this checkout's solver. Needs no database. */
  | {
      kind: "solve";
      turnFile: string;
      changes: readonly (MarketChange | null)[];
      horizon: number;
      out: string;
    }
  /** Carries a saved market turn forward with the builds under way. Needs no database. */
  | {
      kind: "path";
      turnFile: string;
      change: MarketChange | null;
      turns: number;
      /** The change was made by hand, so turns the game played without it are not used. */
      byHand: boolean;
      /** Rows of BuildOrderRow, read on turn `readAt`. */
      buildsFile: string;
      readAt: number;
      out: string;
    };

export interface CaptureOutput extends SolvedMarket {
  turn: number;
}

export interface SolveOutput {
  /** One entry per requested change, in order. */
  solved: SolvedMarket[];
}

export interface ArmOutput {
  readings: TurnReading[];
  failedPhases: string[];
  seconds: number;
}

function hash(text: string): number {
  let state = 2_166_136_261;
  for (let i = 0; i < text.length; i++)
    state = Math.imul(state ^ text.charCodeAt(i), 16_777_619) >>> 0;
  return state;
}

function seededRandom(text: string): () => number {
  let state = hash(text);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const fromSource = <T>(file: string): Promise<T> =>
  import(pathToFileURL(path.join(process.cwd(), "src", file)).href) as Promise<T>;

async function seedWorld(db: Db, preset: string, regionMode: "full" | "rp") {
  const { resetAndBootstrapGameWorld } = await fromSource<
    typeof import("@/lib/admin/resetAndBootstrapGameWorld")
  >("lib/admin/resetAndBootstrapGameWorld.ts");
  const result = await resetAndBootstrapGameWorld({
    db,
    mode: "historical",
    preset,
    regionMode,
    resetReference: true,
    deleteProfiles: false,
    adminUsername: "ECONOMY PROOF",
    log: () => {},
  });
  // Audit findings leave a complete world. Anything else means part of it was never built.
  const record = await db
    .collection("adminLogs")
    .findOne({ "resetRun.preset": preset }, { sort: { "resetRun.startedAt": -1 } });
  const failures = (record?.resetRun?.failures ?? []) as { phase: string; name: string }[];
  if (result.status === "partial" && failures.length === 0)
    throw new Error("The reset was incomplete and did not record why");
  const unfinished = failures.filter((failure) => failure.phase !== "audit");
  for (const failure of failures) console.error("Reset finding", JSON.stringify(failure));
  if (result.status === "failed" || unfinished.length > 0)
    throw new Error(`The ${preset} reset ended ${result.status}. See its findings above`);
}

/**
 * Moves every household wallet and company till by a hair. A fresh world has no
 * wallets until its opening settles, and the opening fingerprints company cash,
 * so there the nudge waits for the first turn that starts with wallets.
 */
async function nudgeCash(db: Db, nudge: { size: number; key: string }): Promise<boolean> {
  const moveAll = async (name: string, field: string) => {
    const holders = db.collection(name);
    const rows = await holders.find({ [field]: { $gt: 0 } }, { projection: { _id: 1 } }).toArray();
    if (rows.length === 0) return false;
    const factor = (id: unknown) =>
      1 + (hash(nudge.key + String(id)) % 2 === 0 ? nudge.size : -nudge.size);
    await holders.bulkWrite(
      rows.map(({ _id }) => ({
        updateOne: { filter: { _id }, update: { $mul: { [field]: factor(_id) } } },
      })),
      { ordered: false }
    );
    return true;
  };
  return (
    (await moveAll("producerEconomyAccounts", "cash")) &&
    (await moveAll("corporations", "liquidCapital"))
  );
}

async function readyWorld(db: Db, config: Record<string, unknown> | undefined) {
  await db.collection("gameConfig").updateOne(
    { _id: "default" as never },
    {
      $set: {
        ...config,
        simSandbox: true,
        simTurnPhaseMode: "economy-only",
        economyPauseUntilTurn: null,
      },
    },
    { upsert: true }
  );
  await db
    .collection("gameState")
    .updateOne({ _id: "current" as never }, { $set: { isActive: true } });
}

/**
 * The market solver is swapped for a wrapper before the turn loads it. The game's
 * own code stays untouched, so this works on any branch. The process ends as soon
 * as the last market is solved: nothing after it is needed, and the world is a throwaway.
 */
async function captureMarketTurn(db: Db, job: Extract<ProofJob, { kind: "capture" }>) {
  const started = Date.now();
  await readyWorld(db, job.config);
  const readSectors = async () => {
    const rows = await db
      .collection("corporateSectors")
      .find({}, { projection: { sectorType: 1, strategyId: 1, countryId: 1 } })
      .toArray();
    return rows.map((row) => ({
      id: String(row._id),
      sectorType: String(row.sectorType),
      strategyId: String(row.strategyId ?? "standard"),
      countryId: String(row.countryId),
    }));
  };
  let sectors = await readSectors();
  const { producerStageEnv } = await fromSource<
    typeof import("@/lib/turn/corporation/producerStageEnv")
  >("lib/turn/corporation/producerStageEnv.ts");
  const settings = await db.collection("gameConfig").findOne({ _id: "default" as never });
  const all = producerStageEnv(settings as Parameters<typeof producerStageEnv>[0]) as RunStages;
  const stages = Object.fromEntries(RUN_STAGES.map((name) => [name, all[name]])) as RunStages;
  const load = createRequire(path.join(process.cwd(), "package.json"));
  const file = path.join(process.cwd(), "src/lib/market/producerMarket/production.ts");
  const original = load(file) as { advanceProducerEconomy: (input: MarketInput) => MarketResult };
  const solve = original.advanceProducerEconomy;
  const saved: MarketTurn[] = [];
  let output: CaptureOutput | null = null;
  const wrapped = (input: MarketInput, ...rest: []) => {
    const result = solve(input, ...rest);
    if (saved.some((one) => one.input.turn === input.turn)) return result;
    const passes = result.planning?.passes ?? input.maximumPlanningPasses;
    const turn = marketTurnOf({ ...input, maximumPlanningPasses: passes }, sectors, result, stages);
    // The turn goes on to change what it was handed.
    saved.push(copyOf(turn));
    output ??= {
      turn: input.turn,
      ...readSolvedMarket(turn, result, job.horizon),
      seconds: Math.round((Date.now() - started) / 1000),
    };
    if (saved.length < job.markets) return result;
    const [first, ...later] = saved;
    writeMarketTurn(job.out, later.length > 0 ? { ...first, later } : first);
    writeFileSync(`${job.out}.json`, JSON.stringify(output));
    process.exit(0);
  };
  const cached = load.cache[load.resolve(file)];
  if (!cached) throw new Error("The market solver could not be watched in this checkout");
  cached.exports = new Proxy(
    {},
    {
      get: (_, key) =>
        key === "advanceProducerEconomy" ? wrapped : Reflect.get(original, key as string),
      has: (_, key) => key in original,
    }
  );
  const { processTurn } = await fromSource<typeof import("@/lib/turnSystem")>("lib/turnSystem.ts");
  for (let i = 0; i < job.markets; i++) {
    const result = await processTurn({ force: true } as Parameters<typeof processTurn>[0]);
    if (saved.length <= i)
      throw new Error(`The turn ended without solving a market: ${JSON.stringify(result)}`);
    sectors = await readSectors();
  }
}

async function solveAgain(job: Extract<ProofJob, { kind: "solve" }>): Promise<SolveOutput> {
  const { advanceProducerEconomy } = await fromSource<
    typeof import("@/lib/market/producerMarket/production")
  >("lib/market/producerMarket/production.ts");
  const turn = readMarketTurn(job.turnFile);
  return {
    solved: job.changes.map((change) =>
      solveMarket(advanceProducerEconomy, turn, change, job.horizon)
    ),
  };
}

async function followPath(job: Extract<ProofJob, { kind: "path" }>) {
  const { advanceProducerEconomy } = await fromSource<
    typeof import("@/lib/market/producerMarket/production")
  >("lib/market/producerMarket/production.ts");
  const turn = readMarketTurn(job.turnFile);
  const input = job.change ? changeMarket(turn.input, turn.plants, job.change) : turn.input;
  const builds = JSON.parse(readFileSync(job.buildsFile, "utf8")) as BuildOrderRow[];
  const start = { ...turn, input };
  // Written after every turn, so a path still running can already be read.
  const steps: PathStep[] = [];
  const keep = (step: PathStep) => {
    steps.push(step);
    writeFileSync(job.out, JSON.stringify(steps));
  };
  const { turns, readAt, byHand } = job;
  followMarket(advanceProducerEconomy, start, turns, builds, readAt, keep, byHand);
}

async function runTurns(db: Db, job: Extract<ProofJob, { kind: "turns" }>): Promise<ArmOutput> {
  const started = Date.now();
  await readyWorld(db, job.config);
  let waiting = job.nudge && job.nudge.size > 0 ? job.nudge : undefined;
  const { processTurn } = await fromSource<typeof import("@/lib/turnSystem")>("lib/turnSystem.ts");
  const readings: TurnReading[] = [];
  const failedPhases = new Set<string>();
  for (let i = 0; i < job.turns; i++) {
    if (waiting && (await nudgeCash(db, waiting))) waiting = undefined;
    const result = await processTurn({ force: true } as Parameters<typeof processTurn>[0]);
    if (!result.success && result.turn == null) throw new Error("A turn did not run");
    const log = await db
      .collection("turnLogs")
      .findOne({ turn: result.turn }, { sort: { _id: -1 }, projection: { failedPhases: 1 } });
    for (const phase of (log?.failedPhases as string[] | undefined) ?? []) failedPhases.add(phase);
    readings.push(await readTurnReading(db, result.turn));
  }
  if (waiting) throw new Error("No wallets ever appeared, so this run was never nudged");
  return {
    readings,
    failedPhases: [...failedPhases],
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

async function main() {
  const job = JSON.parse(process.argv[2] ?? "") as ProofJob;
  if (job.kind === "solve") {
    writeFileSync(job.out, JSON.stringify(await solveAgain(job)));
    return;
  }
  if (job.kind === "path") return followPath(job);
  const uri = process.env.PROOF_MONGO_URI ?? "";
  if (!isLocalMongoUri(uri) || !isProofDatabase(job.database))
    throw new Error("Proof jobs only run on a proof world on this machine");
  const url = new URL(uri);
  url.pathname = `/${job.database}`;
  Object.assign(process.env, {
    NODE_ENV: "test",
    MONGODB_URI: url.toString(),
    MONGODB_DB: job.database,
    MONGO_DB_NAME: job.database,
    AHD_TURN_ROUNDTRIP_MONITOR: "0",
    ...(job.kind === "turns" ? { SIM_RNG_SALT: job.salt } : {}),
    ...(job.kind === "capture" ? { SIM_RNG_SALT: "capture" } : {}),
  });
  Math.random = seededRandom(
    job.kind === "turns" ? job.salt : job.kind === "seed" ? `seed:${job.preset}` : "capture"
  );
  const client = await MongoClient.connect(url.toString());
  try {
    const db = client.db(job.database);
    if (job.kind === "seed") {
      await seedWorld(db, job.preset, job.regionMode);
      writeFileSync(job.out, JSON.stringify({ preset: job.preset }));
    } else if (job.kind === "capture") {
      await captureMarketTurn(db, job);
    } else {
      writeFileSync(job.out, JSON.stringify(await runTurns(db, job)));
    }
  } finally {
    await client.close();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  }
);
