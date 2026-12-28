"use client";

import { cabinetSenateVoteSummary } from "@/lib/cabinet/senateVoteSummary";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useCallback, Suspense } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { NominationPageErrorBoundary } from "@/components/NominationPageErrorBoundary";
import { NominationDetailSkeleton } from "./components/NominationDetailSkeleton";
import { WhippedBadge } from "@/components/bills/WhippedBadge";
import { NominationVotingDeadline } from "./components/NominationVotingDeadline";
import { WhyThisMoved, type DeltaReason } from "@/components/ui/WhyThisMoved";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { VoteTallyTable } from "@/app/congress/bills/[id]/components/VoteTallyTable";
import { VoteListTable } from "@/app/congress/bills/[id]/components/VoteListTable";
import type { VoteByParty } from "@/lib/legislature/dto/billDetail";
import type { CabinetNominationVoter } from "@/lib/congress/governmentVoteBreakdown";

import type { CountryId } from "@/lib/constants/countriesCore";

interface NominationDetail {
  id: string;
  kind?: "cabinet" | "fomc";
  countryId: CountryId;
  seatId?: string;
  makeChair?: boolean;
  alignment?: "hawk" | "dove";
  effectiveTurn?: number | null;
  positionName: string;
  nomineeCharacterId: string | null;
  nomineeMode?: "character" | "npp";
  nomineeSequentialId?: number;
  nomineeCharacterName: string;
  nomineeParty?: string | null;
  proposedByPresidentName?: string;
  status: string;
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  voteByParty?: VoteByParty[];
  voters?: CabinetNominationVoter[];
  votingEndsAt: string | null;
  votingEndsOnTurn?: number | null;
  proposedAt: string;
  myVote: "for" | "against" | "abstain" | null;
  myWhippedFrom: string | null;
  isSenator: boolean;
}

function NominationDetailContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const id = typeof params?.id === "string" ? params.id : undefined;
  const requestedKind = searchParams.get("kind") === "fomc" ? "fomc" : null;
  const [nom, setNom] = useState<NominationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [voting, setVoting] = useState(false);

  const fetchNom = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      if (requestedKind === "fomc") {
        const res = await fetch(`/api/congress/fomc-nominations?id=${encodeURIComponent(id)}`);
        if (!res.ok) {
          setError("Nomination not found.");
          return;
        }
        setNom(await res.json());
        return;
      }

      const res = await fetch(`/api/congress/cabinet-nominations/${id}`);
      if (res.ok) {
        setNom(await res.json());
        return;
      }
      if (res.status === 404) {
        const fomcRes = await fetch(`/api/congress/fomc-nominations?id=${encodeURIComponent(id)}`);
        if (fomcRes.ok) {
          setNom(await fomcRes.json());
          return;
        }
      }
      setError("Nomination not found.");
    } catch {
      setError("Failed to load nomination.");
    } finally {
      setLoading(false);
    }
  }, [id, requestedKind]);

  useEffect(() => {
    fetchNom();
  }, [fetchNom]);

  if (!id) {
    return <NominationDetailSkeleton />;
  }

  async function handleVote(vote: "for" | "against" | "abstain") {
    setError("");
    setVoting(true);
    try {
      const voteUrl =
        nom?.kind === "fomc"
          ? `/api/country/${(nom.countryId ?? "US").toLowerCase()}/fomc/nominations/${id}/vote`
          : `/api/whitehouse/cabinet/nominations/${id}/vote`;
      const res = await fetch(voteUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote }),
      });
      const d = await res.json();
      if (!res.ok) {
        setError(apiErrorText(d, "Failed to vote"));
        return;
      }
      fetchNom();
    } finally {
      setVoting(false);
    }
  }

  if (loading) {
    return <NominationDetailSkeleton />;
  }

  if (error && !nom) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center px-6 py-12 gap-4">
        <p className="text-error text-body">{error}</p>
        <Link
          href="/country/us/legislature?chamber=senate&tab=bills&view=confirmations"
          className="text-body text-primary hover:underline"
        >
          ← Back to Senate bills
        </Link>
      </div>
    );
  }

  if (!nom) return null;

  const vFor = nom.votesFor ?? 0;
  const vAgainst = nom.votesAgainst ?? 0;
  const vAbs = nom.votesAbstain ?? 0;
  const votesCounted = vFor + vAgainst + vAbs;
  const total = votesCounted || 1;
  const pctFor = (vFor / total) * 100;
  const pctAgainst = (vAgainst / total) * 100;
  const pctAbstain = (vAbs / total) * 100;

  const isFomc = nom.kind === "fomc";
  const chamberBadge = isFomc
    ? nom.makeChair
      ? "Senate · Federal Reserve Chair nomination"
      : "Senate · Federal Reserve nomination"
    : "Senate · cabinet nomination";

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 py-8 space-y-6">
        <Link
          href="/congress?chamber=senate&tab=bills"
          className="text-body text-muted hover:text-foreground transition-colors"
        >
          ← Back to Senate
        </Link>

        <div className="rounded-xl border border-card-border bg-card shadow-panel p-6 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {nom.status === "active" ? (
              <span className="rounded-full border border-warning/30 bg-warning/10 px-3 py-1 text-body-sm font-semibold text-warning">
                Voting open
              </span>
            ) : nom.status === "confirmed" ? (
              <span className="rounded-full border border-success/30 bg-success/10 px-3 py-1 text-body-sm font-semibold text-success">
                Confirmed
              </span>
            ) : nom.status === "awaiting_choice" ? (
              <span className="rounded-full border border-success/30 bg-success/10 px-3 py-1 text-body-sm font-semibold text-success">
                Confirmed · Awaiting acceptance
              </span>
            ) : nom.status === "confirmed_pending_term" ? (
              <span className="rounded-full border border-success/30 bg-success/10 px-3 py-1 text-body-sm font-semibold text-success">
                Confirmed · Takes office{" "}
                {nom.effectiveTurn != null ? `turn ${nom.effectiveTurn}` : "at term end"}
              </span>
            ) : nom.status === "rejected" ? (
              <span className="rounded-full border border-error/30 bg-error/10 px-3 py-1 text-body-sm font-semibold text-error">
                Rejected
              </span>
            ) : (
              <span className="rounded-full border border-card-border px-3 py-1 text-body-sm text-muted capitalize">
                {nom.status}
              </span>
            )}
            <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
              {chamberBadge}
            </span>
            {isFomc && nom.alignment && (
              <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted capitalize">
                {nom.alignment}
              </span>
            )}
          </div>

          <h1 className="text-heading font-bold leading-tight">
            {nom.nomineeCharacterName ?? "Unknown"} → {nom.positionName ?? "Cabinet"}
          </h1>

          <p className="text-body text-muted leading-relaxed">
            Confirmation requires more Yeas than Nays when voting closes. Abstentions are excluded.
          </p>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-muted pt-1 border-t border-card-border/40">
            <span>
              Nominated by{" "}
              <span className="font-medium">{nom.proposedByPresidentName ?? "President"}</span>
            </span>
            <span>Proposed {nom.proposedAt ? <GameMonthTime value={nom.proposedAt} /> : "—"}</span>
            {nom.nomineeParty && <span className="capitalize">{nom.nomineeParty}</span>}
          </div>

          {nom.nomineeCharacterId && (
            <Link
              href={`/character/${nom.nomineeSequentialId ?? nom.nomineeCharacterId}`}
              className="inline-block text-body text-primary hover:underline"
            >
              View nominee profile →
            </Link>
          )}
        </div>

        {error && (
          <div className="rounded-lg bg-error/10 border border-error/30 px-4 py-3 text-body text-error">
            {error}
          </div>
        )}

        {/* Vote bar — same style as bill detail */}
        <div className="rounded-xl border border-card-border bg-card shadow-panel p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-body-lg font-semibold">Senate vote</h2>
            {nom.status === "active" && (
              <NominationVotingDeadline
                votingEndsAt={nom.votingEndsAt}
                votingEndsOnTurn={nom.votingEndsOnTurn}
              />
            )}
          </div>

          <div className="flex h-3 w-full overflow-hidden rounded-full bg-card-border gap-px">
            <div
              style={{
                width: `${Number.isFinite(pctFor) ? pctFor : 0}%`,
                backgroundColor: "#22c55e",
              }}
              className="transition-all"
            />
            <div
              style={{
                width: `${Number.isFinite(pctAgainst) ? pctAgainst : 0}%`,
                backgroundColor: "#ef4444",
              }}
              className="transition-all"
            />
            <div
              style={{
                width: `${Number.isFinite(pctAbstain) ? pctAbstain : 0}%`,
                backgroundColor: "#6b7280",
              }}
              className="transition-all"
            />
          </div>

          <div className="flex flex-wrap gap-4 text-body-sm">
            <span className="text-success">
              ✓ {vFor} For ({Number.isFinite(pctFor) ? pctFor.toFixed(0) : 0}%)
            </span>
            <span className="text-error">
              ✗ {vAgainst} Against ({Number.isFinite(pctAgainst) ? pctAgainst.toFixed(0) : 0}%)
            </span>
            {vAbs > 0 && <span className="text-muted">– {vAbs} Abstain</span>}
            <span className="text-muted">{votesCounted} Senate votes counted</span>
          </div>

          {nom.status === "active" && (
            <p className="text-body font-medium text-foreground">
              {cabinetSenateVoteSummary(vFor, vAgainst)} Senators can change their vote before it
              closes.
            </p>
          )}

          {nom.myVote && (
            <p className="text-body-sm text-muted">
              Your vote:{" "}
              <span
                className={`font-semibold ${nom.myVote === "for" ? "text-success" : nom.myVote === "against" ? "text-error" : "text-muted"}`}
              >
                {nom.myVote}
              </span>
              {nom.isSenator && <span className="ml-2 text-muted/60">(click below to change)</span>}
            </p>
          )}

          {nom.myWhippedFrom && nom.isSenator && nom.status === "active" && (
            <WhippedBadge
              originalVote={nom.myWhippedFrom}
              onRevert={async (v) => {
                if (v === "unvoted") return;
                await handleVote(v as "for" | "against" | "abstain");
              }}
            />
          )}

          {nom.isSenator && nom.status === "active" && (
            <div className="flex gap-2 pt-1">
              {(["for", "against", "abstain"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => handleVote(v)}
                  disabled={voting}
                  className={`flex-1 rounded-lg border py-2 text-body font-medium transition-colors capitalize min-h-[44px] touch-manipulation ${
                    nom.myVote === v
                      ? v === "for"
                        ? "border-success/50 bg-success/20 text-success"
                        : v === "against"
                          ? "border-error/50 bg-error/20 text-error"
                          : "border-card-border bg-card-elevated text-muted"
                      : "border-card-border bg-card text-muted hover:text-foreground hover:border-foreground/20 disabled:opacity-50"
                  }`}
                >
                  {v === "for" ? "✓ For" : v === "against" ? "✗ Against" : "– Abstain"}
                </button>
              ))}
            </div>
          )}

          {!nom.isSenator && (
            <p className="text-body-sm text-muted pt-1">
              {isFomc
                ? "Only Senators can vote on Federal Reserve nominations."
                : "Only Senators can vote on cabinet nominations."}
            </p>
          )}
        </div>

        <WhyThisMoved
          title="Why this confirmation stands here"
          summary="Net Senate margin based on counted ballots and party splits."
          totalDelta={vFor - vAgainst}
          unit=" votes"
          reasons={((): DeltaReason[] => {
            if (nom.voteByParty && nom.voteByParty.length > 0) {
              return nom.voteByParty.map((row) => ({
                label: row.partyName || row.party || "Independent",
                delta: (row.for ?? 0) - (row.against ?? 0),
                detail: `${row.for ?? 0} for, ${row.against ?? 0} against${row.abstain ? `, ${row.abstain} abstain` : ""}.`,
              }));
            }
            return [
              { label: "Votes for", delta: vFor, detail: "Senators backing confirmation." },
              {
                label: "Votes against",
                delta: -vAgainst,
                detail: "Senators opposing confirmation.",
              },
              ...(vAbs > 0
                ? [
                    {
                      label: "Abstentions",
                      delta: 0,
                      detail: `${vAbs} senators abstained (not counted against).`,
                    },
                  ]
                : []),
            ];
          })()}
        />

        {((nom.voteByParty?.length ?? 0) > 0 || (nom.voters?.length ?? 0) > 0) && (
          <div className="rounded-xl border border-card-border bg-card shadow-panel p-5 space-y-5">
            <h2 className="text-body-lg font-semibold">Vote breakdown</h2>
            {nom.voteByParty && nom.voteByParty.length > 0 && (
              <VoteTallyTable voteByParty={nom.voteByParty} chamberLabel="Senate" />
            )}
            {nom.voters && nom.voters.length > 0 && (
              <div className="pt-2 border-t border-card-border/40">
                <VoteListTable showSeats={false} initialVoters={nom.voters} />
              </div>
            )}
          </div>
        )}

        <Link
          href={
            isFomc
              ? "/centralbank/usd?tab=committee"
              : `/country/${nom.countryId.toLowerCase()}/executive/cabinet`
          }
          className="inline-block text-body text-primary hover:underline"
        >
          {isFomc ? "View Federal Reserve Committee →" : "View full Cabinet →"}
        </Link>
      </div>
    </div>
  );
}

export default function NominationDetailPage() {
  return (
    <NominationPageErrorBoundary>
      <Suspense fallback={<NominationDetailSkeleton />}>
        <NominationDetailContent />
      </Suspense>
    </NominationPageErrorBoundary>
  );
}
