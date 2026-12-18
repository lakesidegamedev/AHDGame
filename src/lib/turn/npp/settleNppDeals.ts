import type { AnyBulkWriteOperation } from "mongodb";
import type { NPP, NppMemoryEvent } from "@/lib/db/types/npp";
import type { NPPRelationship } from "@/lib/db/types/nppInfluence";
import { getNppAutonomyLevel, nppAutonomyLevelAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { evaluateDealSettlement } from "@/lib/nppAutonomy/v7/rules/nppDeals";
import { NPP_MEMORY_MAX_EVENTS } from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { NPPContext } from "./context";

/**
 * Settle overdue reciprocal NPP deals in one batched pass per turn (NPP engine 7).
 * Zero DB queries on worlds below v7; atomic $push + $slice prevents stale memory overwrites.
 */
export async function settleExpiredNppDeals(ctx: NPPContext): Promise<number> {
  const level = await getNppAutonomyLevel(ctx.db);
  if (!nppAutonomyLevelAtLeast(level, NPP_ENGINE_LEVEL)) return 0;

  const overdue = await nppRelationshipsCollection(ctx.db)
    .find(
      {
        "activeDeal.status": "active",
        "activeDeal.deadlineTurn": { $lte: ctx.currentTurn },
      },
      { projection: { _id: 1, characterId: 1, nppId: 1, relationshipScore: 1, activeDeal: 1 } }
    )
    .toArray();

  if (overdue.length === 0) return 0;

  const relOps: AnyBulkWriteOperation<NPPRelationship>[] = [];
  const eventsByNpp = new Map<string, NppMemoryEvent[]>();

  for (const row of overdue) {
    if (!row.activeDeal) continue;
    const settlement = evaluateDealSettlement({
      deal: row.activeDeal,
      characterId: row.characterId.toString(),
      currentTurn: ctx.currentTurn,
      playerHonored: row.activeDeal.playerDelivered,
    });
    const inc: Record<string, number> = {};
    if (settlement.relationshipDelta !== 0) {
      const currentScore = row.relationshipScore ?? 0;
      const clampedNext = Math.max(
        -100,
        Math.min(100, currentScore + settlement.relationshipDelta)
      );
      const boundedDelta = clampedNext - currentScore;
      if (boundedDelta !== 0) inc.relationshipScore = boundedDelta;
    }
    if (settlement.nextStatus === "kept") inc.dealsKept = 1;
    else if (settlement.nextStatus === "broken") inc.dealsBroken = 1;

    relOps.push({
      updateOne: {
        filter: { _id: row._id, "activeDeal.id": row.activeDeal.id, "activeDeal.status": "active" },
        update: {
          $set: {
            "activeDeal.status": settlement.nextStatus,
            lastDealSettledTurn: ctx.currentTurn,
            updatedAt: ctx.now,
          },
          ...(Object.keys(inc).length > 0 ? { $inc: inc } : {}),
        },
      },
    });

    if (settlement.memoryEvent) {
      const nppKey = row.nppId.toString();
      const list = eventsByNpp.get(nppKey) ?? [];
      list.push(settlement.memoryEvent);
      eventsByNpp.set(nppKey, list);
    }
  }

  if (relOps.length > 0) {
    await nppRelationshipsCollection(ctx.db).bulkWrite(relOps, { ordered: false });
  }
  if (eventsByNpp.size > 0) {
    const nppOps: AnyBulkWriteOperation<NPP>[] = [];
    for (const [nppIdStr, events] of eventsByNpp) {
      const npp = ctx.nppMap.get(nppIdStr);
      if (!npp) continue;
      nppOps.push({
        updateOne: {
          filter: { _id: npp._id },
          update: {
            $push: {
              politicalMemory: {
                $each: events,
                $slice: -NPP_MEMORY_MAX_EVENTS,
              },
            },
            $set: { updatedAt: ctx.now },
          },
        },
      });
    }
    if (nppOps.length > 0) {
      await nppsCollection(ctx.db).bulkWrite(nppOps, { ordered: false });
    }
  }

  return relOps.length;
}
