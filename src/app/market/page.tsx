import type { Metadata } from "next";
import { Suspense } from "react";
import type { ExchangeData, StockListing } from "@/app/country/[code]/stockmarket/types";
import { MarketHub } from "@/components/market/MarketHub";
import { STOCKS_PAGE_SIZE } from "@/components/market/marketEndpoints";
import { EXCHANGE_API_KEYS } from "@/lib/constants/exchangeRegistryTables";
import { stockExchangeSnapshotsCollection } from "@/lib/db/repositories/stockExchangeSnapshots";
import { parseMarketTab } from "@/lib/market/hubTabs";
import { loadOverviewPreviews } from "@/lib/market/loadOverviewPreviews";
import { getDb } from "@/lib/mongodb";
import { queryStockExchangeListings } from "@/lib/stockExchange/queryListings";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import MarketLoading from "./loading";

export const metadata: Metadata = {
  title: "The Market | A House Divided",
  description:
    "Stocks, bonds, funds, sectors for sale, commodities, supply deals and currencies in one place.",
};

async function loadInitialStocks(exchangeParam?: string): Promise<ExchangeData | null> {
  const upper = exchangeParam?.toUpperCase() ?? "";
  const apiKey = !upper || upper === "GLOBAL" ? "global" : (getExchangeApiKey(upper) ?? "global");
  if (!EXCHANGE_API_KEYS.has(apiKey)) return null;

  const db = await getDb();
  const snapshot = await stockExchangeSnapshotsCollection(db).findOne({ _id: apiKey });
  if (!snapshot) {
    return {
      exchange: apiKey.toUpperCase(),
      exchangeName: apiKey.toUpperCase(),
      listings: [],
      page: 1,
      pageSize: STOCKS_PAGE_SIZE,
      totalCount: 0,
      totalPages: 1,
      nppCount: 0,
      hasMore: false,
      unlistedPrivateCount: 0,
      turn: 0,
      asOf: null,
    };
  }

  const paged = queryStockExchangeListings(snapshot.listings, {
    page: 1,
    pageSize: STOCKS_PAGE_SIZE,
    sort: "marketCap",
    sortDir: "desc",
    timeframe: "24h",
    search: "",
    includeNpp: true,
    owner: "all",
  });

  return {
    exchange: apiKey.toUpperCase(),
    exchangeName: snapshot.exchangeName,
    listings: paged.listings.map((listing) => ({
      ...listing,
      _id: String(listing._id),
      type: listing.type as StockListing["type"],
    })),
    page: paged.page,
    pageSize: paged.pageSize,
    totalCount: paged.totalCount,
    totalPages: paged.totalPages,
    nppCount: paged.nppCount,
    hasMore: paged.hasMore,
    unlistedPrivateCount: snapshot.unlistedPrivateCount ?? 0,
    turn: snapshot.turn,
    asOf:
      snapshot.createdAt instanceof Date ? snapshot.createdAt.toISOString() : snapshot.createdAt,
  };
}

async function MarketContent({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; exchange?: string | string[] }>;
}) {
  const { tab, exchange } = await searchParams;
  const firstTab = Array.isArray(tab) ? tab[0] : tab;
  const firstExchange = Array.isArray(exchange) ? exchange[0] : exchange;
  const parsedTab = parseMarketTab(firstTab);
  const [previews, initialStocks] = await Promise.all([
    parsedTab === "overview" ? loadOverviewPreviews().catch(() => null) : Promise.resolve(null),
    parsedTab === "stocks"
      ? loadInitialStocks(firstExchange).catch(() => null)
      : Promise.resolve(null),
  ]);
  return <MarketHub previews={previews} initialStocks={initialStocks} />;
}

export default function MarketPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; exchange?: string | string[] }>;
}) {
  return (
    <Suspense fallback={<MarketLoading />}>
      <MarketContent searchParams={searchParams} />
    </Suspense>
  );
}
