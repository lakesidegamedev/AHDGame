/**
 * Pure household tax withholding and circular-flow demand incidence rules.
 * Portable: no DB, clock, randomness, or network access.
 */

const EFFECTIVE_INCOME_PASS_THROUGH = 0.55;
const EMPLOYEE_PAYROLL_SHARE = 0.5;
const MAX_COMBINED_WITHHOLDING_RATE = 0.65;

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
 * Scales synthetic spending-power top-ups by the household's realized after-tax
 * wage retention so tax hikes genuinely reduce total spendable cash instead of
 * being cancelled 1-for-1 by minted top-ups.
 */
export function scaleSpendingPowerTopUpForTaxes(
  rawTopUp: number,
  effectiveTaxRate: number
): number {
  if (!Number.isFinite(rawTopUp) || rawTopUp <= 0) return 0;
  const rate = Number.isFinite(effectiveTaxRate)
    ? Math.max(0, Math.min(MAX_COMBINED_WITHHOLDING_RATE, effectiveTaxRate))
    : 0;
  return rawTopUp * (1 - rate);
}
