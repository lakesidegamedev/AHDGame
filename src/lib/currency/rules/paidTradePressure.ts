import { TRADE_BALANCE_PRESSURE_MAX } from "@/lib/world/macro/rules/foreignPolicy";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";

/** One country's settled cross-border sales and purchases in one turn, in anchor units. */
export interface PaidTrade {
  sold: number;
  bought: number;
}

/** Pressure per unit of (paid trade balance / GDP): a 5% of GDP deficit reads as -0.2. */
const BALANCE_TO_PRESSURE = 4;
/** Weight of the newest turn. A turn is an hour, so about a game day of payments counts. */
const SMOOTHING = 0.1;

const positive = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

/** Adds up what each country was paid by, and paid to, the rest of the world. */
export function paidTradeByCountry(
  sales: readonly { buyerCountry: string; sellerCountry: string; amount: number }[]
): Record<string, PaidTrade> {
  const out: Record<string, PaidTrade> = {};
  for (const { buyerCountry, sellerCountry, amount } of sales) {
    if (!buyerCountry || !sellerCountry || buyerCountry === sellerCountry) continue;
    (out[sellerCountry] ??= { sold: 0, bought: 0 }).sold += positive(amount);
    (out[buyerCountry] ??= { sold: 0, bought: 0 }).bought += positive(amount);
  }
  return out;
}

/**
 * Exchange-rate pressure from a country's paid trade balance as a share of its GDP.
 * Positive strengthens the currency. Keeps the prior reading when GDP is unusable.
 */
export function paidTradePressure(input: {
  trade: PaidTrade;
  /** Yearly GDP in anchor units. */
  gdpAnchor: number;
  prior: number | null | undefined;
}): number | null {
  const prior = input.prior != null && Number.isFinite(input.prior) ? input.prior : null;
  if (!(Number.isFinite(input.gdpAnchor) && input.gdpAnchor > 0)) return prior;
  const net = (positive(input.trade.sold) - positive(input.trade.bought)) * TURNS_PER_YEAR;
  const bound = (n: number) =>
    Math.max(-TRADE_BALANCE_PRESSURE_MAX, Math.min(TRADE_BALANCE_PRESSURE_MAX, n));
  const raw = bound((net / input.gdpAnchor) * BALANCE_TO_PRESSURE);
  return Math.round(bound((prior ?? 0) + (raw - (prior ?? 0)) * SMOOTHING) * 10_000) / 10_000;
}
