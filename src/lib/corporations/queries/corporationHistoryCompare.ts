import { historySettlementUnavailable } from "@/lib/corporations/rules/historyFinancials";
import { realizedNetIncomePerTurn } from "@/lib/corporations/rules/historyFinancials";
import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import {
  SNAPSHOT_COMPARE_METRICS,
  computeSnapshotDeltas,
  toAnchorMetricMap,
  type CorpHistoryComparePoint,
  type CorporationHistoryCompareData,
  type SnapshotDelta,
  type SnapshotMetricDef,
  type SnapshotMetricKey,
} from "@/lib/corporations/rules/historyCompare";

export {
  SNAPSHOT_COMPARE_METRICS,
  computeSnapshotDeltas,
  toAnchorMetricMap,
  type CorpHistoryComparePoint,
  type CorporationHistoryCompareData,
  type SnapshotDelta,
  type SnapshotMetricDef,
  type SnapshotMetricKey,
};

/** Most-recent per-turn snapshots the compare selector loads. */
export const SNAPSHOT_COMPARE_MAX_POINTS = 500;

/**
 * Load a corporation's per-turn history reduced to the compare metrics — one row
 * per turn (last-written wins), the most-recent `limit` turns, ascending. This
 * is the "loads the corp's history rows" half of the feature; the diff between
 * two of these rows is done by {@link computeSnapshotDeltas}.
 */
export async function loadCorporationHistoryComparePoints(args: {
  db: Db;
  corporation: Pick<Corporation, "_id" | "liquidCurrencyCode">;
  limit?: number;
}): Promise<CorporationHistoryCompareData> {
  const { db, corporation, limit = SNAPSHOT_COMPARE_MAX_POINTS } = args;

  const points = await corporationHistoryCollection(db)
    .aggregate<CorpHistoryComparePoint>([
      { $match: { corporationId: corporation._id } },
      // One row per turn — keep the last-written snapshot for that turn (mirrors
      // the /history route's dedupe so a re-run turn doesn't double a point).
      { $sort: { turn: -1, createdAt: -1, _id: -1 } },
      { $group: { _id: "$turn", doc: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$doc" } },
      // Most-recent N turns, then present ascending for the turn selector.
      { $sort: { turn: -1 } },
      { $limit: Math.max(2, limit) },
      { $sort: { turn: 1 } },
      {
        $project: {
          _id: 0,
          turn: 1,
          sharePrice: 1,
          marketCap: 1,
          liquidCapital: 1,
          revenue: 1,
          income: 1,
          perTurnBondCouponIncome: 1,
          bondCouponFxFees: 1,
          settledBondCouponIncome: 1,
          settledBondInterestPaid: 1,
          settledBankLoanInterestPaid: 1,
          settledImfInterestPaid: 1,
          settledImfInterestReceived: 1,
          settledImfPrincipalPaid: 1,
          settledImfPrincipalReceived: 1,
          imfSettlementUnavailable: 1,
          perTurnBondDragOnNetIncome: 1,
          dividendIncomeReceived: 1,
          currencyCode: 1,
          fxRateAtWrite: 1,
        },
      },
    ])
    .toArray();

  const representative = points.length > 0 ? points[points.length - 1].currencyCode : undefined;
  return {
    points: points.map((point) => ({
      ...point,
      income: realizedNetIncomePerTurn(point),
      incomeIsEstimated: historySettlementUnavailable(point),
    })),
    currencyCode: representative ?? corporation.liquidCurrencyCode,
  };
}
