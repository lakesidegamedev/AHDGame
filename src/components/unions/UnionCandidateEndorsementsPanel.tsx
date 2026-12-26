"use client";

import { useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatPercentDelta, formatScore } from "@/lib/ui/numbers";
import { scoreUnionCandidateEndorsement } from "@/lib/unions/rules/candidateEndorsements";

export interface UnionCandidateEndorsementRow {
  id: string;
  electionId: string;
  electionLabel: string;
  candidateId: string;
  candidateName: string;
  effectDelta: number;
  isBackfire: boolean;
  endorsedTurn: number;
  status?: "active" | "withdrawn";
  betrayedAtTurn?: number;
  betrayedBillId?: string;
  betrayedBillTitle?: string;
}

export interface EndorsableElectionOption {
  electionId: string;
  label: string;
  candidates: Array<{
    candidateId: string;
    candidateName: string;
    partyName: string;
    economicPosition: number;
  }>;
}

export function UnionCandidateEndorsementsPanel({
  unionId,
  isLeader,
  suspended,
  membershipStrength,
  unionApproval,
  endorsements,
  elections,
  onEndorsed,
}: {
  unionId: string;
  isLeader: boolean;
  suspended: boolean;
  membershipStrength: number;
  unionApproval: number;
  endorsements: UnionCandidateEndorsementRow[];
  elections: EndorsableElectionOption[];
  onEndorsed: () => Promise<void>;
}) {
  const endorsedElectionIds = new Set(endorsements.map((row) => row.electionId));
  const availableElections = elections.filter(
    (election) => election.candidates.length > 0 && !endorsedElectionIds.has(election.electionId)
  );

  const [selectedElectionId, setSelectedElectionId] = useState(
    () => availableElections[0]?.electionId ?? ""
  );
  const activeElection =
    availableElections.find((e) => e.electionId === selectedElectionId) ?? availableElections[0];

  const [selectedCandidateId, setSelectedCandidateId] = useState(
    () => activeElection?.candidates[0]?.candidateId ?? ""
  );
  const activeCandidate =
    activeElection?.candidates.find((c) => c.candidateId === selectedCandidateId) ??
    activeElection?.candidates[0];

  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const previewScore = activeCandidate
    ? scoreUnionCandidateEndorsement({
        membershipStrength,
        unionApproval,
        candidateEconomicPosition: activeCandidate.economicPosition,
      })
    : null;

  async function submitEndorsement() {
    if (!activeElection || !activeCandidate) return;
    setSubmitting(true);
    setStatus(null);
    try {
      const res = await fetch(`/api/unions/${unionId}/endorse-candidate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          electionId: activeElection.electionId,
          candidateId: activeCandidate.candidateId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setStatus({ ok: false, text: apiErrorText(data, "Could not issue endorsement.") });
        return;
      }
      setStatus({
        ok: true,
        text: data.endorsement?.summary ?? `Endorsed ${activeCandidate.candidateName}.`,
      });
      await onEndorsed();
    } catch {
      setStatus({ ok: false, text: "Network error while issuing candidate endorsement." });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-card-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-body-lg font-semibold text-foreground">Candidate Endorsements</h3>
          <p className="text-body-sm text-muted">
            Formal union endorsements mobilize working-class voters proportional to union strength,
            but endorsing anti-labour candidates triggers rank-and-file backfire.
          </p>
        </div>
        <span className="font-mono text-body-sm tabular-nums text-muted">
          Strength {formatScore(membershipStrength, 0)} / 100
        </span>
      </div>

      {status && (
        <p
          role={status.ok ? "status" : "alert"}
          className={`rounded-lg border px-3 py-2 text-body-sm ${
            status.ok
              ? "border-success/40 bg-success/10 text-success"
              : "border-error/40 bg-error/10 text-error"
          }`}
        >
          {status.text}
        </p>
      )}

      {isLeader && !suspended && availableElections.length > 0 && activeElection && (
        <div className="space-y-3 rounded-lg border border-card-border bg-background/60 p-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-body-sm text-muted">
              Active race
              <select
                value={activeElection.electionId}
                onChange={(event) => {
                  const nextId = event.target.value;
                  setSelectedElectionId(nextId);
                  const nextElection = availableElections.find((e) => e.electionId === nextId);
                  setSelectedCandidateId(nextElection?.candidates[0]?.candidateId ?? "");
                }}
                className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
              >
                {availableElections.map((election) => (
                  <option key={election.electionId} value={election.electionId}>
                    {election.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-body-sm text-muted">
              Candidate
              <select
                value={activeCandidate?.candidateId ?? ""}
                onChange={(event) => setSelectedCandidateId(event.target.value)}
                className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 text-body-sm text-foreground"
              >
                {activeElection.candidates.map((cand) => (
                  <option key={cand.candidateId} value={cand.candidateId}>
                    {cand.candidateName} ({cand.partyName})
                  </option>
                ))}
              </select>
            </label>
          </div>

          {previewScore && (
            <div
              className={`rounded-md border px-3 py-2 text-body-sm ${
                previewScore.isBackfire
                  ? "border-warning/40 bg-warning/10 text-warning"
                  : "border-success/35 bg-success/10 text-success"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                <span>{previewScore.label}</span>
                <span className="font-mono tabular-nums">
                  {formatPercentDelta(previewScore.effectPct, 1)} working-class support
                </span>
              </div>
              <p className="mt-0.5">{previewScore.summary}</p>
            </div>
          )}

          <Button
            disabled={submitting || !activeCandidate}
            onClick={() => void submitEndorsement()}
          >
            {submitting ? "Endorsing…" : "Issue formal endorsement"}
          </Button>
        </div>
      )}

      {endorsements.length === 0 ? (
        <p className="text-body-sm text-muted">No candidate endorsements issued yet.</p>
      ) : (
        <ul className="divide-y divide-card-border rounded-lg border border-card-border">
          {endorsements.map((row) => {
            const pct = Math.round(row.effectDelta * 1000) / 10;
            const isWithdrawn = row.status === "withdrawn";
            return (
              <li
                key={row.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-body-sm"
              >
                <div className="min-w-0">
                  <Link
                    href={`/character/${row.candidateId}`}
                    className="font-medium text-foreground transition-colors hover:text-primary hover:underline"
                  >
                    {row.candidateName}
                  </Link>
                  <Link
                    href={`/elections/${row.electionId}`}
                    className="ml-2 text-body-sm text-primary hover:underline"
                  >
                    {row.electionLabel}
                  </Link>
                  {isWithdrawn && row.betrayedBillTitle && (
                    <span className="ml-2 text-body-sm text-error">
                      Betrayal vote: &ldquo;{row.betrayedBillTitle}&rdquo;
                    </span>
                  )}
                </div>
                {isWithdrawn ? (
                  <Badge color="error">Withdrawn</Badge>
                ) : (
                  <Badge color={row.isBackfire ? "warning" : "success"}>
                    {row.isBackfire ? "Backfire" : "Endorsed"} {formatPercentDelta(pct, 1)}
                  </Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
