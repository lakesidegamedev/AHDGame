/**
 * Room to build: demand buyers in a market are not getting, in capacity units
 * of a lane's output mix, less capacity already under construction for it.
 *
 * Shared by the build planner and the state economy board so both show the
 * same figure. It is physical demand, never the legacy unowned market-share
 * pool: a market can be short with an empty pool. Supply is what buyers
 * received (imports included) when freight settlement records it. On a funded
 * world the price documents carry the settled market's supply and demand, so
 * this reads real buyers.
 */
import { sizeBuildDemand, fullMixBuildRoom } from "./rules/buildDemandCapacity";
import type { GameState } from "@/lib/db/types/gameState";
import type { BuildDemandRow } from "./rules/fundedBuildDemand";
import { loadBuildDemandProducers, type BuildDemandScope } from "./loadBuildDemandProducers";
import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import type { State } from "@/lib/db/types/state";
import { deliveredFraction } from "@/lib/corporations/buildDelivery";
import { sectorDemandGapUnits } from "@/lib/market/sectorDemandGap";
import { commodityDemandGap } from "@/lib/market/commodityMarketScope";
import { commodityMarketScope } from "@/lib/market/rules/commodityMarketScope";
import { bookFor, loadReachableBooks } from "@/lib/trade/queries/loadReachableBooks";
import { loadFundedBuildDemand } from "./loadFundedBuildDemand";
import { isCountryBookCommodity } from "@/lib/market/rules/commodityMarketScope";
import { statesCollection } from "@/lib/db/repositories/states";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { loadLatestStoreSales } from "@/lib/stores/loadStoreSales";
import { storeUnmetDailyUnits } from "@/lib/stores/rules/storeRules";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
import { registerSectorCacheInvalidator } from "./sectorSnapshotCache";

const QUEUED_UNITS_CACHE_TTL_MS = 30_000;
const MAX_QUEUED_UNITS_ENTRIES = 256;
const queuedByLaneCache = createDbScopedCache(
  () =>
    new BoundedLruMap<
      string,
      {
        expiresAt: number;
        promise: Promise<Map<OperatingSectorType, number>>;
      }
    >(MAX_QUEUED_UNITS_ENTRIES)
);

registerSectorCacheInvalidator((db) => {
  queuedByLaneCache.delete(db);
});

export function resetCountryQueuedUnitsCacheForTests(db?: Db): void {
  if (db) queuedByLaneCache.delete(db);
  else queuedByLaneCache.clear();
}

type Balance = { supply: number; demand: number };

export interface BuildRoomContext {
  funded?: boolean;
  demandRows?: (
    supply: Partial<Record<CommodityType, number>>,
    stateId: string,
    countryId: string,
    outputMultiplier?: number
  ) => import("./rules/fundedBuildDemand").BuildDemandRow[] | undefined;
  demandTurn?: number;
  /** Unmet demand for an output mix in a state, in capacity units per day. */
  demandGapUnits(
    supplyMix: Partial<Record<CommodityType, number>>,
    stateId: string,
    countryId: string
  ): number;
}

/**
 * Whether a strategy lists anything it makes. A store lists nothing: it has no
 * per-product demand rows, so its room comes from the household demand its
 * state's stores could not serve (`demandGapUnits`), and per-product rows for
 * it would only ever read as "no figure".
 */
export function listsBuildOutputs(supply: Partial<Record<CommodityType, number>>): boolean {
  return Object.values(supply).some((rate) => typeof rate === "number" && rate > 0);
}

interface PickerMarkets {
  world: Pick<GameState, "currentTurn" | "worldEpochId"> | null;
  supply: Partial<Record<CommodityType, number>>;
  markets: readonly Pick<State, "_id" | "countryId">[];
}

export interface LoadBuildRoomOptions {
  /** Scope producer capacity loads to one country so a state page never scans the whole world. */
  countryId?: string;
  /** Preloaded gameState fields to avoid re-reading `_id: "current"`. */
  world?: Pick<GameState, "currentTurn" | "worldEpochId"> | null;
}

export async function loadBuildRoomContext(
  db: Db,
  picker?: PickerMarkets,
  options?: LoadBuildRoomOptions
): Promise<BuildRoomContext> {
  const world =
    picker?.world ??
    options?.world ??
    (await (
      await getGameStateCollection(db)
    ).findOne({ _id: "current" }, { projection: { currentTurn: 1, worldEpochId: 1 } }));
  const funded = await loadFundedBuildDemand(db, world, true);
  const rowsByState = new Map<string, BuildDemandRow[]>();
  const scope: BuildDemandScope = {
    commodities: new Set(),
    states: new Set(),
    countries: new Set(),
  };
  if (picker && funded) {
    for (const market of picker.markets) {
      const rows = funded.rows(picker.supply, market._id, market.countryId);
      rowsByState.set(market._id, rows);
      for (const row of rows) {
        if (row.unmet == null || row.unmet <= 0) continue;
        scope.commodities.add(row.commodity);
        if (row.scope === "regional") scope.states.add(market._id);
        else scope.countries.add(market.countryId);
      }
    }
  }
  const needsStores = !picker || !listsBuildOutputs(picker.supply);
  const [reachableBooks, priceDocs, capacity, storeSales] = await Promise.all([
    funded ? null : loadReachableBooks(db),
    funded
      ? []
      : commodityPricesCollection(db)
          .find(
            {},
            {
              projection: {
                commodity: 1,
                globalSupply: 1,
                globalDemand: 1,
                nationalDemand: 1,
                stateSupply: 1,
                stateDeliveredSupply: 1,
                stateDemand: 1,
              },
            }
          )
          .toArray(),
    funded && (!picker || scope.commodities.size)
      ? loadBuildDemandProducers(db, picker ? scope : undefined, options?.countryId)
      : null,
    needsStores && world?.worldEpochId && typeof world.currentTurn === "number"
      ? loadLatestStoreSales(db, world.worldEpochId, world.currentTurn)
      : null,
  ]);
  const nationalCapacityMemo = new Map<string, number | null>();
  const demandRows = (
    supply: Partial<Record<CommodityType, number>>,
    stateId: string,
    countryId: string,
    outputMultiplier = 1
  ) =>
    funded && listsBuildOutputs(supply)
      ? sizeBuildDemand({
          rows: rowsByState.get(stateId) ?? funded.rows(supply, stateId, countryId),
          supply,
          outputMultiplier,
          stateId,
          countryId,
          producers: capacity?.producers ?? [],
          producerIndex: capacity?.producerIndex,
          nationalCapacityMemo,
        })
      : undefined;
  const globalBalances = new Map<CommodityType, Balance>(
    priceDocs.map((p) => [
      p.commodity,
      { supply: p.globalSupply ?? 0, demand: p.globalDemand ?? 0 },
    ])
  );
  const stateBalances = new Map<string, Map<CommodityType, Balance>>();
  for (const price of priceDocs)
    for (const stateId of new Set([
      ...Object.keys(price.stateSupply ?? {}),
      ...Object.keys(price.stateDemand ?? {}),
    ])) {
      const byCommodity = stateBalances.get(stateId) ?? new Map<CommodityType, Balance>();
      byCommodity.set(price.commodity, {
        supply: price.stateDeliveredSupply?.[stateId] ?? price.stateSupply?.[stateId] ?? 0,
        demand: price.stateDemand?.[stateId] ?? 0,
      });
      stateBalances.set(stateId, byCommodity);
    }
  return {
    funded: funded != null,
    demandRows,
    demandTurn: funded?.turn,
    demandGapUnits(supplyMix, stateId, countryId) {
      if (!listsBuildOutputs(supplyMix))
        return storeSales
          ? (storeUnmetDailyUnits(storeSales.sales.coverageByState, stateId) ?? 0)
          : 0;
      if (funded) {
        // This API is a raw gap; older callers subtract queues themselves.
        // demandRows supplies the fully reserved candidate-specific estimate.
        return (
          fullMixBuildRoom(
            sizeBuildDemand({
              rows: funded.rows(supplyMix, stateId, countryId),
              supply: supplyMix,
              stateId,
              countryId,
              outputMultiplier: 1,
              producers: [],
            })
          ) ?? 0
        );
      }
      return sectorDemandGapUnits(supplyMix, (commodity) => {
        return commodityDemandGap({
          commodity,
          stateBalance: stateBalances.get(stateId)?.get(commodity),
          reachableBook: bookFor(reachableBooks, countryId, commodity),
          globalBalance: globalBalances.get(commodity),
        });
      });
    },
  };
}

/** Capacity units an order book still has to deliver after `turn`. */
export function queuedUndeliveredUnits(
  queue: readonly SectorBuildOrder[] | null | undefined,
  turn: number
): number {
  return (queue ?? []).reduce(
    (sum, order) =>
      sum +
      (Number.isFinite(order.unitsOrdered) && order.unitsOrdered > 0
        ? order.unitsOrdered * (1 - deliveredFraction(order, turn))
        : 0),
    0
  );
}

/** Room to build: unmet demand less capacity already under construction, never negative. */
export function buildRoomUnits(demandGapUnits: number, queuedUnits: number): number {
  return Math.max(0, Math.round(demandGapUnits - Math.max(0, queuedUnits)));
}

/**
 * True when every output of a lane's mix sells into the shared national book,
 * so its room to build is one country-wide figure rather than a per-state one.
 * The expansion picker and the state board both key on this.
 */
export function supplyMixSharesCountryDemand(
  supplyMix: Partial<Record<CommodityType, number>>,
  fundedMarket = false
): boolean {
  const outputs = Object.entries(supplyMix).filter(([, rate]) => (rate ?? 0) > 0);
  return (
    outputs.length > 0 &&
    outputs.every(
      ([commodity]) =>
        (fundedMarket && isCountryBookCommodity(commodity)) ||
        commodityMarketScope(commodity as CommodityType) === "reachable"
    )
  );
}

type LaneIdentity = Pick<CorporateSector, "sectorType">;

/** Sectors with capacity on order in the given countries, optionally one lane only. */
async function loadBuildingSectors(
  db: Db,
  countryIds: readonly string[],
  lane: LaneIdentity | null
): Promise<{ countryId: string; sector: LaneIdentity & Pick<CorporateSector, "buildQueue"> }[]> {
  const uniqueCountries = [...new Set(countryIds)];
  if (uniqueCountries.length === 0) return [];
  const states = await statesCollection(db)
    .find(
      { countryId: { $in: uniqueCountries as State["countryId"][] } },
      { projection: { _id: 1, countryId: 1 } }
    )
    .toArray();
  const countryByState = new Map(states.map((s) => [s._id, s.countryId as string]));
  if (countryByState.size === 0) return [];
  const building = await corporateSectorsCollection(db)
    .find(
      {
        stateId: { $in: [...countryByState.keys()] },
        ...(lane
          ? {
              sectorType: lane.sectorType,
            }
          : {}),
        "buildQueue.0": { $exists: true },
      },
      {
        projection: {
          stateId: 1,
          sectorType: 1,
          buildQueue: 1,
        },
      }
    )
    .toArray();
  return building.flatMap((sector) => {
    const countryId = countryByState.get(sector.stateId);
    return countryId ? [{ countryId, sector }] : [];
  });
}

/**
 * Capacity still under construction in one lane across each country, so a
 * country-shared room to build nets off every plant being built for that book,
 * not only the ones in the state being viewed.
 */
export async function loadCountryQueuedUnits(
  db: Db,
  lane: LaneIdentity,
  countryIds: readonly string[],
  turn: number
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  for (const { countryId, sector } of await loadBuildingSectors(db, countryIds, lane)) {
    const queued = queuedUndeliveredUnits(sector.buildQueue, turn);
    if (queued > 0) result.set(countryId, (result.get(countryId) ?? 0) + queued);
  }
  return result;
}

/** {@link loadCountryQueuedUnits} for every lane of one country, keyed by operating lane. */
export async function loadCountryQueuedUnitsByLane(
  db: Db,
  countryId: string,
  turn: number
): Promise<Map<OperatingSectorType, number>> {
  const dbName = db.databaseName;
  if (typeof dbName !== "string" || dbName.length === 0) {
    const result = new Map<OperatingSectorType, number>();
    for (const { sector } of await loadBuildingSectors(db, [countryId], null)) {
      const queued = queuedUndeliveredUnits(sector.buildQueue, turn);
      if (queued <= 0) continue;
      const lane = sector.sectorType;
      result.set(lane, (result.get(lane) ?? 0) + queued);
    }
    return result;
  }
  const now = Date.now();
  const key = `${dbName}:${countryId}:${turn}`;
  const dbCache = queuedByLaneCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return new Map(await cached.promise);
  }
  dbCache.prune((entry) => entry.expiresAt <= now);

  const promise = (async () => {
    const result = new Map<OperatingSectorType, number>();
    for (const { sector } of await loadBuildingSectors(db, [countryId], null)) {
      const queued = queuedUndeliveredUnits(sector.buildQueue, turn);
      if (queued <= 0) continue;
      const lane = sector.sectorType;
      result.set(lane, (result.get(lane) ?? 0) + queued);
    }
    return result;
  })().catch((err) => {
    if (queuedByLaneCache.peek(db)?.get(key)?.promise === promise) {
      queuedByLaneCache.peek(db)?.delete(key);
    }
    throw err;
  });
  dbCache.set(key, { expiresAt: now + QUEUED_UNITS_CACHE_TTL_MS, promise });
  return new Map(await promise);
}
