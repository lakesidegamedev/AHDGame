/**
 * Pure rollup engine that collapses full-resolution country regions into RP
 * macro-regions while conserving population, GDP, seats, and resource deposits.
 */
import { statePartyOrgIdFor } from "@/lib/db/partyLookup";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CategoryWeights, StateDemographics } from "@/lib/db/types/demographics";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateMetricBaseline } from "@/lib/db/types/statePolicy";
import type { StateRegistrationPool } from "@/lib/db/types/stateRegistrationPool";
import type { StateResourceCapacityEntry } from "@/lib/seeds/reference/stateResourceCapacity";
import { rpRegionIdForSource, rpRegionsForCountry, type RpMacroRegionDef } from "./rpModeManifest";

type RegionBucket<T> = {
  def: RpMacroRegionDef;
  items: T[];
};

function groupByMacroRegion<T>(
  countryId: string,
  rows: readonly T[],
  getId: (row: T) => string,
  getCountryId?: (row: T) => string | undefined
): RegionBucket<T>[] {
  const defs = rpRegionsForCountry(countryId);
  if (defs.length === 0) {
    throw new Error(`No RP macro-region definitions for country: ${countryId}`);
  }
  const seen = new Set<string>();
  const buckets = new Map<string, RegionBucket<T>>(defs.map((def) => [def.id, { def, items: [] }]));
  for (const row of rows) {
    const id = getId(row);
    if (seen.has(id)) throw new Error(`Duplicate source region in ${countryId}: ${id}`);
    seen.add(id);
    const owner = getCountryId?.(row);
    if (owner !== undefined && owner !== countryId) {
      throw new Error(`Wrongly owned source region for ${countryId}: ${id} (owned by ${owner})`);
    }
    const targetId = rpRegionIdForSource(countryId, id);
    if (!targetId) {
      throw new Error(`Unmapped source region for ${countryId}: ${id}`);
    }
    const bucket = buckets.get(targetId);
    if (!bucket) {
      throw new Error(`Unknown RP target region ${targetId} for ${countryId}: ${id}`);
    }
    bucket.items.push(row);
  }
  return defs.map((def) => buckets.get(def.id)!).filter((bucket) => bucket.items.length > 0);
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toValidDate(value: unknown): Date | undefined {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  return undefined;
}

function minValidDate(values: readonly unknown[], fallback: Date): Date {
  let min: Date | undefined;
  for (const value of values) {
    const candidate = toValidDate(value);
    if (!candidate) continue;
    if (!min || candidate.getTime() < min.getTime()) min = candidate;
  }
  return min ?? fallback;
}

function maxValidDate(values: readonly unknown[], fallback: Date): Date {
  let max: Date | undefined;
  for (const value of values) {
    const candidate = toValidDate(value);
    if (!candidate) continue;
    if (!max || candidate.getTime() > max.getTime()) max = candidate;
  }
  return max ?? fallback;
}

function weightedAverage(entries: readonly { value: number; weight: number }[]): number {
  let totalWeight = 0;
  let weightedSum = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.value) || !Number.isFinite(entry.weight) || entry.weight <= 0) {
      continue;
    }
    totalWeight += entry.weight;
    weightedSum += entry.value * entry.weight;
  }
  if (totalWeight > 0) return weightedSum / totalWeight;
  let count = 0;
  let sum = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.value)) continue;
    sum += entry.value;
    count++;
  }
  return count > 0 ? sum / count : 0;
}

function pickWeightedSectorSpecializations(
  states: readonly State[]
): State["sectorSpecializations"] | undefined {
  const primaryWeights = new Map<OperatingSectorType, number>();
  const secondaryWeights = new Map<OperatingSectorType, number>();
  for (const state of states) {
    const specs = state.sectorSpecializations;
    if (!specs) continue;
    const weight = Number.isFinite(state.gdp) && state.gdp > 0 ? state.gdp : 1;
    if (specs.primary) {
      primaryWeights.set(specs.primary, (primaryWeights.get(specs.primary) ?? 0) + weight);
    }
    if (specs.secondary) {
      secondaryWeights.set(specs.secondary, (secondaryWeights.get(specs.secondary) ?? 0) + weight);
    }
  }
  if (primaryWeights.size === 0 && secondaryWeights.size === 0) return undefined;
  const sortEntries = (map: Map<OperatingSectorType, number>) =>
    [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const combined = new Map<OperatingSectorType, number>(primaryWeights);
  for (const [sector, weight] of secondaryWeights) {
    combined.set(sector, (combined.get(sector) ?? 0) + weight);
  }
  const rankedPrimary = sortEntries(primaryWeights);
  const rankedSecondary = sortEntries(secondaryWeights);
  const rankedCombined = sortEntries(combined);
  const primary = rankedPrimary[0]?.[0] ?? rankedCombined[0]?.[0];
  const secondary =
    rankedSecondary.find(([sector]) => sector !== primary)?.[0] ??
    rankedCombined.find(([sector]) => sector !== primary)?.[0] ??
    primary;
  if (!primary || !secondary) return undefined;
  return { primary, secondary };
}

/**
 * Collapse a country's source state documents into RP macro-region documents.
 * Validates partition ownership and sums population, GDP, seats, and optional
 * cohort/capital stock totals exactly.
 */
export function rollupStatesForRp(countryId: string, sourceStates: readonly State[]): State[] {
  const buckets = groupByMacroRegion(
    countryId,
    sourceStates,
    (state) => state._id,
    (state) => state.countryId
  );
  return buckets.map(({ def, items }) => {
    let population = 0;
    let gdp = 0;
    let houseDistricts = 0;
    let stateSenateSeats = 0;
    let votingEligiblePopulation = 0;
    let hasVotingEligible = false;
    let workingAgePopulation = 0;
    let hasWorkingAge = false;
    let militaryServicePopulation = 0;
    let hasMilitaryService = false;
    let capitalStock = 0;
    let hasCapitalStock = false;
    let fptpPop = 0;
    let rcvPop = 0;

    for (const state of items) {
      population += state.population;
      gdp += state.gdp;
      houseDistricts += state.houseDistricts;
      stateSenateSeats += state.stateSenateSeats;
      if (typeof state.votingEligiblePopulation === "number") {
        votingEligiblePopulation += state.votingEligiblePopulation;
        hasVotingEligible = true;
      }
      if (typeof state.workingAgePopulation === "number") {
        workingAgePopulation += state.workingAgePopulation;
        hasWorkingAge = true;
      }
      if (typeof state.militaryServicePopulation === "number") {
        militaryServicePopulation += state.militaryServicePopulation;
        hasMilitaryService = true;
      }
      if (typeof state.capitalStock === "number") {
        capitalStock += state.capitalStock;
        hasCapitalStock = true;
      }
      const voteWeight = state.population > 0 ? state.population : 1;
      if (state.votingSystem === "rcv") rcvPop += voteWeight;
      else fptpPop += voteWeight;
    }

    const sectorSpecializations = pickWeightedSectorSpecializations(items);
    const out: State = {
      _id: def.id,
      countryId: countryId as CountryId,
      regionType: "region",
      name: def.name,
      population,
      gdp,
      houseDistricts,
      stateSenateSeats,
      region: def.name,
      votingSystem: rcvPop > fptpPop ? "rcv" : "fptp",
      ...(hasVotingEligible ? { votingEligiblePopulation } : {}),
      ...(hasWorkingAge ? { workingAgePopulation } : {}),
      ...(hasMilitaryService ? { militaryServicePopulation } : {}),
      ...(hasCapitalStock ? { capitalStock } : {}),
      ...(sectorSpecializations ? { sectorSpecializations } : {}),
    };
    return out;
  });
}

function isMetricValue(value: unknown): value is StateMetricValue {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    typeof (value as StateMetricValue).value === "number"
  );
}

function mergeMetricCategory(
  items: readonly Record<string, unknown>[],
  weights: readonly number[]
): Record<string, StateMetricValue> {
  const keys = new Set<string>();
  for (const item of items) {
    for (const [key, val] of Object.entries(item)) {
      if (isMetricValue(val)) keys.add(key);
    }
  }
  const merged: Record<string, StateMetricValue> = {};
  for (const key of keys) {
    const values: { value: number; weight: number }[] = [];
    const trends: { value: number; weight: number }[] = [];
    const baselines: { value: number; weight: number }[] = [];
    for (let i = 0; i < items.length; i++) {
      const candidate = items[i][key];
      if (!isMetricValue(candidate)) continue;
      const weight = weights[i];
      values.push({ value: candidate.value, weight });
      if (typeof candidate.trend === "number") {
        trends.push({ value: candidate.trend, weight });
      }
      if (typeof candidate.sectorBaseline === "number") {
        baselines.push({ value: candidate.sectorBaseline, weight });
      }
    }
    if (values.length === 0) continue;
    merged[key] = {
      value: roundTo(weightedAverage(values), 3),
      ...(trends.length > 0 ? { trend: roundTo(weightedAverage(trends), 3) } : {}),
      ...(baselines.length > 0 ? { sectorBaseline: roundTo(weightedAverage(baselines), 3) } : {}),
    };
  }
  return merged;
}

export type AnyStateMetricDoc = Pick<
  StateMetrics,
  "_id" | "countryId" | "economic" | "population"
> &
  Partial<Omit<StateMetrics, "_id" | "countryId" | "economic" | "population">> &
  Partial<Pick<MacroMetricsDoc, "lastUpdated" | "independenceDesire" | "governance">>;

/**
 * Roll up `macroMetrics` or `stateMetrics` documents by population weight.
 * Accepts both full `StateMetrics` and split `MacroMetricsDoc` shapes.
 */
export function rollupMetricsForRp<T extends AnyStateMetricDoc>(
  countryId: string,
  sourceMetrics: readonly T[],
  popByState: Readonly<Record<string, number>>
): T[] {
  const buckets = groupByMacroRegion(
    countryId,
    sourceMetrics,
    (metric) => metric._id,
    (metric) => metric.countryId
  );
  const categoryKeys = [
    "economic",
    "education",
    "healthcare",
    "infrastructure",
    "publicSafety",
    "environment",
    "social",
    "governance",
    "population",
    "mediaInformation",
  ] as const;

  return buckets.map(({ def, items }) => {
    const weights = items.map((item) => {
      const pop = popByState[item._id];
      return Number.isFinite(pop) && pop > 0 ? pop : 1;
    });
    const out: Record<string, unknown> = {
      _id: def.id,
      countryId,
    };
    for (const category of categoryKeys) {
      const present = items
        .map((item, idx) => ({
          data: (item as Record<string, unknown>)[category],
          weight: weights[idx],
        }))
        .filter(
          (entry): entry is { data: Record<string, unknown>; weight: number } =>
            typeof entry.data === "object" && entry.data !== null
        );
      if (present.length > 0) {
        out[category] = mergeMetricCategory(
          present.map((entry) => entry.data),
          present.map((entry) => entry.weight)
        );
      }
    }
    const independenceValues = items
      .map((item, idx) => ({ metric: item.independenceDesire, weight: weights[idx] }))
      .filter((entry): entry is { metric: StateMetricValue; weight: number } =>
        isMetricValue(entry.metric)
      );
    if (independenceValues.length > 0) {
      out.independenceDesire = {
        value: roundTo(
          weightedAverage(
            independenceValues.map((entry) => ({ value: entry.metric.value, weight: entry.weight }))
          ),
          3
        ),
      };
    }
    const latest = items.reduce<Date | undefined>((acc, item) => {
      const candidate = item.lastUpdated;
      if (!(candidate instanceof Date)) return acc;
      if (!acc || candidate.getTime() > acc.getTime()) return candidate;
      return acc;
    }, undefined);
    if (latest) out.lastUpdated = latest;
    return out as T;
  });
}

/** Roll up `stateBaselines` documents by population weight. */
export function rollupBaselinesForRp(
  countryId: string,
  sourceBaselines: readonly StateMetricBaseline[],
  popByState: Readonly<Record<string, number>>
): StateMetricBaseline[] {
  const buckets = groupByMacroRegion(countryId, sourceBaselines, (row) => row._id);
  return buckets.map(({ def, items }) => {
    const weights = items.map((item) => {
      const pop = popByState[item._id];
      return Number.isFinite(pop) && pop > 0 ? pop : 1;
    });
    const categories = new Set<string>();
    for (const item of items) {
      for (const category of Object.keys(item.baselines ?? {})) {
        categories.add(category);
      }
    }
    const baselines: Record<string, Record<string, number>> = {};
    for (const category of categories) {
      const metrics = new Set<string>();
      for (const item of items) {
        for (const metric of Object.keys(item.baselines?.[category] ?? {})) {
          metrics.add(metric);
        }
      }
      const catOut: Record<string, number> = {};
      for (const metric of metrics) {
        const entries: { value: number; weight: number }[] = [];
        for (let i = 0; i < items.length; i++) {
          const val = items[i].baselines?.[category]?.[metric];
          if (typeof val === "number" && Number.isFinite(val)) {
            entries.push({ value: val, weight: weights[i] });
          }
        }
        if (entries.length > 0) {
          catOut[metric] = roundTo(weightedAverage(entries), 3);
        }
      }
      if (Object.keys(catOut).length > 0) baselines[category] = catOut;
    }
    return { _id: def.id, baselines };
  });
}

export interface RpDemographicsTurnoutRow {
  _id: string;
  turnout?: number;
  countryId?: string;
}

/** Roll up `stateDemographics` documents by population weight, normalizing category weights to 100. */
export function rollupDemographicsForRp(
  countryId: string,
  sourceDemographics: readonly StateDemographics[],
  popByState: Readonly<Record<string, number>>
): StateDemographics[] {
  const buckets = groupByMacroRegion(
    countryId,
    sourceDemographics,
    (row) => row._id,
    (row) => row.countryId
  );
  return buckets.map(({ def, items }) => {
    const weights = items.map((item) => {
      const pop = popByState[item._id];
      return Number.isFinite(pop) && pop > 0 ? pop : 1;
    });
    const keys = new Set<string>();
    for (const item of items) {
      for (const key of Object.keys(item.categoryWeights ?? {})) keys.add(key);
    }
    const rawWeights: Record<string, number> = {};
    let weightSum = 0;
    for (const key of keys) {
      const entries: { value: number; weight: number }[] = [];
      for (let i = 0; i < items.length; i++) {
        const val = items[i].categoryWeights?.[key];
        if (typeof val === "number" && Number.isFinite(val)) {
          entries.push({ value: val, weight: weights[i] });
        }
      }
      if (entries.length === 0) continue;
      const avg = weightedAverage(entries);
      rawWeights[key] = avg;
      weightSum += avg;
    }
    const categoryWeights: CategoryWeights = {};
    if (weightSum > 0) {
      const scale = 100 / weightSum;
      for (const [key, value] of Object.entries(rawWeights)) {
        categoryWeights[key] = roundTo(value * scale, 4);
      }
    }
    const econEntries = items
      .map((item, i) => ({ value: item.cachedEconomicLean, weight: weights[i] }))
      .filter(
        (entry): entry is { value: number; weight: number } => typeof entry.value === "number"
      );
    const socialEntries = items
      .map((item, i) => ({ value: item.cachedSocialLean, weight: weights[i] }))
      .filter(
        (entry): entry is { value: number; weight: number } => typeof entry.value === "number"
      );
    const lastUpdated = maxValidDate(
      items.map((item) => item.lastUpdated),
      new Date()
    );
    return {
      _id: def.id,
      countryId: countryId as CountryId,
      categoryWeights,
      ...(econEntries.length > 0
        ? { cachedEconomicLean: roundTo(weightedAverage(econEntries), 3) }
        : {}),
      ...(socialEntries.length > 0
        ? { cachedSocialLean: roundTo(weightedAverage(socialEntries), 3) }
        : {}),
      lastUpdated,
    };
  });
}

/** Roll up optional per-state turnout rows by population weight. */
export function rollupTurnoutForRp(
  countryId: string,
  sourceRows: readonly RpDemographicsTurnoutRow[],
  popByState: Readonly<Record<string, number>>
): RpDemographicsTurnoutRow[] {
  const buckets = groupByMacroRegion(
    countryId,
    sourceRows,
    (row) => row._id,
    (row) => row.countryId
  );
  return buckets.map(({ def, items }) => {
    const entries = items
      .map((item) => ({
        value: item.turnout,
        weight:
          Number.isFinite(popByState[item._id]) && popByState[item._id] > 0
            ? popByState[item._id]
            : 1,
      }))
      .filter(
        (entry): entry is { value: number; weight: number } => typeof entry.value === "number"
      );
    return {
      _id: def.id,
      countryId,
      ...(entries.length > 0 ? { turnout: roundTo(weightedAverage(entries), 3) } : {}),
    };
  });
}

/** Roll up `statePartyOrg` rows per `(macroRegionId, partyId)`. */
export function rollupPartyOrgForRp(
  countryId: string,
  sourceOrgs: readonly StatePartyOrg[],
  popByState: Readonly<Record<string, number>>
): StatePartyOrg[] {
  const defs = rpRegionsForCountry(countryId);
  if (defs.length === 0) {
    throw new Error(`No RP macro-region definitions for country: ${countryId}`);
  }
  const grouped = new Map<string, StatePartyOrg[]>();
  for (const org of sourceOrgs) {
    if (org.countryId !== countryId) {
      throw new Error(`Wrongly owned party org for ${countryId}: ${org._id} (${org.countryId})`);
    }
    const targetStateId = rpRegionIdForSource(countryId, org.stateId);
    if (!targetStateId) {
      throw new Error(`Unmapped party org state for ${countryId}: ${org.stateId}`);
    }
    const key = `${targetStateId}::${org.partyId}`;
    const list = grouped.get(key) ?? [];
    list.push(org);
    grouped.set(key, list);
  }

  // Total population of each macro-region across ALL authored member states
  // so regional/minor parties absent from a state count as 0 instead of
  // inflating their share across the entire macro-region.
  const regionTotalPop = new Map<string, number>();
  for (const def of defs) {
    const memberPops =
      def.members === "*"
        ? Object.values(popByState)
        : def.members.map((memberId) => popByState[memberId]);
    const total = memberPops.reduce<number>(
      (sum, pop) => sum + (typeof pop === "number" && Number.isFinite(pop) && pop > 0 ? pop : 0),
      0
    );
    if (total > 0) regionTotalPop.set(def.id, total);
  }

  const out: StatePartyOrg[] = [];
  for (const [key, items] of grouped) {
    const [stateId, partyId] = key.split("::");
    const weights = items.map((item) => {
      const pop = popByState[item.stateId];
      return Number.isFinite(pop) && pop > 0 ? pop : 1;
    });
    const presentWeightSum = weights.reduce((sum, w) => sum + w, 0);
    const fullRegionDenominator = Math.max(regionTotalPop.get(stateId) ?? 0, presentWeightSum);
    const weightedOverFullRegion = (
      getter: (item: StatePartyOrg) => number | undefined
    ): number => {
      if (fullRegionDenominator <= 0) return 0;
      let weightedSum = 0;
      for (let i = 0; i < items.length; i++) {
        const value = getter(items[i]!);
        if (typeof value === "number" && Number.isFinite(value)) {
          weightedSum += value * weights[i]!;
        }
      }
      return weightedSum / fullRegionDenominator;
    };
    const hasRegistration = items.some((item) => typeof item.registration === "number");
    const hasRegShare = items.some((item) => typeof item.registrationShare === "number");
    const hasOrgUnits = items.some((item) => typeof item.organizationUnits === "number");
    const hasNppAp = items.some((item) => typeof item.nppActionPoints === "number");
    const fallbackDate = new Date();
    const updatedAt = maxValidDate(
      items.map((item) => item.updatedAt),
      fallbackDate
    );
    const createdAt = minValidDate(
      items.map((item) => item.createdAt),
      updatedAt
    );
    out.push({
      _id: statePartyOrgIdFor(stateId, partyId),
      countryId: countryId as CountryId,
      stateId,
      partyId,
      organization: roundTo(
        weightedAverage(items.map((item, i) => ({ value: item.organization, weight: weights[i] }))),
        3
      ),
      ...(hasOrgUnits
        ? {
            organizationUnits: roundTo(
              items.reduce((sum, item) => sum + (item.organizationUnits ?? 0), 0),
              3
            ),
          }
        : {}),
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      campaignerId: null,
      treasury: roundTo(
        items.reduce((sum, item) => sum + item.treasury, 0),
        2
      ),
      stateTaxRate: roundTo(
        weightedAverage(items.map((item, i) => ({ value: item.stateTaxRate, weight: weights[i] }))),
        3
      ),
      politicalStrength: roundTo(
        items.reduce((sum, item) => sum + item.politicalStrength, 0),
        2
      ),
      ...(hasNppAp
        ? {
            nppActionPoints: roundTo(
              items.reduce((sum, item) => sum + (item.nppActionPoints ?? 0), 0),
              2
            ),
          }
        : {}),
      hasPresence: items.some((item) => item.hasPresence),
      ...(hasRegistration
        ? {
            registration: roundTo(
              weightedOverFullRegion((item) => item.registration),
              3
            ),
          }
        : {}),
      ...(hasRegShare
        ? {
            registrationShare: roundTo(
              weightedOverFullRegion((item) => item.registrationShare),
              3
            ),
          }
        : {}),
      createdAt,
      updatedAt,
    });
  }
  return out;
}

/** Roll up `stateRegistrationPool` documents by population weight. */
export function rollupRegistrationPoolsForRp(
  countryId: string,
  sourcePools: readonly StateRegistrationPool[],
  popByState: Readonly<Record<string, number>>
): StateRegistrationPool[] {
  const buckets = groupByMacroRegion(
    countryId,
    sourcePools,
    (pool) => pool.stateId,
    (pool) => pool.countryId
  );
  return buckets.map(({ def, items }) => {
    const weights = items.map((item) => {
      const pop = popByState[item.stateId];
      return Number.isFinite(pop) && pop > 0 ? pop : 1;
    });
    const fallbackDate = new Date();
    const updatedAt = maxValidDate(
      items.map((item) => item.updatedAt),
      fallbackDate
    );
    const createdAt = minValidDate(
      items.map((item) => item.createdAt),
      updatedAt
    );
    return {
      _id: `${countryId}_${def.id}`,
      countryId: countryId as CountryId,
      stateId: def.id,
      independent: roundTo(
        weightedAverage(items.map((item, i) => ({ value: item.independent, weight: weights[i] }))),
        3
      ),
      unregistered: roundTo(
        weightedAverage(items.map((item, i) => ({ value: item.unregistered, weight: weights[i] }))),
        3
      ),
      lastUpdatedTurn: Math.max(
        0,
        ...items.map((item) =>
          typeof item.lastUpdatedTurn === "number" ? item.lastUpdatedTurn : 0
        )
      ),
      createdAt,
      updatedAt,
    };
  });
}

/**
 * Sum every extractable resource across member states so 100% of national
 * extraction capacity is conserved in the RP macro-regions.
 */
export function rollupResourceCapacityForRp(
  countryId: string,
  capacityMap: Readonly<Record<string, StateResourceCapacityEntry>>
): Record<string, StateResourceCapacityEntry> {
  const defs = rpRegionsForCountry(countryId);
  if (defs.length === 0) {
    throw new Error(`No RP macro-region definitions for country: ${countryId}`);
  }
  const totals = new Map<string, Partial<Record<ExtractableResource, number>>>(
    defs.map((def) => [def.id, {}])
  );
  for (const [key, entry] of Object.entries(capacityMap)) {
    if (entry.countryId !== countryId) continue;
    const colonIdx = key.indexOf(":");
    const stateId = colonIdx >= 0 ? key.slice(colonIdx + 1) : key;
    const targetId = rpRegionIdForSource(countryId, stateId);
    if (!targetId) {
      throw new Error(`Unmapped resource state for ${countryId}: ${stateId}`);
    }
    const bucket = totals.get(targetId);
    if (!bucket) continue;
    for (const [resource, units] of Object.entries(entry.resources) as [
      ExtractableResource,
      number,
    ][]) {
      if (!Number.isFinite(units) || units <= 0) continue;
      bucket[resource] = (bucket[resource] ?? 0) + units;
    }
  }
  const out: Record<string, StateResourceCapacityEntry> = {};
  for (const def of defs) {
    out[`${countryId}:${def.id}`] = {
      countryId: countryId as CountryId,
      resources: totals.get(def.id) ?? {},
    };
  }
  return out;
}

export interface RpScalableOpeningProfile {
  sectorCount: number;
  plantsPerSector: number;
  startingCapitalAnchor?: number;
}

/** Maximum plants per sector when folding multi-region profiles onto a single region. */
const RP_MAX_PLANTS_PER_SECTOR = 24;

/**
 * Conserve total opening plant count when a country has fewer regions in RP mode.
 */
export function scaleRpOpeningProfile<T extends RpScalableOpeningProfile>(
  profile: T,
  availableRegionCount: number
): T {
  const safeRegions = Math.max(1, Math.floor(availableRegionCount));
  const safeSectors = Math.max(1, Math.floor(profile.sectorCount));
  const safePlants = Math.max(1, Math.floor(profile.plantsPerSector));
  const totalPlants = safeSectors * safePlants;
  const sectorCount = Math.max(1, Math.min(safeSectors, safeRegions));
  const plantsPerSector = Math.max(
    1,
    Math.min(RP_MAX_PLANTS_PER_SECTOR, Math.round(totalPlants / sectorCount))
  );
  return {
    ...profile,
    sectorCount,
    plantsPerSector,
  };
}

/**
 * Return distinct extractable resources ordered descending by unit capacity so
 * seeded extraction corporations on a 1-region nation diversify across deposits.
 */
export function rankDistinctResourcesInState(
  resources: Partial<Record<ExtractableResource, number>> | null | undefined
): ExtractableResource[] {
  if (!resources) return [];
  return (Object.entries(resources) as [ExtractableResource, number][])
    .filter(([, units]) => Number.isFinite(units) && units > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([resource]) => resource);
}
