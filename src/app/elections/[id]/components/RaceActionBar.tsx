"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui";
import { supportMoodMultiplier } from "@/lib/elections/engine/electionFormulaFactors";
import { PRIMARY_MOMENTUM_MAX_POINTS } from "@/lib/primaryScore";
import type { CandidateDetail, ElectionDetail } from "./ElectionDetailTypes";

interface RaceActionBarProps {
  election: ElectionDetail;
  electionId: string;
  phase: "primary" | "general";
  onSuccess: () => void;
}

interface RallyQuote {
  actionCost: number;
  fundsCostLocal: number;
  backfireChancePct: number;
  fatigueStreak: number;
  alreadyRalliedThisTurn: boolean;
  regionLabel: string;
}

function buildStandingTip(
  me: CandidateDetail,
  phase: "primary" | "general",
  support: number
): string {
  if (phase === "primary" && me.primaryScoreBreakdown) {
    const b = me.primaryScoreBreakdown;
    const gaps = [
      { label: "favorability", ratio: b.favorability / 35, hint: "run ads or win debates" },
      { label: "regional influence", ratio: b.influence / 25, hint: "campaign or canvass locally" },
      {
        label: "policy alignment",
        ratio: b.alignment / 40,
        hint: "run targeted ads to offset the gap",
      },
    ].sort((a, bItem) => a.ratio - bItem.ratio);
    const weakest = gaps[0];
    if (support < 55) {
      return `Weakest score pillar: ${weakest.label}. You can gamble on a rally for short-term momentum, or safely ${weakest.hint}.`;
    }
    return `Weakest score pillar: ${weakest.label}. Best steady move: ${weakest.hint}.`;
  }

  if (support < 50) {
    return "Campaign Support is below neutral (50), dragging down your vote share. A rally can flip momentum, or use ads and canvassing for steady gains.";
  }
  if (support < 65) {
    return "Space rallies out to keep backfire risk low, and pair them with targeted ads or canvassing in your state.";
  }
  return "Strong Campaign Support is lifting your vote share. Watch rally fatigue risk if you hold rallies back-to-back.";
}

export function RaceActionBar({ election, electionId, phase, onSuccess }: RaceActionBarProps) {
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState<RallyQuote | null>(null);
  const [notice, setNotice] = useState<{ text: string; backfired: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const me = election.allCandidates.find((c) => c.isYou);
  const eligible =
    !election.isEnded &&
    !election.isUpcoming &&
    election.electionType !== "president" &&
    Boolean(me && !me.campaignSuspended);

  const currentTurn = election.gameState?.currentTurn ?? null;

  useEffect(() => {
    if (!eligible) return;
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
        // non-fatal; quote remains null until next refresh
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eligible, electionId, currentTurn, me?.lastRallyTurn]);

  if (!eligible || !me) return null;

  const alreadyRalliedThisTurn =
    quote?.alreadyRalliedThisTurn ||
    (currentTurn != null &&
      typeof me.lastRallyTurn === "number" &&
      me.lastRallyTurn >= currentTurn);
  const support = typeof me.support === "number" ? me.support : 50;
  const pendingDrip = typeof me.pendingSupportDrip === "number" ? me.pendingSupportDrip : 0;

  const dripLabel = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }).format(
    pendingDrip
  );
  const effectLabel =
    phase === "primary"
      ? `${support >= 50 ? "+" : ""}${new Intl.NumberFormat("en-US", {
          minimumFractionDigits: 1,
          maximumFractionDigits: 1,
        }).format(((support - 50) / 50) * PRIMARY_MOMENTUM_MAX_POINTS)} primary pts`
      : `${new Intl.NumberFormat("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }).format(supportMoodMultiplier(support))}x vote mood`;

  const tip = buildStandingTip(me, phase, support);
  const moneyLabel = quote
    ? `$${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(quote.fundsCostLocal)}`
    : "...";
  const rallyLabel = busy
    ? "Holding rally..."
    : alreadyRalliedThisTurn
      ? "Rallied this turn"
      : quote
        ? `Hold rally (${quote.actionCost} AP, ${moneyLabel} · ${quote.backfireChancePct}% backfire risk)`
        : "Hold rally";

  const handleRally = async () => {
    if (busy || alreadyRalliedThisTurn) return;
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
      setNotice({
        text:
          typeof data?.message === "string"
            ? data.message
            : "Rally completed. Campaign Support updated.",
        backfired: Boolean(data?.backfired),
      });
      onSuccess();
    } catch {
      setError("Network error while holding rally");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="md" className="border-primary/30 bg-primary/5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-body font-semibold text-foreground">Act on this race</span>
            <span className="rounded-full border border-card-border bg-card px-2 py-0.5 text-body-sm tabular-nums text-foreground">
              Campaign Support {Math.round(support)}/100 ({effectLabel})
            </span>
            {pendingDrip > 0 && (
              <span className="text-body-sm tabular-nums text-muted">+{dripLabel} queued</span>
            )}
            {quote && quote.fatigueStreak > 0 && !alreadyRalliedThisTurn && (
              <span className="text-body-sm text-muted">
                Rally fatigue ({quote.fatigueStreak} recent)
              </span>
            )}
          </div>
          <p className="text-body-sm text-muted">{tip}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleRally}
            disabled={busy || alreadyRalliedThisTurn}
            className="rounded-lg bg-primary px-3.5 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-card-border disabled:text-muted"
          >
            {rallyLabel}
          </button>
          <Link
            href="/actions/targeted-ads"
            className="rounded-lg border border-card-border bg-card px-3 py-2 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
          >
            Targeted ads
          </Link>
          <Link
            href="/actions/canvass"
            className="rounded-lg border border-card-border bg-card px-3 py-2 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
          >
            Canvass / GOTV
          </Link>
        </div>
      </div>

      {notice && (
        <p
          className={`mt-2 text-body-sm font-medium ${notice.backfired ? "text-error" : "text-primary"}`}
        >
          {notice.text}
        </p>
      )}
      {error && <p className="mt-2 text-body-sm font-medium text-error">{error}</p>}
    </Card>
  );
}
