/** Batched, projected capacity observations for funded build advice. */
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import type { CommodityType } from "@/lib/constants/commodities";
import { getSectorStrategies } from "./rules/sectorStrategies";
import type { Db } from "mongodb";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { buildDemandProducer } from "./rules/buildDemandProducers";
import { loadLegacyTechContext } from "./techTree/legacyTechContext";
import { getCorporateSectorsCollection } from "@/lib/db/collections/corporateSectors";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { indexBuildDemandProducers } from "./rules/buildDemandCapacity";
import { registerSectorCacheInvalidator } from "./sectorSnapshotCache";

export interface BuildDemandScope {
  commodities: Set<CommodityType>;
  states: Set<string>;
  countries: Set<string>;
}

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const PRODUCER_CACHE_TTL_MS = 60_000;
const MAX_PRODUCER_ENTRIES = 128;
const producerCache = createDbScopedCache(
  () =>
    new BoundedLruMap<
      string,
      {
        expiresAt: number;
        promise: Promise<ReturnType<typeof buildProducerPayload>>;
      }
    >(MAX_PRODUCER_ENTRIES)
);

registerSectorCacheInvalidator((db) => {
  producerCache.delete(db);
});

function buildProducerPayload(args: {
  state: {
    currentTurn?: number;
    startingYear?: number;
    sectorTechTreesEnabled?: boolean;
    preset?: string;
    hardwareInputReliefStartTurn?: number;
  } | null;
  preset: string;
  producers: ReturnType<typeof buildDemandProducer>[];
}) {
  return {
    state: args.state,
    preset: args.preset,
    producers: args.producers,
    producerIndex: indexBuildDemandProducers(args.producers),
  };
}

function filterProducerPayload(
  base: ReturnType<typeof buildProducerPayload>,
  scope?: BuildDemandScope
) {
  if (!scope) return base;
  const filtered = base.producers.filter(
    (p) => scope.states.has(p.stateId) || (p.countryId ? scope.countries.has(p.countryId) : false)
  );
  return {
    state: base.state,
    preset: base.preset,
    producers: filtered,
    producerIndex: indexBuildDemandProducers(filtered),
  };
}

async function loadBuildDemandProducersUncached(
  db: Db,
  types?: (typeof OPERATING_SECTOR_TYPES)[number][],
  countryId?: string
) {
  const [state, regions] = await Promise.all([
    (await getGameStateCollection(db)).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          startingYear: 1,
          sectorTechTreesEnabled: 1,
          preset: 1,
          hardwareInputReliefStartTurn: 1,
        },
      }
    ),
    (await getStatesCollection(db))
      .find(countryId ? { countryId: countryId as never } : {}, {
        projection: { _id: 1, countryId: 1 },
      })
      .toArray(),
  ]);
  const preset = resolvePresetIdFromGameState(state);
  if (countryId && regions.length === 0) {
    return buildProducerPayload({ state, preset, producers: [] });
  }
  const byRegion = new Map(regions.map((region) => [region._id, region.countryId]));
  const sectorFilter: Record<string, unknown> = {};
  if (types) sectorFilter.sectorType = { $in: types };
  if (countryId) sectorFilter.stateId = { $in: regions.map((region) => region._id) };
  const [candidates, legacyTech] = await Promise.all([
    (await getCorporateSectorsCollection(db))
      .find(sectorFilter, {
        projection: {
          corporationId: 1,
          stateId: 1,
          countryId: 1,
          sectorType: 1,
          strategyId: 1,
          transitionFromStrategyId: 1,
          transitionStartTurn: 1,
          operatingCapacityUnits: 1,
          capitalStock: 1,
          producedUnits: 1,
          buildQueue: 1,
        },
      })
      .toArray(),
    loadLegacyTechContext(db, {
      startingYear: state?.startingYear,
    }),
  ]);
  const ownerIds = [
    ...new Map(candidates.map((s) => [s.corporationId.toString(), s.corporationId])).values(),
  ];
  const owners =
    state?.sectorTechTreesEnabled && ownerIds.length > 0
      ? await (
          await getCorporationsCollection(db)
        )
          .find(
            { _id: { $in: ownerIds } },
            {
              projection: {
                type: 1,
                unlockedTechNodeIds: 1,
                techDecadeLane: 1,
              },
            }
          )
          .toArray()
      : [];
  const byOwner = new Map(owners.map((owner) => [owner._id.toString(), owner]));
  const producers = candidates.map((sector) =>
    buildDemandProducer({
      sector,
      owner: byOwner.get(sector.corporationId.toString()),
      countryId: byRegion.get(sector.stateId),
      techEnabled: state?.sectorTechTreesEnabled === true,
      legacyTech,
      turn: state?.currentTurn ?? 0,
      preset,
      hardwareInputReliefStartTurn: state?.hardwareInputReliefStartTurn,
    })
  );
  return buildProducerPayload({ state, preset, producers });
}

export async function loadBuildDemandProducers(
  db: Db,
  scope?: BuildDemandScope,
  countryId?: string
) {
  const now = Date.now();
  const dbCache = producerCache.get(db);
  // Cache by producer sector-type set (not narrow state/country filter) so
  // toggling country chips or ownership filters reuses the same snapshot.
  // Single-country callers pass countryId to avoid scanning the whole world.
  const types = scope
    ? OPERATING_SECTOR_TYPES.filter((type) =>
        getSectorStrategies(type, true).some((strategy) =>
          [...scope.commodities].some((commodity) => (strategy.supply[commodity] ?? 0) > 0)
        )
      )
    : undefined;
  const typesKey = `${countryId ? `country:${countryId}:` : ""}${types ? types.join(",") : "*"}`;
  const cached = dbCache.get(typesKey);
  if (cached && cached.expiresAt > now) {
    return filterProducerPayload(await cached.promise, scope);
  }
  dbCache.prune((entry) => entry.expiresAt <= now);

  const promise = loadBuildDemandProducersUncached(db, types, countryId).catch((err) => {
    if (producerCache.peek(db)?.get(typesKey)?.promise === promise) {
      producerCache.peek(db)?.delete(typesKey);
    }
    throw err;
  });
  dbCache.set(typesKey, { expiresAt: now + PRODUCER_CACHE_TTL_MS, promise });
  return filterProducerPayload(await promise, scope);
}
