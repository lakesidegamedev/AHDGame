"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import {
  formatCurrencyCompactChip,
  formatCurrencyFull,
  formatRealTimeCountdown,
  rawTurnToLarpDate,
} from "@/lib/utils/formattersCore";
import { getEraAwareCurrencySymbol, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useRefetchNav, useHasSession } from "@/contexts/AuthDataContext";
import { noteServerCharacter } from "@/lib/activeCharacterGuard";
import { CHARACTER_STATS_UPDATED, CHARACTER_STATS_REFETCH } from "@/lib/characterStatsSync";
import {
  useCharacterStats,
  buildStatusPatch,
  buildStatusStats,
  statusIsForOtherCharacter,
} from "@/contexts/CharacterStatsContext";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { isLightweightLayoutPath } from "@/lib/constants/layoutPaths";
import {
  buildClientStatusUrl,
  clientStatusUnauthorized,
  fetchClientStatusJson,
} from "@/lib/statusBar/clientStatusRequest";
import {
  ACTION_CAP,
  ACTION_HOARDING_PENALTY,
  ACTION_HOARDING_THRESHOLD,
} from "@/lib/actions/recommendationsConstants";
import { TooltipLink } from "./statusbar/TooltipLink";
import { BreakdownRow } from "./statusbar/BreakdownRow";
import { CorpCashStatusChip } from "./statusbar/CorpCashStatusChip";
import { StatusChip } from "./statusbar/StatusChip";
import { toneText, toneForDelta } from "@/lib/ui/tone";
import { OnlineStatusDot } from "./statusbar/OnlineStatusDot";
import { TurnStatusLink } from "./statusbar/TurnStatusLink";
import { MarketTickNote } from "./statusbar/MarketTickNote";
import {
  STATUS_BAR_CONTAINER_CLASS,
  statusBarRowClassName,
} from "./statusbar/statusBarLayoutClasses";
import { useStatusBarLayout, type StatusBarLayout } from "./statusbar/useStatusBarLayout";
import { useStatusBarHeightVar } from "./statusbar/useStatusBarHeightVar";
import { TurnProcessingIndicator } from "./statusbar/TurnProcessingIndicator";
import { StatusBarElectionChips } from "./statusbar/StatusBarElectionChips";
import { StatusBarCorpChips } from "./statusbar/StatusBarCorpChips";

export type { StatusBarLayout };

// Pages that should NOT show the status bar
const EXCLUDED_PATHS = ["/", "/login", "/register", "/banned"];

interface OnlineStatus {
  online: number;
}

export function StatusBar({
  showOnlineStatus = true,
  turnStatusLink = false,
}: {
  showOnlineStatus?: boolean;
  /** Link the turn timer to the public turn status page. Off in singleplayer. */
  turnStatusLink?: boolean;
}) {
  const pathname = usePathname();
  const isExcludedPath = EXCLUDED_PATHS.includes(pathname) || isLightweightLayoutPath(pathname);
  const { stats, setStats, patchStats } = useCharacterStats();
  const statsRef = useRef(stats);
  useEffect(() => {
    statsRef.current = stats;
  }, [stats]);
  const router = useRouter();
  const {
    displayCurrencyPreference,
    formatListingPrice,
    toInternalFrom,
    formatAmount,
    formatAmountChip,
    formatFull,
  } = useCurrency();
  // Only the refetch - StatusBar renders nothing from the nav payload; it is
  // the one component that already watches the turn counter.
  const refetchNav = useRefetchNav();
  const worldFlags = useWorldFlags();
  const isInternalMode = displayCurrencyPreference === "internal";
  const homeCurrencyCode: CurrencyCode = stats?.countryId
    ? getSeedCurrencyCode(stats.countryId as CountryId, worldFlags.preset)
    : ((stats?.homeCurrency as CurrencyCode | undefined) ?? "USD");
  const homeCurrencySymbol = getEraAwareCurrencySymbol(
    homeCurrencyCode,
    worldFlags.preset,
    worldFlags.eurozoneEnabled,
    stats?.countryId as CountryId | undefined
  );
  const compactFaceHome = (homeAmount: number) =>
    formatCurrencyCompactChip(homeAmount, homeCurrencySymbol);
  const fullFaceHome = (homeAmount: number) =>
    formatCurrencyFull(homeAmount, homeCurrencySymbol);
  const compactInternal = (internalAmount: number, nativeCurrencyCode?: CurrencyCode) =>
    isInternalMode
      ? formatCurrencyCompactChip(internalAmount, "₳")
      : formatAmountChip(internalAmount, nativeCurrencyCode ?? homeCurrencyCode);
  const [onlineStatus, setOnlineStatus] = useState<OnlineStatus | null>(null);
  const gameState = useGameTurnStatus(!isExcludedPath);
  const isProcessing = gameState?.isProcessing ?? false;
  const isHeldForRepair = isProcessing && (gameState?.isHeldForRepair ?? false);
  const isRefreshing = !isProcessing && (gameState?.isRefreshing ?? false);
  const { layout, layoutSynced } = useStatusBarLayout();
  const hasSession = useHasSession();
  const previousLayoutRef = useRef<StatusBarLayout | null>(null);

  const prevCashRef = useRef<number | null>(null);
  const [cashDelta, setCashDelta] = useState<number | null>(null);

  useEffect(() => {
    if (stats?.cashOnHand != null && prevCashRef.current === null) {
      prevCashRef.current = stats.cashOnHand;
    }
  }, [stats?.cashOnHand]);

  const fetchOnlineStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/players/online", { signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const data = await res.json();
        setOnlineStatus(data);
      }
    } catch {
      // Background poll: ignore transient network or timeout errors.
    }
  }, []);

  useEffect(() => {
    if (isExcludedPath || !showOnlineStatus) return;
    let cancelled = false;
    const pollOnlineStatus = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") {
        return;
      }
      void fetchOnlineStatus();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void fetchOnlineStatus();
      }
    };

    // Defer the initial online-count read off the critical mount burst.
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    let idleId: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
    if (typeof win.requestIdleCallback === "function") {
      idleId = win.requestIdleCallback(pollOnlineStatus, { timeout: 2_000 });
    } else {
      fallbackTimer = setTimeout(pollOnlineStatus, 1_500);
    }

    const intervalId = setInterval(pollOnlineStatus, 300_000);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      cancelled = true;
      if (idleId !== null) win.cancelIdleCallback?.(idleId);
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
      clearInterval(intervalId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [isExcludedPath, showOnlineStatus, fetchOnlineStatus]);

  useEffect(() => {
    const handler = (e: Event) => {
      const ev = e as CustomEvent<{
        actions: number;
        funds: number;
        campaignFundsStored?: number;
        cashOnHand?: number;
        personalHomeLiquid?: number;
      }>;
      if (ev.detail) {
        const nextPersonalHomeLiquid = ev.detail.personalHomeLiquid ?? ev.detail.cashOnHand;
        if (nextPersonalHomeLiquid != null && prevCashRef.current != null) {
          const delta = nextPersonalHomeLiquid - prevCashRef.current;
          if (delta !== 0) setCashDelta(delta);
          prevCashRef.current = nextPersonalHomeLiquid;
        }
        patchStats({
          actions: ev.detail.actions,
          funds: ev.detail.funds,
          ...(typeof ev.detail.campaignFundsStored === "number"
            ? { campaignFundsStored: ev.detail.campaignFundsStored }
            : {}),
          ...(ev.detail.cashOnHand != null ? { cashOnHand: ev.detail.cashOnHand } : {}),
          ...(nextPersonalHomeLiquid != null ? { personalHomeLiquid: nextPersonalHomeLiquid } : {}),
        });
      }
    };
    window.addEventListener(CHARACTER_STATS_UPDATED, handler);
    return () => window.removeEventListener(CHARACTER_STATS_UPDATED, handler);
  }, [patchStats]);

  const refetchStats = useCallback(async () => {
    if (!hasSession) return;
    if (clientStatusUnauthorized()) return;
    const result = await fetchClientStatusJson(buildClientStatusUrl(layout), {
      signal: AbortSignal.timeout(10_000),
      cache: "no-cache",
    });
    if (!result.ok) return;
    const data = result.data;
    if (!data) return;
    if (data.status === "no-character") return;
    noteServerCharacter(
      typeof data.id === "string" ? data.id : null,
      typeof data.name === "string" ? data.name : null
    );
    if (statusIsForOtherCharacter(statsRef.current, data)) {
      setStats(buildStatusStats(data));
      prevCashRef.current = typeof data.cashOnHand === "number" ? data.cashOnHand : null;
      setCashDelta(0);
      refetchNav();
      router.refresh();
      return;
    }
    if (typeof data.cashOnHand === "number" && prevCashRef.current != null) {
      const delta = data.cashOnHand - prevCashRef.current;
      if (delta !== 0) setCashDelta(delta);
      prevCashRef.current = data.cashOnHand;
    }
    patchStats(buildStatusPatch(data));
  }, [hasSession, layout, patchStats, setStats, refetchNav, router]);

  useEffect(() => {
    const handler = () => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void refetchStats();
    };
    window.addEventListener(CHARACTER_STATS_REFETCH, handler);
    return () => window.removeEventListener(CHARACTER_STATS_REFETCH, handler);
  }, [refetchStats]);

  useEffect(() => {
    if (isExcludedPath || !layoutSynced) return;
    const previousLayout = previousLayoutRef.current;
    previousLayoutRef.current = layout;
    if (previousLayout === null || previousLayout === layout) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    void refetchStats();
  }, [isExcludedPath, layout, layoutSynced, refetchStats]);

  const prevTurnRef = useRef<number | null>(null);
  useEffect(() => {
    const turn = gameState?.currentTurn;
    if (turn == null) return;
    if (prevTurnRef.current === null) {
      prevTurnRef.current = turn;
      return;
    }
    if (turn === prevTurnRef.current) return;
    prevTurnRef.current = turn;
    refetchNav();
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    void refetchStats();
  }, [gameState?.currentTurn, refetchStats, refetchNav]);

  useEffect(() => {
    if (isExcludedPath) return;
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refetchStats();
    };
    const pollIfVisible = () => {
      if (document.visibilityState === "visible") void refetchStats();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const intervalId = setInterval(pollIfVisible, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(intervalId);
    };
  }, [isExcludedPath, refetchStats]);

  const getTimeUntilNextTurn = () => {
    if (!gameState?.nextScheduledTurn) return null;
    const text = formatRealTimeCountdown(gameState.nextScheduledTurn, gameState.pausedAt ?? null);
    if (text === "Ended") return "Processing...";
    return text;
  };

  const barRef = useRef<HTMLDivElement>(null);
  useStatusBarHeightVar(barRef, !isExcludedPath);

  if (isExcludedPath) {
    return null;
  }

  const baseGain = stats?.baseActionsPerTurn ?? 4;
  const officeBonus = stats?.officeActionBonus ?? 0;
  const chairBonus = stats?.isCentralBankChair ? (stats.chairActionBonus ?? 0) : 0;
  const partyBonus = stats?.bonusActionsFromParty ?? 0;
  const actionCap = stats?.actionCap ?? ACTION_CAP;
  const hoardThreshold = stats?.hoardThreshold ?? ACTION_HOARDING_THRESHOLD;
  const isHoarding = (stats?.actions ?? 0) > hoardThreshold;
  const totalGain = Math.max(
    0,
    baseGain + officeBonus + chairBonus + partyBonus - (isHoarding ? ACTION_HOARDING_PENALTY : 0)
  );

  const statsPending = !stats;
  const PENDING_VALUE = "...";

  const ceoCorpCurrency =
    (stats?.corp?.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;

  const isFullLayout = layout === "full";
  const isMinimalLayout = layout === "minimal";
  const showElectionChips = layout === "elections" || isFullLayout;
  const showCorpStrip = layout === "corp" || isFullLayout;
  const showStandardCorpCashOnly = layout === "standard" && !!stats?.corp;
  const compactOnlineCount = layout === "corp" || layout === "elections" || isMinimalLayout;
  const inlineOnlineCount = compactOnlineCount || layout === "standard";
  const labelledOnlineCount = isMinimalLayout || layout === "standard";

  return (
    <div
      ref={barRef}
      data-statusbar
      className={`${STATUS_BAR_CONTAINER_CLASS} ${stats ? "opacity-100" : "pointer-events-none opacity-0"}`}
      role="complementary"
      aria-label="Character stats and turn timer"
    >
      <div
        className={`relative mx-auto flex max-w-7xl items-center px-3 py-2 sm:px-6 ${statusBarRowClassName(layout)}`}
      >
        <div
          className={`flex min-w-0 items-center overflow-hidden ${isMinimalLayout ? "gap-x-0" : isFullLayout ? "shrink-0 flex-wrap gap-x-3 gap-y-1 sm:flex-nowrap sm:gap-x-4" : "flex-1 flex-wrap gap-x-3 gap-y-1 sm:flex-nowrap sm:gap-x-4"}`}
        >
          {stats?.name ? (
            <Link
              href="/profile"
              className="truncate max-w-[140px] sm:max-w-none text-body font-medium text-muted hover:text-foreground transition-colors"
            >
              {stats.name}
            </Link>
          ) : null}

          {isMinimalLayout && gameState && (
            <span className="mx-3 hidden h-4 w-px shrink-0 bg-card-border/60 sm:block sm:mx-4" />
          )}

          {gameState && (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-body-sm text-muted sm:shrink-0 sm:flex-nowrap sm:gap-x-4 sm:text-body">
              <span className="shrink-0 tabular-nums text-muted" title="Current turn">
                Turn {gameState.currentTurn}
              </span>
              <span
                className="shrink-0 text-muted"
                title={
                  gameState.preIterationActive
                    ? "In-game date (frozen at the era start until the founding elections finish)"
                    : "In-game date"
                }
              >
                {gameState.preIterationActive && (
                  <span className="mr-1.5 rounded bg-secondary/15 px-1.5 py-0.5 text-body-sm font-semibold uppercase tracking-wide text-secondary">
                    Founding
                  </span>
                )}
                {rawTurnToLarpDate(gameState.currentTurn, gameState.startingYear, {
                  preIterationActive: gameState.preIterationActive,
                  preIterationTurns: gameState.preIterationTurns,
                })}
              </span>
              <div className="flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2">
                {isHeldForRepair ? (
                  <TurnStatusLink enabled={turnStatusLink}>
                    <span
                      className="inline-flex items-center gap-1 rounded-md bg-yellow-500/15 px-1.5 py-0.5 text-body-sm font-bold text-yellow-400 sm:gap-1.5 sm:px-2 sm:py-1 sm:text-body-sm"
                      title="Turn paused while an engineer reviews and releases the hold"
                    >
                      <span className="hidden sm:inline">Turn held for repair</span>
                      <span className="sm:hidden">Turn held</span>
                    </span>
                  </TurnStatusLink>
                ) : isProcessing ? (
                  <TurnStatusLink enabled={turnStatusLink}>
                    <TurnProcessingIndicator
                      estimatedTurnDurationMs={gameState.estimatedTurnDurationMs}
                      processingStartedAt={gameState.processingStartedAt}
                      processingProgress={gameState.processingProgress}
                    />
                  </TurnStatusLink>
                ) : (
                  <TurnStatusLink
                    enabled={turnStatusLink}
                    className="inline-flex min-w-0 shrink-0 items-center gap-1.5 sm:gap-2"
                  >
                    <svg
                      className={`h-3.5 w-3.5 shrink-0 ${
                        gameState.isActive || (!gameState.pausedAt && gameState.nextScheduledTurn)
                          ? "text-primary"
                          : "text-warning"
                      }`}
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                      />
                    </svg>
                    {gameState.isActive ? (
                      gameState.nextScheduledTurn ? (
                        <span className="shrink-0">
                          {getTimeUntilNextTurn() !== "Processing..." && (
                            <span className="hidden sm:inline">Turn in </span>
                          )}
                          <span className="tabular-nums">{getTimeUntilNextTurn()}</span>
                        </span>
                      ) : (
                        <span className="shrink-0 text-muted">Player paced</span>
                      )
                    ) : !gameState.pausedAt && gameState.nextScheduledTurn ? (
                      <span className="shrink-0 text-primary">
                        {getTimeUntilNextTurn() !== "Processing..." && (
                          <span className="hidden sm:inline">Starts in </span>
                        )}
                        <span className="tabular-nums">{getTimeUntilNextTurn()}</span>
                      </span>
                    ) : (
                      <span className="shrink-0 text-warning">Paused</span>
                    )}
                  </TurnStatusLink>
                )}
                {turnStatusLink &&
                  gameState.isActive &&
                  !isProcessing &&
                  (isRefreshing ? (
                    <span className="inline-flex items-center gap-1 rounded-md bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted sm:px-2">
                      Refreshing...
                    </span>
                  ) : (
                    <MarketTickNote
                      lastMarketTickAt={gameState.lastMarketTickAt}
                      statusLink={turnStatusLink}
                    />
                  ))}
              </div>
            </div>
          )}

          {gameState?.economyPause?.paused && gameState.economyPause.resumesAtTurn !== null && (
            <span className="shrink-0 text-body-sm text-warning">
              Economy paused, resumes turn {gameState.economyPause.resumesAtTurn}
            </span>
          )}

          {inlineOnlineCount && onlineStatus && (
            <>
              {isMinimalLayout && (
                <span className="mx-3 hidden h-4 w-px shrink-0 bg-card-border/60 sm:block sm:mx-4" />
              )}
              <div
                className={`hidden sm:flex min-w-0 items-center gap-2 text-body text-muted ${isMinimalLayout ? "shrink-0" : "sm:ml-auto"}`}
              >
                <OnlineStatusDot />
                {labelledOnlineCount ? (
                  <span className="truncate">
                    <span className="font-medium text-foreground tabular-nums">
                      {onlineStatus.online}
                    </span>{" "}
                    Player{onlineStatus.online !== 1 ? "s" : ""} Online
                  </span>
                ) : (
                  <span className="font-medium text-foreground tabular-nums">
                    {onlineStatus.online}
                  </span>
                )}
              </div>
            </>
          )}
        </div>

        <div
          className={`flex shrink-0 items-center gap-1 sm:gap-1.5 ${isMinimalLayout ? "hidden" : ""}`}
        >
          <span className="hidden sm:inline shrink-0 text-body-sm font-medium text-muted mr-0.5">
            Profile
          </span>

          <StatusChip
            colorClasses="bg-primary/10 text-primary hover:bg-primary/20"
            icon={
              <svg
                className="h-2.5 w-2.5 sm:h-3 sm:w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2.5}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            }
            value={statsPending ? PENDING_VALUE : stats.actions}
            ariaLabel={statsPending ? "Actions loading" : `${stats.actions} actions`}
            renderTooltip={() => (
              <>
                <p className="font-semibold text-foreground mb-2">Actions</p>
                <div className="space-y-1 mb-2">
                  <BreakdownRow label="Base" value={`+${baseGain}/turn`} />
                  {officeBonus > 0 && (
                    <BreakdownRow
                      label={`${stats?.currentOfficeType ?? "Office"} bonus`}
                      value={`+${officeBonus}/turn`}
                      valueClass="text-primary"
                    />
                  )}
                  {chairBonus > 0 && (
                    <BreakdownRow
                      label="Central bank chair"
                      value={`+${chairBonus}/turn`}
                      valueClass="text-primary"
                    />
                  )}
                  {partyBonus > 0 && (
                    <BreakdownRow
                      label="Party influence"
                      value={`+${partyBonus}/turn`}
                      valueClass="text-primary"
                    />
                  )}
                  {isHoarding && (
                    <BreakdownRow
                      label={`Hoard penalty (>${hoardThreshold})`}
                      value={`-${ACTION_HOARDING_PENALTY}/turn`}
                      valueClass="text-error"
                    />
                  )}
                  <BreakdownRow
                    label="Net gain"
                    value={`+${totalGain}/turn`}
                    valueClass="font-semibold text-foreground"
                  />
                  <BreakdownRow label="Cap" value={String(actionCap)} />
                </div>
                <div className="flex justify-between text-body-sm border-t border-card-border/60 pt-1.5">
                  <span className="text-muted">Remaining</span>
                  <span className="font-bold text-primary tabular-nums">{stats?.actions ?? 0}</span>
                </div>
                <TooltipLink href="/actions">Go to actions</TooltipLink>
              </>
            )}
          />

          <StatusChip
            colorClasses="bg-success/10 text-success hover:bg-success/20"
            width={250}
            icon={
              <svg
                className="hidden sm:block h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8V7m0 10v1"
                />
              </svg>
            }
            value={statsPending ? PENDING_VALUE : compactFaceHome(stats.campaignFundsStored ?? 0)}
            ariaLabel={
              statsPending
                ? "Campaign funds loading"
                : `Campaign funds: ${compactFaceHome(stats.campaignFundsStored ?? 0)}`
            }
            renderTooltip={() => (
              <>
                <div className="flex items-center justify-between mb-2">
                  <p className="font-semibold text-foreground">Campaign funds</p>
                  <span className="text-success font-bold tabular-nums">
                    {compactFaceHome(stats?.campaignFundsStored ?? 0)}
                  </span>
                </div>
                {stats?.campaignIncomeBreakdown ? (
                  <>
                    <div className="space-y-1 mb-2">
                      <BreakdownRow
                        label={`Base Gen (${stats.campaignIncomeBreakdown.populationTier})`}
                        value={`+${fullFaceHome(stats.campaignIncomeBreakdown.baseGen)}`}
                        valueClass="text-success/90"
                      />
                      {stats.campaignIncomeBreakdown.donorBonus > 0 && (
                        <BreakdownRow
                          label="Donor network bonus"
                          value={`+${fullFaceHome(stats.campaignIncomeBreakdown.donorBonus)}`}
                          valueClass="text-success/90"
                        />
                      )}
                      {stats.campaignIncomeBreakdown.officeBonus > 0 && (
                        <BreakdownRow
                          label="Office salary"
                          value={`+${fullFaceHome(stats.campaignIncomeBreakdown.officeBonus)}`}
                          valueClass="text-success/90"
                        />
                      )}
                      {(stats.campaignIncomeBreakdown.unionContribution ?? 0) > 0 && (
                        <BreakdownRow
                          label="Union contribution"
                          value={`+${fullFaceHome(stats.campaignIncomeBreakdown.unionContribution)}`}
                          valueClass="text-success/90"
                        />
                      )}
                      {stats.campaignIncomeBreakdown.totalTax > 0 && (
                        <BreakdownRow
                          label="Party taxes"
                          value={`-${fullFaceHome(stats.campaignIncomeBreakdown.totalTax)}`}
                          valueClass="text-error"
                        />
                      )}
                    </div>
                    <div className="flex justify-between text-body-sm border-t border-card-border/60 pt-1.5">
                      <span className="text-muted font-semibold">Net per turn</span>
                      <span
                        className={`font-bold tabular-nums ${toneText(toneForDelta(stats.campaignIncomeBreakdown.netPerTurn))}`}
                      >
                        {stats.campaignIncomeBreakdown.netPerTurn >= 0 ? "+" : ""}
                        {fullFaceHome(stats.campaignIncomeBreakdown.netPerTurn)}
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="text-body-sm text-muted mb-2">
                    Hourly CF income unavailable - open Profile for details.
                  </p>
                )}
                <TooltipLink href="/profile">View profile</TooltipLink>
              </>
            )}
          />

          <StatusChip
            colorClasses="bg-warning/10 text-warning hover:bg-warning/20"
            icon={
              <svg
                className="hidden sm:block h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"
                />
              </svg>
            }
            value={statsPending ? PENDING_VALUE : compactFaceHome(stats.personalHomeLiquid ?? 0)}
            ariaLabel={
              statsPending
                ? "Personal cash loading"
                : `Personal cash: ${compactFaceHome(stats.personalHomeLiquid ?? 0)}`
            }
            renderTooltip={() => {
              const ceoSalaryPerHourLocal = (stats?.corp?.ceoSalary ?? 0) / 24;
              const ceoSalaryPerHourAnchor = ceoCorpCurrency
                ? toInternalFrom(ceoSalaryPerHourLocal, ceoCorpCurrency)
                : ceoSalaryPerHourLocal;
              return (
                <>
                  <div className="flex items-center justify-between mb-2">
                    <p className="font-semibold text-foreground">Personal cash</p>
                    <span className="text-warning font-bold tabular-nums">
                      {compactFaceHome(stats?.personalHomeLiquid ?? 0)}
                    </span>
                  </div>
                  <div className="space-y-1 mb-1.5">
                    {cashDelta !== null && cashDelta !== 0 && (
                      <BreakdownRow
                        label="Since last action"
                        value={`${cashDelta > 0 ? "+" : "-"}${compactInternal(Math.abs(cashDelta))}`}
                        valueClass={toneText(toneForDelta(cashDelta))}
                      />
                    )}
                    {ceoSalaryPerHourAnchor > 0 && (
                      <BreakdownRow
                        label="CEO salary"
                        value={`+${compactInternal(ceoSalaryPerHourAnchor, ceoCorpCurrency)}/hr`}
                        valueClass="text-warning"
                      />
                    )}
                    {(stats?.dividendIncome ?? 0) > 0 && (
                      <BreakdownRow
                        label="Dividends (last turn)"
                        value={`+${compactInternal(stats!.dividendIncome)}`}
                        valueClass="text-warning"
                      />
                    )}
                    {(stats?.bondIncome ?? 0) > 0 && (
                      <BreakdownRow
                        label="Bond coupons"
                        value={`+${compactInternal(stats!.bondIncome)}/turn`}
                        valueClass="text-warning"
                      />
                    )}
                    {(stats?.garnishmentLastTurn ?? 0) > 0 && (
                      <BreakdownRow
                        label="Loan garnishment (last turn)"
                        value={`-${compactInternal(stats!.garnishmentLastTurn!)}`}
                        valueClass="text-error"
                      />
                    )}
                  </div>
                  <TooltipLink href="/portfolio">View portfolio</TooltipLink>
                </>
              );
            }}
          />

          {showStandardCorpCashOnly && stats.corp && (
            <CorpCashStatusChip
              corp={stats.corp}
              cashHistory={(stats.corp.history ?? []).map((h) => h.liquidCapital)}
              toInternalFrom={toInternalFrom}
              formatAmount={formatAmount}
              formatFull={formatFull}
            />
          )}

          {showElectionChips && (
            <StatusBarElectionChips
              isFullLayout={isFullLayout}
              statsPending={statsPending}
              influence={stats?.politicalInfluence ?? 0}
              favorability={stats?.favorability ?? 0}
              elStats={stats?.electionStats ?? null}
            />
          )}

          {showCorpStrip && stats?.corp && (
            <StatusBarCorpChips
              isFullLayout={isFullLayout}
              corp={stats.corp}
              ceoCorpCurrency={ceoCorpCurrency}
              toInternalFrom={toInternalFrom}
              formatAmount={formatAmount}
              formatFull={formatFull}
              formatListingPrice={formatListingPrice}
            />
          )}

          {isFullLayout && onlineStatus && (
            <>
              <div className="hidden sm:block w-px h-4 bg-card-border/60 mx-3 sm:mx-4" />
              <div className="hidden sm:flex items-center gap-2 text-body text-muted shrink-0">
                <OnlineStatusDot />
                <span>
                  <span className="font-medium text-foreground tabular-nums">
                    {onlineStatus.online}
                  </span>{" "}
                  Online
                </span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
