import { subhourHolderId } from "@/lib/turn/turnLockHolder";
import type { Db, Filter } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { GameState } from "@/lib/db/types/gameState";
import { getDb } from "@/lib/mongodb";
import { voidWithCapture } from "@/lib/observability/context";
import { TURN_LOCK_HEARTBEAT_MS } from "@/lib/turn/processingLock";
import {
  beginActiveTurnDrainScope,
  isTurnShutdownDrainRequested,
} from "@/lib/turn/turnShutdownDrain";

type SubhourJob = keyof NonNullable<GameState["subhourTickAttempts"]>;
type WorldGeneration = Pick<GameState, "currentTurn" | "resetWorldId" | "worldEpochId">;

export interface SubhourAdmission {
  db: Db;
  now: Date;
  currentTurn: number;
  fence: Filter<GameState>;
  assertOwned: () => Promise<void>;
  claimChildSlot: (job: "market" | "election") => Promise<boolean>;
}

function slotFor(job: SubhourJob, now: Date) {
  const intervalMs = (job === "market" || job === "priceUpdate" ? 15 : 30) * 60_000;
  const slot = new Date(Math.floor(now.getTime() / intervalMs) * intervalMs);
  const path = `subhourTickAttempts.${job}`;
  return {
    filter: { $or: [{ [path]: { $exists: false } }, { [path]: { $lt: slot } }] },
    stamp: { [path]: slot },
  };
}

function worldFilter(state: WorldGeneration): Record<string, unknown> {
  return {
    currentTurn: state.currentTurn,
    resetWorldId: state.resetWorldId ?? null,
    worldEpochId: state.worldEpochId ?? null,
  };
}

export async function withSubhourAdmission<T>(
  job: SubhourJob,
  now: Date,
  db: Db | undefined,
  work: (admission: SubhourAdmission) => Promise<T>,
  expectedWorld?: WorldGeneration
): Promise<T | null> {
  if (isTurnShutdownDrainRequested()) return null;
  const database = db ?? (await getDb());
  const collection = gameStateCollection(database);
  const holder = subhourHolderId();
  const lockAt = new Date();
  const slot = slotFor(job, now);
  // Claim the slot before writes so a partial run cannot be replayed.
  const state = await collection.findOneAndUpdate(
    {
      _id: "current",
      ...(expectedWorld ? worldFilter(expectedWorld) : {}),
      isActive: true,
      isProcessing: { $ne: true },
      processingKind: null,
      processingHoldReason: null,
      processingTargetTurn: null,
      resetAdmissionId: null,
      ...(job === "halfHour" || job === "election" ? { fastMode: { $ne: true } } : {}),
      ...slot.filter,
    },
    {
      $set: {
        ...slot.stamp,
        isProcessing: true,
        processingKind: "subhour",
        processingHolderId: holder,
        processingStartedAt: lockAt,
        processingHeartbeatAt: lockAt,
        processingAbandonedAt: null,
      },
    },
    { returnDocument: "after", projection: { currentTurn: 1, resetWorldId: 1, worldEpochId: 1 } }
  );
  if (!state) return null;

  const fence: Filter<GameState> = {
    _id: "current",
    ...worldFilter(state),
    isProcessing: true,
    processingKind: "subhour",
    processingHolderId: holder,
    processingAbandonedAt: null,
  };
  const assertOwned = async () => {
    if (!(await collection.findOne(fence, { projection: { _id: 1 } }))) {
      throw new Error("Sub-hour tick lost its processing lock");
    }
  };
  const heartbeat = setInterval(() => {
    voidWithCapture(collection.updateOne(fence, { $set: { processingHeartbeatAt: new Date() } }), {
      tags: { component: "cron", job },
    });
  }, TURN_LOCK_HEARTBEAT_MS).unref();

  const releaseDrainScope = beginActiveTurnDrainScope();
  try {
    return await work({
      db: database,
      now,
      currentTurn: state.currentTurn,
      fence,
      assertOwned,
      async claimChildSlot(child) {
        const childSlot = slotFor(child, now);
        const claim = await collection.updateOne(
          { ...fence, ...childSlot.filter },
          { $set: childSlot.stamp }
        );
        if (claim.matchedCount === 1) return true;
        await assertOwned();
        return false;
      },
    });
  } finally {
    clearInterval(heartbeat);
    try {
      await collection.updateOne(fence, {
        $set: {
          isProcessing: false,
          processingKind: null,
          processingHolderId: null,
          processingStartedAt: null,
          processingHeartbeatAt: null,
        },
      });
    } finally {
      releaseDrainScope();
    }
  }
}
