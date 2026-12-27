import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
import { NextResponse } from "next/server";
import { conditionalJson } from "@/lib/api/conditionalJson";
import { parsePreviewRows, topStocksForPreview } from "@/lib/market/overviewPreview";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { EXCHANGE_API_KEYS } from "@/lib/constants/exchangeRegistryTables";
import { getExchangeLabel } from "@/lib/stockExchange/rules/exchangeRegistry";
import { aggregateExchangeTotals } from "@/lib/stockExchange/aggregate";
import {
  parseStockExchangeQuery,
  queryStockExchangeListings,
} from "@/lib/stockExchange/queryListings";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";

const STOCK_EXCHANGE_CACHE_CONTROL = "private, no-cache";
const MAX_ENTRIES_PER_EXCHANGE = 50;

const SUMMARY_PROJECTION = {
  _id: 1,
  exchangeName: 1,
  turn: 1,
  createdAt: 1,
  unlistedPrivateCount: 1,
  "listings.marketCap": 1,
  "listings.marketCapAnchor": 1,
} as const;

const META_PROJECTION = {
  _id: 1,
  turn: 1,
  createdAt: 1,
} as const;

interface MemoizedSnapshotResponse {
  versionKey: string;
  body: string;
  etag: string;
}

const MAX_STOCK_EXCHANGE_BUCKETS = 32;
const stockExchangeCache = createDbScopedCache(
  () => new BoundedLruMap<string, Map<string, MemoizedSnapshotResponse>>(MAX_STOCK_EXCHANGE_BUCKETS)
);

export function resetStockExchangeCacheForTests(db?: Db): void {
  if (db) stockExchangeCache.delete(db);
  else stockExchangeCache.clear();
}

function snapshotVersionKey(turn: number, createdAt: Date | string | null | undefined): string {
  const ts = createdAt ? new Date(createdAt).getTime() : 0;
  return `${turn}:${Number.isFinite(ts) ? ts : 0}`;
}

function memoizeAndSend(
  request: Request,
  exchangeBucket: Map<string, MemoizedSnapshotResponse> | null,
  modeKey: string,
  versionKey: string,
  payload: unknown
): NextResponse {
  const body = JSON.stringify(payload);
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  if (exchangeBucket) {
    if (exchangeBucket.has(modeKey)) {
      exchangeBucket.delete(modeKey);
    } else if (exchangeBucket.size >= MAX_ENTRIES_PER_EXCHANGE) {
      const oldestKey = exchangeBucket.keys().next().value;
      if (oldestKey !== undefined) exchangeBucket.delete(oldestKey);
    }
    exchangeBucket.set(modeKey, { versionKey, body, etag });
  }
  return sendMemoizedResponse(request, { versionKey, body, etag });
}

function sendMemoizedResponse(request: Request, entry: MemoizedSnapshotResponse): NextResponse {
  const ifNoneMatch = request.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch === entry.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: { ETag: entry.etag, "Cache-Control": STOCK_EXCHANGE_CACHE_CONTROL },
    });
  }
  return new NextResponse(entry.body, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      ETag: entry.etag,
      "Cache-Control": STOCK_EXCHANGE_CACHE_CONTROL,
    },
  });
}

function getExchangeBucket(db: Db, dbName: string, exchange: string) {
  const dbCache = stockExchangeCache.get(db);
  const bucketKey = `${dbName}:${exchange}`;
  let bucket = dbCache.get(bucketKey);
  if (!bucket) {
    bucket = new Map();
    dbCache.set(bucketKey, bucket);
  }
  return bucket;
}

/**
 * GET /api/stock-exchange?exchange=nyse|ftse|nikkei|tsx|dax|global
 * Returns pre-computed stock exchange data from the snapshot collection.
 * Supports `preview=N`, `summary=1`, or paginated/sorted/filtered queries
 * (`page`, `pageSize`/`limit`, `sort`, `sortDir`/`dir`, `timeframe`, `search`, `includeNpp`).
 * Snapshots are rebuilt each turn and refreshed every five minutes for intraday float/price.
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const exchange = searchParams.get("exchange")?.toLowerCase();
    const previewRows = parsePreviewRows(searchParams.get("preview"));
    const parsedQuery = previewRows ? null : parseStockExchangeQuery(searchParams);

    if (!exchange || !EXCHANGE_API_KEYS.has(exchange)) {
      return errorResponse(
        400,
        `Invalid exchange. Use one of: ${[...EXCHANGE_API_KEYS].join(", ")}`
      );
    }

    if (parsedQuery && !parsedQuery.ok) {
      return errorResponse(400, parsedQuery.error);
    }

    const modeKey = previewRows
      ? `preview:${previewRows}`
      : parsedQuery?.ok && parsedQuery.mode === "summary"
        ? "summary"
        : parsedQuery?.ok && parsedQuery.mode === "paginated"
          ? `page:${JSON.stringify(parsedQuery.options)}`
          : "full";

    const db = await getDb();
    const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
    const exchangeBucket = dbName.length > 0 ? getExchangeBucket(db, dbName, exchange) : null;
    const cachedEntry = exchangeBucket?.get(modeKey);

    const collection = stockExchangeSnapshotsCollection(db);

    // On warm cache hits for full/preview/paginated modes, check only snapshot
    // version metadata to avoid transferring the entire listings array.
    if (cachedEntry && modeKey !== "summary") {
      const meta = await collection.findOne({ _id: exchange }, { projection: META_PROJECTION });
      if (meta && snapshotVersionKey(meta.turn, meta.createdAt) === cachedEntry.versionKey) {
        return sendMemoizedResponse(request, cachedEntry);
      }
    }

    const snapshot =
      modeKey === "summary"
        ? await collection.findOne({ _id: exchange }, { projection: SUMMARY_PROJECTION })
        : await collection.findOne({ _id: exchange });

    if (!snapshot) {
      // Fallback: return empty listings if snapshot doesn't exist yet
      // (e.g., before first turn processing after deployment)
      const emptyExtra =
        parsedQuery?.ok && parsedQuery.mode === "paginated"
          ? {
              page: 1,
              pageSize: parsedQuery.options.pageSize,
              totalCount: 0,
              totalPages: 1,
              nppCount: 0,
              hasMore: false,
            }
          : parsedQuery?.ok && parsedQuery.mode === "summary"
            ? { totalCount: 0, totalMarketCap: 0 }
            : {};

      return conditionalJson(request, {
        exchange: exchange.toUpperCase(),
        exchangeName: getExchangeLabel(exchange),
        listings: [],
        unlistedPrivateCount: 0,
        turn: 0,
        asOf: null,
        ...emptyExtra,
      });
    }

    const versionKey = snapshotVersionKey(snapshot.turn, snapshot.createdAt);
    if (cachedEntry && cachedEntry.versionKey === versionKey) {
      return sendMemoizedResponse(request, cachedEntry);
    }

    if (previewRows) {
      return memoizeAndSend(request, exchangeBucket, modeKey, versionKey, {
        exchange: exchange.toUpperCase(),
        exchangeName: snapshot.exchangeName,
        listings: topStocksForPreview(snapshot.listings, previewRows),
        unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
        turn: snapshot.turn,
        asOf: snapshot.createdAt,
      });
    }

    if (parsedQuery?.ok && parsedQuery.mode === "summary") {
      return memoizeAndSend(request, exchangeBucket, modeKey, versionKey, {
        exchange: exchange.toUpperCase(),
        exchangeName: snapshot.exchangeName,
        listings: [],
        totalCount: snapshot.listings.length,
        totalMarketCap: aggregateExchangeTotals(snapshot.listings).marketCap,
        unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
        turn: snapshot.turn,
        asOf: snapshot.createdAt,
      });
    }

    if (parsedQuery?.ok && parsedQuery.mode === "paginated") {
      const paged = queryStockExchangeListings(snapshot.listings, parsedQuery.options);
      return memoizeAndSend(request, exchangeBucket, modeKey, versionKey, {
        exchange: exchange.toUpperCase(),
        exchangeName: snapshot.exchangeName,
        listings: paged.listings,
        page: paged.page,
        pageSize: paged.pageSize,
        totalCount: paged.totalCount,
        totalPages: paged.totalPages,
        nppCount: paged.nppCount,
        hasMore: paged.hasMore,
        unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
        turn: snapshot.turn,
        asOf: snapshot.createdAt,
      });
    }

    return memoizeAndSend(request, exchangeBucket, modeKey, versionKey, {
      exchange: exchange.toUpperCase(),
      exchangeName: snapshot.exchangeName,
      listings: snapshot.listings,
      unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
      turn: snapshot.turn,
      asOf: snapshot.createdAt,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
