import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

/** Interest accrues every turn but is credited to the savings balance once per quarter (12 turns). */
export const SAVINGS_CREDIT_INTERVAL_TURNS = TURNS_PER_YEAR / 4;

/**
 * Max share of a national savings pool a single account earns interest on
 * (carry-trade fix Phase 3). Interest accrues only on the lesser of the
 * account's balance and this fraction of the whole pool, so one actor cannot
 * become ~100% of a currency's savings and farm the entire pool's interest.
 * Only binds on accounts above the share; ordinary savers are unaffected.
 */
export const SAVINGS_POOL_SHARE_CAP = 0.25;

/**
 * The balance a single account earns interest on, given the whole national pool.
 * Caps at {@link SAVINGS_POOL_SHARE_CAP} of the pool. When the pool basis is
 * unknown/zero (no prior-turn stock yet) the full balance is eligible.
 */
export function interestEligibleBalance(balance: number, poolTotal: number): number {
  if (!(poolTotal > 0)) return balance;
  return Math.min(balance, SAVINGS_POOL_SHARE_CAP * poolTotal);
}

/** How many more turns until the next quarterly savings interest credit. */
export function turnsUntilSavingsCredit(currentTurn: number): number {
  return SAVINGS_CREDIT_INTERVAL_TURNS - (currentTurn % SAVINGS_CREDIT_INTERVAL_TURNS);
}

/**
 * Minimum real spread (percentage points) any savings account earns, applied
 * uniformly across every currency. A uniform floor confers no cross-currency
 * advantage, so it cannot be arbitraged — it only keeps low-real-rate currencies
 * from paying literally nothing.
 */
export const SAVINGS_REAL_RATE_FLOOR_PERCENT = 0.5;

/**
 * The savings APY a currency actually pays: half the REAL prime rate
 * (nominal prime − local inflation), floored at {@link SAVINGS_REAL_RATE_FLOOR_PERCENT}/2.
 *
 * Paying the real rate (not the raw nominal prime) is what closes the carry trade:
 * a currency with a high nominal prime also has high inflation, so its real spread —
 * and therefore its savings APY — is similar to everyone else's. Parking money in a
 * high-nominal-rate currency no longer yields a free real return.
 */
export function savingsApyPercent(
  primeRatePercent: number,
  inflationPercent: number,
  depositBonusPercent = 0
): number {
  if (!Number.isFinite(primeRatePercent) || primeRatePercent <= 0) return 0;
  const realRatePercent = Math.max(
    SAVINGS_REAL_RATE_FLOOR_PERCENT,
    primeRatePercent - inflationPercent
  );
  return realRatePercent / 2 + Math.max(0, depositBonusPercent);
}

/**
 * Per-turn interest on savings: APY = real-rate/2 (see {@link savingsApyPercent}),
 * accrual = simple / TURNS_PER_YEAR. primeRate and inflation are in percent points
 * (e.g. 5.25 for 5.25%). inflationPercent defaults to 0 (nominal) for callers that
 * pass an already-resolved rate; the turn accrual path passes live local inflation.
 */
export function computeSavingsInterestForTurn(
  balance: number,
  primeRatePercent: number,
  currencyCode: CurrencyCode,
  inflationPercent = 0,
  depositBonusPercent = 0
): number {
  return roundSavingsAmount(
    accrueSavingsInterestForTurn(balance, primeRatePercent, inflationPercent, depositBonusPercent),
    currencyCode
  );
}

export function accrueSavingsInterestForTurn(
  balance: number,
  primeRatePercent: number,
  inflationPercent = 0,
  depositBonusPercent = 0
): number {
  const apy = savingsApyPercent(primeRatePercent, inflationPercent, depositBonusPercent);
  return savingsAccrualAtApy(balance, apy);
}

/**
 * Same per-turn accrual as {@link computeSavingsInterestForTurn} when given the savings APY
 * (half of prime) instead of the prime rate.
 */
export function estimateSavingsAccrualFromApy(
  balance: number,
  savingsApyPercent: number,
  currencyCode: CurrencyCode
): number {
  return roundSavingsAmount(savingsAccrualAtApy(balance, savingsApyPercent), currencyCode);
}

/** Unsettled interest can accumulate below one payable currency unit. */
export function savingsAccrualAtApy(balance: number, apy: number): number {
  if (!Number.isFinite(balance) || balance <= 0 || !Number.isFinite(apy) || apy <= 0) return 0;
  const interest = balance * (apy / 100 / TURNS_PER_YEAR);
  return Number.isFinite(interest) ? interest : 0;
}

export function payableSavingsInterest(pending: unknown, currency: CurrencyCode): number {
  return typeof pending === "number" && Number.isFinite(pending) && pending > 0
    ? floorSavingsAmount(pending, currency)
    : 0;
}

/** Round interest/credits to whole yen or 2 decimal places for other currencies. */
export function roundSavingsAmount(amount: number, currencyCode: CurrencyCode): number {
  if (currencyCode === "JPY") {
    return Math.round(amount);
  }
  return Math.round(amount * 100) / 100;
}

/**
 * Floor a spendable balance to whole yen or cents without exceeding it.
 * Rounds first so binary noise (4.35 * 100 = 434.999...) does not drop a cent.
 */
export function floorSavingsAmount(amount: number, currencyCode: CurrencyCode): number {
  const rounded = roundSavingsAmount(amount, currencyCode);
  if (rounded <= amount + 1e-9) return rounded;
  return roundSavingsAmount(rounded - (currencyCode === "JPY" ? 1 : 0.01), currencyCode);
}
