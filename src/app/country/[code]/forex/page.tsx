"use client";

import { useGameEvents } from "@/hooks/useGameEvents";

import { useState, useEffect, use, Suspense, useCallback, useMemo } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, usePathname, useRouter } from "next/navigation";
import { CountryFlag } from "@/components/CountryFlag";
import { Skeleton } from "@/components/ui/Skeleton";
import BackButton from "@/components/BackButton";
import { HeroImage } from "@/components/HeroImage";
import { ExchangeRatesTable } from "@/components/forex/ExchangeRatesTable";
import { ReserveLeaders } from "@/components/forex/ReserveLeaders";
import { CentralBankPolicyStrip } from "@/components/forex/CentralBankPolicyStrip";
import { RateChart } from "@/components/forex/RateChart";
import { OrderBook } from "@/components/forex/OrderBook";
import { CurrencyWallet } from "@/components/forex/CurrencyWallet";
import type {
  ExchangeRateDisplay,
  OrderDisplay,
  WalletBalances,
  ForexTab,
  CountryMacroSnapshot,
  ReserveLeaderDisplay,
} from "./types";
import { FOREX_ACTIVE_CURRENCIES, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { computeStrengthVsReferencePercent } from "@/lib/forex/rateSemantics";
import {
  partitionForexRates,
  type ForexCountryAccess,
} from "@/components/forex/partitionForexCurrencies";
import type { CountryId } from "@/lib/constants/countriesCore";

const HERO_IMAGE_URL =
  "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/NY_stock_exchange_traders_floor_LC-U9-10548-6.jpg/960px-NY_stock_exchange_traders_floor_LC-U9-10548-6.jpg";

const VALID_TABS: ForexTab[] = ["rates", "policy", "orders", "history", "feed"];

// Only the rates tab is open on arrival. The other tab bodies and the trade
// modal load on demand; the modal in particular drags the spread-fee rules and
// the central-bank helper barrel in with it. The tab body keeps its reserved
// height while a chunk lands, so switching tabs does not collapse the page.
const PanelFallback = () => (
  <div className="space-y-4">
    <Skeleton className="h-12 w-full rounded-lg" />
    <Skeleton className="h-64 w-full rounded-xl" />
  </div>
);
const GlobalMonetaryPolicyChart = dynamic(
  () =>
    import("@/components/forex/GlobalMonetaryPolicyChart").then((m) => ({
      default: m.GlobalMonetaryPolicyChart,
    })),
  { loading: PanelFallback }
);
const MyOrders = dynamic(
  () => import("@/components/forex/MyOrders").then((m) => ({ default: m.MyOrders })),
  { loading: PanelFallback }
);
const TradeHistory = dynamic(
  () => import("@/components/forex/TradeHistory").then((m) => ({ default: m.TradeHistory })),
  { loading: PanelFallback }
);
const PublicTradeHistory = dynamic(
  () =>
    import("@/components/forex/PublicTradeHistory").then((m) => ({
      default: m.PublicTradeHistory,
    })),
  { loading: PanelFallback }
);
const CurrencyTradeModal = dynamic(
  () =>
    import("@/components/forex/CurrencyTradeModal").then((m) => ({
      default: m.CurrencyTradeModal,
    })),
  { ssr: false }
);

export default function ForexPage({ params }: { params: Promise<{ code: string }> }) {
  return (
    <Suspense>
      <ForexPageInner params={params} />
    </Suspense>
  );
}

function ForexPageInner({ params }: { params: Promise<{ code: string }> }) {
  const { code: _country } = use(params);
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  const rawTab = searchParams.get("tab");
  const activeTab: ForexTab =
    rawTab && VALID_TABS.includes(rawTab as ForexTab) ? (rawTab as ForexTab) : "rates";

  const setActiveTab = (tab: ForexTab) => {
    const p = new URLSearchParams(searchParams.toString());
    p.set("tab", tab);
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  };

  const [rates, setRates] = useState<ExchangeRateDisplay[]>([]);
  const [orderBook, setOrderBook] = useState<OrderDisplay[]>([]);
  const [myOrders, setMyOrders] = useState<OrderDisplay[]>([]);
  const [wallet, setWallet] = useState<WalletBalances | null>(null);
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState("");
  const [tradeOpen, setTradeOpen] = useState(false);
  const [tradeFrom, setTradeFrom] = useState<CurrencyCode | undefined>();
  const [tradeTo, setTradeTo] = useState<CurrencyCode | undefined>();
  const [macroCountries, setMacroCountries] = useState<CountryMacroSnapshot[]>([]);
  const [reserveLeaders, setReserveLeaders] = useState<ReserveLeaderDisplay[]>([]);
  const [countryAccess, setCountryAccess] = useState<Partial<
    Record<CountryId, ForexCountryAccess>
  > | null>(null);
  const [conversionLinkDismissed, setConversionLinkDismissed] = useState(false);

  const openTradeModal = useCallback((from: CurrencyCode, to: CurrencyCode) => {
    setTradeFrom(from);
    setTradeTo(to);
    setTradeOpen(true);
  }, []);

  const defaultHomeCurrency = (wallet?.homeCurrency ?? "USD") as CurrencyCode;
  const requestedFrom = searchParams.get("from") as CurrencyCode | null;
  const requestedTo = searchParams.get("to") as CurrencyCode | null;
  const conversionFrom =
    requestedFrom && FOREX_ACTIVE_CURRENCIES.includes(requestedFrom) ? requestedFrom : undefined;
  const conversionTo =
    requestedTo && FOREX_ACTIVE_CURRENCIES.includes(requestedTo)
      ? requestedTo
      : conversionFrom
        ? defaultHomeCurrency
        : undefined;
  const shouldOpenConversionLink =
    searchParams.get("convert") === "1" &&
    !conversionLinkDismissed &&
    !loading &&
    Boolean(enabled) &&
    Boolean(conversionFrom && conversionTo && conversionFrom !== conversionTo);

  const activeRates = useMemo(
    () =>
      FOREX_ACTIVE_CURRENCIES.map((code) => rates.find((r) => r.currencyCode === code)).filter(
        (r): r is ExchangeRateDisplay => r != null
      ),
    [rates]
  );

  const { player: playerRates, other: otherRates } = useMemo(
    () => partitionForexRates(activeRates, countryAccess),
    [activeRates, countryAccess]
  );

  const playerCurrencyCodeList = useMemo(
    () => playerRates.map((r) => r.currencyCode),
    [playerRates]
  );

  const playerCountryIdList = useMemo(() => playerRates.map((r) => r.countryId), [playerRates]);

  const heroRates = playerRates.length > 0 ? playerRates : activeRates;

  // Wait for /api/countries before locking chart defaults, otherwise the first
  // paint (access=null → all currencies as "player") sticks forever.
  const chartDefaultCurrencies =
    countryAccess != null && playerCurrencyCodeList.length > 0 ? playerCurrencyCodeList : undefined;
  const chartDefaultCountries =
    countryAccess != null && playerCountryIdList.length > 0 ? playerCountryIdList : undefined;

  const firstActiveCounter: CurrencyCode =
    FOREX_ACTIVE_CURRENCIES.find(
      (c) => c !== defaultHomeCurrency && heroRates.some((r) => r.currencyCode === c)
    ) ??
    FOREX_ACTIVE_CURRENCIES.find(
      (c) => c !== defaultHomeCurrency && activeRates.some((r) => r.currencyCode === c)
    ) ??
    "GBP";

  const fetchData = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    setError("");
    try {
      // Five fetches, one round trip. `/api/character/me` is in this batch so
      // the wallet strip does not wait on a serial RTT. Monetary policy is
      // only read by its tab, so it loads when that tab opens.
      const [exchangeRes, ordersRes, meRes, countriesRes] = await Promise.all([
        fetch("/api/forex/exchange"),
        fetch("/api/forex/orders"),
        fetch("/api/character/me"),
        fetch("/api/countries", { cache: "no-store" }),
      ]);

      if (!exchangeRes.ok) {
        if (exchangeRes.status === 403) {
          setEnabled(false);
          setLoading(false);
          return;
        }
        setError("Failed to load exchange data");
        setLoading(false);
        return;
      }

      const exchangeData = await exchangeRes.json();
      setEnabled(true);

      if (countriesRes.ok) {
        try {
          const countriesData = (await countriesRes.json()) as {
            countries: Array<{
              id: CountryId;
              enabledForPlayers: boolean;
              economyPreview: boolean;
              econOnly: boolean;
            }>;
          };
          const access: Partial<Record<CountryId, ForexCountryAccess>> = {};
          for (const entry of countriesData.countries ?? []) {
            access[entry.id] = {
              enabledForPlayers: entry.enabledForPlayers,
              economyPreview: entry.economyPreview,
              econOnly: entry.econOnly,
            };
          }
          setCountryAccess(access);
        } catch {
          setCountryAccess(null);
        }
      } else {
        setCountryAccess(null);
      }

      try {
        if (meRes.ok) {
          const meData = await meRes.json();
          const char = meData.character;
          if (char) {
            setWallet({
              campaign: char.currencyBalances?.campaign ?? 0,
              personal: char.currencyBalances?.personal ?? {},
              homeCurrency: char.homeCurrency ?? "USD",
            });
          }
        }
      } catch {
        // Wallet fetch is non-critical — forex page still works without it
      }

      const mappedRates: ExchangeRateDisplay[] = (exchangeData.rates ?? []).map(
        (r: Record<string, unknown>) => ({
          countryId: r.countryId,
          currencyCode: r.currencyCode,
          rate: r.rate,
          baseRate: r.baseRate,
          rateHistory: ((r.rateHistory as { turn: number; rate: number }[]) ?? []).map(
            (h: { turn: number; rate: number }) => ({ turn: h.turn, value: h.rate })
          ),
          strengthVsBase: r.baseRate
            ? computeStrengthVsReferencePercent(r.rate as number, r.baseRate as number)
            : 0,
          buyVolume24: r.buyVolume24 as number | undefined,
          sellVolume24: r.sellVolume24 as number | undefined,
          tradable: r.tradable !== false,
          interventionBand: r.interventionBand as ExchangeRateDisplay["interventionBand"],
        })
      );
      setRates(mappedRates);
      setOrderBook(exchangeData.orderBook ?? []);
      setReserveLeaders((exchangeData.reserveLeaders ?? []) as ReserveLeaderDisplay[]);

      if (ordersRes.ok) {
        const ordersData = await ordersRes.json();
        setMyOrders(ordersData.orders ?? []);
      }

      setLoading(false);
    } catch {
      setError("Network error");
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData(); // eslint-disable-line react-hooks/set-state-in-effect -- initial data fetch
  }, [fetchData]);

  // Monetary policy is a policy-tab-only payload (~22 countries x 3 history
  // series). Loading it with the rates view wasted a request and thousands of
  // chart points on most visits.
  const [macroLoaded, setMacroLoaded] = useState(false);
  useEffect(() => {
    if (activeTab !== "policy" || macroLoaded) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/forex/monetary-policy");
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setMacroCountries((data.countries ?? []) as CountryMacroSnapshot[]);
        setMacroLoaded(true);
      } catch {
        /* the policy tab shows its own empty state */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, macroLoaded]);

  useGameEvents(() => void fetchData(true), ["turn_complete", "market_tick"]);

  if (enabled === false) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <BackButton iconOnly fallbackLabel="Back" fallbackHref="/dashboard" />
          <div className="mt-8 rounded-xl border border-card-border bg-card p-12 text-center shadow-sm">
            <div className="text-display mb-4 font-bold text-muted">¤</div>
            <h1 className="text-heading font-bold mb-2">Currency exchange</h1>
            <p className="text-muted text-body max-w-md mx-auto">
              The foreign exchange market is not yet open. Multi-currency trading will be available
              in a future update.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const tabs: { key: ForexTab; label: string; count?: number }[] = [
    { key: "rates", label: "Currencies" },
    { key: "policy", label: "Monetary policy" },
    {
      key: "orders",
      label: "My orders",
      count:
        myOrders.filter((o) => o.status === "open" || o.status === "partial").length || undefined,
    },
    { key: "history", label: "History" },
    { key: "feed", label: "Trade feed" },
  ];

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        {/* Hero Card */}
        <header className="relative overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg">
          <div className="relative h-[175px] w-full sm:h-[220px]">
            <HeroImage
              src={HERO_IMAGE_URL}
              alt="Currency Exchange"
              fill
              className="object-cover"
              style={{ objectPosition: "center 40%" }}
              priority
            />
            <div
              className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent"
              aria-hidden
            />
            <div className="absolute inset-0 flex flex-col justify-between px-5 sm:px-6 py-4 sm:py-5">
              <div className="flex items-center justify-between gap-2">
                <BackButton iconOnly fallbackLabel="Back" fallbackHref="/dashboard" />
                <div className="flex items-center gap-2">
                  <Link
                    href="/banking"
                    className="rounded-md border border-white/25 bg-black/50 px-3 py-1.5 text-body-sm font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/70"
                  >
                    Banking &amp; Credit
                  </Link>
                  {!loading && enabled && (
                    <button
                      onClick={() => {
                        openTradeModal(defaultHomeCurrency, firstActiveCounter);
                      }}
                      className="rounded-md bg-primary px-3.5 py-1.5 text-body-sm font-semibold text-primary-foreground shadow transition-colors hover:bg-primary/90"
                    >
                      Convert / Trade
                    </button>
                  )}
                </div>
              </div>
              <div className="flex items-end justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-body-sm text-white/70 drop-shadow italic mb-1">
                    Foreign exchange market
                  </p>
                  <h1 className="text-heading font-bold tracking-tight text-white drop-shadow-md sm:text-display">
                    Currency exchange
                  </h1>
                </div>
              </div>
            </div>
          </div>

          {/* Market stats strip — player-enabled nations only */}
          {heroRates.length > 0 && !loading && (
            <div className="border-t border-card-border bg-card-elevated/50 px-5 py-3 flex flex-wrap gap-x-6 gap-y-2">
              {heroRates.map((r) => {
                const buyNative = Math.round((r.buyVolume24 ?? 0) * r.rate);
                const sellNative = Math.round((r.sellVolume24 ?? 0) * r.rate);
                const volNative = buyNative + sellNative;
                return (
                  <div key={r.currencyCode} className="flex items-center gap-1.5 text-body-sm">
                    <CountryFlag country={r.countryId} size="sm" />
                    <span className="font-bold text-foreground">{r.currencyCode}</span>
                    <span className="font-mono tabular-nums text-foreground">
                      {r.rate != null
                        ? r.rate >= 10
                          ? r.rate.toFixed(2)
                          : r.rate.toFixed(4)
                        : "-"}
                    </span>
                    <span
                      className={`tabular-nums font-medium ${r.strengthVsBase > 0 ? "text-success" : r.strengthVsBase < 0 ? "text-error" : "text-muted"}`}
                      title="Strength vs calibration/base rate. Positive means the currency is stronger; negative means weaker."
                    >
                      Str {r.strengthVsBase > 0 ? "+" : ""}
                      {r.strengthVsBase.toFixed(2)}%
                    </span>
                    {volNative > 0 && (
                      <span
                        className="text-muted hidden sm:inline tabular-nums"
                        title="Buy + sell volume (24 turns), native units"
                      >
                        Vol {formatCurrencyFaceAmount(volNative, r.currencyCode)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {wallet && <CurrencyWallet wallet={wallet} variant="strip" />}
        </header>

        {/* Tabs */}
        <div className="space-y-6">
          <div className="border-b border-card-border">
            <nav className="flex items-center gap-1 overflow-x-auto" aria-label="Tabs">
              {tabs.map((tab) => {
                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    onClick={() => setActiveTab(tab.key)}
                    aria-current={active ? "page" : undefined}
                    className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-body-sm font-medium transition-colors ${
                      active
                        ? "border-primary text-foreground"
                        : "border-transparent text-muted hover:border-card-border hover:text-foreground"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.count !== undefined && (
                      <span
                        className={`font-mono text-body-sm tabular-nums ${
                          active ? "text-primary" : "text-muted"
                        }`}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="min-h-[400px]">
            {loading ? (
              <div className="space-y-4">
                <Skeleton className="h-12 w-full rounded-lg" />
                <Skeleton className="h-64 w-full rounded-xl" />
              </div>
            ) : error ? (
              <div className="rounded-xl border border-error/20 bg-error/5 p-6 text-center text-error">
                {error}
              </div>
            ) : (
              <>
                {activeTab === "rates" && (
                  <div className="space-y-8">
                    <ReserveLeaders leaders={reserveLeaders} />
                    <CentralBankPolicyStrip
                      rates={heroRates}
                      currentTurn={rates.reduce(
                        (max, r) => Math.max(max, r.rateHistory.at(-1)?.turn ?? 0),
                        0
                      )}
                    />
                    <ExchangeRatesTable
                      rates={playerRates.length > 0 ? playerRates : activeRates}
                      otherRates={otherRates}
                      countryCode={_country}
                      homeCurrency={defaultHomeCurrency}
                      homeRate={rates.find((r) => r.currencyCode === defaultHomeCurrency)?.rate}
                      onOpenTradeForCurrency={(code) => {
                        const counter =
                          FOREX_ACTIVE_CURRENCIES.find(
                            (c) =>
                              c !== code &&
                              (playerRates.some((rr) => rr.currencyCode === c) ||
                                activeRates.some((rr) => rr.currencyCode === c))
                          ) ?? "GBP";
                        openTradeModal(
                          defaultHomeCurrency,
                          code === defaultHomeCurrency ? counter : code
                        );
                      }}
                    />
                    <RateChart rates={activeRates} defaultCurrencyCodes={chartDefaultCurrencies} />
                    <OrderBook orders={orderBook} onFilled={fetchData} />
                  </div>
                )}
                {activeTab === "policy" && (
                  <div className="space-y-6">
                    <GlobalMonetaryPolicyChart
                      countries={macroCountries}
                      defaultCountryIds={chartDefaultCountries}
                    />
                  </div>
                )}
                {activeTab === "orders" && (
                  <MyOrders orders={myOrders} onOrderCancelled={fetchData} />
                )}
                {activeTab === "history" && <TradeHistory />}
                {activeTab === "feed" && <PublicTradeHistory />}
              </>
            )}
          </div>
        </div>
      </div>

      <CurrencyTradeModal
        open={tradeOpen || shouldOpenConversionLink}
        onClose={() => {
          setTradeOpen(false);
          setConversionLinkDismissed(true);
        }}
        rates={rates}
        wallet={wallet}
        initialFrom={tradeFrom ?? conversionFrom}
        initialTo={tradeTo ?? conversionTo}
        onTradeComplete={fetchData}
      />
    </div>
  );
}
