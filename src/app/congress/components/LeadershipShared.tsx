"use client";

import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { VoteTallyTable } from "@/app/congress/bills/[id]/components/VoteTallyTable";
import type { VoteByParty } from "@/lib/congress/governmentVoteBreakdown";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { formatPartyState } from "./CongressShared";

export type CandidacyLike = {
  id: string;
  nomineeId: string;
  /** Sequential ID for stable URLs (prefer this over nomineeId) */
  nomineeSequentialId?: number | null;
  nomineeName: string;
  nomineeParty: string;
  nomineePartyName: string;
  nomineePartyColor: string;
  nomineeState?: string;
  avatarUrl?: string;
  borderKey?: string | null;
  tintColor?: string | null;
  votesFor: number;
  voteByParty?: VoteByParty[];
  isMyVote: boolean;
  isMyCandidate: boolean;
};

export function ElectionDropdown({
  roleLabel,
  candidacies,
  partySeats,
  canVote,
  myVoteId,
  onVote,
  onWithdraw,
  viewOnlyLabel,
  rejectionOption,
}: {
  roleLabel: string;
  candidacies: CandidacyLike[];
  partySeats: number;
  canVote: boolean;
  myVoteId: string | null;
  onVote: (id: string) => void;
  onWithdraw: () => void;
  viewOnlyLabel?: string | null;
  rejectionOption?: { id: string; votes: number };
}) {
  const { confirm: showConfirm, dialog: confirmDialogNode } = useConfirmDialog();
  if (candidacies.length === 0 && !rejectionOption) return null;
  return (
    <div className="rounded-lg border border-card-border bg-card overflow-hidden">
      {confirmDialogNode}
      <details className="group" open>
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-body font-medium hover:bg-background/50">
          <span>
            {roleLabel} — Active candidacies ({candidacies.length})
            {canVote ? " — vote for one below" : viewOnlyLabel ? ` — ${viewOnlyLabel}` : ""}
          </span>
          <span className="text-body-sm text-muted font-normal tabular-nums">
            {partySeats} seats · plurality wins
          </span>
        </summary>
        <div className="border-t border-card-border">
          {rejectionOption && (
            <div className="flex items-center gap-3 px-4 py-2.5 border-b border-card-border/50">
              <span className="min-w-0 flex-1 font-medium">No acceptable candidate</span>
              <span className="text-body-sm tabular-nums">{rejectionOption.votes} votes</span>
              {canVote && (
                <button
                  onClick={() => onVote(rejectionOption.id)}
                  disabled={myVoteId === rejectionOption.id}
                  className="rounded px-2 py-1 text-body-sm font-medium bg-success/20 text-success disabled:opacity-50"
                >
                  {myVoteId === rejectionOption.id ? "✓ Voted" : "Vote"}
                </button>
              )}
            </div>
          )}
          {candidacies.map((c) => {
            const isMyVote = myVoteId === c.id;
            return (
              <div
                key={c.id}
                className={`border-b border-card-border/50 last:border-0 ${isMyVote ? "bg-primary/5" : ""}`}
              >
                <div className="flex items-center gap-3 px-4 py-2.5">
                  <Avatar
                    url={c.avatarUrl}
                    name={c.nomineeName}
                    size="h-7 w-7"
                    className="shrink-0"
                    borderKey={c.borderKey}
                    tintColor={c.tintColor}
                  />
                  <div className="min-w-0 flex-1">
                    <Link
                      href={
                        c.nomineeId ? `/character/${c.nomineeSequentialId ?? c.nomineeId}` : "#"
                      }
                      className="text-body font-medium hover:text-primary"
                    >
                      {c.nomineeName}
                      <span className="text-muted ml-1">
                        {formatPartyState(c.nomineeParty, c.nomineeState, c.nomineePartyName)}
                      </span>
                    </Link>
                  </div>
                  <span className="text-body-sm tabular-nums font-medium shrink-0">
                    {c.votesFor} votes
                  </span>
                  {c.isMyCandidate && (
                    <button
                      onClick={async () => {
                        const confirmed = await showConfirm({
                          title: "Withdraw candidacy",
                          message: "Withdraw candidacy? This will cost 3 NPI.",
                          confirmLabel: "Withdraw",
                          variant: "destructive",
                        });
                        if (confirmed) onWithdraw();
                      }}
                      className="shrink-0 rounded border border-error/30 bg-error/10 px-2 py-1 text-body-sm text-error hover:bg-error/20"
                    >
                      Withdraw
                    </button>
                  )}
                  {canVote && (
                    <button
                      onClick={() => onVote(c.id)}
                      disabled={isMyVote}
                      className={`shrink-0 rounded px-2 py-1 text-body-sm font-medium ${
                        isMyVote
                          ? "bg-primary/20 text-primary"
                          : "bg-success/20 text-success hover:bg-success/30"
                      }`}
                    >
                      {isMyVote ? "✓ Voted" : "Vote"}
                    </button>
                  )}
                  {!canVote && isMyVote && (
                    <span className="shrink-0 text-body-sm text-primary font-medium">✓ Voted</span>
                  )}
                </div>
                {c.voteByParty && c.voteByParty.length > 0 && (
                  <div className="px-4 pb-3 pt-0">
                    <p className="mb-1.5 text-body-sm font-medium text-muted">Breakdown by party</p>
                    <VoteTallyTable
                      voteByParty={c.voteByParty}
                      chamberLabel={`${roleLabel} — ${c.nomineeName}`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </details>
    </div>
  );
}
