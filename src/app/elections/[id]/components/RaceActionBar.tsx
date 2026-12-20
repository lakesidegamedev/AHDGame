"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Card } from "@/components/ui";
import {
  RACE_RALLY_ACTION_COST,
  RACE_RALLY_FUNDS_COST,
  supportMoodMultiplier,
} from "@/lib/elections/engine/electionFormulaFactors";
import { PRIMARY_MOMENTUM_MAX_POINTS } from "@/lib/primaryScore";
import type { CandidateDetail, ElectionDetail } from "./ElectionDetailTypes";

interface RaceActionBarProps {
  election: ElectionDetail;
  electionId: string;
  phase: "primary" | "general";
  onSuccess: () => void;
}

function buildStandingTip(
  me: CandidateDetail,
  phase: "primary" | "general",
  support: number
): string {
  if (phase === "primary" && me.primaryScoreBreakdown) {
    const b = me.primaryScoreBreakdown;
    const gaps = [
      { label: "favorability", ratio: b.favorability / 35, hint: "hold rallies or win debates" },
      {
        label: "regional influence",
        ratio: b.influence / 25,
        hint: "canvass or build local profile",
      },
      {
        label: "policy alignment",
        ratio: b.alignment / 40,
        hint: "run targeted ads to offset the gap",
      },
    ].sort((a, bItem) => a.ratio - bItem.ratio);
    const weakest = gaps[0];
    if (support < 55) {
      return `Biggest lever now: hold a rally to lift campaign momentum (currently ${Math.round(support)}/100) and ${weakest.hint}.`;
    }
    return `Weakest score pillar: ${weakest.label}. Best next move: ${weakest.hint}.`;
  }

  if (support < 50) {
    return "Your campaign momentum is below neutral (50), which is dragging down your vote share. Hold a rally to turn it around.";
  }
  if (support < 65) {
    return "Hold a rally each turn to push momentum above 65, and pair it with targeted ads or canvassing in your state.";
  }
  return "Strong momentum is multiplying your vote share. Keep rallies steady and use targeted ads or canvassing to lock in turnout.";
}

export function RaceActionBar({ election, electionId, phase, onSuccess }: RaceActionBarProps) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (election.isEnded || election.isUpcoming) return null;
  if (election.electionType === "president") return null;

  const me = election.allCandidates.find((c) => c.isYou);
  if (!me || me.campaignSuspended) return null;

  const currentTurn = election.gameState?.currentTurn ?? null;
  const alreadyRalliedThisTurn =
    currentTurn != null && typeof me.lastRallyTurn === "number" && me.lastRallyTurn >= currentTurn;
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

  const handleRally = async () => {
    if (busy || alreadyRalliedThisTurn) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/elections/${encodeURIComponent(electionId)}/rally`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(typeof data?.error === "string" ? data.error : "Could not hold rally");
        return;
      }
      setNotice(
        typeof data?.message === "string"
          ? data.message
          : "Rally held. Support momentum and favorability updated."
      );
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
              Momentum {Math.round(support)}/100 ({effectLabel})
            </span>
            {pendingDrip > 0 && (
              <span className="text-body-sm tabular-nums text-muted">+{dripLabel} queued</span>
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
            {busy
              ? "Holding rally..."
              : alreadyRalliedThisTurn
                ? "Rallied this turn"
                : `Hold rally (${RACE_RALLY_ACTION_COST} AP, $${RACE_RALLY_FUNDS_COST})`}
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

      {notice && <p className="mt-2 text-body-sm font-medium text-primary">{notice}</p>}
      {error && <p className="mt-2 text-body-sm font-medium text-error">{error}</p>}
    </Card>
  );
}
