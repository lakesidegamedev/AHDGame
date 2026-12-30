/**
 * Funded build advice reads the latest compact settlement summary in the current
 * world. loadFundedBuildDemand exposes its source turn and scoped buyer demand.
 */
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { unwrapBoundDb } from "@/lib/db/sessionDbUnwrap";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type {
  FundedCountryBookRow,
  FundedRegionalBookRow,
} from "@/lib/market/producerMarket/fundedBookRules";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { fundedBuildDemand, indexFundedBuildBooks } from "./rules/fundedBuildDemand";
import { producerMarketOutcomesCollection } from "@/lib/db/repositories/producerMarketOutcomes";

type FundedBuildDemandResult = {
  turn: number;
  rows: (
    supply: Parameters<typeof fundedBuildDemand>[0]["supply"],
    stateId: string,
    countryId: string
  ) => ReturnType<typeof fundedBuildDemand>;
};

// Settled outcome docs for a given (worldEpochId, currentTurn) do not change within a turn.
const fundedDemandCache = createDbScopedCache<{
  key: string;
  promise: Promise<FundedBuildDemandResult | null>;
}>();

async function loadFundedBuildDemandUncached(
  db: Db,
  state: Pick<GameState, "currentTurn" | "worldEpochId">,
  includeCapEstimates: boolean
): Promise<FundedBuildDemandResult | null> {
  const doc = await producerMarketOutcomesCollection<{
    _id: string;
    turn: number;
    books?: FundedCountryBookRow[];
    regionalBuildBooks?: FundedRegionalBookRow[];
  }>(db).findOne(
    {
      _id: {
        $in: [
          `${state.worldEpochId}:${state.currentTurn}`,
          `${state.worldEpochId}:${state.currentTurn - 1}`,
        ],
      },
    },
    { sort: { turn: -1 }, projection: { turn: 1, books: 1, regionalBuildBooks: 1 } }
  );
  if (!doc) return null;
  const capPrices = includeCapEstimates
    ? await commodityPricesCollection(db)
        .find(
          { turn: doc.turn, buildDemandCapGap: { $exists: true } },
          { projection: { commodity: 1, buildDemandCapGap: 1 } }
        )
        .toArray()
    : [];
  const capGaps = new Map(capPrices.map((p) => [p.commodity, p.buildDemandCapGap!]));
  const countries = doc.books ?? [];
  const regions = doc.regionalBuildBooks;
  const bookIndex = indexFundedBuildBooks(countries, regions);

  return {
    turn: doc.turn,
    rows: (
      supply: Parameters<typeof fundedBuildDemand>[0]["supply"],
      stateId: string,
      countryId: string
    ) =>
      fundedBuildDemand({
        supply,
        stateId,
        countryId,
        countries,
        regions,
        bookIndex,
        regionalUnitScale: TURNS_PER_DAY,
        capGaps,
      }),
  };
}

/** One small indexed summary read, never decode full producer receipts on a page. */
export async function loadFundedBuildDemand(
  db: Db,
  observed?: Pick<GameState, "currentTurn" | "worldEpochId"> | null,
  includeCapEstimates = false
): Promise<FundedBuildDemandResult | null> {
  const state =
    observed ??
    (await (
      await getGameStateCollection(db)
    ).findOne({ _id: "current" }, { projection: { currentTurn: 1, worldEpochId: 1 } }));
  if (!state?.worldEpochId || typeof state.currentTurn !== "number") return null;

  const key = `${state.worldEpochId}:${state.currentTurn}:${includeCapEstimates ? "1" : "0"}`;
  // A read inside a transaction belongs to that transaction alone.
  if (unwrapBoundDb(db) !== db)
    return loadFundedBuildDemandUncached(db, state, includeCapEstimates);
  const existing = fundedDemandCache.peek(db);
  if (existing && existing.key === key) return existing.promise;

  const forget = () => {
    if (fundedDemandCache.peek(db)?.promise === promise) fundedDemandCache.delete(db);
  };
  const promise: Promise<FundedBuildDemandResult | null> = loadFundedBuildDemandUncached(
    db,
    state,
    includeCapEstimates
  ).then(
    (result) => {
      // Until this turn settles the read falls back to the last one. Do not keep that all turn.
      if (result?.turn !== state.currentTurn) forget();
      return result;
    },
    (err) => {
      forget();
      throw err;
    }
  );
  fundedDemandCache.set(db, { key, promise });
  return promise;
}
