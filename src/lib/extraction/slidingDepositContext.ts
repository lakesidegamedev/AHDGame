/**
 * Server-side runtime helpers for resolving sliding-scale deposit inputs
 * (seeded baselines, country econScale, and lagged extractable market heat).
 */
import type { Db } from "mongodb";
import { EXTRACTABLE_RESOURCES, type ExtractableResource } from "@/lib/constants/commoditiesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  getStateResourceCapacity,
  lookupStateResourceCapacity,
  type StateResourceCapacityEntry,
} from "@/lib/seeds/reference/stateResourceCapacity";
import {
  buildDepositMarketHeatByResource,
  type SlidingDepositContext,
} from "@/lib/extraction/rules/extractionRebalance";
import { computeEconScaleByCountry } from "@/lib/extraction/rules/econScale";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";

const seededCapacityCacheByPreset = new Map<string, Record<string, StateResourceCapacityEntry>>();

function seededCapacityTableForPreset(
  preset: string | null | undefined
): Record<string, StateResourceCapacityEntry> {
  const key = preset && preset.length > 0 ? preset : "default";
  const cached = seededCapacityCacheByPreset.get(key);
  if (cached) return cached;
  const built = getStateResourceCapacity(key);
  seededCapacityCacheByPreset.set(key, built);
  return built;
}

/**
 * Resolves a state's preset-aware seeded resource capacity map (including
 * authored `RESOURCE_CAPACITY_HEADROOM` and historical pre-discovery zeros).
 */
export function getSeededStateResources(
  countryId: string | null | undefined,
  stateId: string,
  preset?: string | null
): Partial<Record<ExtractableResource, number>> | undefined {
  const table = seededCapacityTableForPreset(preset);
  return lookupStateResourceCapacity(table, countryId ?? "", stateId)?.resources;
}

/** Builds a pure `SlidingDepositContext` for one state from pre-loaded maps. */
export function buildSlidingDepositContextForState(input: {
  countryId: string | null | undefined;
  stateId: string;
  preset?: string | null;
  econScaleByCountry?: ReadonlyMap<string, number> | null;
  marketHeatByResource?: Readonly<Partial<Record<ExtractableResource, number>>> | null;
}): SlidingDepositContext {
  const countryId = input.countryId ?? "";
  return {
    seededResources: getSeededStateResources(countryId, input.stateId, input.preset),
    econScale: countryId ? (input.econScaleByCountry?.get(countryId) ?? 0) : 0,
    marketHeatByResource: input.marketHeatByResource ?? undefined,
  };
}

/**
 * Computes per-country daily active corporate revenue in anchor units from
 * already-loaded sector and state arrays (zero DB queries).
 */
export function sumActiveCorporateDailyAnchorByCountry(input: {
  sectors: ReadonlyArray<{
    countryId?: string | null;
    stateId: string;
    revenue?: number | null;
    mothballed?: boolean | null;
    embargoSuspended?: boolean | null;
    hostCurrencyCode?: CurrencyCode | string | null;
  }>;
  stateCountryById: ReadonlyMap<string, string>;
  fxByCurrency: ReadonlyMap<CurrencyCode, number>;
}): Map<string, number> {
  const totals = new Map<string, number>();
  for (const sector of input.sectors) {
    if (sector.mothballed || sector.embargoSuspended) continue;
    const rawRev = sector.revenue ?? 0;
    if (!(typeof rawRev === "number" && Number.isFinite(rawRev) && rawRev > 0)) continue;
    const countryId = sector.countryId ?? input.stateCountryById.get(sector.stateId) ?? "";
    if (!countryId) continue;
    const currency =
      (sector.hostCurrencyCode as CurrencyCode | undefined) ??
      COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
      "USD";
    const fx = input.fxByCurrency.get(currency);
    const anchor = readCorpEconomicAnchor(
      rawRev,
      currency,
      typeof fx === "number" && Number.isFinite(fx) && fx > 0 ? fx : 1
    );
    if (anchor > 0) {
      totals.set(countryId, (totals.get(countryId) ?? 0) + anchor);
    }
  }
  return totals;
}

/**
 * Loads `econScaleByCountry` and `marketHeatByResource` for read-only UI routes
 * and background phases that do not already carry full world arrays.
 * Call only when `rebalanceShare > 0` so disabled worlds pay zero extra reads.
 */
export async function loadSlidingDepositRuntimeInputs(
  db: Db,
  preset?: string | null,
  preloadedSectors?: readonly {
    stateId: string;
    countryId?: string | null;
    revenue?: number | null;
    mothballed?: boolean | null;
    embargoSuspended?: boolean | null;
    hostCurrencyCode?: CurrencyCode | string | null;
  }[]
): Promise<{
  econScaleByCountry: Map<string, number>;
  marketHeatByResource: Partial<Record<ExtractableResource, number>>;
}> {
  const [states, sectors, priceDocs, fxByCurrency] = await Promise.all([
    statesCollection<{ _id: string; countryId?: string; gdp?: number }>(db)
      .find({}, { projection: { _id: 1, countryId: 1, gdp: 1 } })
      .toArray(),
    preloadedSectors
      ? Promise.resolve(preloadedSectors)
      : corporateSectorsCollection<{
          stateId: string;
          countryId?: string;
          revenue?: number;
          mothballed?: boolean;
          embargoSuspended?: boolean;
        }>(db)
          .find(
            {},
            {
              projection: {
                stateId: 1,
                countryId: 1,
                revenue: 1,
                mothballed: 1,
                embargoSuspended: 1,
              },
            }
          )
          .toArray(),
    commodityPricesCollection<{
      commodity: string;
      globalSupply?: number;
      globalDemand?: number;
    }>(db)
      .find(
        { commodity: { $in: [...EXTRACTABLE_RESOURCES] } },
        { projection: { commodity: 1, globalSupply: 1, globalDemand: 1 } }
      )
      .toArray(),
    loadFxRatesByCurrency(db),
  ]);

  const stateCountryById = new Map<string, string>();
  for (const s of states) {
    if (s.countryId) stateCountryById.set(String(s._id), s.countryId);
  }
  const corporateDailyAnchorByCountry = sumActiveCorporateDailyAnchorByCountry({
    sectors,
    stateCountryById,
    fxByCurrency,
  });
  const econScaleByCountry = computeEconScaleByCountry({
    states,
    corporateDailyAnchorByCountry,
    preset: preset ?? undefined,
  });

  const balances: Partial<Record<ExtractableResource, { supply?: number; demand?: number }>> = {};
  for (const p of priceDocs) {
    balances[p.commodity as ExtractableResource] = {
      supply: p.globalSupply,
      demand: p.globalDemand,
    };
  }
  const marketHeatByResource = buildDepositMarketHeatByResource(balances);
  return { econScaleByCountry, marketHeatByResource };
}

type SlidingDepositRuntimeInputs = Awaited<ReturnType<typeof loadSlidingDepositRuntimeInputs>>;

const SHARED_RUNTIME_TTL_MS = 60_000;
const sharedRuntimeCache = createDbScopedCache<{
  key: string;
  expiresAt: number;
  promise: Promise<SlidingDepositRuntimeInputs>;
}>();

/**
 * The same inputs shared across page requests. They are world totals that move
 * with the turn, and each fresh load reads every sector. Turn code keeps using
 * the direct loader.
 */
export function loadSharedSlidingDepositRuntimeInputs(
  db: Db,
  preset: string | null | undefined,
  currentTurn: number | null | undefined
): Promise<SlidingDepositRuntimeInputs> {
  const key = `${preset ?? ""}:${currentTurn ?? ""}`;
  const now = Date.now();
  const cached = sharedRuntimeCache.peek(db);
  if (cached && cached.key === key && cached.expiresAt > now) return cached.promise;
  const promise = loadSlidingDepositRuntimeInputs(db, preset).catch((err) => {
    if (sharedRuntimeCache.peek(db)?.promise === promise) sharedRuntimeCache.delete(db);
    throw err;
  });
  sharedRuntimeCache.set(db, { key, expiresAt: now + SHARED_RUNTIME_TTL_MS, promise });
  return promise;
}
