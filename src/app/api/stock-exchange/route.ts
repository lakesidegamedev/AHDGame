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

    const db = await getDb();

    // Read from pre-computed snapshot (single document read)
    const snapshot = await stockExchangeSnapshotsCollection(db).findOne({ _id: exchange });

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

    if (previewRows) {
      return conditionalJson(request, {
        exchange: exchange.toUpperCase(),
        exchangeName: snapshot.exchangeName,
        listings: topStocksForPreview(snapshot.listings, previewRows),
        unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
        turn: snapshot.turn,
        asOf: snapshot.createdAt,
      });
    }

    if (parsedQuery?.ok && parsedQuery.mode === "summary") {
      return conditionalJson(request, {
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
      return conditionalJson(request, {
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

    return conditionalJson(request, {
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
