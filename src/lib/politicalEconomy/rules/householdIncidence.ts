/**
 * Pure household tax withholding and circular-flow demand incidence rules.
 * Portable: no DB, clock, randomness, or network access.
 */

import { PRODUCER_CASH_SNAPSHOT_MIN_TOLERANCE } from "@/lib/market/producerMarket/cashChangesRules";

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

/** State codes are unique only within a country. */
export function wageTaxRegionKey(countryId: string, stateId: string): string {
  return JSON.stringify([countryId, stateId]);
}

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
function householdAfterTaxDemandMultiplier(effectiveTaxRate: number): number {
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

export interface WageWithholdingCloseInput {
  /** Real wages settled to each household wallet this turn (anchor units). */
  wagesPaidByWalletAnchor: ReadonlyMap<string, number>;
  walletMeta: ReadonlyMap<string, { countryId: string; stateId?: string }>;
  federalRatesByCountry: ReadonlyMap<string, { incomeTaxPct: number; payrollTaxPct: number }>;
  stateIncomeTaxByState: ReadonlyMap<string, number>;
  collectorOf: (countryId: string) => string | null;
  /** Mutable closing cash map (anchor units), updated in place to keep close balanced. */
  closingCash: Map<string, number>;
}

interface WageWithholdingCloseTransfer {
  reason: "household_wage_withholding";
  fromAccountId: string;
  toAccountId: string;
  amountAnchor: number;
}

export interface WageWithholdingCloseResult {
  transfers: WageWithholdingCloseTransfer[];
  /** Total real wage withholding collected per country (anchor units). */
  collectedByCountry: Record<string, number>;
  /** Federal income + payroll share per country (anchor units, swept to federal Treasury). */
  federalByCountry: Record<string, number>;
  /** State income tax share per country -> stateId (anchor units, swept to state budgets). */
  stateByCountryState: Record<string, Record<string, number>>;
  paid: number;
  shortfall: number;
}

/**
 * Computes real household wage withholding transfers at producer-market close.
 * Debits each household wallet's realized income + payroll tax from its closing
 * cash into the country's tax collection wallet so actual wallet cash and
 * Treasury cash move in exact double-entry conservation.
 */
export function computeFundedWageWithholdingClose(
  input: WageWithholdingCloseInput
): WageWithholdingCloseResult {
  const transfers: WageWithholdingCloseTransfer[] = [];
  const collectedByCountry: Record<string, number> = {};
  const federalByCountry: Record<string, number> = {};
  const stateByCountryState: Record<string, Record<string, number>> = {};
  let paid = 0;
  let shortfall = 0;

  const walletIds = [...input.wagesPaidByWalletAnchor.keys()].sort();
  for (const walletId of walletIds) {
    const wagesPaid = input.wagesPaidByWalletAnchor.get(walletId) ?? 0;
    if (!Number.isFinite(wagesPaid) || wagesPaid <= 0) continue;
    const meta = input.walletMeta.get(walletId);
    if (!meta) continue;
    const collectorId = input.collectorOf(meta.countryId);
    if (!collectorId) continue;

    const fed = input.federalRatesByCountry.get(meta.countryId) ?? {
      incomeTaxPct: 0,
      payrollTaxPct: 0,
    };
    const stateIncomePct = meta.stateId
      ? (input.stateIncomeTaxByState.get(wageTaxRegionKey(meta.countryId, meta.stateId)) ?? 0)
      : 0;
    const withheld = computeHouseholdTaxWithholding({
      grossWages: wagesPaid,
      federalIncomeTaxRatePct: fed.incomeTaxPct,
      stateIncomeTaxRatePct: stateIncomePct,
      payrollTaxRatePct: fed.payrollTaxPct,
    });
    const owed = withheld.totalWithheld;
    if (!(owed > 0)) continue;

    const available = Math.max(0, input.closingCash.get(walletId) ?? 0);
    // Rounding in a settled wage can leave a payment too small to represent
    // on the treasury balance. Keep it in the shortfall, never debit the wallet.
    const collectible = Math.min(available, owed);
    const paidAnchor = collectible < PRODUCER_CASH_SNAPSHOT_MIN_TOLERANCE ? 0 : collectible;
    if (owed > paidAnchor) shortfall += owed - paidAnchor;
    if (!(paidAnchor > 0)) continue;

    input.closingCash.set(walletId, available - paidAnchor);
    input.closingCash.set(collectorId, (input.closingCash.get(collectorId) ?? 0) + paidAnchor);
    transfers.push({
      reason: "household_wage_withholding",
      fromAccountId: walletId,
      toAccountId: collectorId,
      amountAnchor: paidAnchor,
    });

    // A wallet shortfall must never create a rounding remainder for a zero-rate state.
    const statePaid = paidAnchor * (withheld.stateIncomeWithheld / owed);
    const fedPaid = paidAnchor - statePaid;

    paid += paidAnchor;
    collectedByCountry[meta.countryId] = (collectedByCountry[meta.countryId] ?? 0) + paidAnchor;
    if (fedPaid > 0) {
      federalByCountry[meta.countryId] = (federalByCountry[meta.countryId] ?? 0) + fedPaid;
    }
    if (statePaid > 0 && meta.stateId) {
      const byState = (stateByCountryState[meta.countryId] ??= {});
      byState[meta.stateId] = (byState[meta.stateId] ?? 0) + statePaid;
    }
  }

  return {
    transfers,
    collectedByCountry,
    federalByCountry,
    stateByCountryState,
    paid,
    shortfall,
  };
}
