/**
 * Pure household tax withholding and circular-flow demand incidence rules.
 * Portable: no DB, clock, randomness, or network access.
 */

const EFFECTIVE_INCOME_PASS_THROUGH = 0.55;
const EMPLOYEE_PAYROLL_SHARE = 0.5;
const MAX_COMBINED_WITHHOLDING_RATE = 0.65;
/**
 * Combined effective household withholding rate already baked into baseline
 * economy demand calibration (~20%: e.g. ~22% federal income, ~4% state income,
 * ~12% payroll). Taxes near 20% stay demand-neutral; punitive hikes contract
 * demand and cuts below baseline stimulate spending power.
 */
export const BASELINE_NEUTRAL_HOUSEHOLD_TAX_RATE = 0.2;
const MIN_AFTER_TAX_DEMAND_MULTIPLIER = 0.45;
const MAX_AFTER_TAX_DEMAND_MULTIPLIER = 1.15;

export interface HouseholdTaxWithholdingInput {
  grossWages: number;
  federalIncomeTaxRatePct: number;
  stateIncomeTaxRatePct?: number;
  payrollTaxRatePct?: number;
}

export interface HouseholdTaxWithholdingResult {
  grossWages: number;
  netWages: number;
  federalIncomeWithheld: number;
  stateIncomeWithheld: number;
  payrollWithheld: number;
  totalWithheld: number;
  /** Combined effective withholding fraction in [0, 0.65]. */
  effectiveTaxRate: number;
}

function clampRatePct(rate: number | undefined): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) return 0;
  return Math.max(0, Math.min(100, rate));
}

/**
 * Computes progressive effective withholding on household wages from enacted
 * federal income, state income, and employee-share payroll tax rates.
 * Strictly conserves: netWages + totalWithheld === grossWages.
 */
export function computeHouseholdTaxWithholding(
  input: HouseholdTaxWithholdingInput
): HouseholdTaxWithholdingResult {
  const gross = Number.isFinite(input.grossWages) && input.grossWages > 0 ? input.grossWages : 0;
  if (gross <= 0) {
    return {
      grossWages: 0,
      netWages: 0,
      federalIncomeWithheld: 0,
      stateIncomeWithheld: 0,
      payrollWithheld: 0,
      totalWithheld: 0,
      effectiveTaxRate: 0,
    };
  }

  const fedRate =
    (clampRatePct(input.federalIncomeTaxRatePct) / 100) * EFFECTIVE_INCOME_PASS_THROUGH;
  const stateRate =
    (clampRatePct(input.stateIncomeTaxRatePct) / 100) * EFFECTIVE_INCOME_PASS_THROUGH;
  const payrollRate = (clampRatePct(input.payrollTaxRatePct) / 100) * EMPLOYEE_PAYROLL_SHARE;
  const rawCombined = fedRate + stateRate + payrollRate;
  const effectiveTaxRate = Math.min(MAX_COMBINED_WITHHOLDING_RATE, rawCombined);
  const scale = rawCombined > 0 ? effectiveTaxRate / rawCombined : 0;

  const federalIncomeWithheld = gross * fedRate * scale;
  const stateIncomeWithheld = gross * stateRate * scale;
  const payrollWithheld = gross * payrollRate * scale;
  const totalWithheld = federalIncomeWithheld + stateIncomeWithheld + payrollWithheld;
  const netWages = Math.max(0, gross - totalWithheld);

  return {
    grossWages: gross,
    netWages,
    federalIncomeWithheld,
    stateIncomeWithheld,
    payrollWithheld,
    totalWithheld,
    effectiveTaxRate,
  };
}

/**
 * Relative household spendable-cash multiplier versus the 20% baseline tax wedge.
 * Equals 1.0 at baseline, rises smoothly up to 1.15x on tax cuts, and contracts
 * down to 0.45x under punitive personal/payroll tax rates.
 */
export function householdAfterTaxDemandMultiplier(effectiveTaxRate: number): number {
  const rate = Number.isFinite(effectiveTaxRate)
    ? Math.max(0, Math.min(MAX_COMBINED_WITHHOLDING_RATE, effectiveTaxRate))
    : BASELINE_NEUTRAL_HOUSEHOLD_TAX_RATE;
  const raw = (1 - rate) / (1 - BASELINE_NEUTRAL_HOUSEHOLD_TAX_RATE);
  return Math.max(MIN_AFTER_TAX_DEMAND_MULTIPLIER, Math.min(MAX_AFTER_TAX_DEMAND_MULTIPLIER, raw));
}

/**
 * Scales synthetic spending-power top-ups relative to the 20% baseline tax wedge
 * so punitive tax hikes genuinely reduce total spendable cash and tax cuts below
 * baseline provide a bounded demand stimulus without a Turn-1 cliff at normal rates.
 */
export function scaleSpendingPowerTopUpForTaxes(
  rawTopUp: number,
  effectiveTaxRate: number
): number {
  if (!Number.isFinite(rawTopUp) || rawTopUp <= 0) return 0;
  return rawTopUp * householdAfterTaxDemandMultiplier(effectiveTaxRate);
}
