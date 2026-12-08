"use client";

import { useSyncExternalStore } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { buildBondMaturityNotice } from "@/lib/corporations/rules/corpNotices";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BondInfo } from "./CorporationPageTypes";
import { NoticeStrip } from "./ledger/NoticeStrip";

interface BondMaturityNoticeProps {
  bondInfo: BondInfo | null;
  /** Currency of `liquidCapital`. Bonds carry their own, which may differ. */
  liquidCurrencyCode?: string;
  /** Corp-local cash, compared against the repayment for the shortfall line. */
  liquidCapital: number;
  /** Last-turn realized retained earnings, converted to a per-turn local rate. */
  recentRetainedEarningsPerTurn?: number | null;
  corporationName: string;
  /** Scopes the dismissal so one corp's notice never hides another's. */
  corporationId: string;
}

const DISMISS_EVENT = "ahd-bond-maturity-dismiss";

function dismissKey(corporationId: string, maturityTurn: number): string {
  return `ahd-bond-maturity-dismissed-v1:${corporationId}:${maturityTurn}`;
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(DISMISS_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(DISMISS_EVENT, listener);
  };
}

/**
 * Concise single-line bond principal maturity notice for CEOs.
 * Uses the shared pure `buildBondMaturityNotice` rule so standalone usage
 * and the unified corporation notices panel stay aligned.
 */
export default function BondMaturityNotice({
  bondInfo,
  liquidCurrencyCode,
  liquidCapital,
  recentRetainedEarningsPerTurn,
  corporationId,
}: BondMaturityNoticeProps) {
  const { formatAmount, toInternalFrom } = useCurrency();

  const code = (liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const cashAnchor = code ? toInternalFrom(liquidCapital, code) : liquidCapital;
  const retainedEarningsAnchor =
    recentRetainedEarningsPerTurn == null
      ? null
      : code
        ? toInternalFrom(recentRetainedEarningsPerTurn, code)
        : recentRetainedEarningsPerTurn;

  const model = buildBondMaturityNotice({
    isCeo: bondInfo?.isCeo === true,
    bonds: bondInfo?.bonds?.map((bond) => ({
      principalAnchor: bond.totalIssuedAnchor ?? bond.totalIssued,
      maturityTurn: bond.maturityTurn,
      matured: bond.matured,
      defaulted: bond.defaulted,
    })),
    currentTurn: bondInfo?.currentTurn ?? Number.NaN,
    cashAnchor,
    retainedEarningsAnchor,
    formatAnchor: formatAmount,
  });

  const key = model ? dismissKey(corporationId, model.maturityTurn) : null;
  const dismissed = useSyncExternalStore(
    subscribe,
    () => {
      if (!key) return false;
      try {
        return window.localStorage.getItem(key) === "1";
      } catch {
        return false;
      }
    },
    () => false
  );

  if (!model || !key) return null;
  if (dismissed && !model.persistentActionNeeded) return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(key, "1");
    } catch {
      // Storage blocked; keep session responsive.
    }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };

  return (
    <div title={model.tooltip}>
      <NoticeStrip
        tone={model.tone}
        tag={model.tag}
        onDismiss={model.dismissible ? dismiss : undefined}
        dismissLabel="Dismiss bond repayment notice"
      >
        <span className="font-medium text-foreground">{model.summary}</span>
      </NoticeStrip>
    </div>
  );
}
