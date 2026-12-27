import { loadSovereignRiskDisclosures } from "@/lib/bonds/sovereignRiskDisclosure";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import type { Corporation } from "@/lib/db/types/corporation";
import { BOND_UNIT_FACE_VALUE, BOND_MATURITY_LABELS } from "@/lib/db/types/bond";
import type { BondMaturityTurns } from "@/lib/db/types/bond";
import { getCachedGameStateCore } from "@/lib/gameState";
import { getAuthUser } from "@/lib/auth";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import type { CountryId } from "@/lib/constants/countries";
import { getCountryForExchange } from "@/lib/stockExchange/rules/exchangeRegistry";
import { createHash } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import {
  getBondCountryId,
  getBondIssuerDisplayName,
  isCorporateBond,
  isSovereignBond,
} from "@/lib/bonds/sovereign";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { corpCapitalToAnchor, loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { calculateBondYieldToMaturityPercent } from "@/lib/constants/bonds";
import { conditionalJson } from "@/lib/api/conditionalJson";
import { parsePreviewRows, topBondsForPreview } from "@/lib/market/overviewPreview";
import {
  BOND_PAGE_SIZE,
  countBonds,
  parseBondListingQuery,
  selectBondPage,
} from "@/lib/bonds/listing";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

const BONDS_CACHE_TTL_MS = 30_000;
const BONDS_CACHE_CONTROL = "private, no-cache";

interface MemoizedJsonResponse {
  body: string;
  etag: string;
}

interface BondListingOutputRow {
  _id: string;
  issuerType: string;
  sovereignRisk: ReturnType<typeof loadSovereignRiskDisclosures> extends Promise<
    Map<string, infer V>
  >
    ? V | null
    : never;
  countryId: CountryId | undefined;
  currencyCode: CurrencyCode | null;
  corporationId: string;
  corporationName: string;
  corporationSequentialId: number | undefined;
  logoUrl: string | undefined;
  brandColor: string | undefined;
  corporationType: string | undefined;
  pricePerUnit: number;
  couponRate: number;
  maturityLabel: string;
  maturityTurns: number;
  issuedAtTurn: number;
  maturityTurn: number;
  turnsRemaining: number;
  marketPrice: number;
  totalIssued: number;
  publicFloat: number;
  totalUnits: number;
  totalUnitsHeld: number;
  defaulted: boolean;
  holders: number;
  yieldToMaturity: number;
}

interface CachedBondExchangeBook {
  bondListings: BondListingOutputRow[];
  totalOutstandingAnchor: number;
  counts: ReturnType<typeof countBonds>;
  previewByRows: Map<number, MemoizedJsonResponse>;
}

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const MAX_BONDS_BOOK_ENTRIES = 32;
const bondsBookCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<CachedBondExchangeBook> }>(
      MAX_BONDS_BOOK_ENTRIES
    )
);

export function resetBondsCacheForTests(db?: Db): void {
  if (db) bondsBookCache.delete(db);
  else bondsBookCache.clear();
}

function memoizeJson(payload: unknown): MemoizedJsonResponse {
  const body = JSON.stringify(payload);
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  return { body, etag };
}

function sendMemoizedJson(request: Request, entry: MemoizedJsonResponse): NextResponse {
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch === entry.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: { ETag: entry.etag, "Cache-Control": BONDS_CACHE_CONTROL },
    });
  }
  return new NextResponse(entry.body, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ETag: entry.etag,
      "Cache-Control": BONDS_CACHE_CONTROL,
    },
  });
}

async function loadBondExchangeBook(db: Db, exchange: string): Promise<CachedBondExchangeBook> {
  const gameState = await getCachedGameStateCore(db);
  const currentTurn = gameState?.currentTurn ?? 1;

  // Get all non-matured bonds + FX rates (needed to anchor-normalize the
  // cross-currency `totalOutstanding` summary).
  const [bonds, fxByCurrency] = await Promise.all([
    bondsCollection(db)
      .find(
        { matured: false },
        {
          // Listing fields only; holders trimmed to units (the map needs the
          // count and the units sum, not full holder entries).
          projection: {
            issuerType: 1,
            countryId: 1,
            currencyCode: 1,
            corporationId: 1,
            issuerName: 1,
            couponRate: 1,
            maturityTurns: 1,
            issuedAtTurn: 1,
            maturityTurn: 1,
            marketPrice: 1,
            totalIssued: 1,
            publicFloat: 1,
            defaulted: 1,
            createdAt: 1,
            "holders.units": 1,
          },
        }
      )
      .sort({ createdAt: -1 })
      .toArray(),
    loadFxRatesByCurrency(db),
  ]);

  if (bonds.length === 0) {
    return {
      bondListings: [],
      totalOutstandingAnchor: 0,
      counts: { corpActive: 0, corpDefaulted: 0, sovActive: 0, sovDefaulted: 0 },
      previewByRows: new Map(),
    };
  }

  const corpIds = [
    ...new Set(bonds.filter(isCorporateBond).map((bond) => bond.corporationId.toString())),
  ];
  interface CorpProjection {
    _id: Corporation["_id"];
    name: string;
    sequentialId?: number;
    logoUrl?: string;
    brandColor?: string;
    headquartersState: string;
    countryId: CountryId;
    type: string;
  }
  const corporations =
    corpIds.length > 0
      ? await corporationsCollection(db)
          .find({ _id: { $in: corpIds.map((id) => new ObjectId(id)) } })
          .project<CorpProjection>({
            _id: 1,
            name: 1,
            sequentialId: 1,
            logoUrl: 1,
            brandColor: 1,
            headquartersState: 1,
            countryId: 1,
            type: 1,
          })
          .toArray()
      : [];
  const corpMap = new Map(corporations.map((c) => [c._id.toString(), c]));

  const filteredBonds = bonds.filter((bond) => {
    if (exchange === "global") return true;
    const targetCountry = getCountryForExchange(exchange);
    if (!targetCountry) return true;
    if (isSovereignBond(bond)) {
      const countryId = getBondCountryId(bond);
      return countryId === targetCountry;
    }
    const corp = corpMap.get(bond.corporationId.toString());
    if (!corp) return false;
    return corp.countryId === targetCountry;
  });

  let totalOutstandingAnchor = 0;

  const sovereignRisks = await loadSovereignRiskDisclosures(
    db,
    filteredBonds.filter(isSovereignBond).map((b) => getBondCountryId(b))
  );
  const bondListings = filteredBonds.map((bond) => {
    const corp = corpMap.get(bond.corporationId.toString());
    const turnsRemaining = Math.max(0, bond.maturityTurn - currentTurn);
    const totalUnitsHeld = bond.holders.reduce((sum, h) => sum + h.units, 0);
    const totalUnits = Math.floor(bond.totalIssued / BOND_UNIT_FACE_VALUE);

    const bondCcy = (bond.currencyCode ??
      (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined)) as CurrencyCode | undefined;
    const bondFxRate = bondCcy ? (fxByCurrency.get(bondCcy) ?? 1) : 1;
    totalOutstandingAnchor += corpCapitalToAnchor(bond.totalIssued, bondCcy, bondFxRate);

    const countryId = isCorporateBond(bond) ? corp?.countryId : bond.countryId;

    return {
      _id: bond._id.toString(),
      issuerType: bond.issuerType ?? "corporation",
      sovereignRisk:
        bond.issuerType === "sovereign" ? (sovereignRisks.get(bond.countryId ?? "") ?? null) : null,
      countryId,
      currencyCode: bondCcy ?? null,
      corporationId: bond.corporationId.toString(),
      corporationName: getBondIssuerDisplayName(bond, corp?.name),
      corporationSequentialId: corp?.sequentialId,
      logoUrl: corp?.logoUrl,
      brandColor: corp?.brandColor,
      corporationType: corp?.type,
      pricePerUnit: Math.round(BOND_UNIT_FACE_VALUE * bond.marketPrice * 100) / 100,
      couponRate: bond.couponRate,
      maturityLabel:
        BOND_MATURITY_LABELS[bond.maturityTurns as BondMaturityTurns] ??
        `${bond.maturityTurns} turns`,
      maturityTurns: bond.maturityTurns,
      issuedAtTurn: bond.issuedAtTurn,
      maturityTurn: bond.maturityTurn,
      turnsRemaining,
      marketPrice: bond.marketPrice,
      totalIssued: bond.totalIssued,
      publicFloat: bond.publicFloat,
      totalUnits,
      totalUnitsHeld,
      defaulted: bond.defaulted,
      holders: bond.holders.length,
      yieldToMaturity: calculateBondYieldToMaturityPercent(
        bond.couponRate,
        bond.marketPrice,
        turnsRemaining
      ),
    };
  });

  const counts = countBonds(bondListings);
  return {
    bondListings,
    totalOutstandingAnchor,
    counts,
    previewByRows: new Map(),
  };
}

function getCachedBondExchangeBook(db: Db, exchange: string): Promise<CachedBondExchangeBook> {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return loadBondExchangeBook(db, exchange);
  }
  const key = `${dbName}:${exchange}`;
  const now = Date.now();
  const dbCache = bondsBookCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadBondExchangeBook(db, exchange).catch((err) => {
    const cur = bondsBookCache.peek(db);
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + BONDS_CACHE_TTL_MS, promise });
  return promise;
}

/** An empty listing in the shape the bonds tab expects. */
function emptyListing() {
  return {
    bonds: [],
    totalOutstanding: 0,
    totalCount: 0,
    page: 1,
    pageSize: BOND_PAGE_SIZE,
    totalPages: 1,
    counts: { corpActive: 0, corpDefaulted: 0, sovActive: 0, sovDefaulted: 0 },
  };
}

/**
 * GET /api/bonds
 * List all active (non-matured) bonds for the stock market bonds tab.
 * Optional query param: ?exchange=nyse|ftse|global (filters by corp HQ country)
 */
export async function GET(request: Request) {
  try {
    const db = await getDb();
    const url = new URL(request.url);
    const exchange = url.searchParams.get("exchange") || "global";

    // Filter by country access: NYSE→US, FTSE→UK
    const authUser = await getAuthUser();
    const isAdmin = authUser?.isAdmin === true;
    if (!isAdmin) {
      const enabledCountries = await getEnabledCountryIds();
      const requiredCountry = exchange ? getCountryForExchange(exchange) : undefined;
      if (requiredCountry && !enabledCountries.includes(requiredCountry as CountryId)) {
        return NextResponse.json(emptyListing());
      }
    }

    // Country access gate runs before the cache lookup so unauthorized viewers
    // never read or poison cached exchange books.
    const book = await getCachedBondExchangeBook(db, exchange);
    const previewRows = parsePreviewRows(url.searchParams.get("preview"));
    if (previewRows !== null) {
      let memo = book.previewByRows.get(previewRows);
      if (!memo) {
        memo = memoizeJson({
          bonds: topBondsForPreview(book.bondListings, previewRows),
          totalOutstanding: book.totalOutstandingAnchor,
          totalCount: Math.min(book.bondListings.length, previewRows),
          page: 1,
          pageSize: previewRows,
          totalPages: 1,
          counts: book.counts,
        });
        book.previewByRows.set(previewRows, memo);
      }
      return sendMemoizedJson(request, memo);
    }

    // Ship one page of rows instead of the whole bond book to keep mobile payloads small.
    const page = selectBondPage(book.bondListings, parseBondListingQuery(url.searchParams));
    return conditionalJson(request, {
      bonds: page.bonds,
      totalOutstanding: book.totalOutstandingAnchor,
      totalCount: page.totalCount,
      page: page.page,
      pageSize: page.pageSize,
      totalPages: page.totalPages,
      counts: book.counts,
    });
  } catch (error) {
    return handleRouteError(error, { request, route: "/api/bonds" });
  }
}
