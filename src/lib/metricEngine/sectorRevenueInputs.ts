import { decodeSectorSnapshots } from "@/lib/db/sectorSnapshot";
import type { Db } from "mongodb";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";

const revenueProjection = {
  _id: 0,
  stateId: 1,
  countryId: 1,
  revenue: 1,
  sectorType: 1,
  corporationId: 1,
} as const;

const metricProjection = {
  ...revenueProjection,
  realizedRevenue: 1,
  producedUnits: 1,
  strategyId: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
  currentGrowthRate: 1,
  // Pre-split sectors still supply their growth rate under the legacy name.
  growthRate: 1,
} as const;

type SectorRevenueRow = Pick<CorporateSector, Exclude<keyof typeof revenueProjection, "_id">> &
  Partial<
    Pick<CorporateSector, Exclude<keyof typeof metricProjection, keyof typeof revenueProjection>>
  >;

export function loadSectorRevenueRows(
  db: Db,
  purpose: "metrics" | "classification" = "metrics"
): Promise<SectorRevenueRow[]> {
  return corporateSectorsCollection(db)
    .find({}, { raw: true, batchSize: 10000 })
    .project<Buffer>(purpose === "classification" ? revenueProjection : metricProjection)
    .toArray()
    .then(decodeSectorSnapshots);
}

export function loadSectorRevenueInputs(db: Db) {
  return Promise.all([
    loadSectorRevenueRows(db),
    corporationsCollection(db)
      .find({}, { batchSize: 5000 })
      .project<Pick<Corporation, "_id" | "countryId">>({
        _id: 1,
        countryId: 1,
      })
      .toArray(),
  ] as const);
}
