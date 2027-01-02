/** Record actual corporate coupon credits, charges and fees after the payout pass. */
import type { Db } from "mongodb";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import type { MoneyMoveRecordLeg } from "@/lib/banking/moneyMove";

export async function recordBondCouponFees(
  db: Db,
  turn: number,
  fees: ReadonlyMap<string, number>,
  legacyIncome: ReadonlyMap<string, number>,
  issuerCosts: ReadonlyMap<string, number>
) {
  const [rows, funded] = await Promise.all([
    corporationHistoryCollection(db)
      .find(
        { turn },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            currencyCode: 1,
            fxRateAtWrite: 1,
            bondCouponFxFees: 1,
            settledBondCouponIncome: 1,
            settledBondInterestPaid: 1,
            perTurnBondCouponIncome: 1,
            perTurnBondDragOnNetIncome: 1,
            perTurnBondInterestExpense: 1,
          },
        }
      )
      .toArray(),
    bankMoneyMovesCollection<{
      _id: string;
      hasUnapplied: boolean;
      corpLegs: MoneyMoveRecordLeg[];
    }>(db)
      .aggregate([
        {
          $match: {
            turn,
            status: { $in: ["applied", "partial"] },
            kind: {
              $in: ["sovereign_coupon_funded_payout", "sovereign_coupon_funded_batch_payout"],
            },
          },
        },
        {
          $project: {
            _id: 1,
            hasUnapplied: {
              $in: [
                false,
                {
                  $map: {
                    input: { $ifNull: ["$legs", []] },
                    as: "l",
                    in: { $ifNull: ["$$l.applied", false] },
                  },
                },
              ],
            },
            corpLegs: {
              $filter: {
                input: { $ifNull: ["$legs", []] },
                as: "l",
                cond: {
                  $and: [
                    { $eq: ["$$l.collection", "corporations"] },
                    { $in: ["$$l.path", ["liquidCapital", "bankCharter.cashReserves"]] },
                  ],
                },
              },
            },
          },
        },
      ])
      .toArray(),
  ]);
  const income = new Map(legacyIncome);
  const incomplete = new Set<string>();
  for (const receipt of funded)
    if (receipt.hasUnapplied)
      for (const leg of receipt.corpLegs ?? []) {
        incomplete.add(String(leg.filter?._id));
      }
  for (const receipt of funded)
    for (const leg of receipt.corpLegs ?? []) {
      if (!leg.applied || leg.kind !== "credit") continue;
      const id = String(leg.filter?._id);
      const rate = leg.valuation?.localPerAnchor;
      if (!(typeof rate === "number" && Number.isFinite(rate) && rate > 0))
        throw new Error("Corporate coupon receipt has no frozen valuation");
      income.set(id, (income.get(id) ?? 0) + leg.amount / rate);
    }
  const ops = rows.flatMap((row) => {
    const rate = row.currencyCode ? row.fxRateAtWrite : 1;
    if (!(typeof rate === "number" && Number.isFinite(rate) && rate > 0)) return [];
    const id = row.corporationId.toHexString();
    if (incomplete.has(id)) return [];
    const fee = fees.get(id) ?? 0;
    const couponIncome = income.get(id) ?? 0;
    const interestPaid = issuerCosts.get(id) ?? 0;
    // Explicit zero suppresses estimated coupon income or expense in history.
    if (
      !fee &&
      !couponIncome &&
      !interestPaid &&
      !row.bondCouponFxFees &&
      !row.settledBondCouponIncome &&
      !row.settledBondInterestPaid &&
      !row.perTurnBondCouponIncome &&
      !row.perTurnBondDragOnNetIncome &&
      !row.perTurnBondInterestExpense
    )
      return [];
    const settled = {
      bondCouponFxFees: fee * rate,
      settledBondCouponIncome: couponIncome * rate,
      settledBondInterestPaid: interestPaid * rate,
    };
    if (
      row.bondCouponFxFees === settled.bondCouponFxFees &&
      row.settledBondCouponIncome === settled.settledBondCouponIncome &&
      row.settledBondInterestPaid === settled.settledBondInterestPaid
    )
      return [];
    return [
      {
        updateOne: {
          filter: { _id: row._id, turn },
          update: { $set: settled },
        },
      },
    ];
  });
  if (ops.length) await corporationHistoryCollection(db).bulkWrite(ops, { ordered: false });
}
