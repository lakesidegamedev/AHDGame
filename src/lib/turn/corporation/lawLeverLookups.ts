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

const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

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
