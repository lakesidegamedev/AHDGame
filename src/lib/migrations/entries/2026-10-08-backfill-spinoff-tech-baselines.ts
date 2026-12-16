import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { GameState } from "@/lib/db/types/gameState";
import { autoGrantedNodeIds } from "@/lib/techTree/rules/selectors";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { resolveGameYear } from "@/lib/era/era";
import type { Migration, MigrationContext, MigrationResult } from "../types";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

type SpinOffTechRow = Pick<Corporation, "_id" | "type" | "unlockedTechNodeIds">;

/**
 * Spin-off subsidiaries were created with no tech. Grant each the passed-decade
 * baseline a newly founded corp of its type gets. Additive only: nothing
 * researched since the spin-off is touched.
 */
async function backfillSpinOffTechBaselines(
  db: Db,
  ctx: MigrationContext
): Promise<MigrationResult> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: { currentYear: 1, currentTurn: 1, startingYear: 1 },
    }
  );
  const currentYear = resolveGameYear(gameState ?? {}) ?? STARTING_YEAR;
  const corporations = await corporationsCollection<SpinOffTechRow>(db)
    .find({ isSpinOff: true })
    .project<SpinOffTechRow>({ _id: 1, type: 1, unlockedTechNodeIds: 1 })
    .toArray();

  const operations: AnyBulkWriteOperation<Corporation>[] = [];
  for (const corporation of corporations) {
    const owned = new Set(corporation.unlockedTechNodeIds ?? []);
    const missing = autoGrantedNodeIds(corporation.type, currentYear).filter(
      (nodeId) => !owned.has(nodeId)
    );
    if (missing.length === 0) continue;
    operations.push({
      updateOne: {
        filter: { _id: corporation._id },
        update: {
          $addToSet: { unlockedTechNodeIds: { $each: missing } },
          $set: { updatedAt: new Date() },
        },
      },
    });
  }

  if (ctx.dryRun || operations.length === 0) {
    return {
      documentsScanned: corporations.length,
      documentsUpdated: 0,
      notes: [
        ctx.dryRun
          ? `DRY RUN, no writes. ${operations.length} spin-off corporation(s) need baseline tech.`
          : "No spin-off corporations need baseline tech.",
      ],
    };
  }

  const result = await corporationsCollection(db).bulkWrite(operations);
  return {
    documentsScanned: corporations.length,
    documentsUpdated: result.modifiedCount,
    notes: [
      `${result.modifiedCount} spin-off corporation(s) received passed-decade baseline tech for ${currentYear}.`,
    ],
  };
}

export const migration: Migration = {
  id: "2026-10-08-backfill-spinoff-tech-baselines",
  description: "Grant spin-off subsidiaries the passed-decade baseline tech a new corporation gets",
  idempotent: true,
  execute: backfillSpinOffTechBaselines,
};
