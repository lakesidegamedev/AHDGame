"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { announceCharacterSwitch } from "@/lib/characterSwitchSignal";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  buildAutopilotNotice,
  buildBargainingNotices,
  buildBondMaturityNotice,
  buildCashArrearsNotice,
  formatTurnsLeftLabel,
  type BargainingNoticeCampaign,
  type CorpNoticeTone,
} from "@/lib/corporations/rules/corpNotices";
import { fetchJson } from "@/lib/observability/fetchJson";
import { formatPercent } from "@/lib/ui/numbers";
import type {
  BondInfo,
  CEO,
  CorpTabId,
  CorporationDetail,
  FinancialFogMeta,
  Financials,
} from "./CorporationPageTypes";
import type { NationalizationStatus } from "./NationalizationStatusCard";
import { staleFiguresTurn } from "./StaleTurnNotice";
import { corpIncomeBasis, scaleToPeriod } from "./financials/financialsModel";
import { SmallButton, useCorpMoney } from "./dense/DenseKit";

interface AntitrustCaseView {
  countryId: string;
  sectorType: string;
  sharePercent: number;
  thresholdPercent: number;
  openedTurn: number;
  decideByTurn: number;
  decision?: "order" | "dismiss";
  authoritySeatName: string | null;
  authorityHolderName: string | null;
  viewerIsAuthority: boolean;
}

interface AntitrustOrdersView {
  forcedSales: Array<{
    corporationId: string;
    corporationName: string;
    reason: "subsidiaryCap" | "foreignBan" | "foreignShareCap";
    countryId: string;
    dueTurn: number;
  }>;
  industryOrder: {
    sectorType: string;
    countryId: string;
    thresholdPercent: number;
    dueTurn: number;
    progress?: {
      currentSharePercent: number;
      thresholdPercent: number;
      groupSectorCount: number;
      dueTurn: number;
      turnsRemaining: number;
      turnsOverdue: number;
      isOverdue: boolean;
      currentFineRate: number;
      nextFineRate: number | null;
      nextEscalationInTurns: number | null;
      satisfied: boolean;
    };
  } | null;
}

interface AntitrustResponse {
  antitrustCase?: AntitrustCaseView | null;
  orders?: AntitrustOrdersView | null;
  currentTurn?: number;
}

interface CorpNoticeItem {
  key: string;
  tone: CorpNoticeTone;
  tag: string;
  content: ReactNode;
  title?: string;
  action?: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
}

const FORCED_SALE_REASON: Record<AntitrustOrdersView["forcedSales"][number]["reason"], string> = {
  subsidiaryCap: "Subsidiary cap exceeded in",
  foreignBan: "Foreign-controlled subsidiaries banned in",
  foreignShareCap: "Foreign industry cap exceeded in",
};

const TAG_CLASS: Record<CorpNoticeTone, string> = {
  error: "bg-error text-background",
  warning: "bg-warning text-background",
  info: "border border-card-border bg-background text-foreground",
};

const TONE_ORDER: Record<CorpNoticeTone, number> = { error: 0, warning: 1, info: 2 };

const DISMISS_EVENT = "ahd-corp-notice-dismiss";

function subscribeDismiss(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(DISMISS_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(DISMISS_EVENT, listener);
  };
}

function useDismissedFlag(storageKey: string | null): [boolean, () => void] {
  const dismissed = useSyncExternalStore(
    subscribeDismiss,
    () => {
      if (!storageKey) return false;
      try {
        return window.localStorage.getItem(storageKey) === "1";
      } catch {
        return false;
      }
    },
    () => false
  );

  const dismiss = () => {
    if (!storageKey) return;
    try {
      window.localStorage.setItem(storageKey, "1");
    } catch {
      // Storage blocked; keep session responsive.
    }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };

  return [dismissed, dismiss];
}

function bondDismissKey(corporationId: string, maturityTurn: number): string {
  return `ahd-bond-maturity-dismissed-v1:${corporationId}:${maturityTurn}`;
}

function privateNotListedKey(corporationId: string): string {
  return `ahd-private-not-listed-v1:${corporationId}`;
}

export interface CorpNoticesPanelProps {
  corpId: string;
  corporation: CorporationDetail;
  ceo: CEO | null;
  financials: Financials | null;
  bondInfo: BondInfo | null;
  nationalizationStatus: NationalizationStatus | null;
  financialFogOfWar: FinancialFogMeta | null;
  activeTab: CorpTabId;
  isCeo: boolean;
  isPendingCeo: boolean;
  ceoIsInactive: boolean;
  isDefenceCorp: boolean;
  isModerator: boolean;
  isAdmin: boolean;
  modViewEnabled: boolean;
  modViewLoading: boolean;
  bondDefaultModalOpen: boolean;
  ceoOfficeBlocked: boolean;
  myCharacterId: string | null;
  myCorporationId: string | null;
  onTabChange: (tab: CorpTabId) => void;
  onOpenBondDefault: () => void;
  onAcceptCeo: () => void;
  onDeclineCeo: () => void;
  onEnableModView: () => void;
}

/**
 * Unified corporation alerts panel: consolidates bond maturity, antitrust
 * orders, cash arrears, nationalization, contracts, and CEO alerts into one
 * scannable list instead of stacking separate banners across the page.
 */
export function CorpNoticesPanel({
  corpId,
  corporation,
  ceo,
  financials,
  bondInfo,
  nationalizationStatus,
  financialFogOfWar,
  activeTab,
  isCeo,
  isPendingCeo,
  ceoIsInactive,
  isDefenceCorp,
  isModerator,
  isAdmin,
  modViewEnabled,
  modViewLoading,
  bondDefaultModalOpen,
  ceoOfficeBlocked,
  myCharacterId,
  myCorporationId,
  onTabChange,
  onOpenBondDefault,
  onAcceptCeo,
  onDeclineCeo,
  onEnableModView,
}: CorpNoticesPanelProps) {
  const { formatAmount, toInternalFrom } = useCurrency();
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const turnStatus = useGameTurnStatus();

  const [showAll, setShowAll] = useState(false);
  const [antitrust, setAntitrust] = useState<{
    corpId: string;
    caseView: AntitrustCaseView | null;
    orders: AntitrustOrdersView | null;
    currentTurn?: number;
  } | null>(null);
  const [bargaining, setBargaining] = useState<{
    corpId: string;
    campaigns: BargainingNoticeCampaign[];
  } | null>(null);
  const [antitrustBusy, setAntitrustBusy] = useState(false);
  const [antitrustError, setAntitrustError] = useState("");
  const [switchingChar, setSwitchingChar] = useState(false);
  const [switchFailed, setSwitchFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchJson<AntitrustResponse>(`/api/corporations/${corpId}/antitrust-case`, {
      feature: "corp-antitrust-case",
    })
      .then((data) => {
        if (cancelled) return;
        setAntitrust({
          corpId,
          caseView: data?.antitrustCase ?? null,
          orders: data?.orders ?? null,
          currentTurn: data?.currentTurn,
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [corpId]);

  useEffect(() => {
    if (!isCeo) return;
    let cancelled = false;
    fetchJson<{ campaigns?: BargainingNoticeCampaign[] }>(
      `/api/corporations/${corpId}/bargaining`,
      {
        feature: "corp-bargaining-notices",
      }
    )
      .then((data) => {
        if (cancelled || !data) return;
        setBargaining({
          corpId,
          campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
        });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [corpId, isCeo]);

  const activeAntitrust = antitrust?.corpId === corpId ? antitrust : null;
  const activeBargaining = isCeo && bargaining?.corpId === corpId ? bargaining.campaigns : null;

  function jumpToIndustrialRelations() {
    if (activeTab !== "ceo-policies") onTabChange("ceo-policies");
    const scrollToSection = () => {
      document
        .getElementById("ceo-industrial-relations")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    if (activeTab === "ceo-policies") {
      scrollToSection();
    } else {
      window.setTimeout(scrollToSection, 150);
    }
  }

  async function complyWithAntitrust(mode: "list_for_sale" | "abandon" | "spin_off_local_gov") {
    if (mode === "abandon") {
      const ok = window.confirm(
        "Abandon the excess plants in this country/sector to meet the antitrust threshold? Abandoned plants are permanently closed."
      );
      if (!ok) return;
    } else if (mode === "spin_off_local_gov") {
      const ok = window.confirm(
        "Spin off the excess plants into an independent local corporation with a 20% local government stake to satisfy the antitrust order?"
      );
      if (!ok) return;
    }
    setAntitrustBusy(true);
    setAntitrustError("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/antitrust-case`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not complete antitrust compliance action.");
      const refreshed = await fetch(`/api/corporations/${corpId}/antitrust-case`);
      if (refreshed.ok) {
        const next = (await refreshed.json()) as AntitrustResponse;
        setAntitrust({
          corpId,
          caseView: next.antitrustCase ?? null,
          orders: next.orders ?? null,
          currentTurn: next.currentTurn,
        });
      }
    } catch (cause) {
      setAntitrustError(cause instanceof Error ? cause.message : "Network error");
    } finally {
      setAntitrustBusy(false);
    }
  }

  async function decideAntitrust(decision: "order" | "dismiss") {
    setAntitrustBusy(true);
    setAntitrustError("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/antitrust-case`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? "Could not record the decision.");
      const refreshed = await fetch(`/api/corporations/${corpId}/antitrust-case`);
      if (refreshed.ok) {
        const next = (await refreshed.json()) as AntitrustResponse;
        setAntitrust({
          corpId,
          caseView: next.antitrustCase ?? null,
          orders: next.orders ?? null,
          currentTurn: next.currentTurn,
        });
      }
    } catch (cause) {
      setAntitrustError(cause instanceof Error ? cause.message : "Network error");
    } finally {
      setAntitrustBusy(false);
    }
  }

  async function switchToCeoCharacter(characterId: string, characterName: string) {
    if (switchingChar) return;
    setSwitchingChar(true);
    setSwitchFailed(false);
    try {
      const res = await fetch("/api/auth/active-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId }),
      });
      if (res.ok) {
        announceCharacterSwitch({ characterId, name: characterName });
        window.location.reload();
        return;
      }
      setSwitchFailed(true);
    } catch {
      setSwitchFailed(true);
    }
    setSwitchingChar(false);
  }

  const corporationKey = corporation._id ?? corpId;
  const code = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const cashAnchor = code
    ? toInternalFrom(corporation.liquidCapital, code)
    : corporation.liquidCapital;
  const retainedPerTurn =
    financials &&
    typeof financials.realizedIncome === "number" &&
    Number.isFinite(financials.realizedIncome)
      ? scaleToPeriod(corpIncomeBasis(financials).retained, "turn")
      : null;
  const retainedAnchor =
    retainedPerTurn == null ? null : code ? toInternalFrom(retainedPerTurn, code) : retainedPerTurn;

  const bondNotice = buildBondMaturityNotice({
    isCeo: bondInfo?.isCeo === true,
    bonds: bondInfo?.bonds?.map((b) => ({
      principalAnchor: b.totalIssuedAnchor ?? b.totalIssued,
      maturityTurn: b.maturityTurn,
      matured: b.matured,
      defaulted: b.defaulted,
    })),
    currentTurn: bondInfo?.currentTurn ?? Number.NaN,
    cashAnchor,
    retainedEarningsAnchor: retainedAnchor,
    formatAnchor: formatAmount,
  });

  const [bondDismissed, dismissBond] = useDismissedFlag(
    bondNotice ? bondDismissKey(corporationKey, bondNotice.maturityTurn) : null
  );
  const [notListedDismissed, dismissNotListed] = useDismissedFlag(
    corporation.isPrivate && isCeo ? privateNotListedKey(corporationKey) : null
  );

  const items: CorpNoticeItem[] = [];

  if (
    isCeo &&
    !corporation.countryOwnerId &&
    bondInfo?.bonds?.some((b) => b.defaulted) &&
    !bondDefaultModalOpen
  ) {
    items.push({
      key: "bond-default",
      tone: "error",
      tag: "Bond default",
      content: "Bond in default. Pay, refinance or dissolve from the resolution panel.",
      action: (
        <SmallButton tone="danger" onClick={onOpenBondDefault}>
          Open resolution
        </SmallButton>
      ),
    });
  }

  const threat = corporation.nationalizationThreat;
  if (threat && (threat.whole || threat.sectorCount > 0)) {
    const scope = threat.whole
      ? threat.sectorCount > 0
        ? `whole corporation and ${threat.sectorCount} ${threat.sectorCount === 1 ? "sector" : "sectors"}`
        : "whole corporation"
      : `${threat.sectorCount} ${threat.sectorCount === 1 ? "sector" : "sectors"}`;
    const timing =
      threat.turnsUntilTaking == null
        ? "bill in voting."
        : threat.turnsUntilTaking <= 0
          ? "taking is due this turn."
          : `taking in ${threat.turnsUntilTaking} ${threat.turnsUntilTaking === 1 ? "turn" : "turns"}.`;
    items.push({
      key: "nationalization-threat",
      tone: "error",
      tag: "Nationalization",
      content: `Facing nationalization (${scope}): ${timing}`,
      title:
        "This corporation is the target of legislative nationalization: a passed taking in its notice window, or a bill in voting.",
    });
  }

  const hasExposure =
    isCeo ||
    corporation.shareholders?.some(
      (holder) =>
        (!!myCharacterId && holder.characterId === myCharacterId) ||
        (!!myCorporationId && holder.corporationId === myCorporationId)
    ) === true;

  if (
    nationalizationStatus?.hasStatus &&
    (hasExposure || nationalizationStatus.hasExposure || nationalizationStatus.canBid)
  ) {
    const taking = nationalizationStatus.pendingTaking;
    const message = taking
      ? `Nationalization pending, due on turn ${taking.deadlineTurn}.`
      : nationalizationStatus.billsInVoting.length > 0
        ? "A nationalization bill affecting this corporation is being voted on."
        : nationalizationStatus.auction
          ? "This corporation is being sold at a privatization auction."
          : nationalizationStatus.goldenSharePercent > 0
            ? `The state holds a ${Math.round(nationalizationStatus.goldenSharePercent * 100)}% golden share.`
            : "This corporation has left state ownership.";
    items.push({
      key: "nationalization-status",
      tone: taking ? "error" : "info",
      tag: "State ownership",
      content: message,
      action:
        nationalizationStatus.canBid && nationalizationStatus.auction ? (
          <Link
            href={`/country/${nationalizationStatus.auction.countryId.toLowerCase()}/nationalization#auction-${nationalizationStatus.auction.auctionId}`}
            className="text-body-sm font-semibold text-primary hover:underline"
          >
            Place a bid &rarr;
          </Link>
        ) : undefined,
    });
  }

  if (ceoIsInactive) {
    items.push({
      key: "inactive-ceo",
      tone: "warning",
      tag: "Inactive CEO",
      content: "Inactive CEO: shedding 10% of each sector per turn until they return.",
      title:
        "The CEO has not been online in over 72 hours. 10% of each sector's plant capacity is shed each turn until they return.",
    });
  }

  if (corporation.nationalizationRisk) {
    const turns = corporation.nationalizationRisk.turnsUntilEligible;
    items.push({
      key: "distress",
      tone: "warning",
      tag: "Distress",
      content:
        turns <= 0
          ? "In financial distress: eligible for nationalization now."
          : `In financial distress: eligible for nationalization in ${turns} ${turns === 1 ? "turn" : "turns"}.`,
      title:
        "A government may nationalize this corporation once it has been in financial distress past the grace window.",
    });
  }

  if (activeAntitrust?.caseView) {
    const view = activeAntitrust.caseView;
    const authority = view.authoritySeatName ?? "The competition authority";
    const decided = view.decision != null;
    items.push({
      key: "antitrust-case",
      tone: "warning",
      tag: "Antitrust",
      content: (
        <span>
          Group holds {view.sharePercent}% of {view.sectorType} in {view.countryId} (limit{" "}
          {view.thresholdPercent}%).{" "}
          <span className="text-muted">
            {decided
              ? view.decision === "order"
                ? "Breakup ordered, applied next turn."
                : "Case dismissed, applied next turn."
              : `${authority} decides by turn ${view.decideByTurn}.`}
          </span>
          {antitrustError && <span className="ml-2 text-error">{antitrustError}</span>}
        </span>
      ),
      action:
        !decided && view.viewerIsAuthority ? (
          <div className="flex items-center gap-1.5">
            <SmallButton
              tone="danger"
              disabled={antitrustBusy}
              onClick={() => void decideAntitrust("order")}
            >
              Order breakup
            </SmallButton>
            <SmallButton disabled={antitrustBusy} onClick={() => void decideAntitrust("dismiss")}>
              Dismiss
            </SmallButton>
          </div>
        ) : undefined,
    });
  }

  if (activeAntitrust?.orders?.industryOrder) {
    const ord = activeAntitrust.orders.industryOrder;
    const prog = ord.progress;
    const fineTierPct = prog ? Math.round(prog.currentFineRate * 100) : 0;
    const nextTierPct = prog?.nextFineRate != null ? Math.round(prog.nextFineRate * 100) : null;
    const shareBarPct = prog ? Math.min(100, Math.max(0, prog.currentSharePercent)) : 0;
    const thresholdMarkerPct = Math.min(100, Math.max(0, ord.thresholdPercent));
    items.push({
      key: "antitrust-industry-order",
      tone: prog?.isOverdue ? "error" : "warning",
      tag: prog?.isOverdue ? "Antitrust overdue" : "Antitrust",
      content: (
        <div className="space-y-1.5">
          <div>
            Bring this group under {ord.thresholdPercent}% of {ord.sectorType} in {ord.countryId}{" "}
            {formatTurnsLeftLabel({
              dueTurn: ord.dueTurn,
              currentTurn: activeAntitrust.currentTurn,
            })}
            .{antitrustError ? <span className="ml-2 text-error">{antitrustError}</span> : null}
          </div>
          {prog && (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-body-sm text-muted">
                <span>
                  Current share:{" "}
                  <strong className="text-foreground">
                    {formatPercent(prog.currentSharePercent, 1)}
                  </strong>{" "}
                  / &lt;{prog.thresholdPercent}% target ({prog.groupSectorCount}{" "}
                  {prog.groupSectorCount === 1 ? "site" : "sites"})
                </span>
                <span>
                  {prog.isOverdue
                    ? `Overdue ${prog.turnsOverdue}t · Fine tier ${fineTierPct}%/turn${
                        nextTierPct != null && prog.nextEscalationInTurns != null
                          ? ` (${nextTierPct}% in ${prog.nextEscalationInTurns}t)`
                          : " (max tier)"
                      }`
                    : `${prog.turnsRemaining} ${prog.turnsRemaining === 1 ? "turn" : "turns"} remaining · 5% fine starts if overdue`}
                </span>
              </div>
              <div
                className="relative h-1.5 w-full max-w-sm overflow-hidden rounded-full bg-card-border/70"
                aria-label="Antitrust compliance share progress"
              >
                <div
                  className={prog.isOverdue ? "h-full bg-error" : "h-full bg-warning"}
                  style={{ width: `${shareBarPct}%` }}
                />
                <div
                  className="absolute inset-y-0 w-0.5 bg-foreground"
                  style={{ left: `${thresholdMarkerPct}%` }}
                  title={`Compliance limit: ${ord.thresholdPercent}%`}
                />
              </div>
            </div>
          )}
        </div>
      ),
      action: isCeo ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <SmallButton
            disabled={antitrustBusy}
            onClick={() => void complyWithAntitrust("list_for_sale")}
          >
            List excess
          </SmallButton>
          <SmallButton disabled={antitrustBusy} onClick={() => void complyWithAntitrust("abandon")}>
            Abandon excess
          </SmallButton>
          <SmallButton
            tone="primary"
            disabled={antitrustBusy}
            onClick={() => void complyWithAntitrust("spin_off_local_gov")}
          >
            Spin off (20% gov)
          </SmallButton>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onTabChange("sectors")}
          className="text-body-sm font-semibold text-primary hover:underline"
        >
          Sectors &rarr;
        </button>
      ),
    });
  }

  for (const sale of activeAntitrust?.orders?.forcedSales ?? []) {
    items.push({
      key: `antitrust-sale-${sale.corporationId}`,
      tone: "warning",
      tag: "Antitrust",
      content: (
        <span>
          <span className="font-medium">
            <Link
              href={`/corporation/${sale.corporationId}`}
              className="text-primary hover:underline"
            >
              {sale.corporationName}
            </Link>
          </span>{" "}
          must leave the group{" "}
          {formatTurnsLeftLabel({
            dueTurn: sale.dueTurn,
            currentTurn: activeAntitrust?.currentTurn,
          })}
          .{" "}
          <span className="text-muted">
            {FORCED_SALE_REASON[sale.reason]} {sale.countryId}.
          </span>
        </span>
      ),
      title:
        "Sell, spin off or release control before the deadline. After it, the controlling stake is sold down to half at book value.",
      action: (
        <button
          type="button"
          onClick={() => onTabChange("structure")}
          className="text-body-sm font-semibold text-primary hover:underline"
        >
          Structure &rarr;
        </button>
      ),
    });
  }

  for (const unionNotice of buildBargainingNotices({
    isCeo,
    campaigns: activeBargaining,
    currentTurn: turnStatus?.currentTurn ?? corporation.currentTurn,
  })) {
    items.push({
      key: unionNotice.key,
      tone: unionNotice.tone,
      tag: unionNotice.tag,
      content: (
        <span>
          <span className="font-medium">
            <Link href={`/unions/${unionNotice.unionId}`} className="text-primary hover:underline">
              {unionNotice.unionName}
            </Link>
          </span>
          : {unionNotice.summary}
        </span>
      ),
      action: (
        <button
          type="button"
          onClick={jumpToIndustrialRelations}
          className="text-body-sm font-semibold text-primary hover:underline"
        >
          {unionNotice.actionLabel} &rarr;
        </button>
      ),
    });
  }

  const arrearsNotice = buildCashArrearsNotice({
    fogged: financialFogOfWar != null,
    arrears: financials?.arrears,
    formatLocal: money.fmt,
  });
  if (arrearsNotice) {
    items.push({
      key: "cash-arrears",
      tone: arrearsNotice.tone,
      tag: arrearsNotice.tag,
      content: arrearsNotice.summary,
      title: arrearsNotice.tooltip,
      action:
        activeTab !== "financials" ? (
          <button
            type="button"
            onClick={() => onTabChange("financials")}
            className="text-body-sm font-semibold text-primary hover:underline"
          >
            Financials &rarr;
          </button>
        ) : undefined,
    });
  }

  if (bondNotice && (!bondDismissed || bondNotice.persistentActionNeeded)) {
    items.push({
      key: `bond-due-${bondNotice.maturityTurn}`,
      tone: bondNotice.tone,
      tag: bondNotice.tag,
      content: bondNotice.summary,
      title: bondNotice.tooltip,
      action:
        activeTab !== "credit" ? (
          <button
            type="button"
            onClick={() => onTabChange("credit")}
            className="text-body-sm font-semibold text-primary hover:underline"
          >
            Credit &rarr;
          </button>
        ) : undefined,
      onDismiss: bondNotice.dismissible ? dismissBond : undefined,
      dismissLabel: "Dismiss bond repayment notice",
    });
  }

  if (isPendingCeo) {
    items.push({
      key: "ceo-offer",
      tone: "warning",
      tag: "CEO offer",
      content: `Offered the CEO seat at ${corporation.name}. You can hold one CEO seat at a time.`,
      action: (
        <div className="flex items-center gap-1.5">
          <SmallButton tone="primary" onClick={onAcceptCeo}>
            Accept
          </SmallButton>
          <SmallButton onClick={onDeclineCeo}>Decline</SmallButton>
        </div>
      ),
    });
  }

  const autopilotNotice = buildAutopilotNotice({
    isCeo,
    autopilot: corporation.autopilot,
  });
  if (autopilotNotice && activeTab !== "ceo-policies") {
    items.push({
      key: "autopilot-pending",
      tone: autopilotNotice.tone,
      tag: autopilotNotice.tag,
      content: autopilotNotice.summary,
      action: (
        <button
          type="button"
          onClick={() => onTabChange("ceo-policies")}
          className="text-body-sm font-semibold text-primary hover:underline"
        >
          Policies &rarr;
        </button>
      ),
    });
  }

  if (ceoOfficeBlocked) {
    items.push({
      key: "ceo-office-blocked",
      tone: "warning",
      tag: "CEO Office",
      content: "The CEO Office is only open to this corporation's CEO.",
    });
  }

  if (
    isCeo &&
    corporation.countryId &&
    (isDefenceCorp || (corporation.type === "extraction" && corporation.contractIssuanceEnabled))
  ) {
    const contractType =
      isDefenceCorp && corporation.type === "extraction"
        ? "all"
        : isDefenceCorp
          ? "defence"
          : "extraction";
    items.push({
      key: "gov-contracts",
      tone: "info",
      tag: "Contracts",
      content: "Government contract opportunities available for your corporation.",
      action: (
        <Link
          href={`/country/${corporation.countryId.toLowerCase()}/government-contracts?tab=active&type=${contractType}&supplier=${corporation._id}`}
          className="text-body-sm font-semibold text-primary hover:underline"
        >
          View open bids &rarr;
        </Link>
      ),
    });
  }

  if (corporation.isPrivate && isCeo && !notListedDismissed) {
    items.push({
      key: "private-not-listed",
      tone: "info",
      tag: "Not listed",
      content: "Private corporations are not listed on any exchange. Take it public from Shares.",
      action:
        activeTab !== "shares" ? (
          <button
            type="button"
            onClick={() => onTabChange("shares")}
            className="text-body-sm font-semibold text-primary hover:underline"
          >
            Shares &rarr;
          </button>
        ) : undefined,
      onDismiss: dismissNotListed,
      dismissLabel: "Dismiss not-listed notice",
    });
  }

  if (
    !isCeo &&
    corporation.viewerAccountRunsCorporation &&
    ceo?.characterId &&
    !ceo.isNpp &&
    !ceo.isImperial
  ) {
    const ceoCharId = ceo.characterId;
    const ceoName = ceo.name;
    items.push({
      key: "switch-to-ceo",
      tone: "info",
      tag: "Your character",
      content: (
        <span data-testid="switch-to-ceo-line">
          Your character {ceoName} runs this corporation. Switch character to manage it.
          {switchFailed && <span className="ml-2 text-error">Could not switch. Try again.</span>}
        </span>
      ),
      action: (
        <SmallButton
          disabled={switchingChar}
          onClick={() => void switchToCeoCharacter(ceoCharId, ceoName)}
        >
          {switchingChar ? "Switching" : "Switch character"}
        </SmallButton>
      ),
    });
  }

  if (corporation.isPrivate && !isCeo && (isModerator || isAdmin)) {
    items.push({
      key: "moderator-view",
      tone: "info",
      tag: "Moderator",
      content:
        "Unlock this private corporation's financial screens read-only (logged to audit log).",
      action: modViewEnabled ? (
        <span className="text-body-sm font-medium text-info">Mod view active</span>
      ) : (
        <SmallButton disabled={modViewLoading} onClick={onEnableModView}>
          {modViewLoading ? "Enabling" : "Mod view"}
        </SmallButton>
      ),
    });
  }

  const staleTurn = staleFiguresTurn(corporation.currentTurn, turnStatus?.currentTurn);
  if (staleTurn != null) {
    items.push({
      key: "stale-turn",
      tone: "info",
      tag: "Updating",
      content: `Figures from turn ${staleTurn}, updating.`,
    });
  }

  if (items.length === 0) return null;

  const sorted = [...items].sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
  const visible = showAll ? sorted : sorted.filter((item, idx) => item.tone === "error" || idx < 2);
  const hiddenCount = sorted.length - visible.length;

  return (
    <section
      aria-label="Corporation notices"
      className="overflow-hidden rounded-[var(--corp-rad,6px)] border border-card-border bg-card"
    >
      <div className="flex items-center justify-between border-b border-card-border bg-card-elevated/40 px-3 py-1.5">
        <span className="text-body-sm font-semibold uppercase tracking-[0.1em] text-muted">
          Notices ({sorted.length})
        </span>
        {(hiddenCount > 0 || (showAll && sorted.length > 2)) && (
          <SmallButton onClick={() => setShowAll((prev) => !prev)}>
            {showAll ? "Show fewer" : `Show all (${sorted.length})`}
          </SmallButton>
        )}
      </div>
      <ul className="divide-y divide-card-border/70">
        {visible.map((item) => (
          <li
            key={item.key}
            role={item.tone === "error" ? "alert" : "status"}
            title={item.title}
            className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-body-sm"
          >
            <span
              className={`min-w-20 shrink-0 rounded-[3px] px-2 py-0.5 text-center text-body-sm font-bold uppercase tracking-[0.1em] ${TAG_CLASS[item.tone]}`}
            >
              {item.tag}
            </span>
            <div className="min-w-0 flex-[1_1_16rem] text-foreground">{item.content}</div>
            {(item.action || item.onDismiss) && (
              <div className="flex shrink-0 items-center gap-2">
                {item.action}
                {item.onDismiss && (
                  <button
                    type="button"
                    onClick={item.onDismiss}
                    aria-label={item.dismissLabel ?? "Dismiss"}
                    className="inline-flex h-6 items-center rounded-[calc(var(--corp-rad,6px)-2px)] px-1.5 text-body-sm text-muted hover:bg-card-elevated hover:text-foreground"
                  >
                    ✕
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
