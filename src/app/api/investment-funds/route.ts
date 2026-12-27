import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { listActiveFunds, listSnapshotsForFunds } from "@/lib/indexFunds/fundQueries";
import { buildFundNavMetrics } from "@/lib/indexFunds/fundNavMetrics";
import { filterFundsForExchange } from "@/lib/indexFunds/fundExchangeFilter";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";

const FUNDS_CACHE_TTL_MS = 30_000;
const fundsCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
const fundsInflight = new Map<string, Promise<Record<string, unknown>>>();

/** Test / admin seam: drop cached investment funds listings. */
export function invalidateInvestmentFundsCache(): void {
  fundsCache.clear();
  fundsInflight.clear();
}

function parsePositivePreview(raw: string | null): number | null {
  if (!raw) return null;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 48 || code > 57) return null;
  }
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? Math.min(n, 50) : null;
}

// GET /api/investment-funds - List active funds available for subscription
// Query: exchange=global|US|JP|... (matches stock market exchange selector), preview=N
export async function GET(request: Request) {
  try {
    const db = await getDb();

    const { searchParams } = new URL(request.url);
    const exchangeParam = (searchParams.get("exchange") ?? "global").toUpperCase();
    const exchange: "global" | CountryId =
      exchangeParam === "GLOBAL" || exchangeParam === ""
        ? "global"
        : exchangeParam in COUNTRY_CONFIGS
          ? (exchangeParam as CountryId)
          : "global";
    const previewLimit = parsePositivePreview(searchParams.get("preview"));
    const canCache = typeof db.databaseName === "string" && db.databaseName.length > 0;
    const cacheKey = `${db.databaseName}:${exchange}:${previewLimit ?? "all"}`;
    const now = Date.now();
    const cached = canCache ? fundsCache.get(cacheKey) : undefined;
    if (cached && now < cached.expiresAt) {
      return NextResponse.json(cached.payload);
    }

    let inflight = canCache ? fundsInflight.get(cacheKey) : undefined;
    if (!inflight) {
      inflight = (async () => {
        let funds = await listActiveFunds(db);
        funds = filterFundsForExchange(funds, exchange);

        if (previewLimit != null) {
          funds = [...funds]
            .sort((a, b) => b.quotedNav * b.unitSupply - a.quotedNav * a.unitSupply)
            .slice(0, previewLimit);
        }

        const fundIds = funds.map((f) => f._id);
        const snapshotLimit = previewLimit != null ? 25 : 50;
        const snapshotMap = await listSnapshotsForFunds(db, fundIds, snapshotLimit);

        const publicFunds = funds.map((fund) => {
          const snapshots = snapshotMap.get(fund._id.toString()) ?? [];
          const metrics = buildFundNavMetrics(snapshots);
          const aumAnchor = fund.quotedNav * fund.unitSupply;

          return {
            id: fund.slug,
            slug: fund.slug,
            name: fund.name,
            tickerSymbol: fund.tickerSymbol,
            scope: fund.scope,
            kind: fund.kind,
            countryId: fund.countryId ?? null,
            sectorType: fund.sectorType ?? null,
            anchorCurrencyCode: fund.anchorCurrencyCode,
            quotedNav: fund.quotedNav,
            unitSupply: fund.unitSupply,
            aumAnchor,
            backingRatio: fund.backingRatio ?? null,
            status: fund.status,
            navChange1: metrics.navChange1,
            navChange24: metrics.navChange24,
            navChange48: metrics.navChange48,
            navSparkline: metrics.sparkline,
            topHoldings: fund.targetConstituents.slice(0, 5).map((c) => ({
              corporationId: c.corporationId.toString(),
              weight: c.targetWeight,
            })),
          };
        });

        const payload = { funds: publicFunds, exchange };
        if (canCache) {
          fundsCache.set(cacheKey, { expiresAt: Date.now() + FUNDS_CACHE_TTL_MS, payload });
        }
        return payload;
      })().finally(() => {
        if (canCache) fundsInflight.delete(cacheKey);
      });
      if (canCache) fundsInflight.set(cacheKey, inflight);
    }

    return NextResponse.json(await inflight);
  } catch (error) {
    return handleRouteError(error);
  }
}
