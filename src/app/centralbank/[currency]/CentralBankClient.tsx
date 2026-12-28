"use client";

import { isFedChairCountry } from "@/lib/centralBank/rules/fedChair";

import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { useGameEvents } from "@/hooks/useGameEvents";

import { MonetaryAuthorityNotice } from "./components/MonetaryAuthorityNotice";

import { useState, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { InfoTooltip } from "@/components/InfoTooltip";
import type { InstitutionIdentity } from "@/lib/constants/institutionIdentity";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useToast } from "@/contexts/ToastContext";
import { RateCorridor } from "./components/RateCorridor";
import { formatNativeCurrency } from "./components/centralBankUtils";
import { EconomicTrendsChart } from "@/components/charts/EconomicTrendsChart";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import BackButton from "@/components/BackButton";
import { type CountryId } from "@/lib/constants/countriesCore";
import { centralBankApiUrl } from "@/lib/urls";
import {
  FOREX_ACTIVE_CURRENCIES,
  COUNTRY_CURRENCY_MAP,
  type CurrencyCode,
} from "@/lib/constants/currencyCodes";
import { formatCompactNumber } from "@/lib/utils/formattersCore";
import { formatPercent } from "@/lib/ui/numbers";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
import { CentralBankLoadingState } from "./components/CentralBankLoadingState";
import {
  InflationBreakdownPanel,
  InflationBreakdownTooltip,
} from "./components/InflationBreakdownTooltip";
import { ConsumerExpectationsOutlookPanel } from "./components/ConsumerExpectationsOutlookPanel";
import { PolicyTargetGuidancePanel } from "./components/PolicyTargetGuidancePanel";
import { ChairCard } from "./components/ChairCard";
import { DismissChairPanel } from "./components/DismissChairPanel";
import { PrimeRateCard } from "./components/PrimeRateCard";
import { NominationsPanel } from "./components/NominationsPanel";
import { LobbyingPanel } from "./components/LobbyingPanel";
import type { BankData } from "./components/centralBankTypes";
import type { CentralBankMember } from "./components/CentralBankMembersTab";
import type { AccountsSubTab } from "./components/CentralBankAccountsTab";
import { CentralBankHeader } from "./components/CentralBankHeader";
import { CentralBankFigure, CentralBankSection } from "./components/CentralBankSection";
import { CreditRatingScaleSection } from "./components/CreditRatingScaleSection";
import { combinedSectionIdForTab, useCentralBankLayoutMode } from "./components/centralBankLayout";

export type { CentralBankMember };

type CentralBankTab =
  "overview" | "committee" | "money-supply" | "fx-balance" | "supervision" | "accounts" | "admin";

function resolveTabParam(param: string | null): {
  tab: CentralBankTab;
  accountsSub?: AccountsSubTab;
} {
  switch (param) {
    case "committee":
      return { tab: "committee" };
    case "money-supply":
      return { tab: "money-supply" };
    case "fx-balance":
    case "balance-sheet":
    case "intervention":
      return { tab: "fx-balance" };
    case "supervision":
    case "reserves":
    case "insurance":
      return { tab: "supervision" };
    case "accounts":
    case "savings":
      return { tab: "accounts", accountsSub: "savings" };
    case "loc":
      return { tab: "accounts", accountsSub: "loc" };
    case "admin":
      return { tab: "admin" };
    case "members":
    case "overview":
    default:
      return { tab: "overview" };
  }
}

function InfoIcon() {
  return (
    <svg
      className="h-3.5 w-3.5 text-muted"
      fill="none"
      viewBox="0 0 24 24"
      stroke="currentColor"
      aria-hidden
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={2}
        d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
      />
    </svg>
  );
}

function TabButton({
  active,
  onClick,
  label,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
        active
          ? "border-primary text-foreground"
          : "border-transparent text-muted hover:border-card-border hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );
}

function displayPreferenceDiffersFromBankHome(
  preference: string,
  viewerHomeCurrency: CurrencyCode,
  bankHomeCurrency: CurrencyCode
): boolean {
  if (preference === "internal") return true;
  if (preference === "local") return false;
  if (preference === "home") return viewerHomeCurrency !== bankHomeCurrency;
  return preference !== bankHomeCurrency;
}

/** Bank copy the server page already resolved from the country registry. */
export interface CentralBankChrome {
  countryName: string;
  executiveLabel: string;
  centralBankHeroImage?: string;
  centralBankHeroAlt?: string;
  identity: InstitutionIdentity;
}

// Overview is the tab the page opens on. Every other body is one click away and
// carries its own tree (the admin tab the heal forms, the balance-sheet tab the
// figure tables). The skeleton keeps the body height while a chunk lands.
const TabFallback = () => (
  <div className="space-y-4">
    <Skeleton className="h-12 w-full rounded-lg" />
    <Skeleton className="h-64 w-full rounded-xl" />
  </div>
);
const CentralBankAccountsTab = dynamic(
  () =>
    import("./components/CentralBankAccountsTab").then((m) => ({
      default: m.CentralBankAccountsTab,
    })),
  { loading: TabFallback }
);
const CentralBankAdminTab = dynamic(
  () =>
    import("./components/CentralBankAdminTab").then((m) => ({ default: m.CentralBankAdminTab })),
  { loading: TabFallback }
);
const CentralBankFxBalanceTab = dynamic(
  () =>
    import("./components/CentralBankFxBalanceTab").then((m) => ({
      default: m.CentralBankFxBalanceTab,
    })),
  { loading: TabFallback }
);
const CentralBankMoneySupplyTab = dynamic(
  () =>
    import("./components/CentralBankMoneySupplyTab").then((m) => ({
      default: m.CentralBankMoneySupplyTab,
    })),
  { loading: TabFallback }
);
const FomcCommitteeTab = dynamic(
  () => import("./components/FomcCommitteeTab").then((m) => ({ default: m.FomcCommitteeTab })),
  { loading: TabFallback }
);
const CentralBankSupervisionTab = dynamic(
  () =>
    import("./components/CentralBankSupervisionTab").then((m) => ({
      default: m.CentralBankSupervisionTab,
    })),
  { loading: TabFallback }
);
const CentralBankCombinedView = dynamic(
  () =>
    import("./components/CentralBankCombinedView").then((m) => ({
      default: m.CentralBankCombinedView,
    })),
  { loading: TabFallback }
);

interface Props {
  countryId: CountryId;
  apiBasePath?: string;
  members: CentralBankMember[];
  chrome: CentralBankChrome;
}

export default function CentralBankClient({ countryId, apiBasePath, members, chrome }: Props) {
  const t = useTranslations("centralBank");
  const bankApiBasePath = apiBasePath ?? centralBankApiUrl(countryId);
  const { showToast } = useToast();
  const {
    currencyCode: viewerHomeCurrency,
    displayCurrencyPreference,
    formatAmount,
    forexRates,
    toInternalFrom,
  } = useCurrency();
  const [data, setData] = useState<BankData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const resolvedTab = resolveTabParam(tabParam);
  const activeTab: CentralBankTab = resolvedTab.tab;
  const [layoutMode, setLayoutMode] = useCentralBankLayoutMode();
  const [selectedAccountsSubTab, setSelectedAccountsSubTab] = useState<AccountsSubTab>("savings");
  const accountsSubTab: AccountsSubTab =
    tabParam === "savings" || tabParam === "loc"
      ? (resolvedTab.accountsSub ?? "savings")
      : selectedAccountsSubTab;
  const setAccountsSubTab = (next: AccountsSubTab) => {
    setSelectedAccountsSubTab(next);
    if (tabParam === "savings" || tabParam === "loc") {
      setActiveTab("accounts");
    }
  };

  const setActiveTab = (next: CentralBankTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "overview") {
      params.delete("tab");
    } else {
      params.set("tab", next);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  };

  const [resignLoading, setResignLoading] = useState(false);
  const [confirmingResign, setConfirmingResign] = useState(false);
  const [chairDecisionLoading, setChairDecisionLoading] = useState(false);
  const [confirmingDecline, setConfirmingDecline] = useState(false);
  const [chairDecisionError, setChairDecisionError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch(bankApiBasePath);
      if (!res.ok) throw new Error("Failed to load central bank data");
      const json = await res.json();
      setData(json);
      setError(null);
      setChairDecisionError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setLoading(false);
    }
  }, [bankApiBasePath]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useGameEvents(() => void fetchData(), ["turn_complete", "market_tick"]);

  const handleResign = async () => {
    setConfirmingResign(false);
    setResignLoading(true);
    try {
      const res = await fetch(`${bankApiBasePath}/resign`, { method: "POST" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        showToast((json as { error?: string }).error || "Failed to resign", "error");
        return;
      }
      showToast("Resigned from chair", "success");
      await fetchData();
    } catch {
      showToast("Failed to resign", "error");
    } finally {
      setResignLoading(false);
    }
  };

  const handleChairAccept = async () => {
    setChairDecisionLoading(true);
    setChairDecisionError(null);
    try {
      const res = await fetch(`${bankApiBasePath}/chair-selection/accept`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error((json as { error?: string }).error || "Could not accept appointment");
      showToast("Appointment accepted", "success");
      await fetchData();
    } catch (err) {
      setChairDecisionError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setChairDecisionLoading(false);
    }
  };

  const handleChairDecline = async () => {
    setConfirmingDecline(false);
    setChairDecisionLoading(true);
    setChairDecisionError(null);
    try {
      const res = await fetch(`${bankApiBasePath}/chair-selection/decline`, { method: "POST" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error((json as { error?: string }).error || "Could not decline appointment");
      showToast("Appointment declined", "success");
      await fetchData();
    } catch (err) {
      setChairDecisionError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setChairDecisionLoading(false);
    }
  };

  if (loading) return <CentralBankLoadingState countryId={countryId} />;

  if (error || !data) {
    return (
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6">
        <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
          <p className="text-body text-error">{error || "Failed to load data"}</p>
        </div>
      </div>
    );
  }

  const latestGdp =
    data.gdpGrowthHistory.length > 0
      ? data.gdpGrowthHistory[data.gdpGrowthHistory.length - 1].rate
      : 2.0;
  const reserveHeadline = data.balanceSheet
    ? (() => {
        const homeCurrency = data.balanceSheet.homeCurrency;
        const totalHomeValue = data.balanceSheet.reservePortfolio.totalReservesHomeValue;
        const homeValue = formatNativeCurrency(totalHomeValue, homeCurrency);
        const showDisplayPreference =
          displayPreferenceDiffersFromBankHome(
            displayCurrencyPreference,
            viewerHomeCurrency,
            homeCurrency
          ) && !!forexRates;
        if (!showDisplayPreference) return homeValue;
        const internalValue = toInternalFrom(totalHomeValue, homeCurrency);
        const displayValue =
          displayCurrencyPreference === "internal"
            ? `Base ${formatCompactNumber(internalValue)}`
            : formatAmount(internalValue, homeCurrency);
        return `${homeValue} (${displayValue})`;
      })()
    : "-";

  const executiveLabel = chrome.executiveLabel;
  const primeRate = data.primeRate ?? 0;
  const inflation = data.currentInflation ?? 0;
  const realRate = primeRate - inflation;
  const m2Growth = data.moneySupply ? currentMoneyGrowth(data.moneySupply) : null;
  const isForexActive = FOREX_ACTIVE_CURRENCIES.includes(data.nationalCurrency ?? "USD");
  const hasFxOrBalance = Boolean(data.balanceSheet || (isForexActive && data.intervention));
  const hasCommitteeTab = !data.governmentControlled;
  const committeeLabel = countryHasFeature("usUi", countryId) ? "FOMC" : "Rate committee";
  const isPolicyChair = (data.isPolicyChair ?? data.isChair) === true;
  const policyChairLocked = (data.policyChairControlsLocked ?? data.chairControlsLocked) === true;
  const canEditPolicyTools = data.isAdmin === true || (isPolicyChair && !policyChairLocked);
  const regimeV2Enabled =
    data.inflationRegimeV2Enabled === true || data.consumerInflationExpectationsEnabled === true;
  const consumerExpectationsEnabled = data.consumerInflationExpectationsEnabled === true;
  const isCombinedPolicyView =
    layoutMode === "combined" && activeTab !== "accounts" && activeTab !== "admin";
  const handleSelectCombined = () => {
    setLayoutMode("combined");
    if (activeTab === "accounts" || activeTab === "admin") {
      setActiveTab("overview");
    }
  };
  const inflationRegimeHint = (() => {
    const targetText = `Target ${formatPercent(data.targetInflation ?? 2, 2)}`;
    if (!regimeV2Enabled) return targetText;
    if (!data.inflationRegime) return targetText;
    const labels: Record<NonNullable<BankData["inflationRegime"]>, string> = {
      deflation: "Deflation",
      anchored: "Anchored",
      elevated: "Elevated",
      high: "High CPI",
      runaway: "Runaway",
      hyperinflation: "Hyperinflation",
    };
    const regimeTag = labels[data.inflationRegime];
    return `${targetText} · V2 ${regimeTag}`;
  })();

  return (
    <div className="pb-16">
      <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <BackButton
            fallbackLabel={`Back to ${chrome.countryName}`}
            fallbackHref={`/country/${countryId.toLowerCase()}`}
          />
          <div className="flex flex-wrap items-center gap-2 text-body-sm">
            <Link
              href="/banking"
              className="rounded-md border border-card-border bg-card px-2.5 py-1 font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              Banking &amp; Credit
            </Link>
            {isForexActive && (
              <Link
                href={`/country/${countryId.toLowerCase()}/forex`}
                className="rounded-md border border-card-border bg-card px-2.5 py-1 font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
              >
                Currency exchange
              </Link>
            )}
          </div>
        </div>

        {/* Bank-keyed identity (DE/IE share the ECB record via getBankId). */}
        <div className="mb-6 mt-3">
          <CentralBankHeader
            identity={chrome.identity}
            countryId={countryId}
            heroImage={
              chrome.centralBankHeroImage
                ? {
                    src: chrome.centralBankHeroImage,
                    alt: chrome.centralBankHeroAlt || data.bankName,
                  }
                : null
            }
            details={
              <>
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="text-muted">{data.chairTitle}:</span>
                  {data.chair ? (
                    data.chairMode === "npp" ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Avatar url={data.chair.avatarUrl} name={data.chair.name} size="h-5 w-5" />
                        <span className="font-medium text-foreground">{data.chair.name}</span>
                        <span className="rounded border border-card-border bg-card-elevated px-1 py-px text-body-sm font-semibold uppercase tracking-wide text-muted">
                          NPP
                        </span>
                      </span>
                    ) : (
                      <Link
                        href={`/character/${data.chair.sequentialId ?? data.chair.characterId}`}
                        className="inline-flex items-center gap-1.5 font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
                      >
                        <Avatar
                          url={data.chair.avatarUrl}
                          name={data.chair.name}
                          size="h-5 w-5"
                          borderKey={data.chair.borderKey}
                          tintColor={data.chair.tintColor}
                        />
                        <span>{data.chair.name}</span>
                      </Link>
                    )
                  ) : (
                    <span className="text-muted">Vacant</span>
                  )}
                </span>
                {data.chairTermExpiresAtTurn != null && data.chair && (
                  <span className="text-muted">
                    · Term ends on turn {data.chairTermExpiresAtTurn}
                  </span>
                )}
                {data.intervention && isForexActive && (
                  <span className="text-muted">· FX intervention active</span>
                )}
                {members.length > 1 && (
                  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-muted">
                    <span>· Members:</span>
                    {members.map((member) => (
                      <Link
                        key={member.countryId}
                        href={`/country/${member.countryId.toLowerCase()}`}
                        className="inline-flex items-center gap-1 text-foreground underline-offset-2 hover:text-primary hover:underline"
                      >
                        <CountryFlag
                          country={member.countryId}
                          size="sm"
                          className="shrink-0 rounded-[2px]"
                        />
                        <span>{member.name}</span>
                      </Link>
                    ))}
                  </span>
                )}
              </>
            }
            primeRate={`${primeRate.toFixed(2)}%`}
            figures={
              <>
                <CentralBankFigure
                  label={
                    <InfoTooltip
                      trigger={
                        <span className="inline-flex cursor-help items-center gap-1">
                          Inflation (CPI)
                          <InfoIcon />
                        </span>
                      }
                      width={280}
                    >
                      <InflationBreakdownTooltip
                        breakdown={data.inflationBreakdown}
                        total={data.inflationBreakdownTotal ?? inflation}
                        effectiveRate={data.effectiveRate}
                        regimeV2Enabled={regimeV2Enabled}
                      />
                    </InfoTooltip>
                  }
                  value={`${inflation.toFixed(2)}%`}
                  hint={inflationRegimeHint}
                  valueClassName={
                    inflation >= 10 || data.inflationRegime === "hyperinflation"
                      ? "text-error"
                      : inflation > 4
                        ? "text-error"
                        : inflation > 3
                          ? "text-warning"
                          : "text-foreground"
                  }
                />
                <CentralBankFigure
                  label={
                    <InfoTooltip
                      trigger={
                        <span className="inline-flex cursor-help items-center gap-1">
                          Real rate
                          <InfoIcon />
                        </span>
                      }
                      width={260}
                    >
                      <p className="text-body-sm leading-relaxed text-muted">
                        Prime rate ({primeRate.toFixed(2)}%) minus inflation ({inflation.toFixed(2)}
                        %). Negative real rates stimulate demand and risk overheating; positive real
                        rates cool inflation.
                      </p>
                    </InfoTooltip>
                  }
                  value={`${realRate >= 0 ? "+" : ""}${realRate.toFixed(2)}%`}
                  valueClassName={
                    realRate < -1 ? "text-error" : realRate < 0 ? "text-warning" : "text-foreground"
                  }
                />
                <CentralBankFigure
                  label={
                    <InfoTooltip
                      trigger={
                        <span className="inline-flex cursor-help items-center gap-1">
                          M2 money supply
                          <InfoIcon />
                        </span>
                      }
                      width={260}
                    >
                      <p className="text-body-sm leading-relaxed text-muted">
                        Broad money supply (M1 spendable cash plus savings, deposits, and market
                        liquidity). Policy growth excludes unspent treasury cash and international
                        organization funds, then adds back cash parked overnight. It compares 24
                        turns, or 12 during warmup, and averages up to four readings.
                      </p>
                    </InfoTooltip>
                  }
                  value={
                    data.moneySupply
                      ? formatNativeCurrency(data.moneySupply.m2, data.moneySupply.currencyCode)
                      : "-"
                  }
                  hint={
                    !data.moneySupply
                      ? undefined
                      : m2Growth != null
                        ? `${m2Growth >= 0 ? "+" : ""}${m2Growth.toFixed(2)}% annualized policy growth`
                        : `M1 ${formatNativeCurrency(data.moneySupply.m1, data.moneySupply.currencyCode)}`
                  }
                  valueClassName={
                    m2Growth != null && m2Growth > 10
                      ? "text-error"
                      : m2Growth != null && m2Growth > 6
                        ? "text-warning"
                        : "text-foreground"
                  }
                />
                <CentralBankFigure
                  label={
                    <InfoTooltip
                      trigger={
                        <span className="inline-flex cursor-help items-center gap-1">
                          GDP growth
                          <InfoIcon />
                        </span>
                      }
                      width={260}
                    >
                      <p className="text-body-sm leading-relaxed text-muted">
                        Annualized nominal GDP growth ({latestGdp >= 0 ? "+" : ""}
                        {latestGdp.toFixed(2)}%). Implied real growth after subtracting CPI (
                        {inflation.toFixed(2)}%) is {latestGdp - inflation >= 0 ? "+" : ""}
                        {(latestGdp - inflation).toFixed(2)}%.
                      </p>
                    </InfoTooltip>
                  }
                  value={`${latestGdp >= 0 ? "+" : ""}${latestGdp.toFixed(2)}%`}
                  valueClassName={latestGdp < 0 ? "text-error" : "text-foreground"}
                />
                <CentralBankFigure
                  label={
                    <InfoTooltip
                      trigger={
                        <span className="inline-flex cursor-help items-center gap-1">
                          FX &amp; lending reserves
                          <InfoIcon />
                        </span>
                      }
                      width={280}
                    >
                      <p className="text-body-sm leading-relaxed text-muted">
                        The central bank&apos;s own reserve portfolio (home lending reserves plus
                        foreign-currency spread reserves). Separate from Treasury cash and
                        commercial bank statutory reserves.
                      </p>
                    </InfoTooltip>
                  }
                  value={reserveHeadline}
                />
              </>
            }
          />

          {data.isChair && data.chairMode !== "npp" && (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              {!confirmingResign ? (
                <button
                  type="button"
                  onClick={() => setConfirmingResign(true)}
                  disabled={resignLoading}
                  className="rounded-md border border-error/40 px-3 py-1.5 text-body-sm font-semibold text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                >
                  Resign as {data.chairTitle}
                </button>
              ) : (
                <>
                  <span className="text-body-sm text-muted">Resign permanently?</span>
                  <button
                    type="button"
                    onClick={() => void handleResign()}
                    disabled={resignLoading}
                    className="rounded-md border border-error/50 bg-error/10 px-3 py-1.5 text-body-sm font-semibold text-error transition-colors hover:bg-error/20 disabled:opacity-50"
                  >
                    {resignLoading ? "Resigning..." : "Confirm resign"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingResign(false)}
                    disabled={resignLoading}
                    className="rounded-md border border-card-border px-3 py-1.5 text-body-sm font-medium text-muted hover:text-foreground"
                  >
                    Cancel
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Unified notices strip above tabs */}
        <div className="mb-6 space-y-3">
          {data.pendingChairRequiresMyResponse && (
            <div className="rounded-xl border border-primary/35 border-l-4 border-l-primary bg-primary/10 px-4 py-4 shadow-card sm:px-5">
              <p className="text-body font-semibold text-foreground">
                You have been selected as the next {data.chairTitle}
              </p>
              <p className="mt-1 text-body-sm text-muted">
                {isFedChairCountry(countryId)
                  ? "The Senate confirmed your nomination. Accept to take office or decline so the President can nominate someone else."
                  : data.chairSelectionPending?.pool === "economic"
                    ? "You were drawn from the market candidates pool. Accept to take office, or decline to pass to the next wealthiest eligible candidate."
                    : "You were drawn from the executive nominations pool. Accept to take office, or decline to allow another candidate to be proposed."}
              </p>
              {chairDecisionError && (
                <p className="mt-2 text-body-sm text-error">{chairDecisionError}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button
                  variant="primary"
                  onClick={() => void handleChairAccept()}
                  disabled={chairDecisionLoading}
                >
                  {chairDecisionLoading ? "Working..." : "Accept appointment"}
                </Button>
                {!confirmingDecline ? (
                  <Button
                    variant="ghost"
                    onClick={() => setConfirmingDecline(true)}
                    disabled={chairDecisionLoading}
                  >
                    Decline
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => void handleChairDecline()}
                      disabled={chairDecisionLoading}
                      className="border-error/40 text-error hover:bg-error/10"
                    >
                      Confirm decline
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => setConfirmingDecline(false)}
                      disabled={chairDecisionLoading}
                    >
                      Keep offer
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}

          {isPolicyChair && policyChairLocked && (
            <div className="rounded-xl border border-warning/35 border-l-4 border-l-warning bg-warning/10 px-4 py-3 text-body-sm text-foreground shadow-card">
              Chair policy controls are currently locked by an administrator.
            </div>
          )}

          {data.monetaryAuthority && data.monetaryAuthority.countryId !== countryId && (
            <MonetaryAuthorityNotice name={data.monetaryAuthority.name} />
          )}
        </div>
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6">
        <div className="mb-8 flex flex-col border-b border-card-border sm:flex-row sm:items-end sm:justify-between sm:gap-2">
          <div className="flex w-full min-w-0 items-center gap-0.5 overflow-x-auto sm:w-auto sm:flex-1">
            {layoutMode === "combined" ? (
              <TabButton
                active={isCombinedPolicyView}
                onClick={() => setActiveTab("overview")}
                label={t("layout.allTools")}
              />
            ) : (
              <>
                <TabButton
                  active={activeTab === "overview"}
                  onClick={() => setActiveTab("overview")}
                  label="Overview"
                />
                {hasCommitteeTab && (
                  <TabButton
                    active={activeTab === "committee"}
                    onClick={() => setActiveTab("committee")}
                    label={committeeLabel}
                  />
                )}
                {data.moneySupply && (
                  <TabButton
                    active={activeTab === "money-supply"}
                    onClick={() => setActiveTab("money-supply")}
                    label="Money & liquidity"
                  />
                )}
                {hasFxOrBalance && (
                  <TabButton
                    active={activeTab === "fx-balance"}
                    onClick={() => setActiveTab("fx-balance")}
                    label="FX & balance sheet"
                  />
                )}
                <TabButton
                  active={activeTab === "supervision"}
                  onClick={() => setActiveTab("supervision")}
                  label="Supervision"
                />
              </>
            )}
            {isForexActive && (
              <TabButton
                active={activeTab === "accounts"}
                onClick={() => setActiveTab("accounts")}
                label="My accounts"
              />
            )}
            {data.isAdmin && (
              <TabButton
                active={activeTab === "admin"}
                onClick={() => setActiveTab("admin")}
                label="Admin"
              />
            )}
          </div>
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-card-border/50 py-2 sm:ml-auto sm:border-t-0 sm:py-0 sm:pb-1.5 sm:pl-2">
            <span className="text-body-sm text-muted">{t("layout.label")}</span>
            <div
              role="group"
              aria-label={t("layout.ariaLabel")}
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-card-border bg-card-elevated p-0.5"
            >
              <button
                type="button"
                aria-pressed={layoutMode === "separated"}
                onClick={() => setLayoutMode("separated")}
                className={`h-6 rounded px-2 text-body-sm font-medium transition-colors ${
                  layoutMode === "separated"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {t("layout.separated")}
              </button>
              <button
                type="button"
                aria-pressed={layoutMode === "combined"}
                onClick={handleSelectCombined}
                className={`h-6 rounded px-2 text-body-sm font-medium transition-colors ${
                  layoutMode === "combined"
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted hover:text-foreground"
                }`}
              >
                {t("layout.combined")}
              </button>
            </div>
          </div>
        </div>
      </div>

      {isCombinedPolicyView && (
        <CentralBankCombinedView
          countryId={countryId}
          currency={data.moneySupply?.currencyCode ?? COUNTRY_CURRENCY_MAP[countryId]}
          bankApiBasePath={bankApiBasePath}
          data={data}
          executiveLabel={executiveLabel}
          primeRate={primeRate}
          inflation={inflation}
          latestGdp={latestGdp}
          isForexActive={isForexActive}
          hasFxOrBalance={hasFxOrBalance}
          hasCommitteeTab={hasCommitteeTab}
          committeeLabel={committeeLabel}
          isPolicyChair={isPolicyChair}
          policyChairLocked={policyChairLocked}
          canEditPolicyTools={canEditPolicyTools}
          regimeV2Enabled={regimeV2Enabled}
          consumerExpectationsEnabled={consumerExpectationsEnabled}
          initialSectionId={combinedSectionIdForTab(tabParam)}
          onChanged={fetchData}
        />
      )}

      {!isCombinedPolicyView && activeTab === "committee" && hasCommitteeTab && (
        <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
          <div className="grid items-start gap-6 lg:grid-cols-12">
            <div className="min-w-0 lg:col-span-7">
              <FomcCommitteeTab countryId={countryId} />
            </div>
            <div className="min-w-0 lg:col-span-5">
              <RateCorridor
                interestRateHistory={data.interestRateHistory}
                inflationHistory={data.inflationHistory}
                primeRate={primeRate}
                currentInflation={inflation}
                expectedInflation={data.expectedInflation}
                neutralPrimeRate={data.neutralPrimeRate}
                isSharedPolicyArea={data.isSharedPolicyArea ?? false}
              />
            </div>
          </div>
        </div>
      )}

      {!isCombinedPolicyView && activeTab === "money-supply" && data.moneySupply && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <CentralBankMoneySupplyTab
            countryId={countryId}
            data={data.moneySupply}
            policyTools={data.policyTools}
            primeRate={primeRate}
            canOperate={canEditPolicyTools}
            onChanged={fetchData}
          />
        </div>
      )}

      {!isCombinedPolicyView && activeTab === "fx-balance" && hasFxOrBalance && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <CentralBankFxBalanceTab
            countryId={countryId}
            bankApiBasePath={bankApiBasePath}
            isForexActive={isForexActive}
            intervention={data.intervention ?? null}
            balanceSheet={data.balanceSheet ?? null}
            bankFinancials={data.bankFinancials ?? null}
            isPolicyChair={isPolicyChair}
            policyChairLocked={policyChairLocked}
            isChair={data.isChair === true}
            isAdmin={data.isAdmin === true}
            chairControlsLocked={data.chairControlsLocked === true}
            currentTurn={data.currentTurn ?? 0}
            onChanged={fetchData}
          />
        </div>
      )}

      {!isCombinedPolicyView && activeTab === "supervision" && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <CentralBankSupervisionTab
            countryId={countryId}
            currency={data.moneySupply?.currencyCode ?? COUNTRY_CURRENCY_MAP[countryId]}
            policyTools={data.policyTools}
            onChanged={fetchData}
          />
        </div>
      )}

      {activeTab === "accounts" && isForexActive && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <CentralBankAccountsTab
            countryId={countryId}
            lineOfCreditEnabled={data.lineOfCreditEnabled === true}
            activeSubTab={accountsSubTab}
            onSelectSubTab={setAccountsSubTab}
          />
        </div>
      )}

      {activeTab === "admin" && data.isAdmin && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <CentralBankAdminTab countryId={countryId} onChanged={fetchData} />
        </div>
      )}

      {!isCombinedPolicyView && activeTab === "overview" && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="grid min-w-0 gap-x-8 gap-y-8 lg:grid-cols-3">
            {/* Aside: governance leadership, direct rate control (non-committee), and nominations. */}
            <div className="min-w-0 space-y-8 lg:col-span-1">
              <ChairCard
                chairTitle={data.chairTitle}
                chair={data.chair}
                chairAppointedAt={data.chairAppointedAt}
                chairInfamy={data.chairInfamy}
                resolveStreak={data.resolveStreak}
                chairTermExpiresAtTurn={data.chairTermExpiresAtTurn}
                currentTurn={data.currentTurn}
                currentInflation={inflation}
                targetInflation={data.targetInflation}
                latestGdp={latestGdp}
                chairSelectionPending={data.chairSelectionPending}
                viewerIsChairNominee={data.viewerIsChairNominee ?? false}
                countryCode={data.countryId || countryId}
                chairMode={data.chairMode}
              />

              {data.isExecutive && data.chair && data.chairMode !== "npp" && (
                <DismissChairPanel
                  chairTitle={data.chairTitle}
                  chairName={data.chair.name}
                  bankApiBasePath={bankApiBasePath}
                  onChanged={fetchData}
                />
              )}

              {data.committeeSeated ? (
                <CentralBankSection
                  title="Rate governance"
                  meta="Prime rate decisions are set by committee vote. Abstentions do not block a motion and the chair breaks ties."
                  action={
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setActiveTab("committee")}
                    >
                      Open {committeeLabel}
                    </Button>
                  }
                >
                  <PolicyTargetGuidancePanel
                    countryId={countryId}
                    targetInflation={data.targetInflation ?? 2}
                    eraTargetInflation={data.eraTargetInflation}
                    neutralPrimeRate={data.neutralPrimeRate}
                    policyTools={data.policyTools}
                    canEdit={canEditPolicyTools}
                    onChanged={fetchData}
                  />
                </CentralBankSection>
              ) : (
                <>
                  <PrimeRateCard
                    primeRate={primeRate}
                    isChair={isPolicyChair}
                    chairControlsLocked={policyChairLocked}
                    governmentControlled={data.governmentControlled ?? false}
                    viewerSetsRate={data.viewerSetsRate ?? false}
                    committeeSeated={false}
                    committeeDead={data.committeeDead ?? false}
                    onOpenCommittee={() => setActiveTab("committee")}
                    inflationRate={data.rateInflation}
                    expectedInflation={
                      data.consumerInflationExpectationsEnabled
                        ? (data.expectedInflation ?? null)
                        : null
                    }
                    targetInflation={data.rateTargetInflation}
                    neutralPrimeRate={data.neutralPrimeRate}
                    lastRateChangeTurn={data.lastRateChangeTurn}
                    currentTurn={data.currentTurn}
                    bankApiBasePath={bankApiBasePath}
                    onChanged={fetchData}
                    governanceEndpoint={
                      data.committeeDead || data.fomcEnabled === false
                        ? `/api/country/${countryId.toLowerCase()}/fomc`
                        : undefined
                    }
                  />
                  <CentralBankSection
                    title="Mandate & forward guidance"
                    meta="Inflation target and official policy stance communicated to markets."
                  >
                    <PolicyTargetGuidancePanel
                      countryId={countryId}
                      targetInflation={data.targetInflation ?? 2}
                      eraTargetInflation={data.eraTargetInflation}
                      neutralPrimeRate={data.neutralPrimeRate}
                      policyTools={data.policyTools}
                      canEdit={canEditPolicyTools}
                      onChanged={fetchData}
                    />
                  </CentralBankSection>
                </>
              )}

              {!isFedChairCountry(countryId) && (
                <NominationsPanel
                  nominations={data.nominations}
                  nominationWindowOpen={data.nominationWindowOpen}
                  isExecutive={data.isExecutive}
                  chairTermExpiresAtTurn={data.chairTermExpiresAtTurn}
                  currentTurn={data.currentTurn}
                  bankApiBasePath={bankApiBasePath}
                  onChanged={fetchData}
                  executiveLabel={executiveLabel}
                />
              )}
            </div>

            {/* Main column: unified trends chart, visible inflation drivers, credit ladder. */}
            <div className="min-w-0 space-y-8 lg:col-span-2">
              {!hasCommitteeTab && (
                <RateCorridor
                  interestRateHistory={data.interestRateHistory}
                  inflationHistory={data.inflationHistory}
                  primeRate={primeRate}
                  currentInflation={inflation}
                  expectedInflation={data.expectedInflation}
                  neutralPrimeRate={data.neutralPrimeRate}
                  isSharedPolicyArea={data.isSharedPolicyArea ?? false}
                />
              )}

              <CentralBankSection title="Economic trends">
                <EconomicTrendsChart
                  interestRateHistory={data.interestRateHistory}
                  inflationHistory={data.inflationHistory}
                  expectedInflationHistory={data.expectedInflationHistory}
                  gdpGrowthHistory={data.gdpGrowthHistory}
                  savingsFlowHistory={data.savingsFlowHistory}
                  forecastTrajectory={data.consumerExpectationsOutlook?.trajectory}
                  targetInflation={data.targetInflation ?? 2}
                />
              </CentralBankSection>

              {data.consumerExpectationsOutlook && (
                <ConsumerExpectationsOutlookPanel
                  outlook={data.consumerExpectationsOutlook}
                  enabled={consumerExpectationsEnabled}
                />
              )}

              <CentralBankSection
                title="Inflation drivers"
                meta="Estimated pressures in percentage points. Positive values push inflation up. Smoothing and limits spread their effect over time."
              >
                <InflationBreakdownPanel
                  breakdown={data.inflationBreakdown}
                  total={data.inflationBreakdownTotal ?? inflation}
                  effectiveRate={data.effectiveRate}
                  regimeV2Enabled={regimeV2Enabled}
                />
              </CentralBankSection>

              <CreditRatingScaleSection rateScale={data.rateScale} primeRate={primeRate} />

              {!isFedChairCountry(countryId) && (
                <LobbyingPanel
                  lobbyingTotals={data.lobbyingTotals}
                  nominations={data.nominations}
                  nationalCurrency={data.nationalCurrency ?? "USD"}
                  userLobbyLiquid={data.userLobbyLiquid ?? 0}
                  userHomeCurrency={data.userHomeCurrency ?? "USD"}
                  userHomeLiquid={data.userHomeLiquid ?? 0}
                  countryId={countryId}
                  bankApiBasePath={bankApiBasePath}
                  onChanged={fetchData}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
