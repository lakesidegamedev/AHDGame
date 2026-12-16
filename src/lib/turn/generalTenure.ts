import { withTurnValueSettlement } from "./withTurnValueSettlement";
/**
 * Pay commissioned generals for complete service intervals, up to the career
 * cap. Advance the clock only by intervals paid to keep retries idempotent.
 */
import type { Db, Filter } from "mongodb";
import { getCharacterGeneralsCollection } from "@/lib/db/collections/characterGenerals";
import { isCommissioned, type CharacterGeneralDoc } from "@/lib/db/types/characterGeneral";
import { accrueTenurePoints, TENURE_POINT_CAP, TENURE_POINT_TURNS } from "@/lib/military/generals";

import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

async function settlementWorldId(db: Db): Promise<string> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { resetWorldId: 1, worldEpochId: 1 } }
  );
  return state?.resetWorldId ?? state?.worldEpochId ?? "legacy";
}

/** Keep the phase-wide receipt key while checking the caller's world snapshot. */
export async function assertPreloadedSettlementWorld(db: Db, expectedWorldId?: string) {
  if (expectedWorldId !== undefined && (await settlementWorldId(db)) !== expectedWorldId) {
    throw new Error("World changed before turn value settlement");
  }
}

/** Return a committed result on retry without starting an empty transaction. */
export async function readIdleTurnSettlement<T>(
  db: Db,
  phase: string,
  turn: number,
  expectedWorldId?: string
): Promise<T | undefined> {
  const worldId = expectedWorldId ?? (await settlementWorldId(db));
  const receipt = await bankMoneyMovesCollection<{
    _id: string;
    kind: string;
    phase: string;
    turn: number;
    worldId: string;
    status: string;
    result: T;
  }>(db).findOne({ _id: `turn-value:${worldId}:${phase}:${turn}` });
  if (!receipt) return undefined;
  if (
    receipt.kind !== "turn-value-settlement" ||
    receipt.phase !== phase ||
    receipt.turn !== turn ||
    receipt.worldId !== worldId ||
    receipt.status !== "applied"
  ) {
    throw new Error("Turn value settlement proof requires reconciliation");
  }
  return receipt.result;
}

export interface GeneralTenureResult {
  /** Generals whose profile was written (points paid, or clock started). */
  updated: number;
  /** Skill points handed out this tick. */
  pointsGranted: number;
}

export async function processGeneralTenure(
  db: Db,
  currentTurn: number,
  expectedWorldId?: string
): Promise<GeneralTenureResult> {
  const phase = "general-tenure";
  const due: Filter<CharacterGeneralDoc> = {
    commissioned: { $ne: false },
    general: { $ne: null },
    $or: [
      { "general.lastTenurePointTurn": null },
      {
        "general.lastTenurePointTurn": { $lte: currentTurn - TENURE_POINT_TURNS },
        $or: [
          { "general.tenurePointsEarned": null },
          { "general.tenurePointsEarned": { $lt: TENURE_POINT_CAP } },
        ],
      },
    ],
  };
  if (!(await getCharacterGeneralsCollection(db).findOne(due, { projection: { _id: 1 } }))) {
    return (
      (await readIdleTurnSettlement<GeneralTenureResult>(
        db,
        phase,
        currentTurn,
        expectedWorldId
      )) ?? { updated: 0, pointsGranted: 0 }
    );
  }
  return withTurnValueSettlement(db, phase, currentTurn, async (db) => {
    await assertPreloadedSettlementWorld(db, expectedWorldId);
    const col = getCharacterGeneralsCollection(db);
    const docs = await col.find(due).toArray();

    const ops = [];
    let pointsGranted = 0;
    for (const doc of docs) {
      if (!isCommissioned(doc) || !doc.general) continue;
      const next = accrueTenurePoints(doc.general, currentTurn);
      if (!next) continue;
      pointsGranted += (next.pts ?? 0) - (doc.general.pts ?? 0);
      ops.push({
        updateOne: {
          filter: {
            characterId: doc.characterId,
            commissioned: { $ne: false },
            general: doc.general,
          },
          update: {
            $inc: {
              "general.pts": (next.pts ?? 0) - (doc.general.pts ?? 0),
              "general.tenurePointsEarned":
                (next.tenurePointsEarned ?? 0) - (doc.general.tenurePointsEarned ?? 0),
            },
            $set: { "general.lastTenurePointTurn": next.lastTenurePointTurn },
          },
        },
      });
    }
    if (ops.length) {
      const result = await col.bulkWrite(ops);
      if (result.matchedCount !== ops.length)
        throw new Error("General commissions changed during tenure accrual");
    }
    return { updated: ops.length, pointsGranted };
  });
}
