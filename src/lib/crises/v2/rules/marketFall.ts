import { TURNS_PER_DAY } from "@/lib/constants/turnTime";

/** Half a game year: the high a crash is measured from. */
export const MARKET_HIGH_WINDOW_TURNS = TURNS_PER_DAY;
/** Falls up to this size, in percent, are ordinary market swings. */
export const NORMAL_MARKET_FALL_PCT = 20;
/** Below this share of GDP a stock market is too small to shake the country. */
export const MIN_MARKET_SHARE_OF_GDP = 0.02;

export interface MarketPoint {
  turn: number;
  marketIndex: number;
  /** In anchor currency. */
  marketCap: number;
}

/**
 * How far the market stands below its recent high, in points beyond a normal swing.
 * Null when the market is too small to matter or has no usable history.
 */
export function marketFallGap(points: readonly MarketPoint[], gdpAnchor: number): number | null {
  const usable = points.filter((p) => p.marketIndex > 0 && p.marketCap > 0);
  if (usable.length < 2 || !(gdpAnchor > 0)) return null;
  const latest = usable.reduce((a, b) => (b.turn > a.turn ? b : a));
  const high = usable.reduce((a, b) => (b.marketIndex > a.marketIndex ? b : a));
  // Sized at the high, so a market does not stop counting because it crashed.
  if (high.marketCap / gdpAnchor < MIN_MARKET_SHARE_OF_GDP) return null;
  return (1 - latest.marketIndex / high.marketIndex) * 100 - NORMAL_MARKET_FALL_PCT;
}
