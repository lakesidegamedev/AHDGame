/**
 * One-time turn-boundary rebase of pre-rebalance extraction capacity onto the
 * permanent 100% proportional basis once the 24-turn rebalance completes.
 * CAS-guarded per sector and stamped on gameConfig only when zero unstamped
 * extraction sectors remain.
 */
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types";
import { getStrategy } from "@/lib/constants/sectorStrategies";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { wholePlantsOn } from "@/lib/corporations/wholePlants/rules";
import { resolveLiveExtractionRebalanceShare } from "@/lib/extraction/rules/extractionRebalance";
import {
  computeExtractionSectorCapacityRebase,
  shouldRebaseExtractionCapacity,
} from "@/lib/extraction/rules/extractionCapacityRebase";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { logger } from "@/lib/observability/logger";

const REBASE_BATCH_SIZE = 500;

export interface ReconcileExtractionRebalanceConfig {
  producerExtractionRebalanceStage?: number | null;
  producerExtractionRebalanceStartTurn?: number | null;
  producerExtractionCapacityRebasedTurn?: number | null;
  wholePlantsStage?: number | null;
}

export interface ReconcileExtractionRebalanceResult {
  ran: boolean;
  rebasedCount: number;
  remainingUnstamped: number;
  capacityRebasedTurn: number | null;
}

export async function reconcileExtractionRebalanceCapacity(
  db: Db,
  input: {
    plantsEnabled: boolean;
    turn: number;
    now: Date;
    config: ReconcileExtractionRebalanceConfig | null | undefined;
  }
): Promise<ReconcileExtractionRebalanceResult> {
  const existingTurn =
    typeof input.config?.producerExtractionCapacityRebasedTurn === "number" &&
    Number.isSafeInteger(input.config.producerExtractionCapacityRebasedTurn)
      ? input.config.producerExtractionCapacityRebasedTurn
      : null;

  const rebalanceShare = resolveLiveExtractionRebalanceShare(input.config, input.turn);
  if (
    !shouldRebaseExtractionCapacity({
      plantsEnabled: input.plantsEnabled,
      rebalanceShare,
      capacityRebasedTurn: existingTurn,
    })
  ) {
    return {
      ran: false,
      rebasedCount: 0,
      remainingUnstamped: 0,
      capacityRebasedTurn: existingTurn,
    };
  }

  const wholePlants = wholePlantsOn(input.config?.wholePlantsStage);
  const sectors = corporateSectorsCollection(db);
  const candidates = await sectors
    .find(
      {
        sectorType: "extraction",
        extractionRebalanceBasisAppliedTurn: { $exists: false },
      },
      {
        projection: {
          _id: 1,
          sectorType: 1,
          strategyId: 1,
          capitalStock: 1,
          plantCount: 1,
          plantUnitRemainder: 1,
          plantWearUnits: 1,
          operatingCapacityUnits: 1,
          revenue: 1,
          otherOpexPerUnitAnchor: 1,
          buildQueue: 1,
          extractionRebalanceBasisAppliedTurn: 1,
        },
      }
    )
    .toArray();

  const ops: AnyBulkWriteOperation<CorporateSector>[] = [];
  for (const sector of candidates) {
    const destinationSupply =
      getStrategy("extraction", sector.strategyId ?? "standard").supply ?? {};
    const fields = computeExtractionSectorCapacityRebase({
      sectorType: sector.sectorType,
      capitalStock: sector.capitalStock,
      plantCount: sector.plantCount,
      plantUnitRemainder: sector.plantUnitRemainder,
      plantWearUnits: sector.plantWearUnits,
      operatingCapacityUnits: sector.operatingCapacityUnits,
      revenue: sector.revenue,
      otherOpexPerUnitAnchor: sector.otherOpexPerUnitAnchor,
      buildQueue: sector.buildQueue,
      extractionRebalanceBasisAppliedTurn: sector.extractionRebalanceBasisAppliedTurn,
      destinationSupply,
      plantSize: plantSizeForSector(sector),
      wholePlants,
      turn: input.turn,
    });
    if (!fields) continue;
    ops.push({
      updateOne: {
        filter: {
          _id: sector._id,
          sectorType: "extraction",
          extractionRebalanceBasisAppliedTurn: { $exists: false },
          ...(sector.capitalStock === undefined
            ? { capitalStock: { $exists: false } }
            : { capitalStock: sector.capitalStock }),
        },
        update: {
          $set: {
            ...fields,
            updatedAt: input.now,
          },
        },
      },
    });
  }

  const batches: AnyBulkWriteOperation<CorporateSector>[][] = [];
  for (let i = 0; i < ops.length; i += REBASE_BATCH_SIZE) {
    batches.push(ops.slice(i, i + REBASE_BATCH_SIZE));
  }
  let rebasedCount = 0;
  if (batches.length > 0) {
    await runInLanes(batches, 4, async (batch) => {
      const result = await sectors.bulkWrite(batch, { ordered: false });
      rebasedCount += result.modifiedCount;
    });
  }

  const remainingUnstamped = await sectors.countDocuments({
    sectorType: "extraction",
    extractionRebalanceBasisAppliedTurn: { $exists: false },
  });

  if (remainingUnstamped > 0) {
    logger.warn(
      "Extraction Capacity Rebase",
      `turn ${input.turn}: rebased ${rebasedCount}/${ops.length} extraction sectors; ${remainingUnstamped} remain unstamped — deferring world stamp`
    );
    return {
      ran: true,
      rebasedCount,
      remainingUnstamped,
      capacityRebasedTurn: null,
    };
  }

  await gameConfigCollection(db).updateOne(
    {
      _id: "default" as never,
      producerExtractionCapacityRebasedTurn: { $exists: false },
    },
    {
      $set: {
        producerExtractionCapacityRebasedTurn: input.turn,
      },
    }
  );
  if (input.config) {
    input.config.producerExtractionCapacityRebasedTurn = input.turn;
  }

  logger.info(
    "Extraction Capacity Rebase",
    `turn ${input.turn}: permanently rebased ${rebasedCount} extraction sector(s) onto proportional 100% capacity basis`
  );

  return {
    ran: true,
    rebasedCount,
    remainingUnstamped: 0,
    capacityRebasedTurn: input.turn,
  };
}
