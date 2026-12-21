/**
 * Dividend yield: what a share pays back per turn as a fraction of its price.
 *
 * The pool is income times the payout rate, capped at income, which is the same
 * cap the turn applies. Market rows report income per day, while a dividend is
 * paid once per turn, so the per-day pool is divided by TURNS_PER_DAY.
 *
 * Plain numbers in, plain numbers out. A missing or unusable input returns
 * null so a caller can hide the figure instead of printing a wrong 0%.
 */

import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";

/** Yield from a per-turn payout pool. Returns a fraction (0.05 = 5%), or null. */
export function yieldFromPayoutPool(input: {
  payoutPoolPerTurn: number;
  totalShares: number;
  sharePrice: number;
}): number | null {
  const { payoutPoolPerTurn, totalShares, sharePrice } = input;
  if (!Number.isFinite(payoutPoolPerTurn) || !Number.isFinite(totalShares)) return null;
  if (!Number.isFinite(sharePrice)) return null;
  if (payoutPoolPerTurn <= 0 || totalShares <= 0 || sharePrice <= 0) return null;
  return payoutPoolPerTurn / totalShares / sharePrice;
}

/** Yield from an income figure reported per day, the unit market rows use. */
export function dividendYieldPerTurn(input: {
  incomePerDay: number | null | undefined;
  dividendRate: number | null | undefined;
  totalShares: number | null | undefined;
  sharePrice: number | null | undefined;
}): number | null {
  const income = input.incomePerDay;
  const rate = input.dividendRate;
  const shares = input.totalShares;
  const price = input.sharePrice;
  if (typeof income !== "number" || typeof shares !== "number") return null;
  if (typeof price !== "number" || typeof rate !== "number") return null;
  if (!Number.isFinite(income) || !Number.isFinite(rate)) return null;
  if (income <= 0 || rate <= 0) return null;
  const poolPerDay = Math.min(income * (rate / 100), income);
  return yieldFromPayoutPool({
    payoutPoolPerTurn: poolPerDay / TURNS_PER_DAY,
    totalShares: shares,
    sharePrice: price,
  });
}
