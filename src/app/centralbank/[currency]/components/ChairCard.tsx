"use client";

import Link from "next/link";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { formatGameMonth } from "@/lib/utils/gameDate";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import {
  capScrutinyGain,
  RESOLVE_SCRUTINY_RELIEF,
  RESOLVE_TURNS_REQUIRED,
  turnsUntilResolveRelief,
} from "@/lib/centralBank/credibility";
import { computeScrutinyDelta } from "@/lib/centralBank/scrutinyRules";
import { Avatar } from "@/components/Avatar";
import { InfoTooltip } from "@/components/InfoTooltip";
import { ChairAppointmentActions } from "./ChairAppointmentActions";
import type { ChairData } from "./centralBankTypes";
import { CentralBankSection } from "./CentralBankSection";

export function ChairCard({
  chairTitle,
  chair,
  chairAppointedAt,
  chairInfamy,
  resolveStreak,
  chairTermExpiresAtTurn,
  currentTurn,
  currentInflation,
  targetInflation,
  latestGdp,
  chairSelectionPending,
  chairMode,
  viewerIsChairNominee = false,
  countryCode = "",
}: {
  chairTitle: string;
  chair: ChairData | null;
  chairAppointedAt: string | null;
  chairInfamy: number;
  chairTermExpiresAtTurn: number | null;
  currentTurn: number;
  currentInflation: number;
  targetInflation: number;
  latestGdp: number;
  chairSelectionPending?: {
    characterId: string;
    characterName: string;
    pool: "political" | "economic";
    proposedAt: string;
    proposedAtTurn?: number | null;
    acceptanceTurnsRemaining?: number | null;
  } | null;
  chairMode?: "character" | "npp";
  /** True when the signed-in character is the pending nominee (ticket #1072). */
  viewerIsChairNominee?: boolean;
  countryCode?: string;
  /** Consecutive turns the corridor stance has been held. */
  resolveStreak?: number;
}) {
  const turnStatus = useGameTurnStatus();
  const appointedGameMonth =
    chairAppointedAt && turnStatus?.lastTurnProcessed
      ? formatGameMonth(chairAppointedAt, {
          currentTurn: turnStatus.currentTurn,
          lastTurnProcessed: turnStatus.lastTurnProcessed,
          startingYear: turnStatus.startingYear ?? STARTING_YEAR,
          preIterationActive: turnStatus.preIterationActive,
          preIterationTurns: turnStatus.preIterationTurns,
        })
      : null;
  const infamy = chairInfamy ?? 0;
  const streak = resolveStreak ?? 0;
  const stanceHeld = streak > 0;
  const resolveTurnsRemaining = turnsUntilResolveRelief(streak);
  const inflation = currentInflation ?? 0;
  const rawDelta = capScrutinyGain(
    computeScrutinyDelta(inflation, latestGdp, infamy, targetInflation)
  );
  const decay = -(infamy * 0.05);
  const netChange = decay + rawDelta;
  // Colour only once scrutiny starts to cost something: amber from 10, red from
  // 25, where office benefits are halved.
  const colorClass = infamy > 25 ? "text-error" : infamy > 10 ? "text-warning" : "text-foreground";
  const barClass = infamy > 25 ? "bg-error" : infamy > 10 ? "bg-warning" : "bg-foreground/50";

  // A leftover NPP caretaker (chairMode "npp" after chairCharacterId is
  // cleared) must still show the pending offer, including its buttons.
  return (
    <CentralBankSection title={chairTitle} level="aside">
      {chairSelectionPending ? (
        <div className="text-body">
          <p className="text-foreground">
            Appointment pending for{" "}
            <Link
              href={`/character/${chairSelectionPending.characterId}`}
              className="font-semibold text-foreground underline decoration-card-border underline-offset-4 hover:decoration-foreground"
            >
              {chairSelectionPending.characterName}
            </Link>
          </p>
          <p className="mt-1 text-body-sm text-muted">
            {typeof chairSelectionPending.acceptanceTurnsRemaining === "number" ? (
              chairSelectionPending.acceptanceTurnsRemaining > 0 ? (
                <>
                  Awaiting acceptance ·{" "}
                  <span className="font-semibold text-foreground">
                    {chairSelectionPending.acceptanceTurnsRemaining}
                  </span>{" "}
                  {chairSelectionPending.acceptanceTurnsRemaining === 1 ? "turn" : "turns"} to
                  respond
                </>
              ) : (
                "Awaiting acceptance · lapses this turn"
              )
            ) : (
              "Awaiting acceptance"
            )}
          </p>
          {viewerIsChairNominee && <ChairAppointmentActions countryCode={countryCode} />}
        </div>
      ) : chair ? (
        chairMode === "npp" ? (
          <div className="flex min-w-0 items-center gap-3">
            <Avatar url={chair.avatarUrl} name={chair.name} size="h-12 w-12" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="break-words text-body font-semibold text-foreground">
                  {chair.name}
                </span>
                <span className="rounded border border-card-border bg-card-elevated px-1.5 py-px text-body-sm font-semibold uppercase tracking-wide text-muted">
                  NPP
                </span>
              </div>
              <span className="block text-body-sm text-muted">Autonomous chair (AI)</span>
              {appointedGameMonth && (
                <p className="text-body-sm text-muted">Appointed {appointedGameMonth}</p>
              )}
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-3">
            <Link
              href={`/character/${chair.sequentialId ?? chair.characterId}`}
              className="shrink-0"
            >
              <Avatar
                url={chair.avatarUrl}
                name={chair.name}
                size="h-12 w-12"
                borderKey={chair.borderKey}
                tintColor={chair.tintColor}
              />
            </Link>
            <div className="min-w-0 flex-1">
              <Link
                href={`/character/${chair.sequentialId ?? chair.characterId}`}
                className="block break-words text-body font-semibold text-foreground underline-offset-4 hover:underline"
              >
                {chair.name}
              </Link>
              {chair.partyName && (
                <p className="break-words text-body-sm text-muted">{chair.partyName}</p>
              )}
              {appointedGameMonth && (
                <p className="text-body-sm text-muted">Appointed {appointedGameMonth}</p>
              )}
            </div>
          </div>
        )
      ) : (
        <div>
          <p className="text-body text-muted">Vacant</p>
          <p className="text-body-sm text-muted">Awaiting appointment</p>
        </div>
      )}

      {chair && !chairSelectionPending && (
        <div className="mt-4 space-y-2">
          {chairTermExpiresAtTurn != null ? (
            <>
              <p className="break-words text-body-sm text-muted">
                Term expires in{" "}
                <span className="font-semibold text-foreground">
                  {Math.max(0, chairTermExpiresAtTurn - currentTurn)} turns
                </span>{" "}
                <span className="whitespace-normal">
                  ({Math.max(0, ((chairTermExpiresAtTurn ?? 0) - currentTurn) / 48).toFixed(1)} game
                  years)
                </span>
              </p>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
                <div
                  className="h-full rounded-full bg-foreground/50"
                  style={{
                    width: `${Math.min(100, Math.max(0, ((192 - Math.max(0, chairTermExpiresAtTurn - currentTurn)) / 192) * 100))}%`,
                  }}
                />
              </div>
            </>
          ) : (
            <p className="text-body-sm text-muted">No fixed term</p>
          )}
        </div>
      )}

      {chair && !chairSelectionPending && (
        <div className="mt-5 space-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <InfoTooltip
              trigger={
                <span className="flex cursor-help items-center gap-1 text-body-sm text-muted">
                  Public scrutiny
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
                </span>
              }
            >
              <p className="text-muted">
                Measures public confidence in the chair&apos;s economic stewardship. Inflation far
                above or below the target and low GDP growth increase scrutiny. Inflation near
                target and stronger growth reduce it.
              </p>
              <p className="text-muted mt-1.5">
                Above 25, office benefits (actions and national influence) are halved. Recovery
                becomes harder at high levels, because positive effects are dampened.
              </p>
              <p className="text-muted mt-1.5">
                The trend shown below is the macro trend from inflation, growth, and natural decay.
                Aggressive rate cuts and failed FX intervention can add separate event scrutiny.
              </p>
            </InfoTooltip>
            <span className={`font-mono text-body font-semibold tabular-nums ${colorClass}`}>
              {infamy.toFixed(1)}
            </span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-track">
            <div
              className={`h-full rounded-full ${barClass}`}
              style={{ width: `${Math.min(100, infamy)}%` }}
            />
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-body-sm text-muted">
            <span className="shrink-0">{infamy > 25 ? "Benefits halved" : "Normal benefits"}</span>
            <span
              className={`shrink-0 tabular-nums ${netChange > 0.01 ? "text-error" : "text-muted"}`}
            >
              Macro {netChange > 0 ? "+" : ""}
              {netChange.toFixed(2)}/turn
            </span>
          </div>

          {/* The recovery path has to be visible: a hidden escape hatch is no
              escape hatch. Holding the stance the corridor calls for pays down
              scrutiny whether or not inflation has responded yet. */}
          <p className="pt-1 text-body-sm leading-snug text-muted">
            {resolveTurnsRemaining === 0 ? (
              <>
                Credibility restored this turn:{" "}
                <span className="font-semibold text-foreground">-{RESOLVE_SCRUTINY_RELIEF}</span>{" "}
                scrutiny for holding the stance the corridor called for.
              </>
            ) : stanceHeld ? (
              <>
                Hold this stance for{" "}
                <span className="font-semibold text-foreground">{resolveTurnsRemaining}</span> more
                turn{resolveTurnsRemaining === 1 ? "" : "s"} to cut{" "}
                <span className="font-semibold text-foreground">{RESOLVE_SCRUTINY_RELIEF}</span>{" "}
                scrutiny, whether or not inflation has responded yet.
              </>
            ) : (
              <>
                Match the rate corridor and hold it for{" "}
                <span className="font-semibold text-foreground">{RESOLVE_TURNS_REQUIRED}</span>{" "}
                turns to cut{" "}
                <span className="font-semibold text-foreground">{RESOLVE_SCRUTINY_RELIEF}</span>{" "}
                scrutiny. Resolve counts even before the numbers turn.
              </>
            )}
          </p>
        </div>
      )}
    </CentralBankSection>
  );
}
