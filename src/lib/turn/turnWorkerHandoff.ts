/**
 * Turns belong to the turn worker whenever `CRON_OWNER=worker`.
 *
 * `processTurn` holds the Node event loop for the whole turn (tens of minutes on a
 * large world). Run inside the web server, it stops the server answering anyone,
 * and phases can time out under the contention. `CRON_OWNER=worker` only moves the
 * SCHEDULE out of web; manual triggers must not run the turn inline.
 *
 * So, when the worker owns turns:
 *   - `processTurn` refuses to run inside the Next.js server (`inProcessTurnRefusal`).
 *   - Admin "process" and "batch" queue a request in `turnWorkerControl` instead,
 *     and the worker claims and runs it (`runTurnRequestTick`).
 *   - The worker writes a heartbeat. With no live worker the admin action fails
 *     loudly (503) rather than queueing something nobody will run.
 *
 * Scripts and repair tooling (tsx, no Next runtime) still call `processTurn`
 * directly; they run turns on purpose, outside any request path.
 */
import type { Db, Filter } from "mongodb";
import { randomUUID } from "node:crypto";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { turnWorkerControlCollection } from "@/lib/db/repositories/turnWorkerControl";
import { turnAdmissionFilter, turnLeaseAvailable } from "./processingLock";

type Env = Record<string, string | undefined>;

/** Set by scripts/turn-worker.ts on itself, never by configuration. */
export const TURN_WORKER_PROCESS_FLAG = "AHD_TURN_WORKER_PROCESS";

/** A worker that has not written for this long is treated as offline. */
export const TURN_WORKER_HEARTBEAT_STALE_MS = 90_000;

/** How often the worker writes its heartbeat and looks for a request. */
export const TURN_WORKER_TICK_MS = 5_000;

export const TURN_WORKER_CONTROL_ID = "current";

export interface TurnRequest {
  id: string;
  count: number;
  requestedBy: string;
  requestedAt: Date;
  claimedAt: Date | null;
  completedAt: Date | null;
  completed: number;
  outcome: "succeeded" | "failed" | null;
  message: string | null;
}

export interface TurnWorkerControl {
  _id: typeof TURN_WORKER_CONTROL_ID;
  workerId?: string | null;
  requestOwnerId?: string | null;
  heartbeatAt?: Date | null;
  workerStartedAt?: Date;
  workerBuild?: string | null;
  request?: TurnRequest | null;
}

export function turnsOwnedByWorker(env: Env): boolean {
  return env.CRON_OWNER === "worker";
}

export function markTurnWorkerProcess(env: Env): void {
  env[TURN_WORKER_PROCESS_FLAG] = "1";
}

export function isTurnWorkerProcess(env: Env): boolean {
  return env[TURN_WORKER_PROCESS_FLAG] === "1";
}

/**
 * Why this process must not run a turn, or null when it may.
 *
 * Only the Next.js server is refused: it is the process serving players. Next
 * sets NEXT_RUNTIME in every server bundle; the worker and one-off scripts run
 * under tsx without it.
 */
export function inProcessTurnRefusal(env: Env): string | null {
  if (!turnsOwnedByWorker(env)) return null;
  if (isTurnWorkerProcess(env)) return null;
  if (!env.NEXT_RUNTIME) return null;
  return (
    "Turns run in the turn worker (CRON_OWNER=worker). The web server will not run one, " +
    "because a turn blocks every player request until it finishes."
  );
}

export function isTurnWorkerOnline(heartbeatAt: Date | null | undefined, now: Date): boolean {
  if (!heartbeatAt) return false;
  return now.getTime() - new Date(heartbeatAt).getTime() <= TURN_WORKER_HEARTBEAT_STALE_MS;
}

export function isOpenRequest(request: TurnRequest | null | undefined): request is TurnRequest {
  return !!request && request.completedAt === null;
}

const control = (db: Db) => turnWorkerControlCollection<TurnWorkerControl>(db);

export async function getTurnWorkerStatus(db: Db, now = new Date()) {
  const doc = await control(db).findOne({ _id: TURN_WORKER_CONTROL_ID });
  return {
    online: isTurnWorkerOnline(doc?.heartbeatAt, now),
    heartbeatAt: doc?.heartbeatAt ?? null,
    workerBuild: doc?.workerBuild ?? null,
    request: doc?.request ?? null,
  };
}

/**
 * Queue `count` turns for the worker. One open request at a time: a second
 * click while one is queued or running returns the open request instead.
 */
export async function requestTurns(
  db: Db,
  input: { count: number; requestedBy: string; now?: Date }
): Promise<{ ok: true; request: TurnRequest } | { ok: false; request: TurnRequest | null }> {
  const now = input.now ?? new Date();
  const request: TurnRequest = {
    id: randomUUID(),
    count: input.count,
    requestedBy: input.requestedBy,
    requestedAt: now,
    claimedAt: null,
    completedAt: null,
    completed: 0,
    outcome: null,
    message: null,
  };
  const res = await control(db).updateOne(
    {
      _id: TURN_WORKER_CONTROL_ID,
      $or: [
        { request: null },
        { request: { $exists: false } },
        { "request.completedAt": { $ne: null } },
      ],
    },
    { $set: { request, requestOwnerId: null } }
  );
  if (res.matchedCount === 1) return { ok: true, request };
  const doc = await control(db).findOne({ _id: TURN_WORKER_CONTROL_ID });
  return { ok: false, request: doc?.request ?? null };
}

interface WorkerGeneration {
  id: string;
  startedAt: Date;
  build: string | null;
}

function controlFence(doc: TurnWorkerControl): Filter<TurnWorkerControl> {
  return {
    _id: doc._id,
    workerId: doc.workerId ?? null,
    heartbeatAt: doc.heartbeatAt ?? null,
    requestOwnerId: doc.requestOwnerId ?? null,
    "request.id": doc.request?.id ?? null,
    "request.claimedAt": doc.request?.claimedAt ?? null,
    "request.completedAt": doc.request?.completedAt ?? null,
  };
}

async function closeOrphanedTurnRequest(
  db: Db,
  previous: TurnWorkerControl,
  worker: WorkerGeneration,
  now: Date
): Promise<void> {
  const request = previous.request;
  if (
    !isOpenRequest(request) ||
    !request.claimedAt ||
    previous.workerId === worker.id ||
    (previous.requestOwnerId != null && previous.requestOwnerId !== previous.workerId) ||
    isTurnWorkerOnline(previous.heartbeatAt, now) ||
    isTurnWorkerOnline(request.claimedAt, now)
  ) {
    return;
  }

  // A CPU-bound turn can miss worker heartbeats while its turn lease is still valid.
  const liveLease = await gameStateCollection(db).findOne(
    { _id: "current", $nor: [turnLeaseAvailable(now)] },
    { projection: { _id: 1 } }
  );
  if (liveLease) return;

  await control(db).updateOne(controlFence(previous), {
    $set: {
      workerId: worker.id,
      workerStartedAt: worker.startedAt,
      workerBuild: worker.build,
      heartbeatAt: now,
      "request.completedAt": now,
      "request.outcome": "failed",
      "request.message": "The turn worker stopped while running this request.",
    },
  });
}

export async function recordTurnWorkerHeartbeat(
  db: Db,
  worker: WorkerGeneration,
  now = new Date()
): Promise<TurnRequest | null> {
  const workers = control(db);
  const doc = await workers.findOne({ _id: TURN_WORKER_CONTROL_ID });
  const heartbeat = {
    workerId: worker.id,
    workerStartedAt: worker.startedAt,
    workerBuild: worker.build,
    heartbeatAt: now,
  };

  if (!doc) {
    await workers.updateOne(
      { _id: TURN_WORKER_CONTROL_ID },
      { $setOnInsert: heartbeat },
      { upsert: true }
    );
    return null;
  }

  if (doc.workerId !== worker.id) {
    if (isTurnWorkerOnline(doc.heartbeatAt, now)) return null;
    if (isOpenRequest(doc.request) && doc.request.claimedAt) {
      await closeOrphanedTurnRequest(db, doc, worker, now);
      return null;
    }
  }

  const result = await workers.updateOne(controlFence(doc), { $set: heartbeat });
  return result.matchedCount === 1 && isOpenRequest(doc.request) && !doc.request.claimedAt
    ? doc.request
    : null;
}

type TurnResult = { turn: number; message: string; admissionBlocked?: true };
type ProcessTurn = () => Promise<TurnResult>;

export async function runTurnRequestTick(input: {
  db: Db;
  workerId: string;
  requestId: string;
  processTurn: ProcessTurn;
  isStopping?: () => boolean;
  now?: () => Date;
}): Promise<TurnRequest | null> {
  const { db, workerId, requestId } = input;
  const now = input.now ?? (() => new Date());
  if (input.isStopping?.()) return null;

  const canAdmit = await gameStateCollection(db).findOne(turnAdmissionFilter(now()), {
    projection: { _id: 1 },
  });
  if (!canAdmit || input.isStopping?.()) return null;

  const workers = control(db);
  const claimedAt = now();
  const openRequest: Filter<TurnWorkerControl> = {
    _id: TURN_WORKER_CONTROL_ID,
    workerId,
    "request.id": requestId,
    "request.completedAt": null,
  };
  const claimed = await workers.findOneAndUpdate(
    { ...openRequest, "request.claimedAt": null },
    { $set: { "request.claimedAt": claimedAt, requestOwnerId: workerId } },
    { returnDocument: "after" }
  );
  const request = claimed?.request;
  if (!request) return null;

  const claimFence = { ...openRequest, requestOwnerId: workerId, "request.claimedAt": claimedAt };
  const updateClaim = (fields: Record<string, unknown>) =>
    workers.updateOne(claimFence, { $set: fields });
  let completed = request.completed;
  let outcome: TurnRequest["outcome"] = "succeeded";
  let message = `Ran ${request.count} turn(s).`;

  while (completed < request.count) {
    if (input.isStopping?.()) {
      await updateClaim({ "request.claimedAt": null, requestOwnerId: null });
      return null;
    }
    let result: TurnResult;
    try {
      result = await input.processTurn();
    } catch (error) {
      result = { turn: 0, message: error instanceof Error ? error.message : String(error) };
    }
    if (result.admissionBlocked) {
      await updateClaim({ "request.claimedAt": null, requestOwnerId: null });
      return null;
    }
    if (result.turn === 0) {
      outcome = "failed";
      message = `Turn ${completed + 1} of ${request.count} did not run: ${result.message}`;
      break;
    }
    completed++;
    if (completed < request.count) {
      const progress = await updateClaim({ "request.completed": completed });
      if (progress.matchedCount !== 1) return null;
    }
  }

  const completedAt = now();
  const result = await updateClaim({
    "request.completed": completed,
    "request.completedAt": completedAt,
    "request.outcome": outcome,
    "request.message": message,
  });
  if (result.matchedCount !== 1) return null;
  return { ...request, completed, completedAt, outcome, message };
}

export function startTurnRequestPolling(input: {
  db: Db;
  build: string | null;
  processTurn: ProcessTurn;
  onCompleted: (request: TurnRequest) => void;
  onError: (error: unknown) => void;
}): () => void {
  let worker = { id: randomUUID(), startedAt: new Date(), build: input.build };
  let stopped = false;
  let handlingRequest = false;
  let timer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    try {
      const request = await recordTurnWorkerHeartbeat(input.db, worker);
      if (stopped || handlingRequest || !request) return;
      handlingRequest = true;
      void runTurnRequestTick({
        db: input.db,
        requestId: request.id,
        workerId: worker.id,
        processTurn: input.processTurn,
        isStopping: () => stopped,
      })
        .then((done) => {
          if (done) input.onCompleted(done);
        })
        .catch((error: unknown) => {
          // A failed write can leave an uncertain claim. Let the generation expire.
          worker = { ...worker, id: randomUUID() };
          input.onError(error);
        })
        .finally(() => {
          handlingRequest = false;
        });
    } catch (error) {
      input.onError(error);
    } finally {
      if (!stopped) timer = setTimeout(poll, TURN_WORKER_TICK_MS);
    }
  };

  timer = setTimeout(poll, 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
