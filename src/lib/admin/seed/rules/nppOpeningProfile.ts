/**
 * Country-tiered opening profiles and earnings-supported share valuation for
 * seeded 2027-default NPP corporations. Pure data in, plain data out.
 */
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import {
  FUNDAMENTAL_EARNINGS_POWER_WEIGHT,
  getSectorRiskPremium,
  NPV_ANNUAL_DISCOUNT_RATE,
  TURNS_PER_DAY,
  type CorporationType,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

export interface NppOpeningSlotProfile {
  sectorCount: number;
  plantsPerSector: number;
  startingCapitalAnchor: number;
}

/** Starting treasury cash per granted plant, in modern anchor currency. */
export const NPP_STARTING_CAPITAL_PER_PLANT_ANCHOR = 500_000;

/** Minimum starting treasury cash for any seeded 2027 NPP corporation (anchor). */
export const NPP_MIN_STARTING_CAPITAL_ANCHOR = 2_000_000;

/** Daily overhead budget fraction written at spawn (2% mkt + 1% log + 1% R&D). */
const OPENING_DAILY_OVERHEAD_FRACTION = 0.04;

/** Approximate effective corporate tax rate used for Turn-0 earnings pricing. */
const OPENING_EFFECTIVE_TAX_RETENTION = 0.75;

const FALLBACK_PRIME_RATE_PERCENT = 5;

type SlotShape = Pick<NppOpeningSlotProfile, "sectorCount" | "plantsPerSector">;

const PROFILE_SHAPES_2027: Partial<Record<CountryId, readonly SlotShape[]>> = {
  US: [
    { sectorCount: 6, plantsPerSector: 4 },
    { sectorCount: 6, plantsPerSector: 3 },
    { sectorCount: 5, plantsPerSector: 3 },
  ],
  CN: [
    { sectorCount: 5, plantsPerSector: 3 },
    { sectorCount: 5, plantsPerSector: 3 },
    { sectorCount: 4, plantsPerSector: 2 },
  ],
  DE: [
    { sectorCount: 4, plantsPerSector: 3 },
    { sectorCount: 4, plantsPerSector: 2 },
    { sectorCount: 3, plantsPerSector: 2 },
  ],
  JP: [
    { sectorCount: 4, plantsPerSector: 3 },
    { sectorCount: 4, plantsPerSector: 2 },
    { sectorCount: 3, plantsPerSector: 2 },
  ],
  UK: [
    { sectorCount: 4, plantsPerSector: 3 },
    { sectorCount: 4, plantsPerSector: 2 },
    { sectorCount: 3, plantsPerSector: 2 },
  ],
  CA: [
    { sectorCount: 3, plantsPerSector: 2 },
    { sectorCount: 3, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
  ],
  RU: [
    { sectorCount: 3, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
  ],
  // Compact footprint to keep 100–150 turn local worldsims fast.
  UKR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  FR: [
    { sectorCount: 4, plantsPerSector: 3 },
    { sectorCount: 4, plantsPerSector: 2 },
    { sectorCount: 3, plantsPerSector: 2 },
  ],
  BR: [
    { sectorCount: 3, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
  ],
  // Compact footprints (8–10 plants across 3 slots) keep 100–150 turn local worldsims fast.
  PL: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  TR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  IT: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  SE: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  NG: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  IN: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  AU: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  KR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  TW: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  SA: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  IR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  MX: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  ZA: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  AR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  ES: [
    { sectorCount: 3, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
  ],
  IE: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  AT: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  FI: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  GR: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  HU: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  RO: [
    { sectorCount: 2, plantsPerSector: 2 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
  BG: [
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 2, plantsPerSector: 1 },
    { sectorCount: 1, plantsPerSector: 2 },
  ],
};

const DEFAULT_PROFILE_SHAPES_2027: readonly SlotShape[] = [
  { sectorCount: 3, plantsPerSector: 2 },
  { sectorCount: 2, plantsPerSector: 2 },
  { sectorCount: 2, plantsPerSector: 2 },
];

export function nppOpeningSlotProfile2027(
  countryId: CountryId,
  competitorIndex: number
): NppOpeningSlotProfile {
  const shapes = PROFILE_SHAPES_2027[countryId] ?? DEFAULT_PROFILE_SHAPES_2027;
  const safeIndex = Number.isFinite(competitorIndex) ? Math.max(0, Math.floor(competitorIndex)) : 0;
  const shape = shapes[safeIndex % shapes.length]!;
  const totalPlants = shape.sectorCount * shape.plantsPerSector;
  return {
    sectorCount: shape.sectorCount,
    plantsPerSector: shape.plantsPerSector,
    startingCapitalAnchor: Math.max(
      NPP_MIN_STARTING_CAPITAL_ANCHOR,
      totalPlants * NPP_STARTING_CAPITAL_PER_PLANT_ANCHOR
    ),
  };
}

const OPENING_STRATEGIES_2027: Partial<Record<OperatingSectorType, readonly string[]>> = {
  chemical_industries: ["pharmaceuticals", "plastics", "fertilizers"],
  manufacturing: ["standard", "consumer_goods", "building_materials"],
  construction: ["infrastructure", "standard", "infrastructure"],
  energy: ["gas_fired", "standard", "gas_fired"],
};

/**
 * Era-unlocked opening strategy per competitor slot for 2027-default so key
 * downstream recipes (pharma, plastics, fertilizers, consumer goods, gas power)
 * are staffed from Turn 1 instead of flooding default byproducts.
 */
export function nppOpeningStrategy2027(
  lane: OperatingSectorType,
  slotIndex: number
): string | undefined {
  const pool = OPENING_STRATEGIES_2027[lane];
  if (!pool || pool.length === 0) return undefined;
  const safeIndex = Number.isFinite(slotIndex) ? Math.max(0, Math.floor(slotIndex)) : 0;
  return pool[safeIndex % pool.length];
}

/** Fraction of GDP-sorted regions eligible as opening multi-plant anchors. */
export const OPENING_ANCHOR_TOP_SHARE_2027 = 0.4;

/**
 * Choose an opening HQ anchor from the upper GDP tier so multi-plant sectors
 * spread across viable regional markets instead of wrapping into tiny states.
 */
export function selectOpeningAnchorState2027(
  candidatePool: readonly string[],
  marketIndex: number,
  perSectorCount: number,
  slotIndex: number
): string | null {
  if (candidatePool.length === 0) return null;
  const safePerSector = Math.max(1, Math.floor(perSectorCount));
  const poolSize = Math.min(
    candidatePool.length,
    Math.max(safePerSector, Math.ceil(candidatePool.length * OPENING_ANCHOR_TOP_SHARE_2027))
  );
  const idx = Math.abs(Math.floor(marketIndex) * safePerSector + Math.floor(slotIndex)) % poolSize;
  return candidatePool[idx] ?? candidatePool[0]!;
}

/**
 * Allowed plants-per-sector multipliers for seed conformance checks.
 * Includes 1 in 2027-default because chartered NPC retail banks open at 1 plant.
 */
export function allowedOpeningPlantMultipliers(
  preset: string,
  countryId: CountryId
): readonly number[] {
  if (preset !== "2027-default") return [1];
  const shapes = PROFILE_SHAPES_2027[countryId] ?? DEFAULT_PROFILE_SHAPES_2027;
  const values = new Set<number>([1]);
  for (const shape of shapes) values.add(shape.plantsPerSector);
  return [...values].sort((a, b) => a - b);
}

/**
 * Non-cash fundamental value (anchor) implied by a newly seeded corporation's
 * granted plants, mirroring `sharePriceFormula` (sector NPV + 0.5x earnings power).
 */
export function estimateOpeningEarningsBookValueAnchor(input: {
  countryId: CountryId;
  type: CorporationType;
  sectorCount: number;
  perSectorDailyRevenueAnchor: number;
  profitMargin: number;
  startingCapitalAnchor: number;
}): number {
  const annualFactor = TURNS_PER_YEAR / TURNS_PER_DAY;
  const sectorCount = Math.max(0, input.sectorCount);
  const totalDailyRevenueAnchor = sectorCount * Math.max(0, input.perSectorDailyRevenueAnchor);
  const annualSectorProfitAnchor =
    totalDailyRevenueAnchor * annualFactor * (Math.max(0, input.profitMargin) / 100);
  const sectorNPVAnchor =
    NPV_ANNUAL_DISCOUNT_RATE > 0 ? annualSectorProfitAnchor / NPV_ANNUAL_DISCOUNT_RATE : 0;
  const annualOverheadAnchor =
    Math.max(0, input.startingCapitalAnchor) * OPENING_DAILY_OVERHEAD_FRACTION * annualFactor;
  const estimatedAfterTaxAnnualAnchor =
    Math.max(0, annualSectorProfitAnchor - annualOverheadAnchor) * OPENING_EFFECTIVE_TAX_RETENTION;
  const primeRate =
    (getCountryConfig(input.countryId)?.centralBank.defaultPrimeRate ??
      FALLBACK_PRIME_RATE_PERCENT) / 100;
  const costOfCapital = primeRate + getSectorRiskPremium(input.type);
  const earningsPowerAnchor =
    costOfCapital > 0
      ? FUNDAMENTAL_EARNINGS_POWER_WEIGHT * (estimatedAfterTaxAnnualAnchor / costOfCapital)
      : 0;
  return Math.max(0, sectorNPVAnchor + earningsPowerAnchor);
}
