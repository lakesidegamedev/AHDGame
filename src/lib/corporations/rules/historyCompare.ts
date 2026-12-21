import type { CurrencyCode } from "@/lib/constants/currencyCodes";

export interface CorpHistoryComparePoint {
  turn: number;
  sharePrice: number;
  marketCap: number;
  liquidCapital: number;
  revenue: number;
  income: number;
  incomeIsEstimated?: boolean;
  perTurnBondCouponIncome?: number;
  perTurnBondDragOnNetIncome?: number;
  dividendIncomeReceived?: number;
  bondCouponFxFees?: number;
  settledBondCouponIncome?: number;
  settledBondInterestPaid?: number;
  settledBankLoanInterestPaid?: number;
  settledImfInterestPaid?: number;
  settledImfInterestReceived?: number;
  settledImfPrincipalPaid?: number;
  settledImfPrincipalReceived?: number;
  imfSettlementUnavailable?: boolean;
  currencyCode?: CurrencyCode;
  fxRateAtWrite?: number;
}

export interface CorporationHistoryCompareData {
  /** Deduped per-turn points, ascending by turn (most-recent N). */
  points: CorpHistoryComparePoint[];
  /** Representative currency (latest snapshot's) for formatting the table. */
  currencyCode?: CurrencyCode;
}

export type SnapshotMetricKey = "revenue" | "income" | "marketCap" | "sharePrice" | "liquidCapital";

export interface SnapshotMetricDef {
  key: SnapshotMetricKey;
  label: string;
  /** "money" -> compact currency formatting; "price" -> share-price precision. */
  format: "money" | "price";
  description: string;
}

/**
 * The five headline metrics, in table row order. A rise is "good" for all five
 * (higher revenue / income / market cap / share price / cash reserves), so the
 * delta coloring never inverts.
 */
export const SNAPSHOT_COMPARE_METRICS: readonly SnapshotMetricDef[] = [
  {
    key: "revenue",
    label: "Revenue / turn",
    format: "money",
    description: "Operating revenue booked per turn.",
  },
  {
    key: "income",
    label: "Retained income / turn",
    format: "money",
    description: "Retained income per turn after costs, tax, and dividends.",
  },
  {
    key: "marketCap",
    label: "Market cap",
    format: "money",
    description: "Share price times shares outstanding.",
  },
  {
    key: "sharePrice",
    label: "Share price",
    format: "price",
    description: "Quoted stock price.",
  },
  {
    key: "liquidCapital",
    label: "Liquid capital",
    format: "money",
    description: "Cash reserves on hand.",
  },
];

export interface SnapshotDelta extends SnapshotMetricDef {
  /** Turn-A value (anchor). */
  then: number;
  /** Turn-B value (anchor). */
  now: number;
  /** now - then (anchor). */
  delta: number;
  /** Percent change vs `then`; null when `then` is 0 (no baseline). */
  pctDelta: number | null;
}

/**
 * Reduce a compare point to its five metrics normalized to anchor units using
 * the supplied `toAnchor` converter.
 */
export function toAnchorMetricMap(
  point: CorpHistoryComparePoint,
  toAnchor: (val: number, code?: string, fxRateAtWrite?: number) => number
): Record<SnapshotMetricKey, number> {
  const conv = (v: number) => toAnchor(v, point.currencyCode, point.fxRateAtWrite);
  return {
    revenue: conv(point.revenue),
    income: conv(point.income),
    marketCap: conv(point.marketCap),
    sharePrice: conv(point.sharePrice),
    liquidCapital: conv(point.liquidCapital),
  };
}

/**
 * Compute per-metric deltas between two anchor-normalized metric maps (turn A -> turn B).
 */
export function computeSnapshotDeltas(
  fromAnchor: Record<SnapshotMetricKey, number>,
  toAnchor: Record<SnapshotMetricKey, number>
): SnapshotDelta[] {
  return SNAPSHOT_COMPARE_METRICS.map((m) => {
    const then = fromAnchor[m.key];
    const now = toAnchor[m.key];
    const delta = now - then;
    const pctDelta = then !== 0 ? (delta / Math.abs(then)) * 100 : null;
    return { ...m, then, now, delta, pctDelta };
  });
}
