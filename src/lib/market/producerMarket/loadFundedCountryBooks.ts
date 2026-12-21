/**
 * The funded country book a turn published, for country market views.
 *
 * Read by the turn engine's own id, `${worldEpoch}:${turn}` (see
 * fundedProducerTurn), never by sorting on `turn`: the collection has no
 * `turn` index. `turn` is the commodity price rows' turn, so the book always
 * belongs to the prices it is shown beside. Null when the world has no epoch,
 * the turn settled no funded market, or the book stage was off.
 */
import type { Db } from "mongodb";
import type { FundedCountryBookRow } from "./fundedBookRules";
import {
  overlayFundedNationalBalances,
  fundedCountryMarketsByCommodity,
  priceRowsTurn,
  type FundedBooksForTurn,
  type WithNationalBalanceSource,
} from "./fundedCountryViewRules";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";

async function resolveWorldEpochId(db: Db, worldEpochId?: string | null): Promise<string | null> {
  if (worldEpochId) return worldEpochId;
  return (
    (await gameStateCollection(db).findOne({ _id: "current" }, { projection: { worldEpochId: 1 } }))
      ?.worldEpochId ?? null
  );
}

export async function loadFundedCountryBooks(
  db: Db,
  turn: number | null | undefined,
  worldEpochId?: string | null
): Promise<FundedBooksForTurn | null> {
  if (typeof turn !== "number" || !Number.isFinite(turn)) return null;
  const epoch = await resolveWorldEpochId(db, worldEpochId);
  if (!epoch) return null;
  const doc = await producerMarketOutcomesCollection<{
    _id: string;
    books?: FundedCountryBookRow[];
    regionalGovernmentPurchases?:
      import("./regionalGovernmentPurchases").RegionalGovernmentPurchases | null;
  }>(db).findOne(
    { _id: `${epoch}:${turn}` },
    { projection: { books: 1, regionalGovernmentPurchases: 1 } }
  );
  return doc?.books && doc.books.length > 0
    ? { turn, rows: doc.books, regionalGovernmentPurchases: doc.regionalGovernmentPurchases }
    : null;
}

/**
 * Price rows with national supply and demand taken from the funded book of
 * their turn when one exists. Each row says which source it carries.
 */
export async function withFundedNationalBalances<
  T extends {
    commodity: string;
    turn?: number;
    nationalSupply?: Record<string, number>;
    nationalDemand?: Record<string, number>;
  },
>(
  db: Db,
  prices: readonly T[],
  worldEpochId?: string | null
): Promise<WithNationalBalanceSource<T>[]> {
  const books = await loadFundedCountryBooks(db, priceRowsTurn(prices), worldEpochId);
  const byCommodity = books ? fundedCountryMarketsByCommodity(books.rows) : new Map();
  return prices.map((p) => overlayFundedNationalBalances(p, books, byCommodity));
}

/** World supply and demand of one good on one turn: its country books summed. */
export interface WorldBookTotals {
  supply: number;
  demand: number;
}

/**
 * World supply and demand per good and turn, each the sum of that turn's
 * funded country books (the traded market, background economy included), on
 * the books' daily basis. Keyed `${commodity}:${turn}`; turns without a funded
 * book are absent, so callers keep their stored figure for those.
 */
export async function loadWorldBookTotals(
  db: Db,
  input: {
    commodities: readonly string[];
    fromTurn: number;
    toTurn: number;
    worldEpochId?: string | null;
  }
): Promise<Map<string, WorldBookTotals>> {
  const out = new Map<string, WorldBookTotals>();
  if (input.commodities.length === 0 || !(input.toTurn >= input.fromTurn)) return out;
  const epoch = await resolveWorldEpochId(db, input.worldEpochId);
  if (!epoch) return out;
  const ids: string[] = [];
  for (let t = input.fromTurn; t <= input.toTurn; t++) ids.push(`${epoch}:${t}`);
  const rows = await producerMarketOutcomesCollection(db)
    .aggregate<{ _id: { turn: number; commodity: string }; supply: number; demand: number }>([
      { $match: { _id: { $in: ids } } },
      {
        $project: {
          turn: 1,
          books: {
            $filter: {
              input: { $ifNull: ["$books", []] },
              as: "b",
              cond: { $in: ["$$b.commodity", [...input.commodities]] },
            },
          },
        },
      },
      { $unwind: "$books" },
      {
        $group: {
          _id: { turn: "$turn", commodity: "$books.commodity" },
          supply: { $sum: { $max: [0, { $ifNull: ["$books.supply", 0] }] } },
          demand: {
            $sum: {
              $max: [
                0,
                {
                  $subtract: [
                    {
                      $max: [
                        0,
                        { $ifNull: ["$books.requested", { $ifNull: ["$books.demand", 0] }] },
                      ],
                    },
                    { $max: [0, { $ifNull: ["$books.spilloverRequested", 0] }] },
                  ],
                },
              ],
            },
          },
        },
      },
    ])
    .toArray();
  for (const r of rows)
    out.set(`${r._id.commodity}:${r._id.turn}`, { supply: r.supply, demand: r.demand });
  return out;
}

/** Supply totals for one scope (global or a single country), on the books' daily basis. */
export interface ScopedBookSupplyTotals {
  supply: number;
  corporateSupply: number | null;
}

/**
 * Total and corporate supply per good and turn from funded country books,
 * optionally scoped to a single country. Keyed `${commodity}:${turn}`.
 */
export async function loadScopedBookSupplyTotals(
  db: Db,
  input: {
    commodities: readonly string[];
    turns: readonly number[];
    countryId?: string | null;
    worldEpochId?: string | null;
  }
): Promise<Map<string, ScopedBookSupplyTotals>> {
  const out = new Map<string, ScopedBookSupplyTotals>();
  if (input.commodities.length === 0 || input.turns.length === 0) return out;
  const epoch = await resolveWorldEpochId(db, input.worldEpochId);
  if (!epoch) return out;

  const uniqueTurns = [...new Set(input.turns)];
  const ids = uniqueTurns.map((t) => `${epoch}:${t}`);
  const commodityList = [...input.commodities];
  const bookCond = input.countryId
    ? {
        $and: [
          { $in: ["$$b.commodity", commodityList] },
          { $eq: ["$$b.countryId", input.countryId] },
        ],
      }
    : { $in: ["$$b.commodity", commodityList] };

  const rows = await producerMarketOutcomesCollection(db)
    .aggregate<{
      _id: { turn: number; commodity: string };
      supply: number;
      corporateSupply: number;
      attributedCount: number;
    }>([
      { $match: { _id: { $in: ids } } },
      {
        $project: {
          turn: 1,
          books: {
            $filter: {
              input: { $ifNull: ["$books", []] },
              as: "b",
              cond: bookCond,
            },
          },
        },
      },
      { $unwind: "$books" },
      {
        $group: {
          _id: { turn: "$turn", commodity: "$books.commodity" },
          supply: { $sum: { $max: [0, { $ifNull: ["$books.supply", 0] }] } },
          corporateSupply: { $sum: { $max: [0, { $ifNull: ["$books.supplyBy.company", 0] }] } },
          attributedCount: {
            $sum: {
              $cond: [{ $eq: [{ $type: "$books.supplyBy" }, "object"] }, 1, 0],
            },
          },
        },
      },
    ])
    .toArray();

  for (const r of rows) {
    out.set(`${r._id.commodity}:${r._id.turn}`, {
      supply: r.supply,
      corporateSupply: r.attributedCount > 0 ? r.corporateSupply : null,
    });
  }
  return out;
}
