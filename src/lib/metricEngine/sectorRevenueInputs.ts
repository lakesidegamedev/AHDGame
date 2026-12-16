import type { Db } from "mongodb";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

export function loadSectorRevenueRows(db: Db) {
  return corporateSectorsCollection(db)
    .find({})
    .project<
      Pick<
        CorporateSector,
        | "_id"
        | "stateId"
        | "revenue"
        | "realizedRevenue"
        | "producedUnits"
        | "strategyId"
        | "transitionFromStrategyId"
        | "transitionStartTurn"
        | "currentGrowthRate"
        | "growthRate"
        | "corporationId"
        | "sectorType"
        | "countryId"
      >
    >({
      stateId: 1,
      countryId: 1,
      revenue: 1,
      realizedRevenue: 1,
      producedUnits: 1,
      strategyId: 1,
      transitionFromStrategyId: 1,
      transitionStartTurn: 1,
      currentGrowthRate: 1,
      // P3c: the environment tier derives the carbon mix from operating lanes.
      sectorType: 1,
      // Legacy fallback for pre-split sectors - without this projection,
      // undefined × revenue poisons the weighted average with NaN.
      growthRate: 1,
      corporationId: 1,
    })
    .toArray();
}

export function loadSectorRevenueInputs(db: Db) {
  return Promise.all([
    loadSectorRevenueRows(db),
    corporationsCollection(db)
      .find({})
      .project<Pick<Corporation, "_id" | "countryId">>({
        _id: 1,
        countryId: 1,
      })
      .toArray(),
  ] as const);
}
