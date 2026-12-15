import { computeStateDebtTerms } from "@/lib/politicalEconomy/rules/stateFiscalRules";

/** Regional borrowing is external financing, not tax revenue. */
export interface RegionalDebtLedger {
  principal: number;
  cash: number;
  annualInterest: number;
  interestRate: number;
  lastSettledTurn: number;
  borrowed: number;
  repaid: number;
  interestPaid: number;
  /** Deficit that could not be financed once the state reached its statutory debt ceiling. */
  unfundedShortfall?: number;
}

export const REGIONAL_DEBT_INTEREST_RATE = 0.05;

/**
 * Settlement runs in integer minor units: cents normally, whole units when a
 * region's balances are too large for cents to stay exact (a very rich region
 * can hold more than 90 trillion in local currency). An out-of-range value is a
 * RangeError so the caller can retry in whole units; a non-number is not.
 */
function minorUnits(value: number, scale: number): number {
  if (!Number.isFinite(value)) throw new Error("Regional financing amount is invalid");
  if (!Number.isSafeInteger(Math.round(value * scale)))
    throw new RangeError("Regional financing amount is outside the exact range");
  return Math.round(value * scale);
}

export function regionalDebtApprovalPenalty(principal: number, gdp: number): number {
  if (!Number.isFinite(principal) || !Number.isFinite(gdp) || principal <= 0 || gdp <= 0) return 0;
  return -Math.round(Math.min(25, (principal / gdp) * 10) * 10) / 10;
}

export function settleRegionalDebt(input: {
  previous?: RegionalDebtLedger;
  openingCash: number;
  annualRevenue: number;
  annualIncomeTax?: number;
  incomeTaxAlreadyPaid?: number;
  annualPrimarySpending: number;
  primarySpendingAlreadyPaid?: number;
  turn: number;
  turnsPerYear: number;
  stateAnnualGdp?: number;
  politicalEconomyV2Enabled?: boolean;
}): RegionalDebtLedger {
  if (
    !Number.isSafeInteger(input.turn) ||
    input.turn < 1 ||
    !Number.isSafeInteger(input.turnsPerYear) ||
    input.turnsPerYear < 1
  )
    throw new Error("Regional financing turn is invalid");
  if (input.previous && input.previous.lastSettledTurn >= input.turn) return input.previous;
  try {
    return settleAtScale(input, 100);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Too large for exact cents: settle in whole units instead.
    return settleAtScale(input, 1);
  }
}

function settleAtScale(
  input: Parameters<typeof settleRegionalDebt>[0],
  scale: number
): RegionalDebtLedger {
  const cents = (value: number) => minorUnits(value, scale);
  const openingCash = cents(input.openingCash);
  const principal = cents(input.previous?.principal ?? 0) + Math.max(0, -openingCash);
  if (!Number.isSafeInteger(principal))
    throw new RangeError("Regional debt principal is outside the exact range");
  if (principal < 0) throw new Error("Regional debt principal is invalid");
  const cash = Math.max(0, openingCash);
  const v2Terms =
    input.politicalEconomyV2Enabled === true &&
    typeof input.stateAnnualGdp === "number" &&
    Number.isFinite(input.stateAnnualGdp) &&
    input.stateAnnualGdp > 0
      ? computeStateDebtTerms({
          principal: principal / scale,
          stateAnnualGdp: input.stateAnnualGdp,
        })
      : null;
  const effectiveInterestRate = v2Terms ? v2Terms.annualInterestRate : REGIONAL_DEBT_INTEREST_RATE;
  const annualInterest = Math.round(principal * effectiveInterestRate);
  const interestPaid = Math.round(annualInterest / input.turnsPerYear);
  // Only the income-tax part of the estimate overlaps with the wallet receipts.
  const covered = input.incomeTaxAlreadyPaid
    ? Math.max(
        0,
        Math.min(
          cents(input.incomeTaxAlreadyPaid),
          Math.round(cents(input.annualIncomeTax ?? 0) / input.turnsPerYear)
        )
      )
    : 0;
  const revenue = Math.round(cents(input.annualRevenue) / input.turnsPerYear) - covered;
  const spending = Math.round(cents(input.annualPrimarySpending) / input.turnsPerYear);
  const paid = Math.min(
    Math.max(0, spending),
    Math.max(0, cents(input.primarySpendingAlreadyPaid ?? 0))
  );
  const operatingChange = revenue - (spending - paid) - interestPaid;
  const available = cash + operatingChange;
  if (!Number.isSafeInteger(operatingChange) || !Number.isSafeInteger(available))
    throw new RangeError("Regional cash settlement exceeds the supported range");
  const rawBorrow = Math.max(0, -available);
  let borrowed = rawBorrow;
  let unfundedShortfall = 0;
  if (v2Terms && Number.isFinite(v2Terms.borrowingCeiling)) {
    const ceilingUnits = cents(v2Terms.borrowingCeiling);
    const remainingRoom = Math.max(0, ceilingUnits - principal);
    borrowed = Math.min(rawBorrow, remainingRoom);
    unfundedShortfall = Math.max(0, rawBorrow - borrowed);
  }
  const repaid = Math.min(principal, Math.max(0, available));
  const closingPrincipal = principal + borrowed - repaid;
  const closingCash = Math.max(0, available - repaid);
  cents(closingPrincipal / scale);
  cents(closingCash / scale);
  return {
    principal: closingPrincipal / scale,
    cash: closingCash / scale,
    annualInterest: annualInterest / scale,
    interestRate: effectiveInterestRate,
    lastSettledTurn: input.turn,
    borrowed: borrowed / scale,
    repaid: repaid / scale,
    interestPaid: interestPaid / scale,
    ...(unfundedShortfall > 0 ? { unfundedShortfall: unfundedShortfall / scale } : {}),
  };
}
