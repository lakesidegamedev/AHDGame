/**
 * Per-share dividend figures for investors.
 *
 * The pool is the number the income statement already reports, and the
 * denominator comes from `dividendShareBasis`, the same rule the turn uses to
 * pay holders. A 100,000 pool across a 1,000,000 share basis is 0.1 per share.
 * Plain numbers in, plain numbers out.
 */

/** Dividend per share, or 0 when there is no pool or no share to receive it. */
export function dividendPerShare(pool: number, denominator: number): number {
  if (!Number.isFinite(pool) || !Number.isFinite(denominator)) return 0;
  if (pool <= 0 || denominator <= 0) return 0;
  return pool / denominator;
}

export interface DividendPerShare {
  /** Shares that earn a dividend. */
  denominator: number;
  /** What one share earns at the current rate and forecast income, per day. */
  indicativePerDay: number;
  /** What one share earned from the engine's last real payout, per day. */
  lastTurnPerDay: number;
}

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

export function buildDividendPerShare(input: {
  /** Daily payout pool after the income cap, in the corporation's currency. */
  payoutPoolPerDay: number;
  /** Daily dividend the engine actually paid last turn, same currency. */
  paidLastTurnPerDay: number;
  /** `dividendShareBasis(...).denominator` for this corporation. */
  denominator: number;
}): DividendPerShare {
  return {
    denominator: input.denominator,
    indicativePerDay: round6(dividendPerShare(input.payoutPoolPerDay, input.denominator)),
    lastTurnPerDay: round6(dividendPerShare(input.paidLastTurnPerDay, input.denominator)),
  };
}
