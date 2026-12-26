"use client";

import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { formatVotes } from "./ElectionDetailHelpers";
import type { CandidateDetail, GeneralVotes } from "./ElectionDetailTypes";

interface CandidateComparisonCardsProps {
  sorted: CandidateDetail[];
  colorMap: Map<string, string>;
  tally: GeneralVotes;
  grandTotal: number;
  electoralVotes: Record<string, number> | undefined;
  winner: CandidateDetail | null;
}

export function CandidateComparisonCards({
  sorted,
  colorMap,
  tally,
  grandTotal,
  electoralVotes,
  winner,
}: CandidateComparisonCardsProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {sorted.slice(0, 2).map((c, idx) => {
        const ev = electoralVotes?.[c.id] ?? 0;
        const votes = tally.totalVotes[c.id] ?? 0;
        const pct = (votes / grandTotal) * 100;
        const color = colorMap.get(c.id)!;
        const href = c.isNPP ? `/politicians/npp/${c.nppId}` : `/character/${c.characterId}`;
        const statesWon = Object.entries(tally.stateVoteData ?? {}).filter(([, data]) => {
          const stateVotes = Object.entries(data.votesByCandidate);
          const topCandidate = stateVotes.reduce(
            (max, [candId, v]) => (v > (data.votesByCandidate[max] ?? 0) ? candId : max),
            stateVotes[0]?.[0] ?? ""
          );
          return topCandidate === c.id;
        }).length;

        return (
          <div
            key={c.id}
            className={`rounded-xl border-2 p-6 ${
              idx === 0 && winner?.id === c.id
                ? "border-warning/40 bg-warning/5"
                : "border-card-border bg-card"
            }`}
          >
            <div className="flex items-start gap-4 mb-4">
              <Avatar
                url={c.avatarUrl}
                name={c.characterName}
                size="h-16 w-16"
                borderKey={c.borderKey}
                tintColor={c.tintColor}
              />
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 mb-1">
                  <Link
                    href={href}
                    className="text-heading font-bold hover:text-primary transition-colors"
                  >
                    {c.characterName}
                  </Link>
                  {idx === 0 && winner?.id === c.id && (
                    <span className="text-warning text-heading">★</span>
                  )}
                </div>
                <div className="text-body font-medium mb-1" style={{ color }}>
                  {c.partyName}
                </div>
                {c.runningMateName && (
                  <div className="text-body-sm text-muted">Running mate: {c.runningMateName}</div>
                )}
                {c.unionEndorsements && c.unionEndorsements.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {c.unionEndorsements.map((ue) => {
                      const isWithdrawn = ue.status === "withdrawn";
                      return (
                        <Link
                          key={ue.unionId}
                          href={`/unions/${ue.unionId}`}
                          title={
                            isWithdrawn && ue.betrayedBillTitle
                              ? `Withdrawn after vote on "${ue.betrayedBillTitle}"`
                              : undefined
                          }
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-body-sm font-medium ${
                            isWithdrawn
                              ? "border-error/40 bg-error/10 text-error line-through"
                              : ue.isBackfire
                                ? "border-warning/40 bg-warning/10 text-warning"
                                : "border-success/40 bg-success/10 text-success"
                          }`}
                        >
                          {isWithdrawn
                            ? "Withdrawn: "
                            : ue.isBackfire
                              ? "Union Backlash: "
                              : "Union Endorsed: "}
                          {ue.unionName}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <div className="text-body-sm text-muted mb-1">Electoral votes</div>
                <div className="text-heading font-bold tabular-nums" style={{ color }}>
                  {ev}
                </div>
              </div>
              <div>
                <div className="text-body-sm text-muted mb-1">Popular vote</div>
                <div className="text-heading font-bold tabular-nums" style={{ color }}>
                  {pct.toFixed(1)}%
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3 pt-4 border-t border-card-border">
              <div>
                <div className="text-body-sm text-muted mb-1">States won</div>
                <div className="text-heading font-semibold">{statesWon}</div>
              </div>
              <div>
                <div className="text-body-sm text-muted mb-1">Total votes</div>
                <div className="text-body font-semibold">{formatVotes(votes)}</div>
              </div>
              <div>
                <div className="text-body-sm text-muted mb-1">Favorability</div>
                <div className="text-body font-semibold text-warning">
                  {c.favorability.toFixed(0)}%
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
