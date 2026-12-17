import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import {
  getTurnWorkerStatus,
  inProcessTurnRefusal,
  isTurnWorkerOnline,
  markTurnWorkerProcess,
  recordTurnWorkerHeartbeat,
  requestTurns,
  runTurnRequestTick,
  startTurnRequestPolling,
  TURN_WORKER_HEARTBEAT_STALE_MS,
  TURN_WORKER_TICK_MS,
} from "./turnWorkerHandoff";
import { TURN_LOCK_STALE_MS } from "./processingLock";
import { queueAdminTurns } from "./queueAdminTurns";

// Minimal in-memory collection: only the operators the hand-off uses.
type Doc = Record<string, unknown>;
const get = (doc: Doc, path: string) =>
  path
    .split(".")
    .reduce<unknown>(
      (v, k) => (v == null || typeof v !== "object" ? undefined : (v as Doc)[k]),
      doc
    );
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === "$or") return (cond as Doc[]).some((c) => matches(doc, c));
    if (key === "$nor") return !(cond as Doc[]).some((c) => matches(doc, c));
    const value = get(doc, key);
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Doc;
      return Object.entries(c).every(([operator, operand]) => {
        if (operator === "$ne") return (value ?? null) !== operand;
        if (operator === "$exists") return (value !== undefined) === operand;
        if (operator === "$nin") return !(operand as unknown[]).includes(value);
        if (operator === "$lt")
          return value instanceof Date && operand instanceof Date && value < operand;
        throw new Error(`Unsupported query operator ${operator}`);
      });
    }
    if (cond === null) return value == null;
    return value instanceof Date && cond instanceof Date
      ? value.getTime() === cond.getTime()
      : value === cond;
  });
}
function setPath(doc: Doc, path: string, value: unknown) {
  const keys = path.split(".");
  let target = doc;
  for (const k of keys.slice(0, -1)) target = (target[k] ??= {}) as Doc;
  target[keys.at(-1)!] = value;
}
function fakeDb(seed: Record<string, Doc[]> = {}) {
  const data: Record<string, Doc[]> = {
    turnWorkerControl: [],
    gameState: [{ _id: "current" }],
    ...seed,
  };
  const beforeUpdate = vi.fn<(name: string, filter: Doc) => Promise<void> | undefined>();
  const beforeClaim = vi.fn<() => Promise<void> | undefined>();
  const collection = (name: string) => {
    const rows = (data[name] ??= []);
    return {
      findOne: async (filter: Doc) => {
        const found = rows.find((d) => matches(d, filter));
        return found ? structuredClone(found) : null;
      },
      updateOne: async (
        filter: Doc,
        update: { $set?: Doc; $setOnInsert?: Doc },
        opts?: { upsert?: boolean }
      ) => {
        await beforeUpdate(name, filter);
        let doc = rows.find((d) => matches(d, filter));
        if (!doc && opts?.upsert) rows.push((doc = { _id: filter._id, ...update.$setOnInsert }));
        if (!doc) return { matchedCount: 0, modifiedCount: 0 };
        for (const [k, v] of Object.entries(update.$set ?? {})) setPath(doc, k, v);
        return { matchedCount: 1, modifiedCount: 1 };
      },
      findOneAndUpdate: async (filter: Doc, update: { $set: Doc }) => {
        await beforeClaim();
        const doc = rows.find((d) => matches(d, filter));
        if (!doc) return null;
        for (const [k, v] of Object.entries(update.$set)) setPath(doc, k, v);
        return structuredClone(doc);
      },
    };
  };
  return { db: { collection } as unknown as Db, data, beforeUpdate, beforeClaim };
}

const T0 = new Date("2026-10-22T18:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

describe("inProcessTurnRefusal", () => {
  it("refuses a turn inside the web server when the worker owns turns", () => {
    expect(inProcessTurnRefusal({ CRON_OWNER: "worker", NEXT_RUNTIME: "nodejs" })).toMatch(
      /turn worker/
    );
  });
  it("lets the turn worker itself run turns", () => {
    const env: Record<string, string | undefined> = { CRON_OWNER: "worker" };
    markTurnWorkerProcess(env);
    expect(inProcessTurnRefusal({ ...env, NEXT_RUNTIME: "nodejs" })).toBeNull();
  });
  it("lets scripts and repair tooling run turns (no Next runtime)", () => {
    expect(inProcessTurnRefusal({ CRON_OWNER: "worker" })).toBeNull();
  });
  it("changes nothing where web still owns turns", () => {
    expect(inProcessTurnRefusal({ NEXT_RUNTIME: "nodejs" })).toBeNull();
  });
});

describe("worker heartbeat", () => {
  it("is online within the stale window and offline after it", () => {
    expect(isTurnWorkerOnline(T0, at(TURN_WORKER_HEARTBEAT_STALE_MS))).toBe(true);
    expect(isTurnWorkerOnline(T0, at(TURN_WORKER_HEARTBEAT_STALE_MS + 1))).toBe(false);
    expect(isTurnWorkerOnline(null, T0)).toBe(false);
  });
});

const worker = { id: "worker-a", startedAt: T0, build: "abc" };
const successor = { id: "worker-b", startedAt: at(1_000), build: null };
const advanced = { turn: 372, message: "ok" };

async function queue(db: Db, count = 1): Promise<string> {
  const queued = await requestTurns(db, { count, requestedBy: "admin", now: T0 });
  if (!queued.ok) throw new Error("Could not queue test turn");
  return queued.request.id;
}

function tick(
  db: Db,
  requestId: string,
  processTurn: Parameters<typeof runTurnRequestTick>[0]["processTurn"]
) {
  return runTurnRequestTick({ db, requestId, processTurn, workerId: worker.id, now: () => T0 });
}

describe("turn requests", () => {
  it("allows one open request at a time", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    await queue(db, 2);
    const second = await requestTurns(db, { count: 1, requestedBy: "admin", now: T0 });
    expect(second).toMatchObject({ ok: false, request: { count: 2 } });
  });

  it("claims and runs every queued turn in order, then closes the request", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db, 3);
    const processTurn = vi.fn(async () => advanced);
    expect(await tick(db, id, processTurn)).toMatchObject({ outcome: "succeeded", completed: 3 });
    expect(processTurn).toHaveBeenCalledTimes(3);
    expect((await getTurnWorkerStatus(db, T0)).request).toMatchObject({
      completed: 3,
      outcome: "succeeded",
    });
    expect((await requestTurns(db, { count: 1, requestedBy: "admin", now: T0 })).ok).toBe(true);
  });

  it("stops at the first turn that does not advance and records why", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db, 3);
    const processTurn = vi
      .fn()
      .mockResolvedValueOnce(advanced)
      .mockResolvedValueOnce({ turn: 0, message: "Repair required" });
    const done = await tick(db, id, processTurn);
    expect(processTurn).toHaveBeenCalledTimes(2);
    expect(done).toMatchObject({
      outcome: "failed",
      completed: 1,
      message: "Turn 2 of 3 did not run: Repair required",
    });
  });

  it.each([
    { isProcessing: true, processingHeartbeatAt: at(-TURN_WORKER_HEARTBEAT_STALE_MS - 1) },
    { isProcessing: true, updatedAt: at(-TURN_WORKER_HEARTBEAT_STALE_MS - 1) },
    { processingHoldReason: "Needs review" },
    { resetAdmissionId: "reset" },
    { processingKind: "stockTaxMigration" },
  ])("leaves the request queued while admission is blocked by %j", async (state) => {
    const { db } = fakeDb({ gameState: [{ _id: "current", ...state }] });
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db);
    const processTurn = vi.fn();
    expect(await tick(db, id, processTurn)).toBeNull();
    expect(processTurn).not.toHaveBeenCalled();
    expect((await getTurnWorkerStatus(db, T0)).request?.claimedAt).toBeNull();
  });

  it.each([
    { processingHeartbeatAt: at(-TURN_LOCK_STALE_MS - 1) },
    { updatedAt: at(-TURN_LOCK_STALE_MS - 1) },
    { processingHeartbeatAt: T0, processingAbandonedAt: T0 },
  ])("lets processTurn take over a recoverable lock: %j", async (state) => {
    const { db } = fakeDb({ gameState: [{ _id: "current", isProcessing: true, ...state }] });
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db);
    const processTurn = vi.fn(async () => advanced);
    await tick(db, id, processTurn);
    expect(processTurn).toHaveBeenCalledOnce();
  });

  it("requeues a racing admission skip and resumes from saved progress", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db, 2);
    const processTurn = vi
      .fn()
      .mockResolvedValueOnce(advanced)
      .mockResolvedValueOnce({ turn: 0, message: "Busy", admissionBlocked: true });
    expect(await tick(db, id, processTurn)).toBeNull();
    expect((await getTurnWorkerStatus(db, T0)).request).toMatchObject({
      id,
      claimedAt: null,
      completedAt: null,
      completed: 1,
    });
    const retry = vi.fn(async () => advanced);
    expect(await tick(db, id, retry)).toMatchObject({ outcome: "succeeded", completed: 2 });
    expect(retry).toHaveBeenCalledOnce();
  });

  it.each([1, 2])(
    "fences stale claims and writes across generations for a %s-turn request",
    async (count) => {
      const { db, data } = fakeDb();
      await recordTurnWorkerHeartbeat(db, worker, T0);
      const id = await queue(db, count);
      const turn = Promise.withResolvers<typeof advanced>();
      const processTurn = vi.fn(() => turn.promise);
      const first = tick(db, id, processTurn);
      await vi.waitFor(() => expect(processTurn).toHaveBeenCalledOnce());

      await recordTurnWorkerHeartbeat(db, successor, at(1_000));
      expect((await getTurnWorkerStatus(db, T0)).request).toMatchObject({ completedAt: null });
      expect(data.turnWorkerControl[0].workerId).toBe(worker.id);

      const stale = at(TURN_WORKER_HEARTBEAT_STALE_MS + 1);
      data.gameState[0].isProcessing = true;
      data.gameState[0].processingHeartbeatAt = T0;
      await recordTurnWorkerHeartbeat(db, successor, stale);
      expect(data.turnWorkerControl[0].workerId).toBe(worker.id);
      expect((await getTurnWorkerStatus(db, stale)).request?.completedAt).toBeNull();

      data.gameState[0].processingAbandonedAt = stale;
      await recordTurnWorkerHeartbeat(db, successor, stale);
      expect(data.turnWorkerControl[0].workerId).toBe(successor.id);
      expect((await getTurnWorkerStatus(db, stale)).request).toMatchObject({
        outcome: "failed",
        completed: 0,
      });
      const nextId = await queue(db);

      turn.resolve(advanced);
      expect(await first).toBeNull();
      expect(processTurn).toHaveBeenCalledOnce();
      await recordTurnWorkerHeartbeat(db, worker, stale);
      expect(await tick(db, nextId, processTurn)).toBeNull();
      expect(data.turnWorkerControl[0].workerId).toBe(successor.id);
      expect((await getTurnWorkerStatus(db, stale)).request).toMatchObject({
        id: nextId,
        claimedAt: null,
        completed: 0,
        outcome: null,
      });
    }
  );

  it("rejects orphan recovery when the worker renewed after the recovery read", async () => {
    const { db, beforeUpdate } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const id = await queue(db);
    const turn = Promise.withResolvers<typeof advanced>();
    const processTurn = vi.fn(() => turn.promise);
    const running = tick(db, id, processTurn);
    await vi.waitFor(() => expect(processTurn).toHaveBeenCalledOnce());

    const pending = Promise.withResolvers<void>();
    beforeUpdate.mockImplementationOnce(() => pending.promise);
    const stale = at(TURN_WORKER_HEARTBEAT_STALE_MS + 1);
    const recovery = recordTurnWorkerHeartbeat(db, successor, stale);
    await vi.waitFor(() => expect(beforeUpdate).toHaveBeenCalledTimes(3));
    await recordTurnWorkerHeartbeat(db, worker, stale);
    pending.resolve();
    await recovery;

    turn.resolve(advanced);
    expect(await running).toMatchObject({ outcome: "succeeded", completed: 1 });
  });
});

describe("turn request polling", () => {
  it("keeps a single heartbeat in flight and stops polling after shutdown", async () => {
    const { db, beforeUpdate } = fakeDb();
    vi.useFakeTimers();
    try {
      const processTurn = vi.fn();
      const stop = startTurnRequestPolling({
        db,
        build: null,
        processTurn,
        onCompleted: vi.fn(),
        onError: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(1);
      beforeUpdate.mockClear();
      const heartbeat = Promise.withResolvers<void>();
      beforeUpdate.mockImplementationOnce(() => heartbeat.promise);
      await vi.advanceTimersByTimeAsync(TURN_WORKER_TICK_MS * 3);
      expect(beforeUpdate).toHaveBeenCalledOnce();
      stop();
      heartbeat.resolve();
      await vi.advanceTimersByTimeAsync(TURN_WORKER_TICK_MS * 3);
      expect(beforeUpdate).toHaveBeenCalledOnce();
      expect(processTurn).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns an in-flight claim to the queue when shutdown wins the race", async () => {
    const { db, beforeClaim } = fakeDb();
    vi.useFakeTimers();
    try {
      const processTurn = vi.fn();
      const stop = startTurnRequestPolling({
        db,
        build: null,
        processTurn,
        onCompleted: vi.fn(),
        onError: vi.fn(),
      });
      await vi.advanceTimersByTimeAsync(1);
      const id = await queue(db);
      const claim = Promise.withResolvers<void>();
      beforeClaim.mockImplementationOnce(() => claim.promise);
      await vi.advanceTimersByTimeAsync(TURN_WORKER_TICK_MS);
      expect(beforeClaim).toHaveBeenCalledOnce();

      stop();
      claim.resolve();
      await vi.advanceTimersByTimeAsync(TURN_WORKER_TICK_MS);
      expect(processTurn).not.toHaveBeenCalled();
      expect((await getTurnWorkerStatus(db)).request).toMatchObject({
        id,
        claimedAt: null,
        completedAt: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("queueAdminTurns", () => {
  it("refuses loudly when no worker is alive instead of queueing", async () => {
    const { db } = fakeDb();
    const res = await queueAdminTurns(db, { count: 1, requestedBy: "admin", now: T0 });
    expect(res.status).toBe(503);
    expect((await getTurnWorkerStatus(db, T0)).request).toBeNull();
  });

  it("queues for a live worker and returns 202", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    const res = await queueAdminTurns(db, { count: 2, requestedBy: "admin", now: at(1000) });
    expect(res.status).toBe(202);
    expect((await res.json()).request).toMatchObject({ count: 2, requestedBy: "admin" });
  });

  it("treats a worker busy in a turn as alive even when its heartbeat lags", async () => {
    const { db } = fakeDb({
      gameState: [{ _id: "current", isProcessing: true, processingHeartbeatAt: at(-5000) }],
    });
    await recordTurnWorkerHeartbeat(db, worker, at(-10 * 60_000));
    const res = await queueAdminTurns(db, { count: 1, requestedBy: "admin", now: T0 });
    expect(res.status).toBe(202);
  });

  it("returns the open request instead of queueing a second one", async () => {
    const { db } = fakeDb();
    await recordTurnWorkerHeartbeat(db, worker, T0);
    await requestTurns(db, { count: 1, requestedBy: "admin", now: T0 });
    const res = await queueAdminTurns(db, { count: 1, requestedBy: "other", now: T0 });
    expect(res.status).toBe(409);
  });
});
