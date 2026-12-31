import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { withNoStore } from "@/lib/api/withNoStore";
import { shouldRedactCorporation } from "@/lib/corporations/redaction";
import type { Corporation } from "@/lib/db/types";
import { handleRouteError } from "@/lib/api/errors";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  isOperatingSectorType,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import {
  COUNTRY_CONFIGS,
  COUNTRY_ORDER,
  getCountryDisplayName,
  type CountryId,
} from "@/lib/constants/countries";
import {
  fxRateForSectorHostFromMap,
  loadValuationFxRates,
  resolveSectorHostCurrencyCode,
  type CorpCapitalCurrencyInfo,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { loadCountryPresentationOverrides } from "@/lib/country/countryIdentity";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { effectiveNppListingPrice } from "@/lib/corporations/rules/nppListingFloor";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { registerSectorCacheInvalidator } from "@/lib/corporations/sectorSnapshotCache";
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";

export type SectorView = "unowned" | "owned" | "forSale";
export type SectorSort = "revenue" | "type" | "state" | "country" | "margin" | "growth";

type SectorRow = {
  id: string;
  sectorType: OperatingSectorType;
  sectorTypeLabel: string;
  stateId: string;
  stateName: string;
  countryId: CountryId;
  countryName: string;
  countryFlag: string;
  owned: boolean;
  corporationId: string | null;
  corporationName: string | null;
  corporationSequentialId: number | null;
  corporationLogoUrl: string | null;
  revenue: number;
  revenueAnchor: number;
  margin: number | null;
  growthRate: number | null;
  workers: number | null;
  forSale: boolean;
  forSalePrice: number | null;
  mothballed: boolean;
};

type CachedCorpInfo = {
  _id: ObjectId;
  name: string;
  sequentialId?: number;
  logoUrl?: string;
} & CorpCapitalCurrencyInfo &
  Pick<
    Corporation,
    | "isPrivate"
    | "userId"
    | "ceoId"
    | "ceoType"
    | "ceoVacant"
    | "caretakerCeo"
    | "countryOwnerId"
    | "ownershipState"
    | "countryId"
  >;

type CachedSectorEntry = {
  id: string;
  sectorType: OperatingSectorType;
  sectorTypeLabel: string;
  stateId: string;
  stateName: string;
  hostCountryId: CountryId;
  countryName: string;
  countryFlag: string;
  corporationId: string;
  corp: CachedCorpInfo | undefined;
  rawRevenue: number;
  rawRevenueAnchor: number;
  margin: number | null;
  growthRate: number | null;
  forSale: boolean;
  forSalePrice: number | null;
  mothballed: boolean;
};

type PublicSectorsSnapshot = {
  allEntries: CachedSectorEntry[];
  forSaleEntries: CachedSectorEntry[];
  totalOwnedCount: number;
  totalForSaleCount: number;
  ownedCountByCountry: Map<CountryId, number>;
  forSaleCountByCountry: Map<CountryId, number>;
  countries: { value: CountryId; label: string; flag: string }[];
  sectorTypes: { value: OperatingSectorType; label: string }[];
};

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const PAGE_SIZE = 50;
const SECTORS_SNAPSHOT_TTL_MS = 30_000;
const MAX_SECTORS_SNAPSHOT_ENTRIES = 16;

const sectorsSnapshotCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<PublicSectorsSnapshot> }>(
      MAX_SECTORS_SNAPSHOT_ENTRIES
    )
);

registerSectorCacheInvalidator((db) => {
  sectorsSnapshotCache.delete(db);
});

export function resetSectorsSnapshotCacheForTests(db?: Db): void {
  if (db) sectorsSnapshotCache.delete(db);
  else sectorsSnapshotCache.clear();
}

async function loadPublicSectorsSnapshot(db: Db): Promise<PublicSectorsSnapshot> {
  const [states, preset, overrides, fxByCurrency, ownedSectors, marketMode] = await Promise.all([
    statesCollection(db)
      .find({})
      .project<{ _id: string; name: string; countryId: CountryId }>({
        _id: 1,
        name: 1,
        countryId: 1,
      })
      .toArray(),
    loadWorldPreset(db),
    loadCountryPresentationOverrides(db),
    loadValuationFxRates(db),
    corporateSectorsCollection(db)
      .find(
        {},
        {
          projection: {
            sectorType: 1,
            stateId: 1,
            countryId: 1,
            corporationId: 1,
            revenue: 1,
            realizedRevenue: 1,
            profitMargin: 1,
            effectiveProfitMargin: 1,
            currentGrowthCost: 1,
            currentGrowthRate: 1,
            growthRate: 1,
            capacityBookAnchor: 1,
            mothballed: 1,
            forSale: 1,
          },
        }
      )
      .toArray(),
    getMarketSystemModeForDb(db),
  ]);
  const plantsEnabled = marketAtLeast(marketMode, "plants");

  const stateMap = new Map(states.map((s) => [s._id, s]));
  const countriesWithStates = new Set(states.map((s) => s.countryId));
  const countryNameOf = (id: CountryId): string =>
    overrides[id]?.name ?? getCountryDisplayName(id, preset);
  const countryFlagOf = (id: CountryId): string =>
    overrides[id]?.flagEmoji ?? COUNTRY_CONFIGS[id]?.flagEmoji ?? "";
  const hostCountryOf = (stateId: string, ...fallbacks: (string | null | undefined)[]): CountryId =>
    (stateMap.get(stateId)?.countryId ?? fallbacks.find(Boolean)) as CountryId;

  const corpIds = [...new Set(ownedSectors.map((s) => s.corporationId.toString()))];
  const corpObjectIds = corpIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const corporations =
    corpObjectIds.length > 0
      ? await corporationsCollection(db)
          .find({ _id: { $in: corpObjectIds } })
          .project<CachedCorpInfo>({
            _id: 1,
            name: 1,
            sequentialId: 1,
            logoUrl: 1,
            countryId: 1,
            liquidCurrencyCode: 1,
            isPrivate: 1,
            userId: 1,
            ceoId: 1,
            ceoType: 1,
            ceoVacant: 1,
            caretakerCeo: 1,
            countryOwnerId: 1,
            ownershipState: 1,
            countryId: 1,
          })
          .toArray()
      : [];
  const corpMap = new Map(corporations.map((c) => [c._id.toString(), c]));

  const allEntries: CachedSectorEntry[] = [];
  const forSaleEntries: CachedSectorEntry[] = [];
  const ownedCountByCountry = new Map<CountryId, number>();
  const forSaleCountByCountry = new Map<CountryId, number>();
  for (const s of ownedSectors) {
    const st = stateMap.get(s.stateId);
    const corp = corpMap.get(s.corporationId.toString());
    const hostCountryId = hostCountryOf(s.stateId, s.countryId, corp?.countryId);
    const rawRevenue = Math.round(s.revenue);
    const hostFxRate = fxRateForSectorHostFromMap(
      { countryId: hostCountryId },
      corp,
      fxByCurrency as ReadonlyMap<CurrencyCode, number>
    );
    const rawRevenueAnchor = Math.round(
      readCorpEconomicAnchor(
        s.revenue,
        resolveSectorHostCurrencyCode({ countryId: hostCountryId }, corp),
        hostFxRate
      )
    );
    const effectivePrice = s.forSale
      ? effectiveNppListingPrice({
          seller: corp,
          sector: s,
          hostFxRate,
          plantsEnabled,
        }).priceAnchor
      : null;
    const entry: CachedSectorEntry = {
      id: s._id.toString(),
      sectorType: s.sectorType,
      sectorTypeLabel: OPERATING_SECTOR_TYPE_LABELS[s.sectorType],
      stateId: s.stateId,
      stateName: st?.name ?? s.stateId,
      hostCountryId,
      countryName: countryNameOf(hostCountryId),
      countryFlag: countryFlagOf(hostCountryId),
      corporationId: s.corporationId.toString(),
      corp,
      rawRevenue,
      rawRevenueAnchor,
      margin: s.effectiveProfitMargin ?? null,
      growthRate: s.currentGrowthRate ?? s.growthRate ?? null,
      forSale: !!s.forSale,
      forSalePrice: effectivePrice,
      mothballed: s.mothballed === true,
    };
    allEntries.push(entry);
    ownedCountByCountry.set(hostCountryId, (ownedCountByCountry.get(hostCountryId) ?? 0) + 1);
    if (entry.forSale) {
      forSaleEntries.push(entry);
      forSaleCountByCountry.set(hostCountryId, (forSaleCountByCountry.get(hostCountryId) ?? 0) + 1);
    }
  }

  return {
    allEntries,
    forSaleEntries,
    totalOwnedCount: allEntries.length,
    totalForSaleCount: forSaleEntries.length,
    ownedCountByCountry,
    forSaleCountByCountry,
    sectorTypes: OPERATING_SECTOR_TYPES.map((t) => ({
      value: t,
      label: OPERATING_SECTOR_TYPE_LABELS[t],
    })),
    countries: COUNTRY_ORDER.filter((id) => countriesWithStates.has(id)).map((id) => ({
      value: id,
      label: countryNameOf(id),
      flag: countryFlagOf(id),
    })),
  };
}

function getPublicSectorsSnapshot(db: Db): Promise<PublicSectorsSnapshot> {
  const now = Date.now();
  const key = db.databaseName ?? "";
  const dbCache = sectorsSnapshotCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadPublicSectorsSnapshot(db).catch((err) => {
    if (sectorsSnapshotCache.peek(db)?.get(key)?.promise === promise) {
      sectorsSnapshotCache.peek(db)?.delete(key);
    }
    throw err;
  });
  dbCache.set(key, { expiresAt: now + SECTORS_SNAPSHOT_TTL_MS, promise });
  return promise;
}

// GET /api/sectors: global sector listing with filters
// Query params:
//   view=owned|forSale (default: owned). view=unowned is accepted and returns an empty list.
//   type=<OperatingSectorType> (optional filter)
//   country=<CountryId> (optional filter)
//   sort=revenue|type|state|country|margin|growth (default: revenue)
//   dir=asc|desc (default: desc)
//   page=1
//   limit=1..50 (optional; preview is an alias)
async function handleGET(request: Request) {
  try {
    const url = new URL(request.url);
    const sp = url.searchParams;

    // `unowned` once listed stored market cells. Nothing is stored any more, so
    // the request stays valid for older clients and answers with an empty list.
    const requestedView = sp.get("view");
    const view: SectorView =
      requestedView === "unowned" ? "unowned" : requestedView === "forSale" ? "forSale" : "owned";

    const requestedType = sp.get("type");
    const sectorTypeFilter = isOperatingSectorType(requestedType) ? requestedType : null;
    const countryFilter = sp.get("country") as CountryId | null;
    const validCountryFilter =
      countryFilter && countryFilter in COUNTRY_CONFIGS ? countryFilter : null;
    const sort: SectorSort = (sp.get("sort") as SectorSort) ?? "revenue";
    const dir = sp.get("dir") === "asc" ? "asc" : "desc";
    const parsedPage = parseInt(sp.get("page") ?? "1", 10);
    const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const rawLimit = sp.get("limit") ?? sp.get("preview");
    const parsedLimit = rawLimit != null ? parseInt(rawLimit, 10) : NaN;
    const pageSize =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(PAGE_SIZE, Math.max(1, parsedLimit))
        : PAGE_SIZE;

    const db = await getDb();
    const [viewer, snapshot] = await Promise.all([
      getAuthUser().catch(() => null),
      getPublicSectorsSnapshot(db),
    ]);

    // Filter counts match the state-first country rule used by rows.
    const ownedCount = validCountryFilter
      ? (snapshot.ownedCountByCountry.get(validCountryFilter) ?? 0)
      : snapshot.totalOwnedCount;
    const forSaleCount = validCountryFilter
      ? (snapshot.forSaleCountByCountry.get(validCountryFilter) ?? 0)
      : snapshot.totalForSaleCount;
    const rows: SectorRow[] = [];

    if (view !== "unowned") {
      const sourceEntries = view === "forSale" ? snapshot.forSaleEntries : snapshot.allEntries;
      for (const entry of sourceEntries) {
        if (validCountryFilter && entry.hostCountryId !== validCountryFilter) continue;
        if (sectorTypeFilter && entry.sectorType !== sectorTypeFilter) continue;

        // Redaction is always evaluated per caller, never cached across users.
        const hideRevenue =
          !entry.corp ||
          shouldRedactCorporation(
            entry.corp,
            viewer?.userId,
            viewer?.isAdmin === true,
            false,
            viewer?.activeCharacterId
          );

        rows.push({
          id: entry.id,
          sectorType: entry.sectorType,
          sectorTypeLabel: entry.sectorTypeLabel,
          stateId: entry.stateId,
          stateName: entry.stateName,
          countryId: entry.hostCountryId,
          countryName: entry.countryName,
          countryFlag: entry.countryFlag,
          owned: true,
          corporationId: entry.corporationId,
          corporationName: entry.corp?.name ?? "Unknown",
          corporationSequentialId: entry.corp?.sequentialId ?? null,
          corporationLogoUrl: entry.corp?.logoUrl ?? null,
          revenue: hideRevenue ? 0 : entry.rawRevenue,
          revenueAnchor: hideRevenue ? 0 : entry.rawRevenueAnchor,
          margin: entry.margin,
          growthRate: entry.growthRate,
          workers: null,
          forSale: entry.forSale,
          forSalePrice: entry.forSalePrice,
          mothballed: entry.mothballed,
        });
      }
    }

    // Sort
    const sign = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      switch (sort) {
        case "type":
          return a.sectorTypeLabel.localeCompare(b.sectorTypeLabel) * sign;
        case "state":
          return a.stateName.localeCompare(b.stateName) * sign;
        case "country":
          return a.countryName.localeCompare(b.countryName) * sign;
        case "margin":
          return ((a.margin ?? 0) - (b.margin ?? 0)) * sign;
        case "growth":
          return ((a.growthRate ?? 0) - (b.growthRate ?? 0)) * sign;
        case "revenue":
        default:
          return (a.revenueAnchor - b.revenueAnchor) * sign || a.id.localeCompare(b.id);
      }
    });

    // Paginate
    const totalItems = rows.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const clampedPage = Math.min(page, totalPages);
    const start = (clampedPage - 1) * pageSize;
    const pageItems = rows.slice(start, start + pageSize);

    return NextResponse.json({
      view,
      ...(view === "unowned"
        ? {
            deprecated:
              "view=unowned is retired: markets are entered by building, so there is no unowned list. Use view=owned or view=forSale.",
          }
        : {}),
      sort,
      dir,
      page: clampedPage,
      totalPages,
      totalItems,
      sectors: pageItems,
      counts: {
        unowned: 0,
        owned: ownedCount,
        forSale: forSaleCount,
      },
      filters: {
        sectorTypes: snapshot.sectorTypes,
        countries: snapshot.countries,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
