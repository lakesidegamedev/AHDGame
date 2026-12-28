import type { Db, WithId } from "mongodb";
import type { StateBudget } from "@/lib/db/types/budget";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { State } from "@/lib/db/types/state";
import type { Subsidy } from "@/lib/db/types/subsidy";
import type { Tariff } from "@/lib/db/types/tariff";
import { loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { subsidiesCollection } from "@/lib/db/repositories/subsidies";

export type TurnStateProjection = Pick<
  State,
  "_id" | "name" | "countryId" | "sectorSpecializations" | "gdp"
>;
type TurnStateBudgetProjection = Pick<StateBudget, "_id" | "taxRates">;

export interface TurnReferenceData {
  commodityPrices: WithId<CommodityPrice>[];
  allStates: TurnStateProjection[];
  allTariffs: Tariff[];
  /** Active free-trade agreement country pairs (sorted "A|B") that zero out
   * tariffs between partners. See @/lib/tariffs/ftaOverrides. */
  activeFtaPairs: Set<string>;
  activeSubsidies: Subsidy[];
  exchangeRateDocs: ExchangeRate[];
  stateBudgetsForTax: TurnStateBudgetProjection[];
  centralBanks: CentralBank[];
}

// Reference data that is invariant within a single game turn. Loading the
// collections inline on every /api/corporations/[id]* request accounted for the
// bulk of the 11.9s p95 we saw in Sentry. Memoize per-turn and per-db at module
// scope: Fluid Compute reuses function instances across concurrent requests, so
// a burst of requests in the same turn shares one DB round-trip while separate
// test DB instances stay isolated.
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
const cache = createDbScopedCache<{ turn: number; promise: Promise<TurnReferenceData> }>();

export function peekTurnReferenceData(
  db: Db,
  currentTurn: number
): Promise<TurnReferenceData> | null {
  const existing = cache.peek(db);
  return existing && existing.turn === currentTurn ? existing.promise : null;
}

export function getTurnReferenceData(db: Db, currentTurn: number): Promise<TurnReferenceData> {
  const existing = cache.peek(db);
  if (existing && existing.turn === currentTurn) return existing.promise;

  const promise = loadTurnReferenceData(db).catch((err) => {
    // Drop the failed promise so the next request re-attempts the load instead
    // of serving the rejection forever.
    if (cache.peek(db)?.promise === promise) cache.delete(db);
    throw err;
  });
  cache.set(db, { turn: currentTurn, promise });
  return promise;
}

async function loadTurnReferenceData(db: Db): Promise<TurnReferenceData> {
  const [
    commodityPrices,
    allStates,
    allTariffs,
    activeSubsidies,
    exchangeRateDocs,
    stateBudgetsForTax,
    centralBanks,
  ] = await Promise.all([
    commodityPricesCollection(db).find({}).toArray(),
    statesCollection(db)
      .find({}, { projection: { _id: 1, name: 1, countryId: 1, sectorSpecializations: 1, gdp: 1 } })
      .toArray() as Promise<TurnStateProjection[]>,
    tariffsCollection(db).find({}).toArray(),
    subsidiesCollection(db).find({ active: true }).toArray(),
    exchangeRatesCollection(db).find({}).toArray(),
    stateBudgetsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            "taxRates.domesticCorporateTax": 1,
            "taxRates.foreignCorporateTax": 1,
            "taxRates.incomeTaxHigh": 1,
            "taxRates.incomeTax": 1,
          },
        }
      )
      .toArray() as Promise<TurnStateBudgetProjection[]>,
    centralBanksCollection(db).find({}).toArray(),
  ]);

  const activeFtaPairs = await loadActiveFtaPairs(db);

  return {
    commodityPrices,
    allStates,
    allTariffs,
    activeFtaPairs,
    activeSubsidies,
    exchangeRateDocs,
    stateBudgetsForTax,
    centralBanks,
  };
}
