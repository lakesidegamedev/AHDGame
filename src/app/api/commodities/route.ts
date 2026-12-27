import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { worldSupplyFigures } from "@/lib/commodities/worldSupplyRules";
import {
  commodityListRowPerTurn,
  withModeledNationalBuckets,
} from "@/lib/commodities/perTurnUnits";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { withFundedNationalBalances } from "@/lib/market/producerMarket/loadFundedCountryBooks";
import {
  countryCommodityViewBalance,
  fundedReachableBookEntries,
  worldFundedMarket,
  type WithNationalBalanceSource,
} from "@/lib/market/producerMarket/fundedCountryViewRules";
import { handleRouteError } from "@/lib/api/errors";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import { getCountryForExchange } from "@/lib/stockExchange/rules/exchangeRegistry";
import { groupStatesByCountry } from "@/lib/commodity-map/commodityRegionMappings";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  COMMODITY_TYPES,
  COMMODITY_LABELS,
  COMMODITY_ICONS,
  COMMODITY_COLORS,
  COMMODITY_BASE_PRICES,
  COMMODITY_UNITS,
} from "@/lib/constants/commodities";
import { computeRollingAnnualizedPercentChange } from "@/lib/utils/rollingAnnualizedChange";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { stateShortage } from "@/lib/market/rules/stateShortage";
import { loadReachableBooks, reachableBooksFor } from "@/lib/trade/queries/loadReachableBooks";
import { statesCollection } from "@/lib/db/repositories/states";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { fundedPriceCeiling } from "@/lib/market/fundedPriceClamp";
import { resolvePriceCapBasis } from "@/lib/market/priceCapBasis";

const COMMODITIES_CACHE_TTL_MS = 30_000;
const COMMODITIES_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=60";

interface MemoizedJsonResponse {
  body: string;
  etag: string;
}

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const MAX_COMMODITIES_ENTRIES = 64;
const commoditiesCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<MemoizedJsonResponse> }>(
      MAX_COMMODITIES_ENTRIES
    )
);

export function resetCommoditiesCacheForTests(db?: Db): void {
  if (db) commoditiesCache.delete(db);
  else commoditiesCache.clear();
}

function memoizeJson(payload: unknown): MemoizedJsonResponse {
  const body = JSON.stringify(payload);
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  return { body, etag };
}

function sendMemoizedJson(
  request: Request,
  entry: MemoizedJsonResponse,
  cacheControl: string
): NextResponse {
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch === entry.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: { ETag: entry.etag, "Cache-Control": cacheControl },
    });
  }
  return new NextResponse(entry.body, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ETag: entry.etag,
      "Cache-Control": cacheControl,
    },
  });
}

async function computeCommoditiesPayload(
  db: Db,
  exchange: string | undefined,
  scopeFull: boolean
): Promise<MemoizedJsonResponse> {
  const gameState = await gameStateCollection<{
    _id: string;
    currentTurn?: number;
    worldEpochId?: string;
  }>(db).findOne({ _id: "current" }, { projection: { _id: 1, currentTurn: 1, worldEpochId: 1 } });
  const currentTurn = gameState?.currentTurn ?? 1;
  // Per-country reachable books. Only the scope=full payload carries them; null
  // on a world that has not run a turn with reachable books.
  const reachableBooks = scopeFull ? await loadReachableBooks(db) : null;
  const targetTurn = Math.max(1, currentTurn - TURNS_PER_YEAR);
  const target24hTurn = Math.max(1, currentTurn - 24);

  const [rawPrices, priorPrices, annualHistory, oldest, history24h, ceilingConfig, allStates] =
    await Promise.all([
      commodityPricesCollection(db).find({}).toArray(),
      commodityPriceHistoryCollection(db)
        .find({ commodity: { $in: COMMODITY_TYPES }, turn: currentTurn - 1 })
        .project<Pick<CommodityPriceHistory, "commodity" | "globalPrice" | "turn">>({
          commodity: 1,
          globalPrice: 1,
          turn: 1,
          _id: 0,
        })
        .toArray(),
      commodityPriceHistoryCollection(db)
        .aggregate<{ _id: string; turn: number; globalPrice: number }>([
          { $match: { turn: { $lte: targetTurn } } },
          { $project: { _id: 0, commodity: 1, turn: 1, globalPrice: 1 } },
          { $sort: { commodity: 1, turn: -1 } },
          {
            $group: {
              _id: "$commodity",
              turn: { $first: "$turn" },
              globalPrice: { $first: "$globalPrice" },
            },
          },
        ])
        .toArray(),
      commodityPriceHistoryCollection(db)
        .aggregate<{ _id: string; turn: number; globalPrice: number }>([
          { $match: { turn: { $lte: currentTurn } } },
          { $project: { _id: 0, commodity: 1, turn: 1, globalPrice: 1 } },
          { $sort: { commodity: 1, turn: 1 } },
          {
            $group: {
              _id: "$commodity",
              turn: { $first: "$turn" },
              globalPrice: { $first: "$globalPrice" },
            },
          },
        ])
        .toArray(),
      commodityPriceHistoryCollection(db)
        .aggregate<{ _id: string; turn: number; globalPrice: number }>([
          { $match: { turn: { $lte: target24hTurn } } },
          { $project: { _id: 0, commodity: 1, turn: 1, globalPrice: 1 } },
          { $sort: { commodity: 1, turn: -1 } },
          {
            $group: {
              _id: "$commodity",
              turn: { $first: "$turn" },
              globalPrice: { $first: "$globalPrice" },
            },
          },
        ])
        .toArray(),
      // The funded price ceiling is a multiple of each good's base price.
      gameConfigCollection(db).findOne({ _id: "default" } as Record<string, unknown>, {
        projection: { producerPriceMaxMultiplier: 1, commodityNominalPriceIndex: 1 },
      }),
      // Build state -> countryId lookup for exchange filtering.
      statesCollection(db)
        .find({})
        .project<{ _id: string; countryId: string }>({ _id: 1, countryId: 1 })
        .toArray(),
    ]);
  const configuredCeiling = ceilingConfig?.producerPriceMaxMultiplier;
  // The turn clamps against base x the shared nominal price index, not the
  // bare base, so the reported ceiling carries the same index.
  const nominalIndex = ceilingConfig?.commodityNominalPriceIndex;
  const priceNominalIndex =
    typeof nominalIndex === "number" && Number.isFinite(nominalIndex) && nominalIndex > 0
      ? nominalIndex
      : 1;
  const pricePace = { maxMultiplier: configuredCeiling };
  const priceCapBasis = resolvePriceCapBasis(ceilingConfig);

  // Filter state data by exchange if specified
  const exchangeCountry = exchange ? getCountryForExchange(exchange) : undefined;

  // Country figures read the funded country book of the prices' turn when
  // there is one: stored nationalDemand misses buyers with no state (public,
  // military and investment orders). See fundedCountryViewRules.
  // Always read: the world totals are the sum of the country books.
  const prices: WithNationalBalanceSource<CommodityPrice>[] = await withFundedNationalBalances(
    db,
    rawPrices,
    gameState?.worldEpochId
  );

  const priceMap = new Map(prices.map((p) => [p.commodity, p]));
  const previousTurnPriceByCommodity = new Map(priorPrices.map((p) => [p.commodity, p]));
  const historyAtOrBeforeTargetByCommodity = new Map(
    annualHistory.map((h) => [h._id, { turn: h.turn, globalPrice: h.globalPrice }])
  );
  const oldestHistoryByCommodity = new Map(
    oldest.map((h) => [h._id, { turn: h.turn, globalPrice: h.globalPrice }])
  );
  const history24hByCommodity = new Map(
    history24h.map((h) => [h._id, { turn: h.turn, globalPrice: h.globalPrice }])
  );

  const stateCountryMap = new Map(allStates.map((s) => [s._id, s.countryId]));

  const isRelevantState = (stateId: string) => {
    if (!exchangeCountry) return true;
    return stateCountryMap.get(stateId) === exchangeCountry;
  };

  const commodities = COMMODITY_TYPES.map((commodity) => {
    const data = priceMap.get(commodity);
    const world = data?.fundedCountryBooks ? worldFundedMarket(data.fundedCountryBooks) : null;
    const basePrice = data?.basePrice ?? COMMODITY_BASE_PRICES[commodity];

    const exchangeBalance =
      data && exchangeCountry
        ? countryCommodityViewBalance(data, exchangeCountry, stateCountryMap)
        : null;
    let stateSupplyTotal = 0;
    let stateDemandTotal = 0;

    if (data && !exchangeBalance) {
      for (const stateId of Object.keys(data.stateSupply)) {
        if (isRelevantState(stateId)) {
          stateSupplyTotal += data.stateSupply[stateId] ?? 0;
          stateDemandTotal += data.stateDemand[stateId] ?? 0;
        }
      }
    }

    return commodityListRowPerTurn({
      commodity,
      label: COMMODITY_LABELS[commodity],
      icon: COMMODITY_ICONS[commodity],
      colors: COMMODITY_COLORS[commodity],
      unit: COMMODITY_UNITS[commodity],
      basePrice,
      priceCeiling:
        Math.round(fundedPriceCeiling(basePrice * priceNominalIndex, pricePace) * 100) / 100,
      priceCapBasis,
      globalPrice: data?.globalPrice ?? basePrice,
      ...worldSupplyFigures(
        { supply: data?.globalSupply ?? 0, demand: data?.globalDemand ?? 0 },
        world
      ),
      ...(world?.carriedStock ? { carriedStock: world.carriedStock } : {}),
      ...(world
        ? {
            backgroundEconomy: {
              sold: (world.supplyBy?.wideEconomy ?? 0) + (world.supplyBy?.backgroundEconomy ?? 0),
              bought: (world.demandBy?.wideEconomy ?? 0) + (world.demandBy?.backgroundEconomy ?? 0),
            },
          }
        : {}),
      exchangeSupply: exchangeBalance?.supply ?? stateSupplyTotal,
      exchangeDemand: exchangeBalance?.demand ?? stateDemandTotal,
      nationalBalanceSource: data?.nationalBalanceSource ?? "modelled",
      ...(isStateScopedCommodity(commodity) && data
        ? {
            stateShortage: stateShortage(
              data.stateSupply ?? {},
              data.stateDemand ?? {},
              isRelevantState
            ),
          }
        : {}),
      priceChange: (() => {
        const globalPrice = data?.globalPrice ?? basePrice;
        const reference =
          historyAtOrBeforeTargetByCommodity.get(commodity) ??
          oldestHistoryByCommodity.get(commodity);

        return computeRollingAnnualizedPercentChange({
          currentValue: globalPrice,
          referenceValue: reference?.globalPrice,
          turnSpan: reference ? currentTurn - reference.turn : 0,
        });
      })(),
      lastTurnPriceChange: (() => {
        const previous = previousTurnPriceByCommodity.get(commodity);
        if (!data || !previous || previous.turn !== data.turn - 1 || previous.globalPrice <= 0) {
          return null;
        }
        return ((data.globalPrice - previous.globalPrice) / previous.globalPrice) * 100;
      })(),
      recentPriceChange: (() => {
        const globalPrice = data?.globalPrice ?? basePrice;
        const ref24h = history24hByCommodity.get(commodity);
        if (!ref24h || ref24h.globalPrice === 0) return null;
        return ((globalPrice - ref24h.globalPrice) / ref24h.globalPrice) * 100;
      })(),
      priceAttribution: data?.priceAttribution ?? null,
      turn: data?.turn ?? 0,
      ...(scopeFull && data
        ? {
            statePrices: data.statePrices,
            stateSupply: data.stateSupply,
            stateDemand: data.stateDemand,
            ...(data.nationalBalanceSource === "modelled"
              ? withModeledNationalBuckets(data, stateCountryMap)
              : {
                  nationalSupply: data.nationalSupply ?? {},
                  nationalDemand: data.nationalDemand ?? {},
                }),
            nationalPrices: data.nationalPrices ?? {},
            reachableBooks: data.fundedCountryBooks
              ? fundedReachableBookEntries(data.fundedCountryBooks)
              : reachableBooksFor(reachableBooks, commodity),
          }
        : {}),
    });
  });

  const scopeMeta = scopeFull
    ? {
        countryIds: [...new Set(allStates.map((s) => s.countryId))],
        statesByCountry: groupStatesByCountry(
          allStates.map((s) => s._id),
          Object.fromEntries(stateCountryMap)
        ),
      }
    : undefined;

  return memoizeJson(scopeFull ? { commodities, scopeMeta } : { commodities });
}

function getCachedCommoditiesPayload(
  db: Db,
  exchange: string | undefined,
  scopeFull: boolean
): Promise<MemoizedJsonResponse> {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return computeCommoditiesPayload(db, exchange, scopeFull);
  }
  const key = `${dbName}:${exchange ?? "all"}:${scopeFull}`;
  const now = Date.now();
  const dbCache = commoditiesCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = computeCommoditiesPayload(db, exchange, scopeFull).catch((err) => {
    const cur = commoditiesCache.peek(db);
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + COMMODITIES_CACHE_TTL_MS, promise });
  return promise;
}

/**
 * GET /api/commodities?exchange=nyse|ftse
 * Returns all commodity prices with global and regional supply/demand.
 * Optionally filtered to states relevant to a specific exchange.
 */
export async function GET(request: Request) {
  try {
    const db = await getDb();
    const { searchParams } = new URL(request.url);
    const exchange = searchParams.get("exchange")?.toLowerCase();
    // Opt-in enrichment for the shortage heat map's scope lens: adds full
    // per-state and per-country supply/demand/price maps, plus the per-country
    // reachable books, so the client can switch Global/Reachable/Country/State
    // without refetching.
    const scopeFull = searchParams.get("scope") === "full";

    // Filter by country access: NYSE→US, FTSE→UK
    const authUser = await getAuthUser();
    const isAdmin = authUser?.isAdmin === true;
    if (!isAdmin) {
      const enabledCountries = await getEnabledCountryIds();
      const requiredCountry = exchange ? getCountryForExchange(exchange) : undefined;
      if (requiredCountry && !enabledCountries.includes(requiredCountry as CountryId)) {
        return NextResponse.json({ commodities: [] });
      }
    }

    // Country access gate runs before the cache lookup so unauthorized viewers
    // never read or poison cached exchange data.
    const entry = await getCachedCommoditiesPayload(db, exchange, scopeFull);
    const cacheControl =
      isAdmin || (exchange && getCountryForExchange(exchange))
        ? "private, no-cache"
        : COMMODITIES_CACHE_CONTROL;
    return sendMemoizedJson(request, entry, cacheControl);
  } catch (error) {
    return handleRouteError(error);
  }
}
