"use client";

import { useEffect, useState } from "react";
import { fetchSovereignStatus } from "./sovereignStatusRequest";
import type { projectSovereignDefaultAftermath } from "@/lib/sovereignDefault/rules/aftermath";

const RECOVERY_FLOOR_TURNS = 48;
const RECOVERY_DISCIPLINE_REQUIRED_STREAK = 5;

interface RecoveryStatus {
  crisisState: string;
  currentTurn: number;
  recoveryStartedAt: { turn: number } | null;
  recoveryFiscalDisciplineStreak: number;
  marketAccessLockedUntilTurn: number | null;
  aftermath?: ReturnType<typeof projectSovereignDefaultAftermath>;
  creditRating?: string | null;
  imfSovereignBailoutActive: boolean;
}

interface Props {
  countryCode: string;
}

export function SovereignRecoveryProgressPanel({ countryCode }: Props) {
  const [status, setStatus] = useState<RecoveryStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      // Shared with the other sovereign panels on the page: one request.
      const result = await fetchSovereignStatus(countryCode);
      if (!result.ok || !result.data) return;
      const data = result.data as unknown as RecoveryStatus & Record<string, unknown>;
      if (!cancelled) setStatus(data);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [countryCode]);

  if (!status) return null;
  const recovering = status.crisisState === "recovering" && status.recoveryStartedAt !== null;
  const aftermath = status.aftermath;
  if (!recovering && !aftermath) return null;

  const turnsSinceStart =
    status.currentTurn - (status.recoveryStartedAt?.turn ?? status.currentTurn);
  const floorPct = Math.min(100, Math.round((turnsSinceStart / RECOVERY_FLOOR_TURNS) * 100));
  const streakPct = Math.min(
    100,
    Math.round((status.recoveryFiscalDisciplineStreak / RECOVERY_DISCIPLINE_REQUIRED_STREAK) * 100)
  );

  return (
    <div className="rounded-lg border border-warning/50 bg-warning/10 p-4">
      <h3 className="text-body-lg font-semibold text-warning">
        {recovering ? "Sovereign debt recovery" : "Sovereign default aftermath"}
      </h3>
      <div className="mt-3 space-y-3 text-body-sm">
        {recovering ? (
          <>
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-muted">Recovery floor</span>
                <span className="tabular-nums text-foreground">
                  {Math.min(turnsSinceStart, RECOVERY_FLOOR_TURNS)} / {RECOVERY_FLOOR_TURNS} turns
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded bg-track">
                <div className="h-full bg-warning" style={{ width: `${floorPct}%` }} />
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-muted">Fiscal-discipline streak</span>
                <span className="tabular-nums text-foreground">
                  {status.recoveryFiscalDisciplineStreak} / {RECOVERY_DISCIPLINE_REQUIRED_STREAK}{" "}
                  required
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded bg-track">
                <div className="h-full bg-warning" style={{ width: `${streakPct}%` }} />
              </div>
            </div>
          </>
        ) : null}
        {status.marketAccessLockedUntilTurn !== null &&
        status.marketAccessLockedUntilTurn > status.currentTurn ? (
          <p className="text-foreground">
            Bond market access locked for{" "}
            <span className="font-medium tabular-nums">
              {Math.max(0, status.marketAccessLockedUntilTurn - status.currentTurn)}
            </span>{" "}
            more turns (until turn {status.marketAccessLockedUntilTurn}).
          </p>
        ) : null}

        {aftermath && aftermath.gdpTurnsRemaining > 0 ? (
          <p className="text-foreground">
            Real output is reduced by {(aftermath.gdpInstallmentLoss * 100).toFixed(2)}% per turn
            for {aftermath.gdpTurnsRemaining} more turns.
          </p>
        ) : null}

        {aftermath ? (
          <dl className="space-y-2 text-muted">
            {status.creditRating ? (
              <div className="flex flex-wrap justify-between gap-x-3">
                <dt>Credit rating</dt>
                <dd className="text-foreground">{status.creditRating}</dd>
              </div>
            ) : null}
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt>Scheduled credit ceiling</dt>
              <dd className="tabular-nums text-foreground">
                {aftermath.creditCeiling} until turn {aftermath.nextCreditStepTurn}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt>National approval effect</dt>
              <dd className="tabular-nums text-foreground">
                {aftermath.approvalPoints.toFixed(2)} points, fading by turn {aftermath.expiresTurn}
              </dd>
            </div>
          </dl>
        ) : null}

        {status.imfSovereignBailoutActive ? (
          <span className="inline-block rounded border border-success/40 bg-success/10 px-2 py-0.5 text-body-sm font-medium text-success">
            IMF bailout facility active
          </span>
        ) : null}
      </div>
    </div>
  );
}
