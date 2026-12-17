"use client";

import { useCurrency } from "@/contexts/CurrencyContext";
import type { CommodityData, ExchangeData } from "@/app/country/[code]/stockmarket/types";
import {
  BONDS_PREVIEW_URL,
  FUNDS_URL,
  STOCKS_PREVIEW_URL,
  type BondsResponse,
  type FundsResponse,
  type SectorsForSaleResponse,
  type SupplyOffersResponse,
} from "./marketEndpoints";
import { priceCapBasisText } from "@/lib/market/priceCapBasis";
import { PreviewCard, PreviewRow, pctText, toneClass, vsBasePct } from "./marketUi";
import { useMarketJson } from "./useMarketJson";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { COMMODITY_LABELS } from "@/lib/constants/commoditiesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { MarketOverviewPreviews } from "@/lib/market/loadOverviewPreviews";
import {
  MARKET_OVERVIEW_ROWS,
  cappedSummary,
  commodityOverview,
  topStocksForPreview,
} from "@/lib/market/overviewPreview";
import { formatCount, formatPercent } from "@/lib/ui/numbers";

const byDesc =
  <T,>(score: (t: T) => number) =>
  (a: T, b: T) =>
    score(b) - score(a);

type PreviewRequest<T> = ReturnType<typeof useMarketJson<T>>;

export function MarketOverview({
  commodities,
  previews,
  sectors,
  offers,
}: {
  commodities: PreviewRequest<{ commodities?: CommodityData[] }>;
  previews?: MarketOverviewPreviews | null;
  sectors: PreviewRequest<SectorsForSaleResponse>;
  offers: PreviewRequest<SupplyOffersResponse>;
}) {
  const { formatAmount, formatListingPrice } = useCurrency();
  const stocks = useMarketJson<ExchangeData>(previews?.stocks == null ? STOCKS_PREVIEW_URL : null);
  const bonds = useMarketJson<BondsResponse>(BONDS_PREVIEW_URL);
  const funds = useMarketJson<FundsResponse>(FUNDS_URL);

  const topStocks =
    previews?.stocks ?? topStocksForPreview(stocks.data?.listings ?? [], MARKET_OVERVIEW_ROWS);
  const topBonds = (bonds.data?.bonds ?? [])
    .filter((b) => b.issuerType !== "sovereign" && !b.defaulted && b.publicFloat > 0)
    .sort(byDesc((b) => b.yieldToMaturity))
    .slice(0, 5);
  const topFunds = [...(funds.data?.funds ?? [])].sort(byDesc((f) => f.aumAnchor)).slice(0, 5);
  const local = commodityOverview(commodities.data?.commodities ?? []);
  const movers = previews?.movers ?? local.movers;
  const capped: { commodity: string; label: string; vsBasePct: number | null }[] =
    previews?.capped ?? local.capped.map((c) => ({ ...c, vsBasePct: vsBasePct(c) }));
  const capBasis = (movers as Partial<CommodityData>[]).find((c) => c.priceCapBasis)?.priceCapBasis;
  const capNote = priceCapBasisText(capBasis);
  const cappedNames = cappedSummary(capped);
  const sectorRows = (sectors.data?.sectors ?? []).slice(0, 5);
  const offerRows = (offers.data?.offers ?? []).slice(0, 5);

  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <PreviewCard
        title="Stocks"
        detail="Largest by market cap, change over the last 24 hours"
        href="/market?tab=stocks"
        loading={stocks.loading}
        error={stocks.error}
        onRetry={stocks.reload}
        empty={topStocks.length === 0}
      >
        {topStocks.map((l) => (
          <PreviewRow
            key={l._id}
            href={`/corporation/${l.sequentialId}`}
            left={
              <span className="flex min-w-0 items-center gap-2">
                <CorporationLogo
                  logoUrl={l.logoUrl}
                  name={l.name}
                  size="h-5 w-5"
                  className="rounded"
                />
                <span className="truncate">{`${l.tickerSymbol ? `${l.tickerSymbol} ` : ""}${l.name}`}</span>
              </span>
            }
            right={
              // Price in the text colour, only the change carries gain/loss colour.
              <span className="inline-flex items-baseline gap-2.5">
                <span>
                  {formatListingPrice(
                    l.sharePrice,
                    l.liquidCurrencyCode as CurrencyCode | null | undefined
                  )}
                </span>
                <span
                  className={`min-w-[4.5rem] text-right text-body-sm ${toneClass(l.priceChange24h)}`}
                >
                  {pctText(l.priceChange24h)}
                </span>
              </span>
            }
          />
        ))}
      </PreviewCard>
      <PreviewCard
        title="Bonds"
        detail="Highest yield with units available"
        href="/market?tab=bonds"
        loading={bonds.loading}
        error={bonds.error}
        onRetry={bonds.reload}
        empty={topBonds.length === 0}
      >
        {topBonds.map((b) => (
          <PreviewRow
            key={b._id}
            href={`/corporation/${b.corporationSequentialId ?? b.corporationId}`}
            left={`${b.corporationName} ${b.maturityLabel}`}
            right={formatPercent(b.yieldToMaturity, 2)}
          />
        ))}
      </PreviewCard>
      <PreviewCard
        title="Funds"
        detail="Largest by assets"
        href="/market?tab=funds"
        loading={funds.loading}
        error={funds.error}
        onRetry={funds.reload}
        empty={topFunds.length === 0}
      >
        {topFunds.map((f) => (
          <PreviewRow
            key={f.id}
            href={`/country/global/stockmarket/fund/${f.slug}`}
            left={`${f.tickerSymbol} ${f.name}`}
            right={pctText(f.navChange24)}
            rightTone={toneClass(f.navChange24)}
          />
        ))}
      </PreviewCard>
      <PreviewCard
        title="Sectors for sale"
        detail={sectors.data ? `${sectors.data.totalItems} listed` : undefined}
        href="/market?tab=sectors"
        loading={sectors.loading}
        error={sectors.error}
        onRetry={sectors.reload}
        empty={sectorRows.length === 0}
      >
        {sectorRows.map((s) => (
          <PreviewRow
            key={s.id}
            href={
              s.corporationId
                ? `/corporation/${s.corporationSequentialId ?? s.corporationId}/sector/${s.id}`
                : "/sectors"
            }
            left={`${s.sectorTypeLabel}, ${s.stateName}`}
            right={s.forSalePrice != null ? formatAmount(s.forSalePrice) : "n/a"}
          />
        ))}
      </PreviewCard>
      <PreviewCard
        title="Commodities"
        detail={
          capped.length > 0
            ? "Furthest from original base price, below the cap"
            : "Furthest from original base price"
        }
        href="/market?tab=commodities"
        loading={commodities.loading}
        error={commodities.error}
        onRetry={commodities.reload}
        empty={movers.length === 0 && capped.length === 0}
      >
        {movers.map((c) => (
          <PreviewRow
            key={c.commodity}
            href={`/commodity/${c.commodity}`}
            left={c.label}
            right={pctText(vsBasePct(c))}
            rightTone={toneClass(vsBasePct(c))}
          />
        ))}
        {cappedNames && (
          <PreviewRow
            href="/market?tab=commodities"
            left={`${capped.length} ${capped.length === 1 ? "good" : "goods"} at the price cap`}
            right={pctText(capped[0]!.vsBasePct)}
            rightTone={toneClass(capped[0]!.vsBasePct)}
            note={capNote ? `${cappedNames}. The cap is ${capNote}.` : cappedNames}
          />
        )}
      </PreviewCard>
      <PreviewCard
        title="Supply deals"
        detail={
          offers.data?.enabled
            ? `${formatCount(offers.data.totalAll ?? offers.data.total)} open across all sources`
            : undefined
        }
        href="/market?tab=supply"
        loading={offers.loading}
        error={offers.error}
        onRetry={offers.reload}
        empty={offerRows.length === 0}
      >
        {offerRows.map((o) => (
          <PreviewRow
            key={o.id}
            left={
              <span className="flex min-w-0 items-center gap-2">
                <CorporationLogo
                  logoUrl={o.corporationLogoUrl}
                  name={o.corporationName}
                  size="h-5 w-5"
                  className="rounded"
                />
                <span className="truncate">{`${COMMODITY_LABELS[o.commodity]} ${o.side === "sell" ? "offered" : "sought"} by ${o.corporationName}${o.ai ? " (NPP)" : ""}`}</span>
              </span>
            }
            right={pctText(o.pricePremium * 100)}
            rightTone={toneClass(-o.pricePremium)}
          />
        ))}
      </PreviewCard>
    </div>
  );
}
