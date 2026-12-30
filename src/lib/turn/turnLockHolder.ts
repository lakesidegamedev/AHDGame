import { randomUUID } from "crypto";
import { hostname } from "os";
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  shouldFastTakeOverStaleLock,
  shouldReleaseDeadSubhourLock,
} from "@/lib/turn/rules/staleLock";
import { workerConfig } from "@/lib/config/worker";

const BOOT_ID = randomUUID();
const HOST = workerConfig.replicaId() ?? hostname();

/** Worker instance, pid and boot id: unique per process lifetime. */
export const TURN_HOLDER_ID = `${HOST}:${process.pid}:${BOOT_ID}`;
const SELF = { host: HOST };

/** One between-turn tick: names this process, and is unique per tick. */
export function subhourHolderId(): string {
  return `${TURN_HOLDER_ID}.${randomUUID()}`;
}

/** Signal 0 probes without sending anything; EPERM means the process exists. */
function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

let fencedHolderId: string | null = null;
let fencedGeneration: Record<string, unknown> = {};
let lockLost = false;

/** Raised when this process no longer holds the turn lock. Never retried. */
export class TurnLockLostError extends Error {
  constructor(detail: string) {
    super(`Turn lock lost: ${detail}. This process stops writing for the turn.`);
    this.name = "TurnLockLostError";
  }
}

export function markTurnLockLost(): void {
  lockLost = true;
}

export function isTurnLockLost(): boolean {
  return lockLost;
}

/** While set, this process's lock writes only apply if it still holds the lock. */
export function setTurnLockFence(
  holderId: string | null,
  generation?: Pick<GameState, "currentTurn" | "resetWorldId" | "worldEpochId">
): void {
  fencedHolderId = holderId;
  fencedGeneration =
    holderId && generation
      ? {
          currentTurn: generation.currentTurn,
          resetWorldId: generation.resetWorldId ?? null,
          worldEpochId: generation.worldEpochId ?? null,
        }
      : {};
  lockLost = false;
}

export function turnLockFenceActive(): boolean {
  return fencedHolderId !== null;
}

/** Extra filter fields for any gameState write that belongs to the lock holder. */
export function turnLockFenceFilter(): Record<string, unknown> {
  return fencedHolderId
    ? { processingHolderId: fencedHolderId, processingAbandonedAt: null, ...fencedGeneration }
    : {};
}

/**
 * Marks a stale turn lock abandoned, compare-and-set on the exact holder id and
 * heartbeat read, so a holder that renewed in the meantime keeps its lock and two
 * watchdogs cannot both claim it. Abandoning keeps the crash evidence; the
 * caller then runs the normal turn, which acquires an abandoned lock at once
 * and resumes from the recorded step.
 */
export async function tryFastStaleLockTakeover(
  db: Pick<Db, "collection">,
  stage: number,
  now = new Date()
): Promise<boolean> {
  const col = gameStateCollection(db as Db);
  const lock = await col.findOne(
    { _id: "current" },
    {
      projection: {
        isProcessing: 1,
        processingKind: 1,
        processingHolderId: 1,
        processingHoldReason: 1,
        processingHeartbeatAt: 1,
        processingAbandonedAt: 1,
      },
    }
  );
  if (lock?.processingHolderId === TURN_HOLDER_ID) return false;
  if (!shouldFastTakeOverStaleLock(lock, now, stage, SELF, pidAlive)) return false;
  const res = await col.updateOne(
    {
      _id: "current",
      isProcessing: true,
      processingKind: "turn",
      processingHolderId: lock!.processingHolderId!,
      processingHeartbeatAt: lock!.processingHeartbeatAt!,
      processingAbandonedAt: null,
    },
    { $set: { processingAbandonedAt: now, updatedAt: now } }
  );
  return res.modifiedCount === 1;
}

/**
 * Releases a between-turn lock left behind by a dead process, compare-and-set on
 * the exact holder and heartbeat read. It never starts a turn: the ordinary
 * schedule does that once the lock is free.
 */
export async function releaseDeadSubhourLock(
  db: Pick<Db, "collection">,
  stage: number,
  now = new Date()
): Promise<boolean> {
  const col = gameStateCollection(db as Db);
  const lock = await col.findOne(
    { _id: "current" },
    {
      projection: {
        isProcessing: 1,
        processingKind: 1,
        processingHolderId: 1,
        processingHoldReason: 1,
        processingHeartbeatAt: 1,
        processingAbandonedAt: 1,
      },
    }
  );
  const self = { host: HOST, pid: process.pid, bootId: BOOT_ID };
  if (!shouldReleaseDeadSubhourLock(lock, now, stage, self, pidAlive)) return false;
  const res = await col.updateOne(
    {
      _id: "current",
      isProcessing: true,
      processingKind: "subhour",
      processingHolderId: lock!.processingHolderId!,
      processingHeartbeatAt: lock!.processingHeartbeatAt!,
      processingAbandonedAt: null,
    },
    {
      $set: {
        isProcessing: false,
        processingKind: null,
        processingHolderId: null,
        processingStartedAt: null,
        processingHeartbeatAt: null,
        updatedAt: now,
      },
    }
  );
  return res.modifiedCount === 1;
}
