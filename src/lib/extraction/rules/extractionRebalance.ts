/**
 * Opt-in 24-turn extraction rebalance, deposit headroom uplift, and
 * geology-scaled prospecting rules.
 *
 * Pure: plain data in, plain data out. No DB, clock, env, or randomness.
 */
import {
  EXTRACTABLE_RESOURCES,
  type CommodityType,
  type ExtractableResource,
} from "@/lib/constants/commoditiesCore";
import { EXTRACTION_OUTPUT_SCALE } from "@/lib/constants/commoditiesTables";
import {
  PROSPECT_MAX_GAIN_FRACTION,
  PROSPECT_YIELD_MAX,
  PROSPECT_YIELD_MIN,
} from "@/lib/constants/prospecting";
import type { GovernmentDemandRow } from "@/lib/market/governmentCommodityDemand";

type CommodityWeights = Readonly<Partial<Record<CommodityType, number>>>;

/** Turns over which the extraction intensity and capacity rebalance phases in (24 hours). */
export const EXTRACTION_REBALANCE_RAMP_TURNS = 24;

const EXTRACTABLE_SET: ReadonlySet<string> = new Set(EXTRACTABLE_RESOURCES);

function isExtractable(commodity: string): commodity is ExtractableResource {
  return EXTRACTABLE_SET.has(commodity);
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

/** True when the opt-in extraction rebalance stage is enabled (`>= 1`). */
export function extractionRebalanceActive(stage: number | null | undefined): boolean {
  return typeof stage === "number" && Number.isFinite(stage) && stage >= 1;
}

/**
 * Ramp share in `[0, 1]` for the 24-turn extraction rebalance.
 * Returns 0 while disabled, 1 when enabled without a start turn, and ramps
 * linearly from `1 / rampTurns` on `startTurn` to `1` on `startTurn + rampTurns - 1`.
 */
export function extractionRebalanceShare(
  stage: number | null | undefined,
  startTurn: number | null | undefined,
  turn: number,
  rampTurns: number = EXTRACTION_REBALANCE_RAMP_TURNS
): number {
  if (!extractionRebalanceActive(stage)) return 0;
  if (typeof startTurn !== "number" || !Number.isFinite(startTurn)) return 1;
  if (!Number.isFinite(turn) || !(rampTurns > 0)) return 1;
  return clamp01((turn - startTurn + 1) / rampTurns);
}

/**
 * Live-turn share resolver: when enabled without an explicit start turn, anchors
 * the ramp at `turn` so live worlds never jump straight to full strength.
 */
export function resolveLiveExtractionRebalanceShare(
  config:
    | {
        producerExtractionRebalanceStage?: number | null;
        producerExtractionRebalanceStartTurn?: number | null;
      }
    | null
    | undefined,
  turn: number,
  rampTurns: number = EXTRACTION_REBALANCE_RAMP_TURNS
): number {
  if (!extractionRebalanceActive(config?.producerExtractionRebalanceStage)) return 0;
  const startTurn =
    typeof config?.producerExtractionRebalanceStartTurn === "number" &&
    Number.isFinite(config.producerExtractionRebalanceStartTurn)
      ? config.producerExtractionRebalanceStartTurn
      : turn;
  return extractionRebalanceShare(
    config?.producerExtractionRebalanceStage,
    startTurn,
    turn,
    rampTurns
  );
}

/** Target retained fraction of corporate recipe raw-extractable input rates at full ramp. */
export const EXTRACTION_DEMAND_INTENSITY_FACTOR: Readonly<Record<ExtractableResource, number>> = {
  oil: 0.55,
  natural_gas: 0.38,
  coal: 0.4,
  timber: 0.3,
  iron: 0.45,
  rare_earth: 0.26,
};

/** Target operating supply scale for extraction capacity at full ramp, matched to demand. */
export const EXTRACTION_SUPPLY_SCALE_TARGET: Readonly<Record<ExtractableResource, number>> = {
  oil: 0.55,
  natural_gas: 0.38,
  coal: 0.38,
  timber: 0.3,
  iron: 0.25,
  rare_earth: 0.25,
};

/**
 * Target minimum deposit floor multiplier at full ramp before econ-size scaling.
 * Keeps opening headroom above rebalanced demand while scaling toward real
 * geological potential as the modeled economy grows.
 */
export const EXTRACTION_REBALANCE_HEADROOM_MULTIPLIER: Readonly<
  Record<ExtractableResource, number>
> = {
  oil: 2.5,
  natural_gas: 2.5,
  coal: 1.75,
  timber: 1.5,
  iron: 1.25,
  rare_earth: 1.25,
};

/**
 * Multiplier on country `econScale` when mapping geological potential onto the
 * sliding deposit ceiling (`econScale = 0.625` reaches full real-world geology).
 */
export const DEPOSIT_ECON_HEADROOM_FACTOR = 1.6;

/** Maximum +/- market-heat adjustment on sliding deposits for hot/cold markets. */
export const DEPOSIT_HEAT_MAX_ADJUSTMENT = 0.18;

/** Extra elastic deposit uplift applied only during active shortages (`heat > 1`). */
const DEPOSIT_HOT_SHORTAGE_MAX_UPLIFT = 0.2;

/** Maximum prospecting discovery bonus during active shortages (`heat > 1`). */
const PROSPECT_HOT_MARKET_MAX_BONUS = 0.5;

/**
 * Multiples of each state's seeded proven deposit capacity that represent
 * real-world geological potential (half-year / 24-turn daily unit basis).
 */
export const GEOLOGICAL_POTENTIAL_MULTIPLIER: Readonly<Record<ExtractableResource, number>> = {
  oil: 750,
  natural_gas: 800,
  coal: 200,
  timber: 120,
  iron: 100,
  rare_earth: 25,
};

/**
 * Full-economy basin potential multiples for scaling prospecting discovery
 * yields. Kept above `GEOLOGICAL_POTENTIAL_MULTIPLIER` so mature basins stay
 * responsive to surveys as economy demand scales without dumping free capacity
 * into surplus markets.
 */
const PROSPECTING_GEOLOGICAL_POTENTIAL_MULTIPLIER: Readonly<Record<ExtractableResource, number>> = {
  oil: 1_500,
  natural_gas: 1_600,
  coal: 600,
  timber: 400,
  iron: 500,
  rare_earth: 100,
};

const DEFAULT_REALLOCATION_BY_RESOURCE: Readonly<
  Record<ExtractableResource, Readonly<Partial<Record<CommodityType, number>>>>
> = {
  iron: { steel: 0.7, building_materials: 0.2, freight: 0.1 },
  coal: { energy: 0.6, chemicals: 0.25, steel: 0.15 },
  oil: { chemicals: 0.45, energy: 0.35, freight: 0.2 },
  natural_gas: { energy: 0.65, chemicals: 0.35 },
  timber: { building_materials: 0.55, plastics: 0.25, freight: 0.2 },
  rare_earth: { electronics: 0.5, software: 0.25, consulting_services: 0.25 },
};

const SECTOR_REALLOCATION_OVERRIDES: Readonly<
  Record<string, Readonly<Partial<Record<ExtractableResource, CommodityWeights>>>>
> = {
  energy: {
    coal: { steel: 0.35, chemicals: 0.25, construction_services: 0.2, consulting_services: 0.2 },
    oil: { steel: 0.35, chemicals: 0.25, construction_services: 0.2, consulting_services: 0.2 },
    natural_gas: {
      steel: 0.35,
      chemicals: 0.25,
      construction_services: 0.2,
      consulting_services: 0.2,
    },
    iron: { steel: 0.7, construction_services: 0.3 },
    rare_earth: { electronics: 0.5, steel: 0.25, consulting_services: 0.25 },
  },
  chemical_industries: {
    oil: { energy: 0.45, freight: 0.25, steel: 0.15, consulting_services: 0.15 },
    natural_gas: { energy: 0.45, freight: 0.25, steel: 0.15, consulting_services: 0.15 },
    coal: { energy: 0.45, freight: 0.25, steel: 0.15, consulting_services: 0.15 },
  },
  technology: {
    rare_earth: { software: 0.35, consulting_services: 0.35, network_services: 0.3 },
  },
};

const SELF_LOOP_FALLBACK_TARGETS: CommodityWeights = {
  consulting_services: 0.5,
  freight: 0.5,
};

function filteredSubstitutionTargets(
  sectorType: string,
  resource: ExtractableResource,
  ownOutputs: ReadonlySet<CommodityType>
): Array<[CommodityType, number]> {
  const base =
    SECTOR_REALLOCATION_OVERRIDES[sectorType]?.[resource] ??
    DEFAULT_REALLOCATION_BY_RESOURCE[resource];
  const entries = (Object.entries(base) as Array<[CommodityType, number]>).filter(
    ([commodity, weight]) => weight > 0 && !ownOutputs.has(commodity)
  );
  const chosen =
    entries.length > 0
      ? entries
      : (Object.entries(SELF_LOOP_FALLBACK_TARGETS) as Array<[CommodityType, number]>).filter(
          ([commodity, weight]) => weight > 0 && !ownOutputs.has(commodity)
        );
  const finalEntries =
    chosen.length > 0
      ? chosen
      : (Object.entries(SELF_LOOP_FALLBACK_TARGETS) as Array<[CommodityType, number]>);
  const total = finalEntries.reduce((sum, [, w]) => sum + w, 0);
  return finalEntries.map(([commodity, w]) => [commodity, w / total]);
}

/**
 * Scales raw-extractable input rates down smoothly over the ramp while shifting
 * the freed input cost share into processed intermediates and services, keeping
 * total base-price input cost share and factory margins invariant.
 */
export function applyExtractionIntensityRebalance(
  sectorType: string,
  demand: CommodityWeights,
  share: number,
  supply?: CommodityWeights
): Partial<Record<CommodityType, number>> {
  const s = clamp01(share);
  const out: Partial<Record<CommodityType, number>> = {};
  for (const [key, value] of Object.entries(demand) as Array<[CommodityType, number]>) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      out[key] = value;
    }
  }
  if (!(s > 0) || sectorType === "extraction") return out;

  const ownOutputs = new Set<CommodityType>();
  if (supply) {
    for (const [key, value] of Object.entries(supply) as Array<[CommodityType, number]>) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        ownOutputs.add(key);
      }
    }
  }

  for (const resource of EXTRACTABLE_RESOURCES) {
    const current = out[resource];
    if (!(typeof current === "number" && current > 0)) continue;
    const factor = EXTRACTION_DEMAND_INTENSITY_FACTOR[resource];
    const next = current * (1 - s * (1 - factor));
    const freed = current - next;
    if (next > 0) {
      out[resource] = next;
    } else {
      delete out[resource];
    }
    if (freed > 0) {
      for (const [target, weight] of filteredSubstitutionTargets(
        sectorType,
        resource,
        ownOutputs
      )) {
        out[target] = (out[target] ?? 0) + freed * weight;
      }
    }
  }
  return out;
}

const CAPITAL_GOODS_EXTRACTABLE_FACTOR: Readonly<Record<ExtractableResource, number>> = {
  iron: 0,
  coal: 0,
  oil: 0.4,
  natural_gas: 0.4,
  rare_earth: 0.25,
  timber: 0.4,
};

const CAPITAL_GOODS_REALLOCATION: ReadonlyArray<readonly [CommodityType, number]> = [
  ["steel", 0.5],
  ["building_materials", 0.3],
  ["construction_services", 0.2],
];

/**
 * Removes raw iron double-counting and trims raw timber in construction capital
 * baskets, reallocating freed weight into steel, building materials, and
 * construction services while preserving the basket sum.
 */
export function rebalanceCapitalGoodsBasket(
  basket: CommodityWeights,
  share: number
): Partial<Record<CommodityType, number>> {
  const s = clamp01(share);
  const out: Partial<Record<CommodityType, number>> = {};
  for (const [key, value] of Object.entries(basket) as Array<[CommodityType, number]>) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      out[key] = value;
    }
  }
  if (!(s > 0)) return out;

  let freed = 0;
  for (const resource of EXTRACTABLE_RESOURCES) {
    const current = out[resource];
    if (!(typeof current === "number" && current > 0)) continue;
    const factor = CAPITAL_GOODS_EXTRACTABLE_FACTOR[resource];
    const next = current * (1 - s * (1 - factor));
    freed += current - next;
    if (next > 1e-12) {
      out[resource] = next;
    } else {
      delete out[resource];
    }
  }
  if (freed > 0) {
    for (const [target, weight] of CAPITAL_GOODS_REALLOCATION) {
      out[target] = (out[target] ?? 0) + freed * weight;
    }
  }
  return out;
}

const GOVERNMENT_EXTRACTABLE_FACTOR: Readonly<Record<ExtractableResource, number>> = {
  iron: 0,
  coal: 0,
  rare_earth: 0.2,
  timber: 0.3,
  natural_gas: 0.35,
  oil: 0.45,
};

const GOVERNMENT_CATEGORY_REALLOCATION: Readonly<
  Record<string, ReadonlyArray<readonly [CommodityType, number]>>
> = {
  defense: [
    ["steel", 0.35],
    ["vehicles", 0.35],
    ["ordnance", 0.3],
  ],
  infrastructure: [
    ["construction_services", 0.35],
    ["steel", 0.25],
    ["building_materials", 0.2],
    ["energy", 0.1],
    ["freight", 0.1],
  ],
  education: [
    ["building_materials", 0.5],
    ["construction_services", 0.5],
  ],
};

const GOVERNMENT_FALLBACK_REALLOCATION: ReadonlyArray<readonly [CommodityType, number]> = [
  ["construction_services", 0.5],
  ["energy", 0.5],
];

/**
 * Removes raw iron/coal procurement and trims direct raw-resource buying in
 * government budget lines, shifting freed spending into processed/service goods
 * within each budget category so total category outlays stay conserved.
 */
export function rebalanceGovernmentDemandRows(
  rows: readonly GovernmentDemandRow[],
  share: number
): GovernmentDemandRow[] {
  const s = clamp01(share);
  if (!(s > 0)) return [...rows];

  const freedByBucket = new Map<
    string,
    {
      category: string;
      aliases?: readonly string[];
      plannedOnly?: boolean;
      regional?: boolean;
      freed: number;
    }
  >();

  const adjusted: GovernmentDemandRow[] = [];
  for (const row of rows) {
    if (!isExtractable(row.commodity) || !(row.plantSliceFraction > 0)) {
      adjusted.push(row);
      continue;
    }
    const factor = GOVERNMENT_EXTRACTABLE_FACTOR[row.commodity];
    const next = row.plantSliceFraction * (1 - s * (1 - factor));
    const freed = row.plantSliceFraction - next;
    if (next > 1e-12) {
      adjusted.push({ ...row, plantSliceFraction: next });
    }
    if (freed > 0) {
      const bucketKey = `${row.category}|${row.plannedOnly === true ? 1 : 0}|${row.regional === true ? 1 : 0}`;
      const existing = freedByBucket.get(bucketKey);
      if (existing) {
        existing.freed += freed;
      } else {
        freedByBucket.set(bucketKey, {
          category: row.category,
          aliases: row.aliases,
          plannedOnly: row.plannedOnly,
          regional: row.regional,
          freed,
        });
      }
    }
  }

  for (const bucket of freedByBucket.values()) {
    const targets =
      GOVERNMENT_CATEGORY_REALLOCATION[bucket.category] ?? GOVERNMENT_FALLBACK_REALLOCATION;
    for (const [commodity, weight] of targets) {
      const amount = bucket.freed * weight;
      if (!(amount > 1e-12)) continue;
      const existingIndex = adjusted.findIndex(
        (r) =>
          r.category === bucket.category &&
          r.commodity === commodity &&
          (r.plannedOnly === true) === (bucket.plannedOnly === true) &&
          (r.regional === true) === (bucket.regional === true)
      );
      if (existingIndex >= 0) {
        const prior = adjusted[existingIndex]!;
        adjusted[existingIndex] = {
          ...prior,
          plantSliceFraction: prior.plantSliceFraction + amount,
        };
      } else {
        adjusted.push({
          category: bucket.category,
          ...(bucket.aliases ? { aliases: bucket.aliases } : {}),
          commodity,
          rate: 0,
          plantSliceFraction: amount,
          ...(bucket.plannedOnly ? { plannedOnly: true } : {}),
          ...(bucket.regional ? { regional: true } : {}),
        });
      }
    }
  }

  return adjusted;
}

const HOUSEHOLD_NATURAL_GAS_FACTOR = 0.4;

/**
 * Trims direct residential natural gas share in household baskets toward utility
 * power and housing services while conserving total basket weight.
 */
export function rebalanceHouseholdBasket(
  basket: CommodityWeights,
  share: number
): Partial<Record<CommodityType, number>> {
  const s = clamp01(share);
  const out: Partial<Record<CommodityType, number>> = {};
  for (const [key, value] of Object.entries(basket) as Array<[CommodityType, number]>) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      out[key] = value;
    }
  }
  if (!(s > 0)) return out;

  const gas = out.natural_gas;
  if (typeof gas === "number" && gas > 0) {
    const next = gas * (1 - s * (1 - HOUSEHOLD_NATURAL_GAS_FACTOR));
    const freed = gas - next;
    out.natural_gas = next;
    out.energy = (out.energy ?? 0) + freed * 0.65;
    out.real_estate_services = (out.real_estate_services ?? 0) + freed * 0.35;
  }
  return out;
}

/** Per-resource supply scale multiplier in `(0, 1]` at `share`. */
export function extractionResourceSupplyScale(
  resource: ExtractableResource,
  share: number
): number {
  const s = clamp01(share);
  if (!(s > 0)) return 1;
  return 1 - s * (1 - EXTRACTION_SUPPLY_SCALE_TARGET[resource]);
}

/**
 * Rate-weighted supply scale multiplier for an extraction sector's recipe.
 * Scales operating capacity, staffing, site upkeep, inputs, and output together
 * without altering owned capital stock or paid book basis.
 */
export function extractionSectorSupplyScale(
  supplyRates: Readonly<Partial<Record<string, number>>>,
  share: number
): number {
  const s = clamp01(share);
  if (!(s > 0)) return 1;
  let totalWeight = 0;
  let weightedScale = 0;
  for (const resource of EXTRACTABLE_RESOURCES) {
    const rate = supplyRates[resource] ?? 0;
    if (!(typeof rate === "number" && Number.isFinite(rate) && rate > 0)) continue;
    totalWeight += rate;
    weightedScale += rate * extractionResourceSupplyScale(resource, s);
  }
  return totalWeight > 0 ? weightedScale / totalWeight : 1;
}

/**
 * Effective extraction output scale multiplier: fades `EXTRACTION_OUTPUT_SCALE`
 * smoothly toward `1` as `rebalanceShare` advances from `0` to `1`.
 */
export function effectiveExtractionOutputScale(
  commodity: CommodityType,
  outputScaleEnabled: boolean,
  rebalanceShare: number = 0
): number {
  if (!outputScaleEnabled) return 1;
  const baseScale = EXTRACTION_OUTPUT_SCALE[commodity as ExtractableResource] ?? 1;
  const s = clamp01(rebalanceShare);
  if (!(s > 0) || baseScale === 1) return baseScale;
  return baseScale - s * (baseScale - 1);
}

/**
 * Smooth bounded market-heat multiplier in `(1 - maxAdj, 1 + maxAdj)` for
 * sliding deposits: hot extraction markets (`demand > supply`) expand marginal
 * capacity up to +18%, while cold gluts (`demand < supply`) trim up to -18%.
 */
export function depositMarketHeatMultiplier(
  demand: number | null | undefined,
  supply: number | null | undefined
): number {
  if (
    typeof demand !== "number" ||
    typeof supply !== "number" ||
    !Number.isFinite(demand) ||
    !Number.isFinite(supply) ||
    !(demand > 0) ||
    !(supply > 0)
  ) {
    return 1;
  }
  const logRatio = Math.log(demand / supply);
  return 1 + DEPOSIT_HEAT_MAX_ADJUSTMENT * Math.tanh(1.5 * logRatio);
}

/** Builds per-resource hot/cold deposit heat multipliers from lagged commodity balances. */
export function buildDepositMarketHeatByResource(
  balances:
    | { get(key: ExtractableResource): { supply?: number; demand?: number } | undefined }
    | Readonly<Partial<Record<string, { supply?: number; demand?: number }>>>
    | null
    | undefined
): Partial<Record<ExtractableResource, number>> {
  const out: Partial<Record<ExtractableResource, number>> = {};
  if (!balances) return out;
  const getter =
    typeof (balances as { get?: unknown }).get === "function"
      ? (balances as {
          get(key: ExtractableResource): { supply?: number; demand?: number } | undefined;
        })
      : null;
  const record = getter
    ? null
    : (balances as Readonly<Partial<Record<string, { supply?: number; demand?: number }>>>);
  for (const resource of EXTRACTABLE_RESOURCES) {
    const entry = getter ? getter.get(resource) : record?.[resource];
    out[resource] = depositMarketHeatMultiplier(entry?.demand, entry?.supply);
  }
  return out;
}

/** Effective deposit headroom multiplier for one resource at `rebalanceShare` (floor baseline). */
export function effectiveDepositHeadroomMultiplier(
  resource: ExtractableResource,
  rebalanceShare: number
): number {
  const s = clamp01(rebalanceShare);
  if (!(s > 0)) return 1;
  const target = EXTRACTION_REBALANCE_HEADROOM_MULTIPLIER[resource] ?? 1;
  return 1 + s * (target - 1);
}

export interface SlidingDepositContext {
  /** Seeded baseline capacities for this state (after RESOURCE_CAPACITY_HEADROOM). */
  seededResources?: Readonly<Partial<Record<ExtractableResource, number>>> | null;
  /** Country's modeled corporate share of macro GDP in `[0, 1]`. */
  econScale?: number | null;
  /** Lagged hot/cold market heat multiplier per resource (around 1.0). */
  marketHeatByResource?: Readonly<Partial<Record<ExtractableResource, number>>> | null;
}

/**
 * Sliding-scale deposit ceiling for one `(state, resource)`:
 * - Slides smoothly from the opening floor (`seeded * floorMult`) toward full
 *   real-world `geologicalPotential` as the country's `econScale` expands.
 * - Adjusts +/-18% based on whether that resource market is running hot or cold.
 * - Preserves all player/corp prospected capacity gains stacked cleanly on top.
 * - Blends linearly from `storedCapacity` across the 24-turn ramp.
 */
export function slidingDepositCapacity(input: {
  storedCapacity: number;
  seededCapacity?: number | null;
  resource: ExtractableResource;
  rebalanceShare: number;
  econScale?: number | null;
  marketHeatMultiplier?: number | null;
}): number {
  const stored =
    Number.isFinite(input.storedCapacity) && input.storedCapacity > 0 ? input.storedCapacity : 0;
  if (!(stored > 0)) return 0;
  const s = clamp01(input.rebalanceShare);
  if (!(s > 0)) return stored;

  const seeded =
    typeof input.seededCapacity === "number" &&
    Number.isFinite(input.seededCapacity) &&
    input.seededCapacity > 0
      ? input.seededCapacity
      : stored;
  const prospectedBonus = Math.max(0, stored - seeded);
  const floorMult = EXTRACTION_REBALANCE_HEADROOM_MULTIPLIER[input.resource] ?? 1;
  const floorCap = seeded * floorMult;
  const geoPotential = Math.max(
    floorCap,
    geologicalPotentialForStateResource(seeded, input.resource)
  );
  const econProgress = clamp01(
    (typeof input.econScale === "number" && Number.isFinite(input.econScale) && input.econScale > 0
      ? input.econScale
      : 0) * DEPOSIT_ECON_HEADROOM_FACTOR
  );
  const baseSliding = floorCap + (geoPotential - floorCap) * econProgress;
  const heat =
    typeof input.marketHeatMultiplier === "number" &&
    Number.isFinite(input.marketHeatMultiplier) &&
    input.marketHeatMultiplier > 0
      ? Math.max(
          1 - DEPOSIT_HEAT_MAX_ADJUSTMENT,
          Math.min(1 + DEPOSIT_HEAT_MAX_ADJUSTMENT, input.marketHeatMultiplier)
        )
      : 1;
  const hotShare = heat > 1 ? clamp01((heat - 1) / DEPOSIT_HEAT_MAX_ADJUSTMENT) : 0;
  const hotShortageMultiplier = 1 + DEPOSIT_HOT_SHORTAGE_MAX_UPLIFT * hotShare;
  const hotColdSeeded = Math.max(seeded, baseSliding * heat);
  const targetEffective = Math.max(
    stored,
    (hotColdSeeded + prospectedBonus) * hotShortageMultiplier
  );
  return Math.round(stored + s * (targetEffective - stored));
}

/** Returns a resource capacity map scaled by the active sliding-scale ramp. */
export function scaleResourceMapForRebalance(
  resources: Partial<Record<ExtractableResource, number>>,
  rebalanceShare: number,
  context?: SlidingDepositContext
): Partial<Record<ExtractableResource, number>> {
  const s = clamp01(rebalanceShare);
  if (!(s > 0)) return resources;
  const scaled: Partial<Record<ExtractableResource, number>> = {};
  for (const [key, value] of Object.entries(resources) as Array<[ExtractableResource, number]>) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      scaled[key] = slidingDepositCapacity({
        storedCapacity: value,
        seededCapacity: context?.seededResources?.[key],
        resource: key,
        rebalanceShare: s,
        econScale: context?.econScale,
        marketHeatMultiplier: context?.marketHeatByResource?.[key],
      });
    } else if (typeof value === "number") {
      scaled[key] = value;
    }
  }
  return scaled;
}

/** Non-mutating view of a state capacity doc with the sliding-scale ramp applied. */
export function scaleCapacityDocForRebalance<
  T extends { resources: Partial<Record<ExtractableResource, number>> },
>(doc: T, rebalanceShare: number, context?: SlidingDepositContext): T {
  const s = clamp01(rebalanceShare);
  if (!(s > 0)) return doc;
  return {
    ...doc,
    resources: scaleResourceMapForRebalance(doc.resources, s, context),
  };
}

/** Real-world geological potential ceiling for one state's resource deposit. */
export function geologicalPotentialForStateResource(
  seededCapacity: number,
  resource: ExtractableResource
): number {
  if (!(
    typeof seededCapacity === "number" &&
    Number.isFinite(seededCapacity) &&
    seededCapacity > 0
  ))
    return 0;
  return seededCapacity * GEOLOGICAL_POTENTIAL_MULTIPLIER[resource];
}

/** Full-economy prospecting basin potential for one state's resource deposit. */
function prospectingPotentialForStateResource(
  seededCapacity: number,
  resource: ExtractableResource
): number {
  if (!(
    typeof seededCapacity === "number" &&
    Number.isFinite(seededCapacity) &&
    seededCapacity > 0
  ))
    return 0;
  return seededCapacity * PROSPECTING_GEOLOGICAL_POTENTIAL_MULTIPLIER[resource];
}

const FRONTIER_PROVEN_RATIO = 0.1;
const MATURE_PROVEN_RATIO = 0.7;
const DEEP_PROVEN_RATIO = 2.0;
const FRONTIER_YIELD_BOOST = 5;
const FRONTIER_MAX_GAIN_FRACTION = 0.6;
const MATURE_YIELD_BOOST = 0.7;
const MATURE_MAX_GAIN_FRACTION = 0.16;
const ENHANCED_RECOVERY_YIELD_BOOST = 0.5;
const ENHANCED_RECOVERY_MAX_GAIN_FRACTION = 0.12;

/**
 * Geology-aware prospecting multipliers: frontier basins (`<= 10%` of basin
 * potential) unlock large strikes (`+15%-60%`), tapering smoothly through
 * mature basins and settling at a durable enhanced-recovery floor (`0.50x`,
 * `12%` cap) so prospecting can always keep pace with a growing economy.
 */
export function geologyDiscoveryScaling(
  effectiveCapacity: number,
  geologicalPotential: number,
  rebalanceShare: number
): { yieldBoost: number; maxGainFraction: number; provenRatio: number } {
  const s = clamp01(rebalanceShare);
  const provenRatio =
    geologicalPotential > 0 && Number.isFinite(effectiveCapacity) && effectiveCapacity > 0
      ? effectiveCapacity / geologicalPotential
      : 0;
  if (!(s > 0) || !(geologicalPotential > 0)) {
    return {
      yieldBoost: 1,
      maxGainFraction: PROSPECT_MAX_GAIN_FRACTION,
      provenRatio,
    };
  }

  let targetBoost: number;
  let targetMaxCap: number;
  if (provenRatio <= FRONTIER_PROVEN_RATIO) {
    targetBoost = FRONTIER_YIELD_BOOST;
    targetMaxCap = FRONTIER_MAX_GAIN_FRACTION;
  } else if (provenRatio <= MATURE_PROVEN_RATIO) {
    const t = (provenRatio - FRONTIER_PROVEN_RATIO) / (MATURE_PROVEN_RATIO - FRONTIER_PROVEN_RATIO);
    targetBoost = FRONTIER_YIELD_BOOST + t * (1 - FRONTIER_YIELD_BOOST);
    targetMaxCap =
      FRONTIER_MAX_GAIN_FRACTION + t * (PROSPECT_MAX_GAIN_FRACTION - FRONTIER_MAX_GAIN_FRACTION);
  } else if (provenRatio <= 1) {
    const t = (provenRatio - MATURE_PROVEN_RATIO) / (1 - MATURE_PROVEN_RATIO);
    targetBoost = 1 + t * (MATURE_YIELD_BOOST - 1);
    targetMaxCap =
      PROSPECT_MAX_GAIN_FRACTION + t * (MATURE_MAX_GAIN_FRACTION - PROSPECT_MAX_GAIN_FRACTION);
  } else if (provenRatio <= DEEP_PROVEN_RATIO) {
    const t = (provenRatio - 1) / (DEEP_PROVEN_RATIO - 1);
    targetBoost = MATURE_YIELD_BOOST + t * (ENHANCED_RECOVERY_YIELD_BOOST - MATURE_YIELD_BOOST);
    targetMaxCap =
      MATURE_MAX_GAIN_FRACTION +
      t * (ENHANCED_RECOVERY_MAX_GAIN_FRACTION - MATURE_MAX_GAIN_FRACTION);
  } else {
    targetBoost = ENHANCED_RECOVERY_YIELD_BOOST;
    targetMaxCap = ENHANCED_RECOVERY_MAX_GAIN_FRACTION;
  }

  return {
    yieldBoost: 1 + s * (targetBoost - 1),
    maxGainFraction: PROSPECT_MAX_GAIN_FRACTION + s * (targetMaxCap - PROSPECT_MAX_GAIN_FRACTION),
    provenRatio,
  };
}

export interface ProspectCapacityGainInput {
  /** Raw stored `stateResourceCapacity.resources[resource]` before sliding rebalance scaling. */
  storedCapacity: number;
  /** Seeded baseline capacity for this (state, resource) to anchor geological potential. */
  seededCapacity: number;
  resource: ExtractableResource;
  rdMult: number;
  eraYield: number;
  /** Deterministic roll in `[0, 1]`. */
  yieldRoll: number;
  rebalanceShare: number;
  /** Optional country modeled econ scale in `[0, 1]` for live sliding deposit alignment. */
  econScale?: number | null;
  /** Optional resource market heat multiplier around 1.0. */
  marketHeatMultiplier?: number | null;
}

export interface ProspectCapacityGainResult {
  /** Exact `$inc` to apply to stored `stateResourceCapacity.resources[resource]`. */
  storedGain: number;
  /** Effective daily capacity added to the state's active deposit ceiling. */
  effectiveGain: number;
  gainFraction: number;
  provenRatio: number;
  geologicalPotential: number;
}

/** Computes a single prospecting survey's stored and effective capacity gain. */
export function computeProspectCapacityGain(
  input: ProspectCapacityGainInput
): ProspectCapacityGainResult {
  const stored =
    Number.isFinite(input.storedCapacity) && input.storedCapacity > 0 ? input.storedCapacity : 0;
  if (!(stored > 0)) {
    return {
      storedGain: 0,
      effectiveGain: 0,
      gainFraction: 0,
      provenRatio: 0,
      geologicalPotential: 0,
    };
  }
  const s = clamp01(input.rebalanceShare);
  const baseline =
    Number.isFinite(input.seededCapacity) && input.seededCapacity > 0
      ? input.seededCapacity
      : stored;
  const effectiveCap =
    s > 0
      ? slidingDepositCapacity({
          storedCapacity: stored,
          seededCapacity: baseline,
          resource: input.resource,
          rebalanceShare: s,
          econScale: input.econScale,
          marketHeatMultiplier: input.marketHeatMultiplier,
        })
      : stored;
  const geologicalPotential = prospectingPotentialForStateResource(baseline, input.resource);
  const { yieldBoost, maxGainFraction, provenRatio } = geologyDiscoveryScaling(
    effectiveCap,
    geologicalPotential,
    s
  );
  const roll = clamp01(input.yieldRoll);
  const eraYield = Number.isFinite(input.eraYield) && input.eraYield > 0 ? input.eraYield : 1;
  const rdMult = Number.isFinite(input.rdMult) && input.rdMult > 0 ? input.rdMult : 1;
  const heat =
    typeof input.marketHeatMultiplier === "number" &&
    Number.isFinite(input.marketHeatMultiplier) &&
    input.marketHeatMultiplier > 0
      ? Math.max(
          1 - DEPOSIT_HEAT_MAX_ADJUSTMENT,
          Math.min(1 + DEPOSIT_HEAT_MAX_ADJUSTMENT, input.marketHeatMultiplier)
        )
      : 1;
  const hotDiscoveryBonus =
    s > 0 && heat > 1
      ? 1 + s * PROSPECT_HOT_MARKET_MAX_BONUS * clamp01((heat - 1) / DEPOSIT_HEAT_MAX_ADJUSTMENT)
      : 1;
  const yieldFraction =
    (PROSPECT_YIELD_MIN + roll * (PROSPECT_YIELD_MAX - PROSPECT_YIELD_MIN)) *
    yieldBoost *
    hotDiscoveryBonus *
    eraYield;
  const rawFraction = yieldFraction * rdMult;
  const cappedFraction = Math.min(rawFraction, maxGainFraction * eraYield);
  const storedGain = Math.round(effectiveCap * cappedFraction);
  const afterEffective =
    s > 0
      ? slidingDepositCapacity({
          storedCapacity: stored + storedGain,
          seededCapacity: baseline,
          resource: input.resource,
          rebalanceShare: s,
          econScale: input.econScale,
          marketHeatMultiplier: input.marketHeatMultiplier,
        })
      : stored + storedGain;
  const effectiveGain = Math.max(0, afterEffective - effectiveCap);
  return {
    storedGain,
    effectiveGain,
    gainFraction: cappedFraction,
    provenRatio,
    geologicalPotential,
  };
}

/** Expected `[minEffectiveGain, maxEffectiveGain]` range for the survey preview UI. */
export function computeProspectYieldRange(input: Omit<ProspectCapacityGainInput, "yieldRoll">): {
  minEffectiveGain: number;
  maxEffectiveGain: number;
  provenRatio: number;
  geologicalPotential: number;
} {
  const low = computeProspectCapacityGain({ ...input, yieldRoll: 0 });
  const high = computeProspectCapacityGain({ ...input, yieldRoll: 1 });
  return {
    minEffectiveGain: low.effectiveGain,
    maxEffectiveGain: high.effectiveGain,
    provenRatio: low.provenRatio,
    geologicalPotential: low.geologicalPotential,
  };
}

/** Resolves the ramp share, optional auto-anchor turn, and rebalanced demand baskets together. */
export function resolveProducerDemandRebalance(input: {
  stage: number | null | undefined;
  startTurn: number | null | undefined;
  turn: number;
  householdBasket: CommodityWeights;
  governmentRows: readonly GovernmentDemandRow[];
  capitalGoodsBasket: CommodityWeights;
}): {
  share: number;
  startTurn: number | undefined;
  startTurnToStamp: number | undefined;
  householdBasket: Partial<Record<CommodityType, number>>;
  governmentRows: GovernmentDemandRow[];
  capitalGoodsBasket: Partial<Record<CommodityType, number>>;
} {
  const active = extractionRebalanceActive(input.stage);
  const startTurnToStamp = active && input.startTurn == null ? input.turn : undefined;
  const startTurn = active ? (input.startTurn ?? input.turn) : (input.startTurn ?? undefined);
  const share = extractionRebalanceShare(input.stage, startTurn, input.turn);
  return {
    share,
    startTurn,
    startTurnToStamp,
    householdBasket: rebalanceHouseholdBasket(input.householdBasket, share),
    governmentRows: rebalanceGovernmentDemandRows(input.governmentRows, share),
    capitalGoodsBasket: rebalanceCapitalGoodsBasket(input.capitalGoodsBasket, share),
  };
}
