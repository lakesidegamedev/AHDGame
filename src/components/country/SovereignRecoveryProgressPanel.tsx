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
    <div className="rounded-lg border border-amber-500 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-950">
      <h3 className="text-body-lg font-semibold text-amber-800 dark:text-amber-200">
        {recovering ? "Sovereign debt recovery" : "Sovereign default aftermath"}
      </h3>
      <div className="mt-3 space-y-3 text-body-sm">
        {recovering ? (
          <>
            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-amber-700 dark:text-amber-300">Recovery floor</span>
                <span className="tabular-nums text-amber-800 dark:text-amber-200">
                  {Math.min(turnsSinceStart, RECOVERY_FLOOR_TURNS)} / {RECOVERY_FLOOR_TURNS} turns
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded bg-amber-200 dark:bg-amber-900">
                <div
                  className="h-full bg-amber-600 dark:bg-amber-400"
                  style={{ width: `${floorPct}%` }}
                />
              </div>
            </div>

            <div>
              <div className="flex items-baseline justify-between">
                <span className="text-amber-700 dark:text-amber-300">Fiscal-discipline streak</span>
                <span className="tabular-nums text-amber-800 dark:text-amber-200">
                  {status.recoveryFiscalDisciplineStreak} / {RECOVERY_DISCIPLINE_REQUIRED_STREAK}{" "}
                  required
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded bg-amber-200 dark:bg-amber-900">
                <div
                  className="h-full bg-amber-600 dark:bg-amber-400"
                  style={{ width: `${streakPct}%` }}
                />
              </div>
            </div>
          </>
        ) : null}
        {status.marketAccessLockedUntilTurn !== null &&
        status.marketAccessLockedUntilTurn > status.currentTurn ? (
          <p className="text-amber-700 dark:text-amber-300">
            Bond market access locked for{" "}
            <span className="font-medium tabular-nums">
              {Math.max(0, status.marketAccessLockedUntilTurn - status.currentTurn)}
            </span>{" "}
            more turns (until turn {status.marketAccessLockedUntilTurn}).
          </p>
        ) : null}

        {aftermath && aftermath.gdpTurnsRemaining > 0 ? (
          <p className="text-amber-700 dark:text-amber-300">
            Real output is reduced by {(aftermath.gdpInstallmentLoss * 100).toFixed(2)}% per turn
            for {aftermath.gdpTurnsRemaining} more turns.
          </p>
        ) : null}

        {aftermath ? (
          <dl className="space-y-2 text-amber-700 dark:text-amber-300">
            {status.creditRating ? (
              <div className="flex flex-wrap justify-between gap-x-3">
                <dt>Credit rating</dt>
                <dd>{status.creditRating}</dd>
              </div>
            ) : null}
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt>Scheduled credit ceiling</dt>
              <dd className="tabular-nums">
                {aftermath.creditCeiling} until turn {aftermath.nextCreditStepTurn}
              </dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-3">
              <dt>National approval effect</dt>
              <dd className="tabular-nums">
                {aftermath.approvalPoints.toFixed(2)} points, fading by turn {aftermath.expiresTurn}
              </dd>
            </div>
          </dl>
        ) : null}

        {status.imfSovereignBailoutActive ? (
          <span className="inline-block rounded border border-emerald-600 bg-emerald-100 px-2 py-0.5 text-body-sm font-medium text-emerald-800 dark:border-emerald-400 dark:bg-emerald-950 dark:text-emerald-200">
            IMF bailout facility active
          </span>
        ) : null}
      </div>
    </div>
  );
}
