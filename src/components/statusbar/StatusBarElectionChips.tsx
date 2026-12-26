"use client";

import type { ElectionStats } from "@/contexts/CharacterStatsContext";
import { campaignManagerHref } from "@/lib/campaignManager/links";
import { formatPercent } from "@/lib/ui/numbers";
import { BreakdownRow } from "./BreakdownRow";
import { Sparkline } from "./Sparkline";
import { StatusChip } from "./StatusChip";
import { TooltipLink } from "./TooltipLink";

const PENDING_VALUE = "...";

export function StatusBarElectionChips({
  isFullLayout,
  statsPending,
  influence,
  favorability,
  elStats,
}: {
  isFullLayout: boolean;
  statsPending: boolean;
  influence: number;
  favorability: number;
  elStats: ElectionStats | null;
}) {
  const favClasses =
    favorability >= 60
      ? "bg-success/10 text-success hover:bg-success/20"
      : favorability >= 40
        ? "bg-warning/10 text-warning hover:bg-warning/20"
        : "bg-error/10 text-error hover:bg-error/20";

  return (
    <>
      <div
        className={`hidden sm:block w-px h-4 bg-card-border/60 ${isFullLayout ? "mx-2 sm:mx-3" : "mx-0.5"}`}
      />
      <span className="hidden sm:inline text-body-sm font-medium text-muted mr-0.5">Elections</span>

      <StatusChip
        colorClasses="bg-primary/10 text-primary hover:bg-primary/20"
        width={230}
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
              d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z"
            />
          </svg>
        }
        value={
          <>
            <span className="hidden sm:inline text-body-sm font-semibold text-primary/70">
              Influence
            </span>
            {statsPending ? PENDING_VALUE : formatPercent(Math.round(influence))}
          </>
        }
        ariaLabel={
          statsPending
            ? "Political influence loading"
            : `Political influence: ${formatPercent(Math.round(influence))}`
        }
        renderTooltip={() => (
          <>
            <p className="font-semibold text-foreground mb-2">Political influence</p>
            <p className="text-body-sm text-muted leading-relaxed">
              A proxy for name recognition: how well-known you are as a political figure. High
              influence is essential to winning elections. Maintaining this stat should be your
              number one priority.
            </p>
            <TooltipLink href="/profile">View profile</TooltipLink>
          </>
        )}
      />

      <StatusChip
        colorClasses={favClasses}
        width={230}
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
              d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z"
            />
          </svg>
        }
        value={
          <>
            <span className="hidden sm:inline text-body-sm font-semibold opacity-70">Fav.</span>
            {statsPending ? PENDING_VALUE : formatPercent(Math.round(favorability))}
          </>
        }
        ariaLabel={
          statsPending
            ? "Favorability loading"
            : `Favorability: ${formatPercent(Math.round(favorability))}`
        }
        renderTooltip={() => (
          <>
            <p className="font-semibold text-foreground mb-2">Favorability</p>
            <p className="text-body-sm text-muted leading-relaxed">
              How popular your politician is with the general public. High favorability improves
              vote share, demographic appeal, and media coverage. Opponents can attack this stat
              directly, so watch it carefully.
            </p>
            <TooltipLink href="/profile">View profile</TooltipLink>
          </>
        )}
      />

      {elStats &&
        elStats.myVotePct > 0 &&
        (() => {
          const isLeading = elStats.marginPct === null || elStats.marginPct >= 0;
          const marginStr =
            elStats.marginPct !== null
              ? `${elStats.marginPct >= 0 ? "+" : ""}${formatPercent(elStats.marginPct, 1)}`
              : null;
          return (
            <StatusChip
              colorClasses={
                isLeading
                  ? "bg-success/10 text-success hover:bg-success/20"
                  : "bg-warning/10 text-warning hover:bg-warning/20"
              }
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
                    d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2"
                  />
                </svg>
              }
              value={
                <>
                  {formatPercent(elStats.myVotePct, 1)}
                  {marginStr && (
                    <span className="text-body-sm font-semibold opacity-90">{marginStr}</span>
                  )}
                </>
              }
              ariaLabel={`Vote share: ${formatPercent(elStats.myVotePct, 1)}`}
              renderTooltip={() => {
                const voteHistory = elStats.history.map((h) => h.pct);
                return (
                  <>
                    <p className="font-semibold text-foreground mb-2">Vote share</p>
                    <div className="space-y-1 mb-2">
                      <BreakdownRow
                        label="Your share"
                        value={formatPercent(elStats.myVotePct, 1)}
                        valueClass={isLeading ? "text-success" : "text-warning"}
                      />
                      {marginStr && (
                        <BreakdownRow
                          label={isLeading ? "Margin ahead" : "Behind leader"}
                          value={marginStr}
                          valueClass={isLeading ? "text-success" : "text-error"}
                        />
                      )}
                    </div>
                    {voteHistory.length >= 2 && (
                      <div className="mt-1 mb-2">
                        <p className="text-body-sm text-muted mb-1">
                          Vote % (last {voteHistory.length} turns)
                        </p>
                        <Sparkline
                          data={voteHistory}
                          color={isLeading ? "var(--success)" : "var(--warning)"}
                          width={188}
                          height={30}
                        />
                      </div>
                    )}
                    <TooltipLink href={campaignManagerHref({ race: elStats.electionId })}>
                      View election
                    </TooltipLink>
                  </>
                );
              }}
            />
          );
        })()}

      {elStats && elStats.isMultiSeat && elStats.seatsProjected !== null && (
        <StatusChip
          colorClasses="bg-info/10 text-info hover:bg-info/20"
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
                d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"
              />
            </svg>
          }
          value={`${elStats.seatsProjected}/${elStats.totalSeats}`}
          ariaLabel={`Projected seats: ${elStats.seatsProjected}/${elStats.totalSeats}`}
          renderTooltip={() => {
            const seatHistory = elStats.history
              .map((h) => h.seats ?? 0)
              .filter((_, i, arr) => arr.some((v) => v > 0));
            return (
              <>
                <p className="font-semibold text-foreground mb-2">Seat projection</p>
                <div className="space-y-1 mb-2">
                  <BreakdownRow
                    label="Projected seats"
                    value={`${elStats.seatsProjected}`}
                    valueClass="text-info"
                  />
                  <BreakdownRow label="Total seats" value={`${elStats.totalSeats}`} />
                </div>
                {seatHistory.length >= 2 && (
                  <div className="mt-1 mb-2">
                    <p className="text-body-sm text-muted mb-1">
                      Seats (last {seatHistory.length} turns)
                    </p>
                    <Sparkline data={seatHistory} color="var(--info)" width={188} height={30} />
                  </div>
                )}
                <TooltipLink href={campaignManagerHref({ race: elStats.electionId })}>
                  View election
                </TooltipLink>
              </>
            );
          }}
        />
      )}
    </>
  );
}
