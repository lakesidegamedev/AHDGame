"use client";

import { personalPortfolioNetWorth } from "@/lib/portfolio/rules/netWorth";

import { PlayerIncomeTaxStatement } from "@/components/portfolio/PlayerIncomeTaxStatement";
import type { PlayerTaxStatement } from "@/lib/budget/playerIncomeTaxSummary";
import { useGameEvents } from "@/hooks/useGameEvents";

import dynamic from "next/dynamic";
import { useState, useEffect, Suspense, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { captureClientException } from "@/lib/observability/sentryClientLazy";
import { fetchJson, HttpError } from "@/lib/observability/fetchJson";
import { isTransientRequestFailure } from "@/lib/errors/transient";
import { useCurrency } from "@/contexts/CurrencyContext";
import { Skeleton } from "@/components/ui";
import BackButton from "@/components/BackButton";
import { StockHoldingValues, StockHoldingsView } from "@/components/portfolio/StockHoldingsView";
import { PortfolioChart } from "@/components/charts/PortfolioChart";
import {
  PortfolioShell,
  OwnerToggle,
  ChartPill,
  StatCard,
  incomeTone,
  IconOverview,
  IconCash,
  IconStocks,
  IconBonds,
  IconFunds,
  IconLoans,
  IconTransfers,
  type PortfolioRailItem,
} from "./components/PortfolioShell";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { WalletStimulus } from "./components/WalletStimulus";
import type { LocSnapshot } from "./components/LoansPane";
import type { Holding, BondHolding } from "@/components/portfolio/HoldingsTables";

// One section renders at a time: the overview is the default and stays eager,
// every other rail entry mounts only after it is picked. Statically importing
// them shipped the fund trade panel, its currency rules, the loans pane and the
// transfer form on every portfolio visit (5.4k views / 30 days) for a screen
// most readers never opened.
const SectionFallback = () => (
  <div className="h-64 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
);

const CorporationPortfolioView = dynamic(() => import("./components/CorporationPortfolioView"), {
  loading: SectionFallback,
});
const FundHoldingsPanel = dynamic(
  () => import("./components/FundHoldingsPanel").then((m) => m.FundHoldingsPanel),
  { loading: SectionFallback }
);
const OpenShareOrdersPanel = dynamic(
  () => import("./components/OpenShareOrdersPanel").then((m) => m.OpenShareOrdersPanel),
  { loading: SectionFallback }
);
const TradeHistoryPanel = dynamic(
  () => import("./components/TradeHistoryPanel").then((m) => m.TradeHistoryPanel),
  { loading: SectionFallback }
);
const LoansPane = dynamic(() => import("./components/LoansPane").then((m) => m.LoansPane), {
  loading: SectionFallback,
});
const WireTransferCard = dynamic(
  () => import("./components/WireTransferCard").then((m) => m.WireTransferCard),
  { loading: SectionFallback }
);
const CurrencyWallet = dynamic(
  () => import("@/components/forex/CurrencyWallet").then((m) => m.CurrencyWallet),
  { loading: SectionFallback }
);
const DisplayPreferenceToggle = dynamic(
  () => import("@/components/forex/DisplayPreferenceToggle").then((m) => m.DisplayPreferenceToggle),
  { loading: SectionFallback }
);
const BondsTable = dynamic(
  () => import("@/components/portfolio/HoldingsTables").then((m) => m.BondsTable),
  { loading: SectionFallback }
);
const PortfolioBreakdownChart = dynamic(
  () =>
    import("@/components/charts/PortfolioBreakdownChart").then((m) => m.PortfolioBreakdownChart),
  { loading: SectionFallback }
);

interface MeCeoCorporation {
  _id: string;
  sequentialId?: number;
  name: string;
  isNationalCorp?: boolean;
}

type Section =
  "overview" | "cash" | "stocks" | "bonds" | "orders" | "trades" | "funds" | "transfers" | "loans";
type ChartView = "total" | "breakdown";
type SeriesView = "total" | "stocks" | "shortStocks" | "longStocks" | "bonds" | "cash" | "savings";

interface HistoryPoint {
  turn: number;
  totalValue: number;
  netValue?: number;
  stockValue?: number;
  shortTermStockValue?: number;
  longTermStockValue?: number;
  bondValue?: number;
  cashValue?: number;
  liquidCashValue?: number;
  savingsCashValue?: number;
  locDebtValue?: number;
  /** FX snapshot at the time of recording — keeps charts honest across rate moves. */
  exchangeRatesSnapshot?: Partial<Record<CurrencyCode, number>>;
}

const VALID_SECTIONS: Section[] = [
  "overview",
  "cash",
  "stocks",
  "bonds",
  "orders",
  "trades",
  "funds",
  "transfers",
  "loans",
];

// Back-compat: legacy ?tab= values still resolve to sections
const LEGACY_TAB_MAP: Record<string, Section> = {
  stocks: "stocks",
  bonds: "bonds",
  currency: "cash",
};

interface PortfolioSeed {
  holdings?: Holding[];
  bondHoldings?: BondHolding[];
  incomeTax?: PlayerTaxStatement | null;
  totalValue?: number;
  totalBondValue?: number;
  totalFundValue?: number;
  totalBondIncomePerTurn?: number;
  cashOnHand?: number;
  locDebtValue?: number;
  history?: HistoryPoint[];
  savingsBalances?: Partial<Record<CurrencyCode, number>>;
  apyByCurrency?: Partial<Record<CurrencyCode, number>>;
  savingsAccountsOpened?: Partial<Record<CurrencyCode, boolean>>;
  interestEarnedByCurrency?: Partial<Record<CurrencyCode, number>>;
  pendingSavingsInterestByCurrency?: Partial<Record<CurrencyCode, number>>;
  turnsUntilSavingsCredit?: number | null;
  estimatedSavingsAccrualPerTurn?: Partial<Record<CurrencyCode, number>>;
}

interface PortfolioMe {
  character?: {
    _id: string;
    isImperial?: boolean;
    incomeTax?: PlayerTaxStatement | null;
    countryId?: string;
    currencyBalances?: {
      campaign: number;
      personal: Partial<Record<CurrencyCode, number>>;
      savings?: Partial<Record<CurrencyCode, number>>;
    };
    homeCurrency?: CurrencyCode;
  };
  fundPositions?: unknown;
  corporation?: MeCeoCorporation | null;
}

interface PortfolioCorpDetail {
  ceo?: { characterId?: string } | null;
}

/**
 * Report a portfolio load failure, except 4xx. A signed-out or expired session
 * answers /api/character/me and /api/character/portfolio with 401 — that is the
 * auth flow working, not a fault, and it was the top client error in the error tracker.
 * Transient failures (dropped connection, timeout, 502/503/504 during a deploy)
 * are shown as a load error but not reported. fetchJson already reports real
 * 5xx faults with its own context.
 */
function reportPortfolioLoadError(err: unknown): void {
  if (err instanceof HttpError && err.status >= 400 && err.status < 500) return;
  if (isTransientRequestFailure(err)) return;
  captureClientException(err, { tags: { feature: "portfolio" } });
}

interface PortfolioClientProps {
  /** Server-seeded portfolio payload so holdings render without a client round trip. */
  initialPortfolio?: PortfolioSeed;
}

export default function PortfolioClient({ initialPortfolio }: PortfolioClientProps) {
  return (
    <Suspense>
      <PortfolioPageInner initialPortfolio={initialPortfolio} />
    </Suspense>
  );
}

function PortfolioPageInner({ initialPortfolio }: PortfolioClientProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const rawSection = searchParams.get("section");
  const rawTab = searchParams.get("tab");
  const activeSection: Section =
    rawSection && VALID_SECTIONS.includes(rawSection as Section)
      ? (rawSection as Section)
      : rawTab && LEGACY_TAB_MAP[rawTab]
        ? LEGACY_TAB_MAP[rawTab]
        : "overview";

  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [bondHoldings, setBondHoldings] = useState<BondHolding[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const [totalBondValue, setTotalBondValue] = useState(0);
  const [totalBondIncomePerTurn, setTotalBondIncomePerTurn] = useState(0);
  const [cashOnHand, setCashOnHand] = useState(0);
  const [portfolioLoanDebtValue, setPortfolioLoanDebtValue] = useState(0);
  const [myCharacterId, setMyCharacterId] = useState("");
  const [myCountryId, setMyCountryId] = useState("");
  // Seeded from the server → holdings render immediately; the wallet / CEO / LoC
  // secondary data hydrates a beat later without blocking the page behind a spinner.
  const [loading, setLoading] = useState(initialPortfolio === undefined);
  const [loadError, setLoadError] = useState(false);
  const skipInitialPortfolioFetch = useRef(initialPortfolio !== undefined);
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [chartView, setChartView] = useState<ChartView>("total");
  const [seriesView, setSeriesView] = useState<SeriesView>("total");
  const [currencyBalances, setCurrencyBalances] = useState<{
    campaign: number;
    personal: Partial<Record<CurrencyCode, number>>;
    savings?: Partial<Record<CurrencyCode, number>>;
  } | null>(null);
  const [savingsAccountsOpenedState, setSavingsAccountsOpenedState] = useState<Partial<
    Record<CurrencyCode, boolean>
  > | null>(null);
  const [savingsApyByCurrency, setSavingsApyByCurrency] = useState<Partial<
    Record<CurrencyCode, number>
  > | null>(null);
  const [interestEarnedByCurrency, setInterestEarnedByCurrency] = useState<Partial<
    Record<CurrencyCode, number>
  > | null>(null);
  const [pendingSavingsInterestByCurrency, setPendingSavingsInterestByCurrency] = useState<Partial<
    Record<CurrencyCode, number>
  > | null>(null);
  const [turnsUntilSavingsCredit, setTurnsUntilSavingsCredit] = useState<number | null>(null);
  const [estimatedSavingsAccrualPerTurn, setEstimatedSavingsAccrualPerTurn] = useState<Partial<
    Record<CurrencyCode, number>
  > | null>(null);
  const [homeCurrency, setHomeCurrency] = useState<CurrencyCode | null>(null);
  const [ceoCorporation, setCeoCorporation] = useState<MeCeoCorporation | null>(null);
  const [corpViewIsCeo, setCorpViewIsCeo] = useState(false);
  const [incomeTaxStatement, setIncomeTaxStatement] = useState<PlayerTaxStatement | null>(null);
  const [locSnapshot, setLocSnapshot] = useState<LocSnapshot | null>(null);
  const [fundHoldingsValue, setFundHoldingsValue] = useState(0);
  const [fundsFeatureEnabled, setFundsFeatureEnabled] = useState(false);

  const corpQuery = searchParams.get("corp");
  const showCorpPortfolio = !!corpQuery;

  const ceoPortfolioPathId =
    ceoCorporation != null
      ? ceoCorporation.sequentialId != null
        ? String(ceoCorporation.sequentialId)
        : ceoCorporation._id
      : "";

  const handleSectionChange = (section: Section) => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("tab");
    if (section === "overview") {
      params.delete("section");
    } else {
      params.set("section", section);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // Apply the portfolio payload (server-seeded on first paint, or freshly
  // fetched on refetch) to the portfolio-derived state.
  const applyPortfolio = useCallback((portfolio: PortfolioSeed) => {
    setHoldings(portfolio.holdings || []);
    setIncomeTaxStatement(portfolio.incomeTax ?? null);
    setBondHoldings(portfolio.bondHoldings || []);
    setTotalValue(portfolio.totalValue || 0);
    setTotalBondValue(portfolio.totalBondValue || 0);
    setFundHoldingsValue(portfolio.totalFundValue || 0);
    setTotalBondIncomePerTurn(portfolio.totalBondIncomePerTurn || 0);
    setCashOnHand(portfolio.cashOnHand || 0);
    setPortfolioLoanDebtValue(portfolio.locDebtValue || 0);
    setHistory(portfolio.history || []);
    setSavingsApyByCurrency(portfolio.apyByCurrency ?? null);
    setSavingsAccountsOpenedState(portfolio.savingsAccountsOpened ?? null);
    setInterestEarnedByCurrency(portfolio.interestEarnedByCurrency ?? null);
    setPendingSavingsInterestByCurrency(portfolio.pendingSavingsInterestByCurrency ?? null);
    setTurnsUntilSavingsCredit(
      typeof portfolio.turnsUntilSavingsCredit === "number"
        ? portfolio.turnsUntilSavingsCredit
        : null
    );
    setEstimatedSavingsAccrualPerTurn(portfolio.estimatedSavingsAccrualPerTurn ?? null);
  }, []);

  // Apply the me + corp-detail + LoC payloads. `savingsBalances` comes from the
  // portfolio payload (the wallet's savings figure prefers the portfolio's
  // per-currency snapshot over the character doc's).
  const applySecondary = useCallback(
    (
      me: PortfolioMe | null,
      corpDetail: PortfolioCorpDetail | null,
      locData: LocSnapshot | null,
      savingsBalances: Partial<Record<CurrencyCode, number>> | undefined,
      corpQ: string | null
    ) => {
      if (me?.character) {
        setMyCharacterId(me.character._id || "");
        if (me.character.isImperial) setIncomeTaxStatement(me.character.incomeTax ?? null);
        setMyCountryId(me.character.countryId || "US");
        if (me.character.currencyBalances) {
          setCurrencyBalances({
            campaign: me.character.currencyBalances.campaign,
            personal: me.character.currencyBalances.personal,
            savings: savingsBalances ?? me.character.currencyBalances.savings ?? {},
          });
        }
        if (me.character.homeCurrency) {
          setHomeCurrency(me.character.homeCurrency);
        }
      }
      if (me?.fundPositions !== undefined) {
        // The section waits for the first funds read, then feeds net worth.
        setFundsFeatureEnabled(true);
      }
      if (me?.corporation && !me.corporation.isNationalCorp) {
        setCeoCorporation(me.corporation as MeCeoCorporation);
      } else {
        setCeoCorporation(null);
      }
      const charId = me?.character?._id;
      const ceoCharId = corpDetail?.ceo?.characterId;
      if (corpQ && charId && ceoCharId) {
        setCorpViewIsCeo(ceoCharId === charId);
      } else {
        setCorpViewIsCeo(false);
      }
      setLocSnapshot(locData ?? null);
    },
    []
  );

  const loadPortfolioAndMe = useCallback(() => {
    const corpQ = corpQuery;
    return Promise.all([
      // Critical data: fetchJson throws (and reports 5xx/network) instead of
      // parsing an error body into a "$0 portfolio" that looks real.

      fetchJson<PortfolioSeed>("/api/character/portfolio", { feature: "portfolio" }),
      // `include=funds` rides the response this page already waits for: the
      // fund positions used to be a second id-keyed request issued only after
      // this one resolved, costing every portfolio visit an extra round trip.

      fetchJson<PortfolioMe>("/api/character/me?include=funds", { feature: "portfolio" }),
      corpQ
        ? fetch(`/api/corporations/${corpQ}`).then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),
      // Optional data: fetchJson reports network/5xx to the error tracker; the catch
      // degrades to null (no LoC section) rather than failing the whole load.

      fetchJson<LocSnapshot>("/api/character/loc", { feature: "portfolio" }).catch(() => null),
    ]).then(([portfolio, me, corpDetail, locData]) => {
      applyPortfolio(portfolio);
      applySecondary(me, corpDetail, locData, portfolio.savingsBalances, corpQ);
    });
  }, [corpQuery, applyPortfolio, applySecondary]);

  useGameEvents(() => {
    void loadPortfolioAndMe().catch(reportPortfolioLoadError);
  }, ["turn_complete", "market_tick"]);

  // Seeded first paint: the portfolio came from the server, so only the wallet
  // (me), CEO-corp detail, and LoC still need a client fetch. Uses the seeded
  // portfolio's savingsBalances for the wallet's savings figure.
  const loadSecondaryOnly = useCallback(() => {
    const corpQ = corpQuery;
    return Promise.all([
      // `include=funds` rides the response this page already waits for: the
      // fund positions used to be a second id-keyed request issued only after
      // this one resolved, costing every portfolio visit an extra round trip.

      fetchJson<PortfolioMe>("/api/character/me?include=funds", { feature: "portfolio" }),
      corpQ
        ? fetch(`/api/corporations/${corpQ}`).then((r) => (r.ok ? r.json() : null))
        : Promise.resolve(null),

      fetchJson<LocSnapshot>("/api/character/loc", { feature: "portfolio" }).catch(() => null),
    ]).then(([me, corpDetail, locData]) => {
      applySecondary(me, corpDetail, locData, initialPortfolio?.savingsBalances, corpQ);
    });
  }, [corpQuery, applySecondary, initialPortfolio]);

  useEffect(() => {
    // Intentional reset of stale error state when (re)loading on dep change —
    // the synchronous-setState-in-effect the rule permits for this purpose.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoadError(false);
    let promise: Promise<void>;
    if (skipInitialPortfolioFetch.current) {
      // First paint with server-seeded portfolio: apply it, fetch only secondaries.
      skipInitialPortfolioFetch.current = false;
      if (initialPortfolio) applyPortfolio(initialPortfolio);
      promise = loadSecondaryOnly();
    } else {
      promise = loadPortfolioAndMe();
    }
    promise
      .catch((err) => {
        // Was `.catch(() => {})` — a failed load silently rendered a $0
        // portfolio. Surface it to the user and report it.
        setLoadError(true);
        reportPortfolioLoadError(err);
      })
      .finally(() => setLoading(false));
  }, [loadPortfolioAndMe, loadSecondaryOnly, applyPortfolio, initialPortfolio]);

  const setPortfolioOwner = (owner: "character" | "corporation") => {
    const params = new URLSearchParams(searchParams.toString());
    if (owner === "corporation" && ceoPortfolioPathId) {
      params.set("corp", ceoPortfolioPathId);
      // Transfers/loans are character-only sections. Corps have cash, stocks, bonds
      // — matching section names carry over so the tab stays anchored on toggle.
      if (params.get("section") === "transfers" || params.get("section") === "loans") {
        params.delete("section");
      }
    } else {
      params.delete("corp");
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  // True net worth: stocks + bonds + funds + cash − outstanding LOC debt. Uses
  // the same debt reading as the profile page, even if loan controls are disabled.
  const loanObligation = portfolioLoanDebtValue;
  const combinedTotal = personalPortfolioNetWorth({
    stockValue: totalValue,
    bondValue: totalBondValue,
    fundValue: fundHoldingsValue,
    cashValue: cashOnHand,
    loanDebt: loanObligation,
    incomeTaxDebt: incomeTaxStatement?.unpaidTaxAnchor ?? 0,
  });
  const stockMarketFundsHref = myCountryId
    ? `/country/${myCountryId.toLowerCase()}/stockmarket?tab=funds`
    : "/country/us/stockmarket?tab=funds";
  const { formatAmount } = useCurrency();

  // Per-series turn-over-turn delta derived from the last two history points.
  // Powers the "pulse" in the sidebar and mobile rail.
  const deltas = useMemo(() => {
    if (history.length < 2) return null;
    const last = history[history.length - 1];
    const prev = history[history.length - 2];
    const resolveTotal = (point: HistoryPoint) => point.netValue ?? point.totalValue;
    const pct = (cur: number | undefined, old: number | undefined) => {
      if (cur == null || old == null || old === 0) return null;
      return ((cur - old) / old) * 100;
    };
    return {
      total: pct(resolveTotal(last), resolveTotal(prev)),
      stocks: pct(last.stockValue, prev.stockValue),
      bonds: pct(last.bondValue, prev.bondValue),
      cash: pct(last.cashValue, prev.cashValue),
    };
  }, [history]);

  const ownerSwitcher = ceoCorporation ? (
    <OwnerToggle
      options={[
        { key: "character", label: "My assets", subtitle: "Personal" },
        { key: "corporation", label: ceoCorporation.name, subtitle: "Corporation" },
      ]}
      active={showCorpPortfolio ? "corporation" : "character"}
      onChange={(k) => setPortfolioOwner(k === "corporation" ? "corporation" : "character")}
    />
  ) : null;

  if (loadError) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <BackButton iconOnly fallbackLabel="Back" />
          <div className="mt-8 rounded-xl border border-card-border bg-card p-12 text-center shadow-sm">
            <p className="text-muted text-body">
              Couldn&apos;t load your portfolio. Please try again.
            </p>
            <button
              type="button"
              onClick={() => {
                setLoadError(false);
                setLoading(true);
                loadPortfolioAndMe()
                  .catch((err) => {
                    setLoadError(true);
                    reportPortfolioLoadError(err);
                  })
                  .finally(() => setLoading(false));
              }}
              className="mt-4 rounded-lg border border-card-border px-4 py-2 text-body hover:bg-background"
            >
              Retry
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-6">
          {/* Back button */}
          <Skeleton className="h-4 w-24 rounded" />

          {/* Shell header — title + net worth */}
          <div className="rounded-xl border border-card-border bg-card p-5 sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-2">
                <Skeleton className="h-7 w-48" />
                <Skeleton className="h-4 w-64" />
              </div>
              <div className="text-right space-y-1 shrink-0">
                <Skeleton className="h-2.5 w-20 ml-auto" />
                <Skeleton className="h-8 w-36" />
              </div>
            </div>
          </div>

          {/* Rail + content */}
          <div className="grid lg:grid-cols-[240px_1fr] gap-8">
            {/* Side rail — desktop only */}
            <div className="hidden lg:flex lg:flex-col gap-2">
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  className="rounded-lg border border-card-border p-3 flex items-center gap-3"
                >
                  <Skeleton className="h-8 w-8 rounded-lg shrink-0" />
                  <div className="flex-1 space-y-1">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-4 w-24" />
                  </div>
                </div>
              ))}
            </div>

            {/* Main content area */}
            <div className="space-y-4">
              {/* Overview chart area */}
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <Skeleton className="h-5 w-32" />
                  <Skeleton className="h-7 w-24 rounded-lg" />
                </div>
                <Skeleton className="h-48 w-full rounded-lg" />
              </div>
              {/* Holdings table area */}
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
                <Skeleton className="h-4 w-28" />
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="flex items-center gap-4 py-2 border-b border-card-border last:border-0"
                  >
                    <Skeleton className="h-8 w-8 rounded-lg shrink-0" />
                    <div className="flex-1 space-y-1">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-2.5 w-20" />
                    </div>
                    <Skeleton className="h-5 w-20 shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Corporation mode — delegate to the shared view but feed it the same owner switcher
  // so the toggle stays anchored in an identical-looking masthead.
  if (showCorpPortfolio && corpQuery) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-6">
          <BackButton fallbackHref="/dashboard" fallbackLabel="Dashboard" />
          <CorporationPortfolioView
            corpRouteId={corpQuery}
            isCeo={corpViewIsCeo}
            syncTabToUrl
            ownerSwitcher={ownerSwitcher}
          />
        </main>
      </div>
    );
  }

  const rail: PortfolioRailItem<Section>[] = [
    {
      key: "overview",
      label: "Overview",
      value: formatAmount(combinedTotal),
      delta: deltas?.total ?? null,
      icon: <IconOverview />,
    },
    {
      key: "cash",
      label: "Cash on hand",
      value: formatAmount(cashOnHand),
      delta: deltas?.cash ?? null,
      icon: <IconCash />,
      hidden: !currencyBalances,
    },
    {
      key: "stocks",
      label: "Stocks",
      value: formatAmount(totalValue),
      delta: deltas?.stocks ?? null,
      icon: <IconStocks />,
    },
    {
      key: "bonds",
      label: "Bonds",
      value: formatAmount(totalBondValue),
      delta: deltas?.bonds ?? null,
      icon: <IconBonds />,
    },
    {
      key: "orders",
      label: "My orders",
      value: "",
      delta: null,
      icon: <IconStocks />,
    },
    {
      key: "trades",
      label: "Trade history",
      value: "",
      delta: null,
      icon: <IconStocks />,
    },
    {
      key: "funds",
      label: "Funds",
      value: formatAmount(fundHoldingsValue),
      delta: null,
      icon: <IconFunds />,
      hidden: !fundsFeatureEnabled,
    },
    {
      key: "loans",
      label: "Loans",
      value:
        locSnapshot && locSnapshot.outstandingInternal > 0
          ? formatAmount(locSnapshot.outstandingInternal)
          : "No loan",
      delta: null,
      icon: <IconLoans />,
      hidden: !locSnapshot,
    },
    {
      key: "transfers",
      label: "Wire transfer",
      value: formatAmount(cashOnHand),
      delta: null,
      icon: <IconTransfers />,
    },
  ];

  const handleWireSuccess = (newBalance: number, currency: CurrencyCode) => {
    // The wire API returns the remaining balance in the currency that was sent. If forex
    // is on, update the corresponding bucket; otherwise update legacy cashOnHand.
    if (currencyBalances && homeCurrency) {
      setCurrencyBalances({
        ...currencyBalances,
        personal: { ...currencyBalances.personal, [currency]: newBalance },
      });
      // Recompute legacy cashOnHand summary display: when the sent currency is home,
      // just mirror the new balance; otherwise recompute from the updated map.
      if (currency === homeCurrency) {
        setCashOnHand(newBalance);
      }
    } else {
      setCashOnHand(newBalance);
    }
  };

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <BackButton fallbackHref="/dashboard" fallbackLabel="Dashboard" />

        <PortfolioShell
          title="Portfolio & wallet"
          subtitle="Stocks, bonds, currency, and transfers"
          netWorthLabel="Net Worth"
          netWorth={formatAmount(combinedTotal)}
          ownerSwitcher={ownerSwitcher}
          rail={rail}
          active={activeSection}
          onSelect={handleSectionChange}
        >
          {incomeTaxStatement && (activeSection === "overview" || activeSection === "cash") && (
            <PlayerIncomeTaxStatement statement={incomeTaxStatement} />
          )}
          {activeSection === "overview" && (
            <OverviewPane
              holdings={holdings}
              totalBondValue={totalBondValue}
              totalBondIncomePerTurn={totalBondIncomePerTurn}
              garnishedPerTurnInternal={locSnapshot?.garnishedPerTurnInternal}
              history={history}
              chartView={chartView}
              setChartView={setChartView}
              seriesView={seriesView}
              setSeriesView={setSeriesView}
            />
          )}

          {activeSection === "cash" && myCharacterId && (
            <WalletStimulus
              key={myCharacterId}
              onClaimed={() => void loadPortfolioAndMe().catch(reportPortfolioLoadError)}
            />
          )}

          {activeSection === "cash" && currencyBalances && homeCurrency && (
            <div className="space-y-4">
              <DisplayPreferenceToggle />
              <CurrencyWallet
                wallet={{
                  campaign: 0,
                  personal: currencyBalances.personal,
                  homeCurrency,
                  savings: currencyBalances.savings,
                  savingsAccountsOpened: savingsAccountsOpenedState ?? undefined,
                  apyByCurrency: savingsApyByCurrency ?? undefined,
                  interestEarned: interestEarnedByCurrency ?? undefined,
                  pendingSavingsInterest: pendingSavingsInterestByCurrency ?? undefined,
                  turnsUntilSavingsCredit: turnsUntilSavingsCredit ?? undefined,
                  estimatedSavingsAccrualPerTurn: estimatedSavingsAccrualPerTurn ?? undefined,
                }}
                variant="card"
                onSavingsUpdated={() => {
                  void loadPortfolioAndMe();
                }}
              />
            </div>
          )}

          {activeSection === "stocks" && <StockHoldingsView holdings={holdings} />}

          {activeSection === "bonds" && (
            <BondsTable
              bondHoldings={bondHoldings}
              totalBondIncomePerTurn={totalBondIncomePerTurn}
            />
          )}

          {activeSection === "orders" && <OpenShareOrdersPanel />}

          {activeSection === "trades" && <TradeHistoryPanel />}

          {activeSection === "funds" && myCharacterId && (
            <FundHoldingsPanel characterId={myCharacterId} stockMarketHref={stockMarketFundsHref} />
          )}

          {activeSection === "loans" && locSnapshot && (
            <LoansPane snapshot={locSnapshot} countryId={myCountryId} homeCurrency={homeCurrency} />
          )}

          {activeSection === "transfers" && myCharacterId && (
            <WireTransferCard
              cashOnHand={cashOnHand}
              myCharacterId={myCharacterId}
              countryId={myCountryId}
              personalBalances={currencyBalances?.personal}
              homeCurrency={homeCurrency ?? undefined}
              onSuccess={handleWireSuccess}
            />
          )}
        </PortfolioShell>
      </main>
    </div>
  );
}

/* ============================ Sub-components ============================ */

function OverviewPane({
  holdings,
  totalBondValue,
  totalBondIncomePerTurn,
  garnishedPerTurnInternal,
  history,
  chartView,
  setChartView,
  seriesView,
  setSeriesView,
}: {
  holdings: Holding[];
  totalBondValue: number;
  totalBondIncomePerTurn: number;
  garnishedPerTurnInternal?: number;
  history: HistoryPoint[];
  chartView: ChartView;
  setChartView: (v: ChartView) => void;
  seriesView: SeriesView;
  setSeriesView: (v: SeriesView) => void;
}) {
  const { formatAmount } = useCurrency();
  const isGarnished = (garnishedPerTurnInternal ?? 0) > 0;
  return (
    <>
      <StockHoldingValues holdings={holdings} />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <StatCard label="Bond holdings" value={formatAmount(totalBondValue)} />
        <StatCard
          label="Bond income"
          value={`${totalBondIncomePerTurn > 0 ? "+" : ""}${formatAmount(totalBondIncomePerTurn)}/turn`}
          tone={incomeTone(totalBondIncomePerTurn)}
        />
      </div>
      {isGarnished && (
        <div className="flex items-start gap-3 rounded-lg border border-error/30 bg-error/5 px-4 py-3 text-body">
          <span className="mt-0.5 shrink-0 text-error">&#9888;</span>
          <div>
            <span className="font-semibold text-error">Bond income is being garnished</span>
            <span className="ml-1.5 text-muted">
              ~{formatAmount(garnishedPerTurnInternal!)}/turn is captured by your LOC lender before
              reaching your wallet. See the Loans tab for details.
            </span>
          </div>
        </div>
      )}

      {history.length >= 2 && (
        <div className="rounded-xl border border-card-border bg-card p-4 sm:p-6 shadow-sm">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between mb-4">
            <div>
              <h2 className="text-body font-semibold text-foreground">Portfolio value over time</h2>
              <p className="text-body-sm text-muted">
                {chartView === "total"
                  ? seriesView === "total"
                    ? "Total net worth history"
                    : seriesView === "shortStocks"
                      ? "Short Term Holdings value history"
                      : seriesView === "longStocks"
                        ? "Long Term Holdings value history"
                        : seriesView === "savings"
                          ? "High-yield savings balance history (internal units)"
                          : `${seriesView.charAt(0).toUpperCase() + seriesView.slice(1)} value history`
                  : "Breakdown of stocks, bonds, and cash"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <ChartPill active={chartView === "total"} onClick={() => setChartView("total")}>
                Total
              </ChartPill>
              <ChartPill
                active={chartView === "breakdown"}
                onClick={() => setChartView("breakdown")}
              >
                Breakdown
              </ChartPill>
              {chartView === "total" && (
                <>
                  <ChartPill active={seriesView === "total"} onClick={() => setSeriesView("total")}>
                    Total
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "stocks"}
                    onClick={() => setSeriesView("stocks")}
                    activeTone="success"
                  >
                    Stocks
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "shortStocks"}
                    onClick={() => setSeriesView("shortStocks")}
                    activeTone="info"
                  >
                    STH
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "longStocks"}
                    onClick={() => setSeriesView("longStocks")}
                    activeTone="success"
                  >
                    LTH
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "bonds"}
                    onClick={() => setSeriesView("bonds")}
                    activeTone="warning"
                  >
                    Bonds
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "cash"}
                    onClick={() => setSeriesView("cash")}
                    activeTone="info"
                  >
                    Cash
                  </ChartPill>
                  <ChartPill
                    active={seriesView === "savings"}
                    onClick={() => setSeriesView("savings")}
                  >
                    Savings
                  </ChartPill>
                </>
              )}
            </div>
          </div>
          {chartView === "total" ? (
            <PortfolioChart history={history} view={seriesView} />
          ) : (
            <PortfolioBreakdownChart history={history} />
          )}
        </div>
      )}
    </>
  );
}
