import { SECTOR_SUPPLY } from "@/lib/constants/commoditiesTables";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategyDefinitions";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CommodityHistoryCountryScope } from "@/lib/corporations/types";

export interface SectorRevenueEntry {
  sectorType: string;
  stateId: string;
  revenueAnchor: number;
}

export interface ScopedOutputResult {
  outputUnits: number;
  estimated: boolean;
}

/**
 * Every sector type that can supply each commodity, combining base tables and
 * strategy overrides so multi-country output allocation catches strategy-only
 * outputs like construction building materials or healthcare pharmaceuticals.
 */
export function buildSupplyingSectorTypesByCommodity(): Map<string, Set<string>> {
  const byCommodity = new Map<string, Set<string>>();
  const add = (commodity: string, sectorType: string) => {
    let set = byCommodity.get(commodity);
    if (!set) {
      set = new Set<string>();
      byCommodity.set(commodity, set);
    }
    set.add(sectorType);
  };

  for (const [sectorType, flows] of Object.entries(SECTOR_SUPPLY)) {
    for (const flow of flows ?? []) {
      if (flow.rate > 0) add(flow.commodity, sectorType);
    }
  }
  for (const [sectorType, strategies] of Object.entries(SECTOR_STRATEGIES)) {
    for (const strategy of strategies ?? []) {
      for (const [commodity, rate] of Object.entries(strategy.supply ?? {})) {
        if (typeof rate === "number" && rate > 0) add(commodity, sectorType);
      }
    }
  }
  return byCommodity;
}

/**
 * Distinct countries where this corporation operates or recorded output, with
 * the home country first and remaining countries sorted by code.
 */
export function resolveAvailableCountryScopes(input: {
  homeCountryId: CountryId;
  sectorCountryIds: Iterable<string | undefined>;
  historyRows: ReadonlyArray<{
    commodityOutputByCountry?: Record<string, Record<string, number>>;
    sectorRevenueByTypeState?: ReadonlyArray<SectorRevenueEntry>;
  }>;
  companyBookCountries: Iterable<string>;
  stateCountryMap: ReadonlyMap<string, string>;
  knownCountryIds: ReadonlySet<string>;
}): CommodityHistoryCountryScope[] {
  const found = new Set<CountryId>();
  const addIfKnown = (raw: string | undefined) => {
    if (raw && input.knownCountryIds.has(raw)) {
      found.add(raw as CountryId);
    }
  };

  addIfKnown(input.homeCountryId);
  for (const c of input.sectorCountryIds) addIfKnown(c);
  for (const c of input.companyBookCountries) addIfKnown(c);
  for (const row of input.historyRows) {
    if (row.commodityOutputByCountry) {
      for (const countryId of Object.keys(row.commodityOutputByCountry)) {
        addIfKnown(countryId);
      }
    }
    for (const entry of row.sectorRevenueByTypeState ?? []) {
      addIfKnown(input.stateCountryMap.get(entry.stateId));
    }
  }

  const others = [...found]
    .filter((countryId) => countryId !== input.homeCountryId)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return [
    { countryId: input.homeCountryId, isHome: true },
    ...others.map((countryId) => ({ countryId, isHome: false })),
  ];
}

function allocateByCountryWeights(
  totalOutput: number,
  weightsByCountry: ReadonlyMap<string, number>,
  scope: string
): ScopedOutputResult {
  if (weightsByCountry.size === 0) return { outputUnits: 0, estimated: false };
  if (weightsByCountry.size === 1) {
    return {
      outputUnits: weightsByCountry.has(scope) ? totalOutput : 0,
      estimated: false,
    };
  }
  const scopeWeight = weightsByCountry.get(scope) ?? 0;
  if (!(scopeWeight > 0)) return { outputUnits: 0, estimated: false };
  let totalWeight = 0;
  for (const w of weightsByCountry.values()) totalWeight += w;
  if (!(totalWeight > 0)) return { outputUnits: 0, estimated: false };
  return {
    outputUnits: Math.round(totalOutput * (scopeWeight / totalWeight) * 100) / 100,
    estimated: true,
  };
}

/**
 * Resolve one turn's corporation output for a commodity within `scope`.
 * Uses settled per-country company books or stored country splits when present;
 * otherwise checks that turn's sector revenue by state so single-country turns
 * stay exact and multi-country legacy turns split proportionally.
 */
export function resolveScopedCommodityOutput(input: {
  commodity: string;
  totalOutput: number;
  scope: "global" | string;
  companyBookByCountry?: ReadonlyMap<string, number>;
  explicitByCountry?: Record<string, Record<string, number>>;
  sectorRevenueByTypeState?: ReadonlyArray<SectorRevenueEntry>;
  stateCountryMap: ReadonlyMap<string, string>;
  supplyingSectorTypes: ReadonlySet<string>;
  singleActiveCountry?: string | null;
  fallbackSectors?: ReadonlyArray<{ sectorType: string; stateId: string; revenue: number }>;
}): ScopedOutputResult {
  const { scope, totalOutput } = input;
  if (scope === "global") {
    return { outputUnits: totalOutput, estimated: false };
  }
  if (input.companyBookByCountry) {
    return {
      outputUnits: input.companyBookByCountry.get(scope) ?? 0,
      estimated: false,
    };
  }
  if (input.explicitByCountry) {
    return {
      outputUnits: input.explicitByCountry[scope]?.[input.commodity] ?? 0,
      estimated: false,
    };
  }
  if (!(totalOutput > 0)) {
    return { outputUnits: 0, estimated: false };
  }

  const revEntries = input.sectorRevenueByTypeState;
  if (revEntries && revEntries.length > 0) {
    const producingRev = new Map<string, number>();
    const allRev = new Map<string, number>();
    for (const entry of revEntries) {
      const countryId = input.stateCountryMap.get(entry.stateId);
      if (!countryId) continue;
      const weight = Math.max(0, entry.revenueAnchor);
      allRev.set(countryId, (allRev.get(countryId) ?? 0) + weight);
      if (input.supplyingSectorTypes.has(entry.sectorType) && weight > 0) {
        producingRev.set(countryId, (producingRev.get(countryId) ?? 0) + weight);
      }
    }
    if (producingRev.size > 0) {
      return allocateByCountryWeights(totalOutput, producingRev, scope);
    }
    return allocateByCountryWeights(totalOutput, allRev, scope);
  }

  if (input.singleActiveCountry) {
    return {
      outputUnits: input.singleActiveCountry === scope ? totalOutput : 0,
      estimated: false,
    };
  }

  if (input.fallbackSectors && input.fallbackSectors.length > 0) {
    const producingRev = new Map<string, number>();
    const allRev = new Map<string, number>();
    for (const sec of input.fallbackSectors) {
      const countryId = input.stateCountryMap.get(sec.stateId);
      if (!countryId) continue;
      const weight = Math.max(0, sec.revenue);
      allRev.set(countryId, (allRev.get(countryId) ?? 0) + weight);
      if (input.supplyingSectorTypes.has(sec.sectorType) && weight > 0) {
        producingRev.set(countryId, (producingRev.get(countryId) ?? 0) + weight);
      }
    }
    if (producingRev.size > 0) {
      return allocateByCountryWeights(totalOutput, producingRev, scope);
    }
    return allocateByCountryWeights(totalOutput, allRev, scope);
  }

  return { outputUnits: 0, estimated: false };
}
