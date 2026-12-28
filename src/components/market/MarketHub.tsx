"use client";

import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { CommodityData, ExchangeData } from "@/app/country/[code]/stockmarket/types";
import { MARKET_TABS, parseMarketTab, type MarketTab } from "@/lib/market/hubTabs";
import dynamic from "next/dynamic";
import { MarketOverview } from "./MarketOverview";
import {
  offersQuery,
  sectorsUrl,
  SUPPLY_PAGE_SIZE,
  type SectorsForSaleResponse,
  type SupplyOffersResponse,
} from "./marketEndpoints";
import { DEFAULT_OFFER_VIEW } from "@/lib/corporations/supplyExchange/offerOrdering";
import type { MarketOverviewPreviews } from "@/lib/market/loadOverviewPreviews";
import { useMarketJson } from "./useMarketJson";
import {
  useEnabledCountries,
  useCountryDisplayName,
  useActivePreset,
} from "@/contexts/RegisteredCountriesContext";
import { useHasSession } from "@/contexts/AuthDataContext";
import { buildRuntimeExchangeMeta } from "@/app/country/[code]/stockmarket/stockMarketRouting";
import {
  ExchangeSelector,
  type ExchangeCompareRow,
} from "@/app/country/[code]/stockmarket/components/ExchangeSelector";
import { getExchangeApiKey } from "@/lib/stockExchange/rules/exchangeRegistry";
import { aggregateExchangeTotals } from "@/lib/stockExchange/aggregate";

// Only the selected tab mounts its content. The default overview stays eager.
const PanelFallback = () => (
  <div className="h-64 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
);

// Sized to the chart card's own chrome and plot height (h-60 sm:h-80) so the
// tabs below do not jump when the chart chunk arrives.
const ChartFallback = () => (
  <div
    className="overflow-hidden rounded-xl border border-card-border bg-card shadow-sm"
    aria-hidden="true"
  >
    <div className="space-y-2 border-b border-card-border px-4 pt-4 pb-3">
      <div className="h-5 w-48 animate-pulse rounded bg-muted" />
      <div className="h-4 w-3/4 max-w-xl animate-pulse rounded bg-muted" />
      <div className="min-h-5 h-5 w-40 animate-pulse rounded bg-muted" />
      <div className="h-7 w-72 animate-pulse rounded bg-muted" />
    </div>
    <div className="px-4 pt-3">
      <div className="mb-2 h-4 w-56 animate-pulse rounded bg-muted" />
      <div className="mb-2 min-h-4 h-4 w-48 animate-pulse rounded bg-muted" />
      <div className="h-60 w-full animate-pulse rounded bg-muted sm:h-80" />
    </div>
    <div className="mt-3 border-t border-card-border px-4 py-2">
      <div className="h-10 w-full animate-pulse rounded bg-muted sm:h-8" />
    </div>
  </div>
);

const StockMarketChart = dynamic(
  () =>
    import("@/app/country/[code]/stockmarket/components/MarketOverview").then(
      (m) => m.StockMarketChart
    ),
  { ssr: false, loading: ChartFallback }
);

const StocksPanel = dynamic(() => import("./MarketPanels").then((m) => m.StocksPanel), {
  loading: PanelFallback,
});
const BondsPanel = dynamic(() => import("./MarketPanels").then((m) => m.BondsPanel), {
  loading: PanelFallback,
});
const FundsPanel = dynamic(() => import("./MarketPanels").then((m) => m.FundsPanel), {
  loading: PanelFallback,
});
const SectorsPanel = dynamic(() => import("./MarketPanels").then((m) => m.SectorsPanel), {
  loading: PanelFallback,
});
const WealthPanel = dynamic(() => import("./MarketPanels").then((m) => m.WealthPanel), {
  loading: PanelFallback,
});
const CurrenciesPanel = dynamic(() => import("./MarketPanels").then((m) => m.CurrenciesPanel), {
  loading: PanelFallback,
});
const CommoditiesPanel = dynamic(
  () => import("./CommoditiesPanel").then((m) => m.CommoditiesPanel),
  {
    loading: PanelFallback,
  }
);
const SupplyDealsPanel = dynamic(
  () => import("./SupplyDealsPanel").then((m) => m.SupplyDealsPanel),
  { loading: PanelFallback }
);
const SubsidiaryGroupsPanel = dynamic(
  () => import("./SubsidiaryGroupsPanel").then((m) => m.SubsidiaryGroupsPanel),
  { loading: PanelFallback }
);

const CHART_KEY = "market.chartOpen";

// Header CTA: a link or a button that opens the founding modal. Its module
// reaches the founding-cost rules and every country's economy constants (about
// 250 KB of source) for one button, so it loads after the hub paints. The
// placeholder holds the button's height so the heading row does not move.
const MarketCorporationAction = dynamic(
  () => import("./MarketCorporationAction").then((m) => m.MarketCorporationAction),
  {
    loading: () => (
      <div className="h-9 w-36 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
    ),
  }
);

/** Chart visibility, remembered per browser; expanded until the player hides it. */
function useChartOpen(): {
  chartOpen: boolean;
  chartReady: boolean;
  setChartOpen: (open: boolean) => void;
} {
  // Keep SSR and initial hydration aligned, then sync preference immediately in
  // the effect instead of deferring a frame via requestAnimationFrame.
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem(CHART_KEY) !== "0");
    } catch {
      setOpen(true);
    }
  }, []);
  return {
    chartOpen: open ?? true,
    chartReady: open !== null,
    setChartOpen: (next) => {
      setOpen(next);
      try {
        window.localStorage.setItem(CHART_KEY, next ? "1" : "0");
      } catch {
        // storage unavailable: the choice lasts for this visit
      }
    },
  };
}

export function MarketHub({
  previews,
  initialStocks,
}: {
  previews?: MarketOverviewPreviews | null;
  initialStocks?: ExchangeData | null;
} = {}) {
  const groupT = useTranslations("corporations.marketGroups");
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tab = parseMarketTab(searchParams.get("tab"));
  const tabsId = useId();
  const tabId = (key: MarketTab) => `${tabsId}-tab-${key}`;
  const panelId = (key: MarketTab) => `${tabsId}-panel-${key}`;
  const [focusedTab, setFocusedTab] = useState<MarketTab | null>(null);
  const enabledCountries = useEnabledCountries();
  const countryName = useCountryDisplayName();
  const activePreset = useActivePreset();
  const exchangeMeta = useMemo(
    () => buildRuntimeExchangeMeta(new Set(enabledCountries), countryName, activePreset),
    [enabledCountries, countryName, activePreset]
  );
  const selectedExchange = searchParams.get("exchange")?.toUpperCase() ?? "global";
  const exchangeFilter = exchangeMeta[selectedExchange] ? selectedExchange : "global";
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareData, setCompareData] = useState<Record<string, ExchangeCompareRow>>({});
  const [compareLoading, setCompareLoading] = useState(false);
  const [marketVersion, setMarketVersion] = useState(0);

  const commodities = useMarketJson<{ commodities?: CommodityData[] }>(
    tab === "commodities" || (tab === "overview" && previews?.movers == null)
      ? "/api/commodities"
      : null
  );
  const sectors = useMarketJson<SectorsForSaleResponse>(
    tab === "overview" ? `${sectorsUrl(1)}&preview=5` : null
  );
  // Standing supply offers name the viewer's corporations and require auth, so
  // a signed-out visit must not request them (the 401 is a console error).
  const hasSession = useHasSession();
  const offers = useMarketJson<SupplyOffersResponse>(
    hasSession && (tab === "overview" || tab === "commodities")
      ? `/api/supply-offers?${offersQuery({ ...DEFAULT_OFFER_VIEW, kind: "all" }, 1, SUPPLY_PAGE_SIZE)}`
      : null
  );
  const list = commodities.data?.commodities ?? null;
  const supplyEnabled = offers.data?.enabled === true;
  const { chartOpen, chartReady, setChartOpen } = useChartOpen();

  async function loadMissingComparisons() {
    if (compareLoading) return;
    const missing = Object.entries(exchangeMeta).filter(([key]) => !compareData[key]);
    if (missing.length === 0) return;
    setCompareLoading(true);
    try {
      const rows = await Promise.allSettled(
        missing.map(async ([key, meta]) => {
          const response = await fetch(
            `/api/stock-exchange?exchange=${encodeURIComponent(meta.exchangeApi)}&summary=1`,
            { cache: "no-store" }
          );
          if (!response.ok) throw new Error("Could not load exchange summary");
          const json = (await response.json()) as ExchangeData;
          const listings = json.listings ?? [];
          return [
            key,
            {
              listings: json.totalCount ?? listings.length,
              marketCap: json.totalMarketCap ?? aggregateExchangeTotals(listings).marketCap,
            },
          ] as const;
        })
      );
      setCompareData((previous) => ({
        ...previous,
        ...Object.fromEntries(
          rows.flatMap((row) => (row.status === "fulfilled" ? [row.value] : []))
        ),
      }));
    } finally {
      setCompareLoading(false);
    }
  }

  const setTab = (next: MarketTab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", next);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const tabCount = MARKET_TABS.length;
    let nextIndex: number;
    switch (event.key) {
      case "ArrowLeft":
        nextIndex = (index + tabCount - 1) % tabCount;
        break;
      case "ArrowRight":
        nextIndex = (index + 1) % tabCount;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = tabCount - 1;
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (!event.repeat) setTab(MARKET_TABS[index].key);
        return;
      default:
        return;
    }
    event.preventDefault();
    document.getElementById(tabId(MARKET_TABS[nextIndex].key))?.focus({ preventScroll: true });
  };

  const setExchange = (next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "global") params.delete("exchange");
    else params.set("exchange", next);
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  const exchangeApi =
    exchangeFilter === "global"
      ? "global"
      : (getExchangeApiKey(exchangeFilter, activePreset) ?? "global");

  const panels: Record<MarketTab, ReactNode> = {
    overview: (
      <MarketOverview
        commodities={commodities}
        previews={previews}
        sectors={sectors}
        offers={offers}
      />
    ),
    stocks: (
      <StocksPanel
        key={`${exchangeApi}-${marketVersion}`}
        exchange={exchangeApi}
        initialData={marketVersion === 0 ? initialStocks : null}
      />
    ),
    bonds: <BondsPanel />,
    funds: <FundsPanel />,
    "sub-groups": <SubsidiaryGroupsPanel country={exchangeFilter} />,
    wealth: <WealthPanel exchange={exchangeApi} />,
    sectors: <SectorsPanel />,
    commodities: (
      <CommoditiesPanel
        commodities={list}
        loading={commodities.loading}
        error={commodities.error}
        supplyEnabled={supplyEnabled}
      />
    ),
    supply: <SupplyDealsPanel />,
    currencies: <CurrenciesPanel />,
  };

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-heading font-bold text-foreground">The Market</h1>
              {tab === "stocks" && <WikiHelpLink screen="stock-market" />}
              {tab === "bonds" && <WikiHelpLink screen="bond-market" />}
            </div>
          </div>
          <MarketCorporationAction
            onCorporationFounded={() => {
              setMarketVersion((v) => v + 1);
              router.refresh();
            }}
          />
        </div>

        {(tab === "overview" || tab === "stocks") && (
          <section aria-label="Stock market chart">
            <div className="flex items-center justify-between">
              <h2 className="text-heading font-bold text-foreground">Stock market</h2>
              <button
                type="button"
                aria-expanded={chartOpen}
                disabled={!chartReady}
                onClick={() => setChartOpen(!chartOpen)}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-card-border px-2.5 text-body-sm font-medium text-foreground enabled:hover:bg-card-elevated disabled:cursor-wait"
              >
                {chartOpen ? (
                  <ChevronUp className="h-3.5 w-3.5" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" />
                )}
                {chartOpen ? "Hide chart" : "Show chart"}
              </button>
            </div>
            <div className="mt-3 flex w-full min-w-0 flex-wrap items-start justify-end">
              <ExchangeSelector
                exchangeMeta={exchangeMeta}
                exchangeFilter={exchangeFilter}
                compareData={compareData}
                compareLoading={compareLoading}
                compareOpen={compareOpen}
                onToggleCompare={() => {
                  if (!compareOpen) void loadMissingComparisons();
                  setCompareOpen(!compareOpen);
                }}
                onRetryCompare={() => void loadMissingComparisons()}
                onSelect={setExchange}
              />
            </div>
            {chartOpen && (
              <StockMarketChart exchangeFilter={exchangeFilter} refreshKey={null} currentTurn={0} />
            )}
          </section>
        )}

        <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
          <div
            role="tablist"
            aria-label="Market sections"
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null);
            }}
            className="flex min-w-max gap-1 border-b border-card-border"
          >
            {MARKET_TABS.map((t, index) => (
              <button
                key={t.key}
                id={tabId(t.key)}
                type="button"
                role="tab"
                aria-controls={panelId(t.key)}
                aria-selected={tab === t.key}
                tabIndex={(focusedTab ?? tab) === t.key ? 0 : -1}
                onFocus={(event) => {
                  setFocusedTab(t.key);
                  event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                }}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                onClick={() => setTab(t.key)}
                className={`whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors sm:text-body focus-visible:outline-2 focus-visible:-outline-offset-2 ${
                  tab === t.key
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                }`}
              >
                {t.key === "sub-groups" ? groupT("tab") : t.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          {MARKET_TABS.map(({ key }) => (
            <div
              key={key}
              id={panelId(key)}
              role="tabpanel"
              aria-labelledby={tabId(key)}
              hidden={tab !== key}
              tabIndex={0}
            >
              {tab === key && panels[key]}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
