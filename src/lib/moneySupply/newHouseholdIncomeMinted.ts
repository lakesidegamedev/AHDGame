/**
 * New household income minted, read from the money-move ledger: by currency,
 * on one turn and since the world began. The ledger is the record of money
 * actually created, so screens and the audit read it rather than the plan.
 */
import type { Db } from "mongodb";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import {
  HOUSEHOLD_SPENDING_POWER_KIND,
  NEW_HOUSEHOLD_INCOME_KIND,
} from "@/lib/market/producerMarket/liveFundingRules";

export interface MintedByCurrency {
  /** Minted on the given turn, local currency. */
  turn: number;
  /** Minted on every turn so far, local currency. */
  lifetime: number;
  /** Minted on the given turn, anchor currency. */
  turnAnchor: number;
}

export async function newHouseholdIncomeMinted(
  db: Db,
  turn: number,
  kind: string = NEW_HOUSEHOLD_INCOME_KIND
): Promise<Map<string, MintedByCurrency>> {
  const rows = await bankMoneyMovesCollection(db)
    .aggregate<{
      _id: string;
      lifetime: number;
      turn: number;
      turnAnchor: number;
    }>([
      { $match: { kind, status: "applied" } },
      // Expand only minted amounts. Preserve element order and the single
      // embedded document case supported by $unwind.
      {
        $project: {
          _id: 0,
          turn: 1,
          legs: {
            $filter: {
              input: { $cond: [{ $isArray: "$legs" }, "$legs", ["$legs"]] },
              as: "leg",
              cond: { $eq: ["$$leg.kind", "mint"] },
            },
          },
        },
      },
      { $unwind: "$legs" },
      {
        $group: {
          _id: "$legs.valuation.currencyCode",
          lifetime: { $sum: "$legs.amount" },
          turn: { $sum: { $cond: [{ $eq: ["$turn", turn] }, "$legs.amount", 0] } },
          turnAnchor: {
            $sum: {
              $cond: [
                { $eq: ["$turn", turn] },
                { $divide: ["$legs.amount", { $ifNull: ["$legs.valuation.localPerAnchor", 1] }] },
                0,
              ],
            },
          },
        },
      },
    ])
    .toArray();
  return new Map(
    rows.map((r) => [r._id, { turn: r.turn, lifetime: r.lifetime, turnAnchor: r.turnAnchor }])
  );
}

/** The spending power top-up minted, by currency, on the same terms. */
export function householdSpendingPowerMinted(
  db: Db,
  turn: number
): Promise<Map<string, MintedByCurrency>> {
  return newHouseholdIncomeMinted(db, turn, HOUSEHOLD_SPENDING_POWER_KIND);
}

/** Both household mint series in one bank-money-moves index scan. */
export async function householdMintedByCurrency(
  db: Db,
  turn: number
): Promise<{
  newHouseholdIncome: Map<string, MintedByCurrency>;
  spendingPower: Map<string, MintedByCurrency>;
}> {
  const rows = await bankMoneyMovesCollection(db)
    .aggregate<{
      _id: { kind: string; currencyCode: string };
      lifetime: number;
      turn: number;
      turnAnchor: number;
    }>([
      {
        $match: {
          kind: { $in: [NEW_HOUSEHOLD_INCOME_KIND, HOUSEHOLD_SPENDING_POWER_KIND] },
          status: "applied",
        },
      },
      {
        $project: {
          _id: 0,
          kind: 1,
          turn: 1,
          legs: {
            $filter: {
              input: { $cond: [{ $isArray: "$legs" }, "$legs", ["$legs"]] },
              as: "leg",
              cond: { $eq: ["$$leg.kind", "mint"] },
            },
          },
        },
      },
      { $unwind: "$legs" },
      {
        $group: {
          _id: { kind: "$kind", currencyCode: "$legs.valuation.currencyCode" },
          lifetime: { $sum: "$legs.amount" },
          turn: { $sum: { $cond: [{ $eq: ["$turn", turn] }, "$legs.amount", 0] } },
          turnAnchor: {
            $sum: {
              $cond: [
                { $eq: ["$turn", turn] },
                { $divide: ["$legs.amount", { $ifNull: ["$legs.valuation.localPerAnchor", 1] }] },
                0,
              ],
            },
          },
        },
      },
    ])
    .toArray();
  const newHouseholdIncome = new Map<string, MintedByCurrency>();
  const spendingPower = new Map<string, MintedByCurrency>();
  for (const row of rows) {
    const target =
      row._id.kind === NEW_HOUSEHOLD_INCOME_KIND
        ? newHouseholdIncome
        : row._id.kind === HOUSEHOLD_SPENDING_POWER_KIND
          ? spendingPower
          : undefined;
    if (!target) continue;
    target.set(row._id.currencyCode, {
      turn: row.turn,
      lifetime: row.lifetime,
      turnAnchor: row.turnAnchor,
    });
  }
  return { newHouseholdIncome, spendingPower };
}

/**
 * Single-turn slice of `newHouseholdIncomeMinted` for turn-time audits that
 * only need this turn's minted anchor total (avoids scanning every prior turn).
 */
export async function newHouseholdIncomeMintedForTurn(
  db: Db,
  turn: number,
  kind: string = NEW_HOUSEHOLD_INCOME_KIND
): Promise<Map<string, { turn: number; turnAnchor: number }>> {
  const rows = await bankMoneyMovesCollection(db)
    .aggregate<{
      _id: string;
      turn: number;
      turnAnchor: number;
    }>([
      { $match: { kind, status: "applied", turn } },
      { $project: { legs: 1 } },
      { $unwind: "$legs" },
      { $match: { "legs.kind": "mint" } },
      {
        $group: {
          _id: "$legs.valuation.currencyCode",
          turn: { $sum: "$legs.amount" },
          turnAnchor: {
            $sum: {
              $divide: ["$legs.amount", { $ifNull: ["$legs.valuation.localPerAnchor", 1] }],
            },
          },
        },
      },
    ])
    .toArray();
  return new Map(rows.map((r) => [r._id, { turn: r.turn, turnAnchor: r.turnAnchor }]));
}

/** Single-turn slice of `householdSpendingPowerMinted`. */
export function householdSpendingPowerMintedForTurn(
  db: Db,
  turn: number
): Promise<Map<string, { turn: number; turnAnchor: number }>> {
  return newHouseholdIncomeMintedForTurn(db, turn, HOUSEHOLD_SPENDING_POWER_KIND);
}
