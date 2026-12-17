/** Shared physical sizing for funded build advice, independent of operating history. */
import {
  commodityMixWeight,
  COMMODITY_BASE_PRICES,
  type CommodityType,
} from "@/lib/constants/commodities";
import { expansionGapAfterExistingCapacity } from "../investment/expansion/rules";
import type { BuildDemandRow } from "./fundedBuildDemand";

export interface BuildDemandProducer {
  stateId: string;
  countryId?: string;
  supply: Partial<Record<CommodityType, number>>;
  capacity: number;
  produced?: number;
  queued: number;
}

type IndexedProducerSlice = {
  capacity: number;
  produced: number;
  queued: number;
  weight: number;
};

export interface BuildDemandProducerIndex {
  byCommodity: Map<
    CommodityType,
    {
      byState: Map<string, IndexedProducerSlice[]>;
      byCountry: Map<string, IndexedProducerSlice[]>;
    }
  >;
}

/** Pre-group producers by (commodity, state/country) once so multi-state sizing avoids O(S x P) scans. */
export function indexBuildDemandProducers(
  producers: readonly BuildDemandProducer[]
): BuildDemandProducerIndex {
  const byCommodity: BuildDemandProducerIndex["byCommodity"] = new Map();
  for (const p of producers) {
    const produced = p.produced ?? NaN;
    for (const [key, rate] of Object.entries(p.supply)) {
      if ((rate ?? 0) <= 0) continue;
      const commodity = key as CommodityType;
      let bucket = byCommodity.get(commodity);
      if (!bucket) {
        bucket = { byState: new Map(), byCountry: new Map() };
        byCommodity.set(commodity, bucket);
      }
      const slice: IndexedProducerSlice = {
        capacity: p.capacity,
        produced,
        queued: p.queued,
        weight: commodityMixWeight(p.supply, COMMODITY_BASE_PRICES, commodity),
      };
      let stateList = bucket.byState.get(p.stateId);
      if (!stateList) {
        stateList = [];
        bucket.byState.set(p.stateId, stateList);
      }
      stateList.push(slice);
      if (p.countryId) {
        let countryList = bucket.byCountry.get(p.countryId);
        if (!countryList) {
          countryList = [];
          bucket.byCountry.set(p.countryId, countryList);
        }
        countryList.push(slice);
      }
    }
  }
  return { byCommodity };
}

/** National rows include regional rows. Each output is sized separately; never sum them. */
export function sizeBuildDemand(input: {
  rows: readonly BuildDemandRow[];
  supply: Partial<Record<CommodityType, number>>;
  outputMultiplier: number;
  stateId: string;
  countryId: string;
  producers: readonly BuildDemandProducer[];
  producerIndex?: BuildDemandProducerIndex;
  nationalCapacityMemo?: Map<string, number | null>;
}): BuildDemandRow[] {
  return input.rows.map((row) => {
    const weight = commodityMixWeight(input.supply, COMMODITY_BASE_PRICES, row.commodity);
    const outputPerUnit = weight * input.outputMultiplier;
    if (!Number.isFinite(outputPerUnit) || outputPerUnit <= 0) {
      return { ...row, capacityUnits: null };
    }
    // Idle capacity can only reduce a measured gap, never open one.
    if (row.unmet == null || row.unmet === 0) return { ...row, capacityUnits: row.unmet };
    if (row.scope === "national" && input.nationalCapacityMemo) {
      const memoKey = `${input.countryId}::${row.commodity}::${outputPerUnit}`;
      if (input.nationalCapacityMemo.has(memoKey)) {
        return { ...row, capacityUnits: input.nationalCapacityMemo.get(memoKey) ?? null };
      }
      const bucket = input.producerIndex?.byCommodity.get(row.commodity);
      const producers = input.producerIndex
        ? (bucket?.byCountry.get(input.countryId) ?? [])
        : input.producers
            .filter((p) => (p.supply[row.commodity] ?? 0) > 0 && p.countryId === input.countryId)
            .map((p) => ({
              capacity: p.capacity,
              produced: p.produced ?? NaN,
              queued: p.queued,
              weight: commodityMixWeight(p.supply, COMMODITY_BASE_PRICES, row.commodity),
            }));
      const remaining = expansionGapAfterExistingCapacity(row.unmet, producers);
      const capacityUnits = remaining != null ? remaining / outputPerUnit : null;
      input.nationalCapacityMemo.set(memoKey, capacityUnits);
      return { ...row, capacityUnits };
    }
    const bucket = input.producerIndex?.byCommodity.get(row.commodity);
    const producers = input.producerIndex
      ? ((row.scope === "regional"
          ? bucket?.byState.get(input.stateId)
          : bucket?.byCountry.get(input.countryId)) ?? [])
      : input.producers
          .filter(
            (p) =>
              (p.supply[row.commodity] ?? 0) > 0 &&
              (row.scope === "regional"
                ? p.stateId === input.stateId
                : p.countryId === input.countryId)
          )
          .map((p) => ({
            capacity: p.capacity,
            produced: p.produced ?? NaN,
            queued: p.queued,
            weight: commodityMixWeight(p.supply, COMMODITY_BASE_PRICES, row.commodity),
          }));
    const remaining = expansionGapAfterExistingCapacity(row.unmet, producers);
    return {
      ...row,
      capacityUnits: remaining != null ? remaining / outputPerUnit : null,
    };
  });
}

/** The tightest primary market. National totals already include their regional subsets. */
export function limitingBuildOutput(rows: readonly BuildDemandRow[]): BuildDemandRow | null {
  const primary = [...new Map(rows.map((row) => [row.commodity, row])).values()];
  if (!primary.length || primary.some((row) => row.capacityUnits == null)) return null;
  return primary.reduce((limiting, row) =>
    row.capacityUnits! < limiting.capacityUnits! ? row : limiting
  );
}

/** Capacity whose entire output mix has measured buyers after idle plants and queues. */
export function fullMixBuildRoom(rows: readonly BuildDemandRow[]): number | null {
  const capacityUnits = limitingBuildOutput(rows)?.capacityUnits;
  return capacityUnits == null ? null : Math.max(0, capacityUnits);
}
