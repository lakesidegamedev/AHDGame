/**
 * Normalises linearly tapered 24-turn savings ledger flows into a bounded pressure signal.
 *
 * Uses an "effective stock" denominator so tiny reported balances do not blow up the ratio,
 * and tapers older turns linearly to zero so large flows fade smoothly instead of cliff-dropping.
 */

/** Minimum denominator (local currency) to avoid micro-noise. */
export const SAVINGS_STOCK_DENOMINATOR_FLOOR = 5_000_000;

/** Gross flow (deposits + withdrawals) contributes at least this fraction to the denominator. */
const GROSS_FLOW_DENOM_WEIGHT = 0.25;

/** Tapered lookback window (turns): weight decays linearly from 1 at age 0 to 0 at age 24. */
const SAVINGS_FLOW_WINDOW_TURNS = 24;

/**
 * Shared MongoDB aggregation pipeline for linearly tapered savings deposit/withdrawal flows.
 * Pass `countryId` for a single currency jurisdiction, or omit to group all jurisdictions.
 */
export function buildSavingsFlowPipeline(
  currentTurn: number,
  countryId?: string
): Record<string, unknown>[] {
  const match: Record<string, unknown> = {
    type: { $in: ["deposit", "withdraw"] },
    turn: { $gt: currentTurn - SAVINGS_FLOW_WINDOW_TURNS },
  };
  if (countryId) match.countryId = countryId;

  const weightedAmount = {
    $multiply: [
      { $ifNull: ["$amount", 0] },
      {
        $max: [
          0,
          {
            $min: [
              1,
              {
                $subtract: [
                  1,
                  {
                    $divide: [
                      { $subtract: [currentTurn, { $ifNull: ["$turn", currentTurn] }] },
                      SAVINGS_FLOW_WINDOW_TURNS,
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  return [
    { $match: match },
    {
      $group: {
        _id: countryId ? { type: "$type" } : { countryId: "$countryId", type: "$type" },
        total: { $sum: weightedAmount },
      },
    },
  ];
}

/**
 * @param netFlow withdrawals minus deposits over the window (same currency as balance)
 * @param grossFlow deposits plus withdrawals (>= |netFlow|)
 * @param reportedStock point-in-time national savings total from central bank
 * @returns clamped ratio in [-1, 1] for inflation math; multiply by 100 for display as %
 */
export function savingsFlowPressureRatio(
  netFlow: number,
  grossFlow: number,
  reportedStock: number
): number {
  const churnFloor = grossFlow > 0 ? grossFlow * GROSS_FLOW_DENOM_WEIGHT : 0;
  const denom = Math.max(reportedStock, SAVINGS_STOCK_DENOMINATOR_FLOOR, churnFloor);
  if (denom <= 0) return 0;
  const raw = netFlow / denom;
  return Math.max(-1, Math.min(1, raw));
}
