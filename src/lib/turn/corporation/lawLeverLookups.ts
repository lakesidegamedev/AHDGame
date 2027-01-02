/**
 * Pure aggregation and resolution helpers for federal and state mechanical
 * LawLevers (`src/lib/resetLegislation/rules/lawLevers.ts`).
 *
 * Kept out of `buildLookups.ts` and `buildLookupsLoad.ts` to preserve file-size
 * budgets and allow reuse across turns, build quotes, and unit tests.
 */
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { clampKaitzRatio } from "@/lib/labour/laborCost";
import {
  lawLever,
  NEUTRAL_LAW_LEVERS,
  type LawLeverId,
  type LawLevers,
} from "@/lib/resetLegislation/rules/lawLevers";

/** Relative sensitivity of operating margins to industrial energy cost laws. */
export const ENERGY_SENSITIVE_SECTOR_WEIGHTS: Readonly<
  Partial<Record<OperatingSectorType, number>>
> = {
  manufacturing: 1.0,
  chemical_industries: 1.0,
  extraction: 0.9,
  logistics: 0.85,
  agriculture: 0.7,
  construction: 0.65,
  telecommunications: 0.6,
  retail: 0.55,
};

export const REGULATORY_COST_PP_MIN = -2.5;
export const REGULATORY_COST_PP_MAX = 2.5;
export const ENERGY_COST_MARGIN_PP_MAX = 2.0;
export const CAPEX_BUILD_COST_MULT_MIN = 0.8;
export const CAPEX_BUILD_COST_MULT_MAX = 1.22;
export const EXTRACTION_ROYALTY_MULT_MIN = 0.5;
export const EXTRACTION_ROYALTY_MULT_MAX = 1.8;
export const PROSPECT_COST_MULT_MIN = 0.6;
export const PROSPECT_COST_MULT_MAX = 1.6;
export const WORKWEEK_LABOR_COST_MULT_MIN = 0.9;
export const WORKWEEK_LABOR_COST_MULT_MAX = 1.15;
export const WORKWEEK_PRODUCTIVITY_MULT_MIN = 0.94;
export const WORKWEEK_PRODUCTIVITY_MULT_MAX = 1.07;
export const PAYROLL_LEAVE_COST_PP_MIN = -1.5;
export const PAYROLL_LEAVE_COST_PP_MAX = 3.5;
export const GIG_PAYROLL_COST_MULT_MIN = 0.9;
export const GIG_PAYROLL_COST_MULT_MAX = 1.1;
export const SOE_LAW_EFFICIENCY_PP_MIN = -6;
export const SOE_LAW_EFFICIENCY_PP_MAX = 6;
export const FAMILY_LEAVE_FERTILITY_BOOST_MIN = -0.1;
export const FAMILY_LEAVE_FERTILITY_BOOST_MAX = 0.25;
export const AUTOMATION_RETENTION_PP_MIN = 0;
export const AUTOMATION_RETENTION_PP_MAX = 30;
export const AUTOMATION_ABSORPTION_MULT_MIN = 0.7;
export const AUTOMATION_ABSORPTION_MULT_MAX = 1.5;
export const CRITICAL_MINERAL_RECOVERY_PP_MIN = 0;
export const CRITICAL_MINERAL_RECOVERY_PP_MAX = 25;
export const SCARCITY_SPIKE_BUFFER_MIN = 0;
export const SCARCITY_SPIKE_BUFFER_MAX = 0.3;

const PHARMA_HEALTHCARE_STRATEGIES: ReadonlySet<string> = new Set([
  "biotech",
  "pharma_mass",
  "biofoundry",
  "gene_therapy_scale",
]);

const GIG_PAYROLL_SECTOR_WEIGHTS: Readonly<Partial<Record<OperatingSectorType, number>>> = {
  logistics: 1.0,
  retail: 1.0,
  construction: 1.0,
  extraction: 0.7,
  manufacturing: 0.7,
};

const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

function combineRegionalPp(
  lever: LawLeverId,
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers: Partial<LawLevers> | null | undefined,
  lo: number,
  hi: number
): number {
  const fed = lawLever(countryLevers, lever);
  const state = lawLever(stateLevers, lever);
  if (fed === 0 && state === 0) return 0;
  return clamp(fed + state * 0.6, lo, hi);
}

function combineRegionalMult(
  lever: LawLeverId,
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers: Partial<LawLevers> | null | undefined,
  lo: number,
  hi: number
): number {
  const fed = lawLever(countryLevers, lever);
  const state = lawLever(stateLevers, lever);
  if (fed === 1 && state === 1) return 1;
  return clamp(fed * (1 + (state - 1) * 0.6), lo, hi);
}

function normalizeLawLevers(raw: Partial<LawLevers> | null | undefined): LawLevers {
  const out: LawLevers = { ...NEUTRAL_LAW_LEVERS };
  if (!raw) return out;
  for (const key of Object.keys(NEUTRAL_LAW_LEVERS) as LawLeverId[]) {
    out[key] = lawLever(raw, key);
  }
  return out;
}

export interface FederalLawLeverBudgetLike {
  countryId?: string | null;
  lawLevers?: Partial<LawLevers> | null;
}

export interface StateLawLeverBudgetLike {
  _id?: string | null;
  stateId?: string | null;
  lawLevers?: Partial<LawLevers> | null;
  unionLawBias?: number | null;
  minimumWageKaitzRatio?: number | null;
}

function stateKeyOf(budget: StateLawLeverBudgetLike): string | null {
  const key = budget.stateId ?? budget._id;
  return typeof key === "string" && key.length > 0 ? key : null;
}

/** Map of countryId -> normalized federal LawLevers (only countries with stored levers). */
export function buildLawLeversByCountry(
  budgets: ReadonlyArray<FederalLawLeverBudgetLike>
): Map<string, LawLevers> {
  const out = new Map<string, LawLevers>();
  for (const b of budgets) {
    if (!b.countryId || !b.lawLevers) continue;
    out.set(b.countryId, normalizeLawLevers(b.lawLevers));
  }
  return out;
}

/** Map of stateId -> normalized state LawLevers (only states with stored levers). */
export function buildLawLeversByState(
  budgets: ReadonlyArray<StateLawLeverBudgetLike>
): Map<string, LawLevers> {
  const out = new Map<string, LawLevers>();
  for (const b of budgets) {
    const key = stateKeyOf(b);
    if (!key || !b.lawLevers) continue;
    out.set(key, normalizeLawLevers(b.lawLevers));
  }
  return out;
}

/**
 * Per-state statutory minimum-wage Kaitz map from state budgets.
 * An explicit numeric `minimumWageKaitzRatio` overrides `lawLevers.wageFloor`
 * (including explicit 0), mirroring national minimum-wage override semantics.
 */
export function buildStateMinWageRatioByState(
  budgets: ReadonlyArray<StateLawLeverBudgetLike>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of budgets) {
    const key = stateKeyOf(b);
    if (!key) continue;
    const raw =
      typeof b.minimumWageKaitzRatio === "number"
        ? b.minimumWageKaitzRatio
        : (b.lawLevers?.wageFloor ?? 0);
    const ratio = clampKaitzRatio(raw);
    if (ratio > 0) out.set(key, ratio);
  }
  return out;
}

/**
 * Per-state union-law bias map (-50 right-to-work .. +50 collective bargaining),
 * combining direct `StateBudget.unionLawBias` and phased `lawLevers.unionLawBias`.
 */
export function buildStateUnionLawBiasByState(
  budgets: ReadonlyArray<StateLawLeverBudgetLike>
): Map<string, number> {
  const out = new Map<string, number>();
  for (const b of budgets) {
    const key = stateKeyOf(b);
    if (!key) continue;
    const direct =
      typeof b.unionLawBias === "number" && Number.isFinite(b.unionLawBias) ? b.unionLawBias : 0;
    const lever =
      typeof b.lawLevers?.unionLawBias === "number" && Number.isFinite(b.lawLevers.unionLawBias)
        ? b.lawLevers.unionLawBias
        : 0;
    const combined = clamp(direct + lever, -50, 50);
    if (combined !== 0) out.set(key, combined);
  }
  return out;
}

/** Combined federal + state regulatory compliance operating margin adjustment (pp). */
export function resolveRegulatoryCostPp(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const fed = lawLever(countryLevers, "regulatoryCostPp");
  const state = lawLever(stateLevers, "regulatoryCostPp");
  if (fed === 0 && state === 0) return 0;
  return clamp(fed + state, REGULATORY_COST_PP_MIN, REGULATORY_COST_PP_MAX);
}

/**
 * Combined federal x state industrial energy-cost margin effect (pp) for
 * energy-sensitive sectors. Cheaper energy (< 1) lifts margins up to +2.0pp;
 * pricier energy (> 1) compresses margins down to -2.0pp.
 */
export function resolveEnergyCostMarginPp(
  sectorType: OperatingSectorType | string,
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const weight = ENERGY_SENSITIVE_SECTOR_WEIGHTS[sectorType as OperatingSectorType] ?? 0;
  if (!(weight > 0)) return 0;
  const fed = lawLever(countryLevers, "energyCostMult");
  const state = lawLever(stateLevers, "energyCostMult");
  const combinedMult = clamp(fed * state, 0.84, 1.2);
  if (Math.abs(combinedMult - 1) < 1e-9) return 0;
  const basePp = clamp(
    (1 - combinedMult) * 14,
    -ENERGY_COST_MARGIN_PP_MAX,
    ENERGY_COST_MARGIN_PP_MAX
  );
  return Math.round(basePp * weight * 1000) / 1000;
}

/** Combined federal x state plant construction and expansion cost multiplier. */
export function resolveCapexBuildCostMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const fed = lawLever(countryLevers, "capexBuildCostMult");
  const state = lawLever(stateLevers, "capexBuildCostMult");
  if (fed === 1 && state === 1) return 1;
  return clamp(fed * state, CAPEX_BUILD_COST_MULT_MIN, CAPEX_BUILD_COST_MULT_MAX);
}

/**
 * Foreign-investor build cost multiplier from host `foreignOwnershipStrictness` (-2..+2).
 * Strict shield (+2) raises foreign build friction (+6%); open capital (-2) discounts it (-6%).
 */
export function resolveForeignBuildCapexMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  isForeignInvestor?: boolean
): number {
  if (!isForeignInvestor) return 1;
  const strictness = lawLever(countryLevers, "foreignOwnershipStrictness");
  if (strictness === 0) return 1;
  return clamp(1 + strictness * 0.03, 0.9, 1.12);
}

/** Combined federal + state household consumer-goods demand propensity lever. */
export function resolveWorkerDemandBoost(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const fed = lawLever(countryLevers, "workerDemandBoost");
  const state = lawLever(stateLevers, "workerDemandBoost");
  if (fed === 0 && state === 0) return 0;
  return clamp(fed + state * 0.6, -0.05, 0.08);
}

/** Combined federal x state extraction royalty multiplier (L75, neutral 1). */
export function resolveExtractionRoyaltyMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const fed = lawLever(countryLevers, "extractionRoyaltyMult");
  const state = lawLever(stateLevers, "extractionRoyaltyMult");
  if (fed === 1 && state === 1) return 1;
  return clamp(fed * state, EXTRACTION_ROYALTY_MULT_MIN, EXTRACTION_ROYALTY_MULT_MAX);
}

/** Combined federal x state geological prospecting cost multiplier (L75, neutral 1). */
export function resolveProspectCostMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const fed = lawLever(countryLevers, "prospectCostMult");
  const state = lawLever(stateLevers, "prospectCostMult");
  if (fed === 1 && state === 1) return 1;
  return clamp(fed * state, PROSPECT_COST_MULT_MIN, PROSPECT_COST_MULT_MAX);
}

/** Combined federal + 0.6x state critical mineral recycling recovery points (L76, neutral 0). */
export function resolveCriticalMineralRecoveryPp(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  return combineRegionalPp(
    "criticalMineralRecoveryPp",
    countryLevers,
    stateLevers,
    CRITICAL_MINERAL_RECOVERY_PP_MIN,
    CRITICAL_MINERAL_RECOVERY_PP_MAX
  );
}

/** National strategic stockpile scarcity-spike buffer (L76, 0..0.30, neutral 0). */
export function resolveScarcitySpikeBuffer(
  countryLevers: Partial<LawLevers> | null | undefined
): number {
  const buf = lawLever(countryLevers, "scarcitySpikeBuffer");
  return buf === 0 ? 0 : clamp(buf, SCARCITY_SPIKE_BUFFER_MIN, SCARCITY_SPIKE_BUFFER_MAX);
}

export interface SectorLawMarginBreakdown {
  agriculturePp: number;
  mediaPp: number;
  defensePp: number;
  pharmaPp: number;
  totalPp: number;
}

/** Sector-specific operating margin points from L77, L86, L88, and L90. */
export function resolveSectorLawMarginPp(
  sectorType: OperatingSectorType | string,
  strategy: string | null | undefined,
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): SectorLawMarginBreakdown {
  const agriculturePp =
    sectorType === "agriculture"
      ? combineRegionalPp("agricultureMarginPp", countryLevers, stateLevers, -3, 4)
      : 0;
  const mediaPp =
    sectorType === "media"
      ? combineRegionalPp("mediaMarginPp", countryLevers, stateLevers, -2.5, 3.0)
      : 0;
  const defensePp =
    sectorType === "defense"
      ? combineRegionalPp("defenseExportMarginPp", countryLevers, stateLevers, -2.5, 3.0)
      : 0;
  let pharmaWeight = 0;
  if (sectorType === "chemical_industries" && strategy === "pharmaceuticals") {
    pharmaWeight = 1;
  } else if (sectorType === "healthcare") {
    pharmaWeight = strategy && PHARMA_HEALTHCARE_STRATEGIES.has(strategy) ? 1 : 0.5;
  }
  const pharmaPp =
    pharmaWeight > 0
      ? combineRegionalPp("pharmaMarginPp", countryLevers, stateLevers, -5, 4) * pharmaWeight
      : 0;
  return {
    agriculturePp,
    mediaPp,
    defensePp,
    pharmaPp,
    totalPp: agriculturePp + mediaPp + defensePp + pharmaPp,
  };
}

/** Combined federal + 0.6x state workweek payroll and productivity multipliers (L79, neutral 1). */
export function resolveWorkweekLevers(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): { laborCostMult: number; productivityMult: number } {
  return {
    laborCostMult: combineRegionalMult(
      "workweekLaborCostMult",
      countryLevers,
      stateLevers,
      WORKWEEK_LABOR_COST_MULT_MIN,
      WORKWEEK_LABOR_COST_MULT_MAX
    ),
    productivityMult: combineRegionalMult(
      "workweekProductivityMult",
      countryLevers,
      stateLevers,
      WORKWEEK_PRODUCTIVITY_MULT_MIN,
      WORKWEEK_PRODUCTIVITY_MULT_MAX
    ),
  };
}

/** Employer payroll multiplier from paid family leave mandates (L80, neutral 1). */
export function resolvePayrollLeaveCostMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const combinedPp = combineRegionalPp(
    "payrollLeaveCostPp",
    countryLevers,
    stateLevers,
    PAYROLL_LEAVE_COST_PP_MIN,
    PAYROLL_LEAVE_COST_PP_MAX
  );
  return combinedPp === 0 ? 1 : 1 + combinedPp / 100;
}

/** Sector-weighted gig and hazard payroll multiplier (L81, neutral 1). */
export function resolveGigPayrollMult(
  sectorType: OperatingSectorType | string,
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  const weight = GIG_PAYROLL_SECTOR_WEIGHTS[sectorType as OperatingSectorType] ?? 0;
  if (!(weight > 0)) return 1;
  const combined = combineRegionalMult(
    "gigPayrollCostMult",
    countryLevers,
    stateLevers,
    GIG_PAYROLL_COST_MULT_MIN,
    GIG_PAYROLL_COST_MULT_MAX
  );
  if (combined === 1) return 1;
  return 1 + (combined - 1) * weight;
}

/** Combined federal + 0.6x state SOE commercial efficiency points (L74, neutral 0). */
export function resolveSoeLawEfficiencyPp(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  return combineRegionalPp(
    "soeEfficiencyPp",
    countryLevers,
    stateLevers,
    SOE_LAW_EFFICIENCY_PP_MIN,
    SOE_LAW_EFFICIENCY_PP_MAX
  );
}

/** Combined federal + 0.6x state paid family leave TFR shift (L80, neutral 0). */
export function resolveFamilyLeaveFertilityBoost(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  return combineRegionalPp(
    "familyLeaveFertilityBoost",
    countryLevers,
    stateLevers,
    FAMILY_LEAVE_FERTILITY_BOOST_MIN,
    FAMILY_LEAVE_FERTILITY_BOOST_MAX
  );
}

/** Combined federal + 0.6x state automated-plant crew retention points (L82, neutral 0). */
export function resolveAutomationRetentionPp(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  return combineRegionalPp(
    "automationRetentionPp",
    countryLevers,
    stateLevers,
    AUTOMATION_RETENTION_PP_MIN,
    AUTOMATION_RETENTION_PP_MAX
  );
}

/** Combined federal + 0.6x state displaced-worker retraining speed multiplier (L82, neutral 1). */
export function resolveAutomationAbsorptionMult(
  countryLevers: Partial<LawLevers> | null | undefined,
  stateLevers?: Partial<LawLevers> | null
): number {
  return combineRegionalMult(
    "automationAbsorptionMult",
    countryLevers,
    stateLevers,
    AUTOMATION_ABSORPTION_MULT_MIN,
    AUTOMATION_ABSORPTION_MULT_MAX
  );
}

/** Single-pass builder wired into `buildCorporationLookups`. */
export function buildCorporationLawLeverLookups(
  federalBudgets: ReadonlyArray<FederalLawLeverBudgetLike>,
  stateBudgets: ReadonlyArray<StateLawLeverBudgetLike>
) {
  const lawLeversByCountry = buildLawLeversByCountry(federalBudgets);
  const lawLeversByState = buildLawLeversByState(stateBudgets);
  const minWageRatioByState = buildStateMinWageRatioByState(stateBudgets);
  const unionLawBiasByState = buildStateUnionLawBiasByState(stateBudgets);
  return {
    ...(lawLeversByCountry.size > 0 ? { lawLeversByCountry } : {}),
    ...(lawLeversByState.size > 0 ? { lawLeversByState } : {}),
    // Keep minWageRatioByState defined whenever state levers exist so explicit 0 overrides stay authoritative.
    ...(minWageRatioByState.size > 0 || lawLeversByState.size > 0 ? { minWageRatioByState } : {}),
    ...(unionLawBiasByState.size > 0 ? { unionLawBiasByState } : {}),
  };
}
