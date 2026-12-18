/** Named components of the existing signed treasury accrual, without new cash rules. */
import type { TreasuryAccrualReceipt } from "@/lib/db/types/budget";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  COUNTRY_CURRENCY_MAP,
  FOREX_ACTIVE_COUNTRIES,
  eraRateForCurrency,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import type { LedgerLeg } from "@/lib/ledger/types";

/** Cash and signed fiscal position overlap; mirror legs avoid counting two payments. */
export function fundedTreasuryPaymentLegs(input: {
  country: string;
  currency: string;
  amount: number;
  rate: number;
  signedPositionOwned: boolean;
  signedPositionAmount?: number;
  incoming?: boolean;
  reason?: string;
}): LedgerLeg[] {
  const { country, currency, amount, rate } = input;
  const signedAmount = input.signedPositionAmount ?? amount;
  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    !Number.isFinite(signedAmount) ||
    signedAmount < 0 ||
    !Number.isFinite(rate) ||
    rate <= 0
  )
    throw new Error("Invalid funded Treasury payment witness");
  const code = currency as CurrencyCode;
  const position = `government:${country}:${currency}`;
  const legs: LedgerLeg[] =
    amount > 0
      ? [
          {
            account: `government_cash:${country}:${currency}`,
            amount: -amount,
            currencyCode: code,
            anchorAmount: -amount / rate,
            role: "primary",
          },
          {
            account: position,
            amount,
            currencyCode: code,
            anchorAmount: amount / rate,
            role: "contra",
          },
        ]
      : [];
  if (input.signedPositionOwned && signedAmount > 0)
    legs.push(
      {
        account: position,
        amount: -signedAmount,
        currencyCode: code,
        anchorAmount: -signedAmount / rate,
        role: "primary",
      },
      {
        account: `sink:${input.reason ?? "bond_settlement"}:${currency}`,
        amount: signedAmount,
        currencyCode: code,
        anchorAmount: signedAmount / rate,
        role: "contra",
      }
    );
  return input.incoming
    ? legs.map((leg) => ({ ...leg, amount: -leg.amount, anchorAmount: -leg.anchorAmount }))
    : legs;
}

function treasuryAccrualReceipt(
  input: Omit<TreasuryAccrualReceipt, "cashDelta" | "components"> & {
    annualRevenue: number;
    annualPrimarySpending: number;
    debtService: number;
    enforcement: number;
  }
): TreasuryAccrualReceipt {
  const { annualRevenue, annualPrimarySpending, debtService, enforcement, ...context } = input;
  const revenue = annualRevenue / TURNS_PER_YEAR;
  const primarySpending = annualPrimarySpending / TURNS_PER_YEAR;
  const rawDelta = revenue - primarySpending - debtService - enforcement;
  // When every flow component is zero (for example a Cabinet-v2 country with no
  // debt service or enforcement cost), leave openingCash untouched instead of
  // fabricating whole-unit rounding drift on a fractional balance.
  const hasFlow =
    annualRevenue !== 0 || annualPrimarySpending !== 0 || debtService !== 0 || enforcement !== 0;
  // Preserve the existing operation order and whole-unit treasury rounding.
  const primaryPerTurn = (annualRevenue - annualPrimarySpending) / TURNS_PER_YEAR;
  const cashDelta = hasFlow
    ? Math.round(input.openingCash + primaryPerTurn - debtService - enforcement) - input.openingCash
    : 0;
  return {
    ...context,
    cashDelta,
    components: {
      revenue,
      primarySpending: -primarySpending,
      debtService: -debtService,
      enforcement: -enforcement,
      rounding: hasFlow ? cashDelta - rawDelta : 0,
    },
  };
}

/**
 * Reserve bank-held coupon cash from the aggregate debt-service receipt.
 * The second, journaled transfer debits the reserved amount after this receipt
 * lands, so the combined treasury movement remains the original gross slice.
 */
export function treasuryAccrualWithBankCouponReserve(
  input: Omit<TreasuryAccrualReceipt, "cashDelta" | "components" | "bankCouponPlan"> & {
    annualRevenue: number;
    annualPrimarySpending: number;
    debtService: number;
    enforcement: number;
  },
  couponReserveLocal: number
): TreasuryAccrualReceipt {
  const gross = treasuryAccrualReceipt(input);
  const reserve = Math.min(
    Math.max(0, -gross.components.debtService),
    Number.isFinite(couponReserveLocal) ? Math.max(0, couponReserveLocal) : 0
  );
  const components = {
    ...gross.components,
    debtService: gross.components.debtService + reserve,
  };
  const cashDelta = gross.cashDelta + reserve;
  return {
    ...gross,
    cashDelta,
    components: {
      ...components,
      rounding:
        cashDelta -
        components.revenue -
        components.primarySpending -
        components.debtService -
        components.enforcement,
    },
  };
}

export function treasuryAccrualLegs(
  countryId: string,
  receipt: TreasuryAccrualReceipt
): LedgerLeg[] {
  if (receipt.anchorRate === null)
    throw new Error("Unpriced treasury receipt cannot publish anchor legs");
  const legs: LedgerLeg[] = [];
  const reasons = {
    revenue: "fiscal_revenue",
    primarySpending: "fiscal_primary_spending",
    debtService: "fiscal_debt_service",
    enforcement: "fiscal_union_enforcement",
    rounding: "fiscal_cash_rounding",
  };
  for (const [key, amount] of Object.entries(receipt.components)) {
    if (amount === 0) continue;
    const currency = receipt.currencyCode;
    legs.push({
      account: `government:${countryId}:${currency}`,
      amount,
      currencyCode: currency,
      anchorAmount: amount / receipt.anchorRate,
      role: "primary",
    });
    legs.push({
      account: `${amount > 0 ? "mint" : "sink"}:${reasons[key as keyof typeof reasons]}:${currency}`,
      amount: -amount,
      currencyCode: currency,
      anchorAmount: -amount / receipt.anchorRate,
      role: "contra",
    });
  }
  return legs;
}

/** Native fiscal cash needs valuation, never a synthetic tradable FX quote. */
export function treasuryAnchorValuation(input: {
  countryId: string;
  currencyCode: CurrencyCode;
  preset: string;
  observedRate: number | undefined;
}): {
  anchorRate: number;
  anchorRateSource: "observed" | "authored_budget_only";
  anchorRatePreset: string;
} {
  const { countryId, currencyCode, preset, observedRate } = input;
  if (observedRate !== undefined) {
    if (Number.isFinite(observedRate) && observedRate > 0)
      return { anchorRate: observedRate, anchorRateSource: "observed", anchorRatePreset: preset };
  } else if (
    !FOREX_ACTIVE_COUNTRIES.includes(countryId as CountryId) &&
    COUNTRY_CURRENCY_MAP[countryId as CountryId] === currencyCode
  ) {
    const authored = eraRateForCurrency(currencyCode, preset);
    if (authored !== undefined && Number.isFinite(authored) && authored > 0)
      return {
        anchorRate: authored,
        anchorRateSource: "authored_budget_only",
        anchorRatePreset: preset,
      };
  }
  throw new Error(`Missing valid treasury-accrual exchange rate for ${currencyCode}`);
}
