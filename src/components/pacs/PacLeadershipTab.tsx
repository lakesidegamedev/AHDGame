"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";
import { PAC_BTN_PRIMARY, PAC_SELECT_CLASS, PacSectionHeader } from "./PacUi";
import type { PacGroupDetail } from "./types";

interface PacLeadershipTabProps {
  detail: PacGroupDetail;
  busy: boolean;
  onCastHeadVote: (payload: {
    voter: "character" | "corporation";
    corporationId?: string;
    candidateCharacterId: string;
    candidateName: string;
  }) => Promise<void>;
}

export function PacLeadershipTab({ detail, busy, onCastHeadVote }: PacLeadershipTabProps) {
  const { group, rules, viewer, headVotes } = detail;
  const countryId = group.countryId;

  const eligibleVoters = useMemo(() => {
    if (!viewer) return [] as Array<{ key: string; label: string; weight: number }>;
    const list: Array<{ key: string; label: string; weight: number }> = [];
    if (viewer.isMember && viewer.contribution.amount > 0) {
      list.push({
        key: "character",
        label: `Myself (${formatPacMoney(viewer.contribution.amount, countryId)})`,
        weight: viewer.contribution.amount,
      });
    }
    for (const corp of viewer.corporations) {
      if (corp.contributed > 0) {
        list.push({
          key: `corp:${corp.corporationId}`,
          label: `${corp.name} (${formatPacMoney(corp.contributed, countryId)})`,
          weight: corp.contributed,
        });
      }
    }
    return list;
  }, [viewer, countryId]);

  const [voterKey, setVoterKey] = useState("");
  const effectiveVoterKey = eligibleVoters.some((entry) => entry.key === voterKey)
    ? voterKey
    : (eligibleVoters[0]?.key ?? "");
  const currentVoteForVoter = viewer?.headVotes?.[effectiveVoterKey] ?? "";
  const [candidateDraft, setCandidateDraft] = useState<{ voter: string; id: string } | null>(null);
  const rawCandidateId =
    candidateDraft?.voter === effectiveVoterKey ? candidateDraft.id : currentVoteForVoter;
  const effectiveCandidateId = detail.members.some((m) => m.characterId === rawCandidateId)
    ? rawCandidateId
    : (detail.members[0]?.characterId ?? "");

  const contribByMember = useMemo(
    () =>
      new Map(
        detail.contributions
          .filter((entry) => entry.kind === "character")
          .map((entry) => [entry.id, entry])
      ),
    [detail.contributions]
  );

  const thresholdPct = Math.round(rules.headChangeThreshold * 100);

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
        {group.sponsored ? (
          <>
            <PacSectionHeader title="Sponsor-controlled leadership" />
            <p className="text-body-sm text-muted">
              Sponsored by{" "}
              {group.sponsor ? (
                <Link
                  href={group.sponsor.href}
                  className="font-medium text-primary-ink hover:underline"
                >
                  {group.sponsor.name}
                </Link>
              ) : (
                <span className="font-medium text-foreground">a party or union</span>
              )}
              . The group head automatically follows the sponsor&apos;s current leadership and is
              not elected by member vote.
            </p>
            <div className="rounded-lg border border-card-border bg-background px-3 py-2 text-body-sm">
              <span className="text-muted">Current head: </span>
              {group.headHref ? (
                <Link
                  href={group.headHref}
                  className="font-medium text-primary-ink hover:underline"
                >
                  {group.headName ?? "Player"}
                </Link>
              ) : (
                <span className="text-foreground">None assigned</span>
              )}
            </div>
          </>
        ) : (
          <>
            <PacSectionHeader
              title="Head election"
              meta={`Threshold > ${thresholdPct}%`}
              help={`Rolling dollar-weighted vote. A member becomes group head as soon as they exceed ${thresholdPct}% of total voting power.`}
            />

            {headVotes.candidates.length > 0 ? (
              <div className="space-y-2.5 pt-1">
                {headVotes.candidates.map((candidate) => {
                  const isCurrent =
                    candidate.candidateCharacterId === headVotes.currentHeadCharacterId;
                  return (
                    <div key={candidate.candidateCharacterId} className="space-y-1 text-body-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/character/${candidate.candidateCharacterId}`}
                            className="font-medium text-primary-ink hover:underline"
                          >
                            {candidate.name}
                          </Link>
                          {isCurrent && (
                            <span className="rounded border border-card-border bg-background px-1.5 py-0.5 text-body-sm text-muted">
                              Current head
                            </span>
                          )}
                        </div>
                        <span className="shrink-0 font-mono tabular-nums text-muted">
                          {formatPercent(candidate.share * 100, 1)} ·{" "}
                          {formatPacMoney(candidate.weight, countryId)}
                        </span>
                      </div>
                      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-card-border">
                        <div
                          className="h-full rounded-full bg-primary"
                          style={{ width: `${Math.min(100, candidate.share * 100)}%` }}
                        />
                        <div
                          className="absolute bottom-0 top-0 w-px bg-foreground/50"
                          style={{ left: `${Math.min(100, thresholdPct)}%` }}
                          title={`${thresholdPct}% threshold`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-body-sm text-muted">No leadership votes cast yet.</p>
            )}

            {!viewer ? (
              <p className="border-t border-card-border/60 pt-3 text-body-sm text-muted">
                <Link href="/login" className="font-medium text-primary-ink hover:underline">
                  Sign in
                </Link>{" "}
                to vote for a member.
              </p>
            ) : !rules.enabled ? null : detail.members.length === 0 ? (
              <p className="border-t border-card-border/60 pt-3 text-body-sm text-muted">
                No player members can be candidates yet.
              </p>
            ) : eligibleVoters.length === 0 ? (
              <p className="border-t border-card-border/60 pt-3 text-body-sm text-muted">
                {viewer.isMember
                  ? "Contribute campaign funds on the Overview tab first to earn voting weight before casting a leadership vote."
                  : "Join and contribute as a player, or contribute through a domestic company you run, to vote for leadership."}
              </p>
            ) : (
              <div className="space-y-2.5 border-t border-card-border/60 pt-3 text-body-sm">
                <div className="flex flex-wrap items-end gap-2">
                  {eligibleVoters.length > 1 && (
                    <label htmlFor="head-voter" className="w-48 text-muted">
                      Voting as
                      <select
                        id="head-voter"
                        value={effectiveVoterKey}
                        disabled={busy}
                        onChange={(event) => setVoterKey(event.target.value)}
                        className={`${PAC_SELECT_CLASS} mt-1`}
                      >
                        {eligibleVoters.map((entry) => (
                          <option key={entry.key} value={entry.key}>
                            {entry.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label htmlFor="head-candidate" className="min-w-[12rem] flex-1 text-muted">
                    Endorse member for head
                    <select
                      id="head-candidate"
                      value={effectiveCandidateId}
                      disabled={busy}
                      onChange={(event) =>
                        setCandidateDraft({ voter: effectiveVoterKey, id: event.target.value })
                      }
                      className={`${PAC_SELECT_CLASS} mt-1`}
                    >
                      <option value="">Choose a member</option>
                      {detail.members.map((member) => (
                        <option key={member.characterId} value={member.characterId}>
                          {member.name}
                          {member.characterId === currentVoteForVoter ? " (your current vote)" : ""}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    disabled={busy || !effectiveVoterKey || !effectiveCandidateId}
                    onClick={() => {
                      const candidate = detail.members.find(
                        (m) => m.characterId === effectiveCandidateId
                      );
                      if (!candidate) return;
                      const corpId = effectiveVoterKey.startsWith("corp:")
                        ? effectiveVoterKey.slice(5)
                        : undefined;
                      void onCastHeadVote({
                        voter: corpId ? "corporation" : "character",
                        corporationId: corpId,
                        candidateCharacterId: candidate.characterId,
                        candidateName: candidate.name,
                      });
                    }}
                    className={PAC_BTN_PRIMARY}
                  >
                    Cast vote
                  </button>
                </div>
                {currentVoteForVoter && (
                  <p className="text-body-sm text-muted">
                    Current vote:{" "}
                    <span className="font-medium text-foreground">
                      {detail.members.find((m) => m.characterId === currentVoteForVoter)?.name ??
                        "Member"}
                    </span>
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <section className="rounded-xl border border-card-border bg-card p-5">
        <PacSectionHeader
          title="Members roster"
          meta={`${detail.members.length} player member${detail.members.length === 1 ? "" : "s"}`}
          help="Player members can contribute personal campaign funds, vote for the head, and receive member payouts."
        />
        {detail.members.length === 0 ? (
          <p className="py-4 text-body-sm text-muted">No player members yet.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-muted">
                  <th className="py-1.5 pr-3 text-left font-medium uppercase tracking-wider">
                    Member
                  </th>
                  <th className="px-3 py-1.5 text-left font-medium uppercase tracking-wider">
                    Role
                  </th>
                  <th className="px-3 py-1.5 text-right font-medium uppercase tracking-wider">
                    Given
                  </th>
                  <th className="px-3 py-1.5 text-right font-medium uppercase tracking-wider">
                    Power
                  </th>
                  <th className="py-1.5 pl-3 text-right font-medium uppercase tracking-wider">
                    Joined
                  </th>
                </tr>
              </thead>
              <tbody>
                {detail.members.map((member) => {
                  const contrib = contribByMember.get(member.characterId);
                  const isHead = member.characterId === group.headCharacterId;
                  return (
                    <tr
                      key={member.characterId}
                      className="border-b border-card-border/40 last:border-b-0"
                    >
                      <td className="whitespace-nowrap py-2 pr-3">
                        <Link
                          href={`/character/${member.characterId}`}
                          className="font-medium text-primary-ink hover:underline"
                        >
                          {member.name}
                        </Link>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted">
                        {isHead ? "Head" : "Member"}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-foreground">
                        {formatPacMoney(contrib?.amount ?? 0, countryId)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-right font-mono tabular-nums text-muted">
                        {formatPercent((contrib?.share ?? 0) * 100, 1)}
                      </td>
                      <td className="whitespace-nowrap py-2 pl-3 text-right font-mono tabular-nums text-muted">
                        T{member.joinedTurn}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
