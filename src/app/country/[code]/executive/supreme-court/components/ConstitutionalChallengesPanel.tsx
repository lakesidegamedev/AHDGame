"use client";

import Link from "next/link";
import { CONSTITUTIONAL_CHALLENGE_VOTING_TURNS } from "@/lib/scotus/rules/constitutionalChallenge";
import { useCallback, useEffect, useState } from "react";
import { AdvisoryStrip, type CountryAdvisoryItem } from "@/components/country/AdvisoryStrip";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";

export interface SerializedChallengeBallot {
  seatNumber: number;
  characterId: string;
  tenureId: string;
  justiceName: string;
  vote: "uphold" | "strike_down";
  votedAtTurn: number;
}

export interface SerializedConstitutionalChallenge {
  id: string;
  countryId: string;
  targetType: "governor_executive_order" | "pac_contribution_law";
  targetId: string;
  targetTitle: string;
  targetSummary: string;
  stateId: string | null;
  axis: "economic" | "social";
  targetLean: number;
  filedByCharacterId: string;
  filedByName: string;
  filedByRole: "party_chair" | "governor" | "congressional_leader" | "pac_head";
  filedAtTurn: number;
  status: "pending" | "stayed" | "upheld" | "struck_down";
  votes: Record<string, SerializedChallengeBallot>;
  tally: {
    uphold: number;
    strikeDown: number;
    abstain: number;
    seatedCount: number;
    automatedUphold: number;
    automatedStrikeDown: number;
  } | null;
  decidedAtTurn: number | null;
}

export interface ChallengeableTargetOption {
  targetType: "governor_executive_order" | "pac_contribution_law";
  targetId: string;
  label: string;
  summary: string;
  alreadyChallenged: boolean;
}

export interface ChallengesResponse {
  challenges: SerializedConstitutionalChallenge[];
  eligibleTargets: ChallengeableTargetOption[];
  standingRole: string | null;
  canFile: boolean;
  canVote: boolean;
  mySeatNumber: number | null;
}

function statusBadgeClass(status: SerializedConstitutionalChallenge["status"]): string {
  if (status === "struck_down") return "border-error/40 bg-error/10 text-error";
  if (status === "upheld") return "border-success/40 bg-success/10 text-success";
  if (status === "stayed") return "border-warning/40 bg-warning/10 text-warning";
  return "border-warning/40 bg-warning/10 text-warning";
}

function statusLabel(status: SerializedConstitutionalChallenge["status"]): string {
  if (status === "struck_down") return "Struck down";
  if (status === "upheld") return "Upheld";
  if (status === "stayed") return "Stayed";
  return "Pending";
}

function roleLabel(role: SerializedConstitutionalChallenge["filedByRole"]): string {
  if (role === "congressional_leader") return "Congressional leader";
  if (role === "party_chair") return "Party chair";
  if (role === "pac_head") return "PAC head";
  return "Governor";
}

export function ConstitutionalChallengesPanel({ countryCode }: { countryCode: string }) {
  const { showToast } = useToast();
  const [data, setData] = useState<ChallengesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTargetKey, setSelectedTargetKey] = useState("");
  const [filing, setFiling] = useState(false);
  const [votingId, setVotingId] = useState<string | null>(null);

  const [revision, setRevision] = useState(0);

  const loadChallenges = useCallback(() => {
    setRevision((v) => v + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/country/${countryCode}/supreme-court/challenges`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("failed"))))
      .then((json: ChallengesResponse) => {
        if (controller.signal.aborted) return;
        setData(json);
        setError(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Failed to load constitutional challenges.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [countryCode, revision]);

  async function handleFileChallenge() {
    if (!selectedTargetKey || filing) return;
    const sep = selectedTargetKey.indexOf(":");
    if (sep <= 0) return;
    const targetType = selectedTargetKey.slice(0, sep);
    const targetId = selectedTargetKey.slice(sep + 1);
    setFiling(true);
    try {
      const response = await fetch(`/api/country/${countryCode}/supreme-court/challenges`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType, targetId }),
      });
      const json = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not file constitutional challenge."), "error");
        return;
      }
      showToast(json.message ?? "Constitutional challenge filed.", "success");
      setSelectedTargetKey("");
      loadChallenges();
    } catch {
      showToast("Network error while filing challenge.", "error");
    } finally {
      setFiling(false);
    }
  }

  async function handleVote(challengeId: string, vote: "uphold" | "strike_down") {
    if (votingId) return;
    setVotingId(challengeId);
    try {
      const response = await fetch(
        `/api/country/${countryCode}/supreme-court/challenges/${challengeId}/vote`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vote }),
        }
      );
      const json = (await response.json()) as { message?: string; error?: string };
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not record judicial vote."), "error");
        return;
      }
      showToast(json.message ?? "Vote recorded.", "success");
      loadChallenges();
    } catch {
      showToast("Network error while recording vote.", "error");
    } finally {
      setVotingId(null);
    }
  }

  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-error/30 bg-error/10 p-4 text-body text-error">
        {error ?? "Constitutional challenges could not be loaded."}
      </div>
    );
  }

  const availableTargets = data.eligibleTargets.filter((t) => !t.alreadyChallenged);
  const pending = data.challenges.filter((c) => c.status === "pending" || c.status === "stayed");
  const resolved = data.challenges.filter(
    (c) => c.status === "upheld" || c.status === "struck_down"
  );
  const unvotedPending =
    data.canVote && data.mySeatNumber != null
      ? pending.filter((c) => !c.votes[String(data.mySeatNumber)])
      : [];
  const docketAdvisories: CountryAdvisoryItem[] =
    unvotedPending.length > 0
      ? [
          {
            id: "scotus-pending-challenges",
            tag: "Docket",
            tone: "warning",
            summary: `${unvotedPending.length} constitutional challenge${
              unvotedPending.length === 1 ? " awaits" : "s await"
            } your judicial vote.`,
            actionLabel: "Review docket",
            href: "#scotus-pending-petitions",
          },
        ]
      : [];

  return (
    <div className="space-y-6">
      {docketAdvisories.length > 0 && <AdvisoryStrip items={docketAdvisories} />}
      <section className="rounded-xl border border-card-border bg-card p-5 shadow-card">
        <h2 className="text-body-lg font-semibold text-foreground">Constitutional Challenges</h2>
        <p className="mt-1 text-body-sm text-muted">
          US party chairs, sitting governors, congressional leaders, and PAC heads may petition the
          Supreme Court to review active executive orders or federal PAC contribution laws.
        </p>

        {data.canFile && availableTargets.length > 0 && (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border border-card-border bg-card-elevated p-4 sm:flex-row sm:items-end">
            <label className="min-w-0 flex-1 space-y-1">
              <span className="block text-body-sm font-medium text-foreground">
                Target measure to challenge
              </span>
              <select
                value={selectedTargetKey}
                onChange={(e) => setSelectedTargetKey(e.target.value)}
                className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground"
              >
                <option value="">Select an active order or PAC law...</option>
                {availableTargets.map((target) => {
                  const key = `${target.targetType}:${target.targetId}`;
                  return (
                    <option key={key} value={key}>
                      {target.label}
                    </option>
                  );
                })}
              </select>
            </label>
            <Button
              variant="primary"
              disabled={!selectedTargetKey || filing}
              isLoading={filing}
              onClick={handleFileChallenge}
            >
              File challenge
            </Button>
          </div>
        )}

        {data.canFile && availableTargets.length === 0 && (
          <p className="mt-3 text-body-sm text-muted">
            No unchallenged active executive orders or federal PAC law overrides are currently
            available.
          </p>
        )}
      </section>

      <section id="scotus-pending-petitions" className="space-y-3">
        <h3 className="text-body-lg font-semibold text-foreground">Pending petitions</h3>
        {pending.length === 0 ? (
          <p className="rounded-xl border border-card-border bg-card p-4 text-body text-muted">
            No constitutional challenges are awaiting a ruling.
          </p>
        ) : (
          pending.map((challenge) => {
            const myVote =
              data.mySeatNumber != null
                ? (challenge.votes[String(data.mySeatNumber)]?.vote ?? null)
                : null;
            return (
              <div
                key={challenge.id}
                className="space-y-3 rounded-xl border border-card-border bg-card p-4 shadow-card"
              >
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="text-body font-semibold text-foreground">
                      {challenge.targetTitle}
                    </p>
                    <p className="mt-0.5 text-body-sm text-muted">{challenge.targetSummary}</p>
                    <p className="mt-1 text-body-sm text-muted">
                      Filed by{" "}
                      <Link
                        href={`/character/${challenge.filedByCharacterId}`}
                        className="font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
                      >
                        {challenge.filedByName}
                      </Link>{" "}
                      ({roleLabel(challenge.filedByRole)}) on turn{" "}
                      <span className="font-mono tabular-nums">{challenge.filedAtTurn}</span> ·
                      Ruling by turn{" "}
                      <span className="font-mono tabular-nums">
                        {challenge.filedAtTurn + CONSTITUTIONAL_CHALLENGE_VOTING_TURNS}
                      </span>{" "}
                      · {challenge.axis === "economic" ? "Economic" : "Social"} axis
                    </p>
                    {Object.values(challenge.votes).length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-body-sm">
                        {Object.values(challenge.votes).map((ballot) => (
                          <span
                            key={`${challenge.id}-${ballot.seatNumber}-${ballot.characterId}`}
                            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 ${
                              ballot.vote === "uphold"
                                ? "border-success/30 bg-success/10 text-success"
                                : "border-error/30 bg-error/10 text-error"
                            }`}
                          >
                            <Link
                              href={`/character/${ballot.characterId}`}
                              className="font-medium hover:underline"
                            >
                              {ballot.justiceName}
                            </Link>
                            <span>· {ballot.vote === "uphold" ? "Uphold" : "Strike"}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <span
                    className={`shrink-0 self-start rounded-full border px-2.5 py-1 text-body-sm font-semibold uppercase tracking-wide ${statusBadgeClass(challenge.status)}`}
                  >
                    {statusLabel(challenge.status)}
                  </span>
                </div>

                {data.canVote && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-card-border pt-3">
                    <Button
                      variant={myVote === "uphold" ? "primary" : "secondary"}
                      disabled={votingId === challenge.id}
                      isLoading={votingId === challenge.id}
                      onClick={() => handleVote(challenge.id, "uphold")}
                    >
                      Uphold
                    </Button>
                    <Button
                      variant={myVote === "strike_down" ? "primary" : "secondary"}
                      disabled={votingId === challenge.id}
                      isLoading={votingId === challenge.id}
                      onClick={() => handleVote(challenge.id, "strike_down")}
                    >
                      Strike down
                    </Button>
                    {myVote && (
                      <span className="text-body-sm text-muted">
                        Your vote: {myVote === "uphold" ? "Uphold" : "Strike down"}
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </section>

      <section className="space-y-3">
        <h3 className="text-body-lg font-semibold text-foreground">Resolved challenges</h3>
        {resolved.length === 0 ? (
          <p className="rounded-xl border border-card-border bg-card p-4 text-body text-muted">
            No constitutional review rulings have been entered yet.
          </p>
        ) : (
          resolved.map((challenge) => (
            <div
              key={challenge.id}
              className="flex flex-col gap-2 rounded-xl border border-card-border bg-card p-4 shadow-card sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0">
                <p className="truncate text-body font-semibold text-foreground">
                  {challenge.targetTitle}
                </p>
                <p className="mt-0.5 text-body-sm text-muted">
                  Filed by{" "}
                  <Link
                    href={`/character/${challenge.filedByCharacterId}`}
                    className="font-medium text-foreground underline-offset-2 hover:text-primary hover:underline"
                  >
                    {challenge.filedByName}
                  </Link>
                  {challenge.decidedAtTurn != null && (
                    <>
                      {" "}
                      · Decided{" "}
                      <span className="font-mono tabular-nums">T{challenge.decidedAtTurn}</span>
                    </>
                  )}
                  {challenge.tally && (
                    <>
                      {" "}
                      ·{" "}
                      <span className="font-mono tabular-nums">
                        {challenge.tally.uphold}-{challenge.tally.strikeDown}
                      </span>{" "}
                      vote
                    </>
                  )}
                </p>
              </div>
              <span
                className={`shrink-0 self-start rounded-full border px-2.5 py-1 text-body-sm font-semibold uppercase tracking-wide sm:self-center ${statusBadgeClass(challenge.status)}`}
              >
                {statusLabel(challenge.status)}
              </span>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
