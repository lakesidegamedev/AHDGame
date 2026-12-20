"use client";

import { useEffect, useState } from "react";
import { BLEND, FONT } from "@/components/blend/tokens";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import { formatCurrencyFaceAmount } from "@/lib/currency/formatCurrencyFaceAmount";
import { supportMoodMultiplier } from "@/lib/elections/engine/electionFormulaFactors";
import { PRIMARY_MOMENTUM_MAX_POINTS } from "@/lib/primaryScore";
import { EYEBROW } from "../ui";

interface RallyQuote {
  actionCost: number;
  fundsCostLocal: number;
  currencyCode?: CurrencyCode;
  backfireChancePct: number;
  fatigueStreak: number;
  alreadyRalliedThisTurn: boolean;
  regionLabel: string;
  support?: number;
  pendingSupportDrip?: number;
}

export interface CampaignRallyStripProps {
  electionId: string;
  stage: "primary" | "general";
  /** Bumped when the parent refreshes after an action or turn. */
  version?: number;
  /** Called after a rally succeeds or backfires so polls, wire, AP, and funds refresh. */
  onActed?: () => void;
  /** Optional initial values when already loaded on the parent race detail. */
  initialSupport?: number;
  initialPendingDrip?: number;
  /** Compact stacked layout for the right-rail My moves card. */
  compact?: boolean;
}

const ONE_DP = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const TWO_DP = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const MAX_ONE_DP = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

function formatEffect(stage: "primary" | "general", support: number): string {
  if (stage === "primary") {
    const pts = ((support - 50) / 50) * PRIMARY_MOMENTUM_MAX_POINTS;
    const sign = pts > 0 ? "+" : "";
    return `${sign}${ONE_DP.format(pts)} primary pts`;
  }
  return `${TWO_DP.format(supportMoodMultiplier(support))}x vote mood`;
}

export function CampaignRallyStrip({
  electionId,
  stage,
  version = 0,
  onActed,
  initialSupport,
  initialPendingDrip,
  compact = false,
}: CampaignRallyStripProps) {
  const [quote, setQuote] = useState<RallyQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; backfired: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/elections/${encodeURIComponent(electionId)}/campaigns?rallyQuote=1`
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data?.rallyQuote) {
          setQuote(data.rallyQuote as RallyQuote);
        }
      } catch {
        // Non-fatal: keep fallback readout until the next refresh.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [electionId, version]);

  const support =
    typeof quote?.support === "number"
      ? quote.support
      : typeof initialSupport === "number"
        ? initialSupport
        : 50;
  const pendingDrip =
    typeof quote?.pendingSupportDrip === "number"
      ? quote.pendingSupportDrip
      : typeof initialPendingDrip === "number"
        ? initialPendingDrip
        : 0;
  const alreadyRallied = Boolean(quote?.alreadyRalliedThisTurn);
  const effectLabel = formatEffect(stage, support);
  const moneyLabel = quote
    ? formatCurrencyFaceAmount(quote.fundsCostLocal, quote.currencyCode ?? "USD")
    : null;

  const buttonText = busy
    ? "Holding rally..."
    : alreadyRallied
      ? "Rallied this turn"
      : "Hold Rally";

  const metaLine = quote
    ? `${quote.actionCost} AP · ${moneyLabel} · ${quote.backfireChancePct}% backfire risk${
        quote.fatigueStreak > 0 && !alreadyRallied ? ` · ${quote.fatigueStreak} recent` : ""
      }`
    : null;

  const handleRally = async () => {
    if (busy || alreadyRallied) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/elections/${encodeURIComponent(electionId)}/campaigns`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rally" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data?.error === "string" ? data.error : "Could not hold rally");
        return;
      }
      const nextSupport = typeof data?.support === "number" ? data.support : support;
      const addedDrip =
        !data?.backfired && typeof data?.dripTotal === "number" ? data.dripTotal : 0;
      setQuote((prev) =>
        prev
          ? {
              ...prev,
              alreadyRalliedThisTurn: true,
              support: nextSupport,
              pendingSupportDrip: Math.round((pendingDrip + addedDrip) * 10) / 10,
            }
          : prev
      );
      setNotice({
        text:
          typeof data?.message === "string"
            ? data.message
            : "Rally completed. Campaign Support updated.",
        backfired: Boolean(data?.backfired),
      });
      onActed?.();
    } catch {
      setError("Network error while holding rally");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Campaign support and rally"
      style={{
        padding: compact ? "8px 0 0" : "10px 12px",
        borderTop: compact ? `1px solid ${BLEND.hairline}` : undefined,
        border: compact ? undefined : `1px solid ${BLEND.hairlineStrong}`,
        borderRadius: compact ? 0 : 10,
        background: compact ? "transparent" : BLEND.field,
        display: "flex",
        flexDirection: "column",
        gap: 8,
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: compact ? "column" : "row",
          alignItems: compact ? "stretch" : "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
          {!compact ? <span style={EYEBROW}>Campaign momentum</span> : null}
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "baseline",
              gap: 6,
              fontFamily: FONT.mono,
              fontSize: 12,
            }}
          >
            <strong style={{ color: BLEND.ink }}>Campaign Support {Math.round(support)}/100</strong>
            <span style={{ color: BLEND.muted }}>({effectLabel})</span>
            {pendingDrip > 0 ? (
              <span style={{ color: BLEND.positive }}>
                +{MAX_ONE_DP.format(pendingDrip)} queued
              </span>
            ) : null}
          </div>
          {metaLine ? (
            <span style={{ fontFamily: FONT.mono, fontSize: 12, color: BLEND.muted }}>
              {metaLine}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          onClick={() => void handleRally()}
          disabled={busy || alreadyRallied}
          style={{
            flex: "none",
            minHeight: 34,
            padding: "6px 12px",
            borderRadius: 8,
            border: `1px solid ${busy || alreadyRallied ? BLEND.hairline : BLEND.accent}`,
            background: busy || alreadyRallied ? BLEND.track : BLEND.accent,
            color: busy || alreadyRallied ? BLEND.muted : "#ffffff",
            fontFamily: FONT.sans,
            fontSize: 12,
            fontWeight: 700,
            cursor: busy || alreadyRallied ? "not-allowed" : "pointer",
            whiteSpace: "nowrap",
          }}
        >
          {buttonText}
        </button>
      </div>

      {notice ? (
        <p
          role="status"
          style={{
            margin: 0,
            fontSize: 12,
            fontWeight: 600,
            color: notice.backfired ? BLEND.negative : BLEND.positive,
          }}
        >
          {notice.text}
        </p>
      ) : null}
      {error ? (
        <p role="alert" style={{ margin: 0, fontSize: 12, fontWeight: 600, color: BLEND.negative }}>
          {error}
        </p>
      ) : null}
    </section>
  );
}
