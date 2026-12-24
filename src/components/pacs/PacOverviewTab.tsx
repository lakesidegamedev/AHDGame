"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { Badge, Card } from "@/components/ui";
import {
  contributionKindLabel,
  policyAreaLabel,
  recipientCategoryLabel,
  swayDirectionLabel,
  swayModeLabel,
  swayStatusLabel,
} from "@/lib/pacs/labels";
import { formatPacMoney } from "@/lib/pacs/rules/view";
import { formatPercent } from "@/lib/ui/numbers";
import { CorpControls } from "./CorpControls";
import {
  PAC_BTN_PRIMARY,
  PAC_INPUT_CLASS,
  PAC_SELECT_CLASS,
  PacEntityLink,
  PacKVRow,
  PacSectionHeader,
} from "./PacUi";
import type { PacGroupDetail } from "./types";

interface PacOverviewTabProps {
  detail: PacGroupDetail;
  busy: boolean;
  onContribute: (amount: number) => Promise<void>;
  onCastHeadVote: (payload: {
    voter: "character" | "corporation";
    corporationId?: string;
    candidateCharacterId: string;
    candidateName: string;
  }) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenLedger: () => void;
}

function buildContributionPresets(min: number, max: number): number[] {
  const candidates = [
    Math.min(max, Math.max(min, min * 5)),
    Math.min(max, Math.max(min, min * 10)),
    Math.min(max, Math.max(min, Math.round(max / 2))),
  ];
  const unique: number[] = [];
  for (const value of candidates) {
    if (value >= min && value <= max && !unique.includes(value)) {
      unique.push(value);
    }
  }
  return unique;
}

function recipientBadgeColor(
  category: "ad_support" | "ad_oppose" | "lobbying" | "payout"
): "success" | "error" | "info" | "default" {
  switch (category) {
    case "ad_support":
      return "success";
    case "ad_oppose":
      return "error";
    case "lobbying":
      return "info";
    case "payout":
      return "default";
  }
}

export function PacOverviewTab({
  detail,
  busy,
  onContribute,
  onCastHeadVote,
  onRefresh,
  onOpenLedger,
}: PacOverviewTabProps) {
  const { group, rules, viewer, headVotes } = detail;
  const countryId = group.countryId;
  const presets = useMemo(
    () => buildContributionPresets(rules.minContribution, rules.maxContribution),
    [rules.minContribution, rules.maxContribution]
  );
  const [contributionAmount, setContributionAmount] = useState(() =>
    String(presets[1] ?? rules.minContribution)
  );
  const myCorps = viewer?.corporations ?? [];
  const totalDonated = detail.contributions.reduce((sum, entry) => sum + entry.amount, 0);

  const moneySummary = detail.moneySummary ?? {
    totalRaised: totalDonated,
    totalSpent: 0,
    adsSpent: 0,
    lobbyingSpent: 0,
    payoutsPaid: 0,
    pendingOffersTotal: 0,
  };
  const recipients = detail.recipients ?? [];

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
  const spendBreakdownTotal =
    moneySummary.adsSpent +
    moneySummary.lobbyingSpent +
    moneySummary.payoutsPaid +
    moneySummary.pendingOffersTotal;
  const spendSegments = [
    {
      key: "ads",
      label: "Campaign ads",
      amount: moneySummary.adsSpent,
      barClass: "bg-primary",
      dotClass: "bg-primary",
    },
    {
      key: "lobbying",
      label: "Bill lobbying",
      amount: moneySummary.lobbyingSpent,
      barClass: "bg-info",
      dotClass: "bg-info",
    },
    {
      key: "payouts",
      label: "Member payouts",
      amount: moneySummary.payoutsPaid,
      barClass: "bg-success",
      dotClass: "bg-success",
    },
    {
      key: "pending",
      label: "Pending offers",
      amount: moneySummary.pendingOffersTotal,
      barClass: "bg-warning",
      dotClass: "bg-warning",
    },
  ];

  return (
    <div className="space-y-6">
      <Card
        className="shadow-card"
        title="Who gets the money & how much"
        action={
          <button
            type="button"
            onClick={onOpenLedger}
            className="text-body-sm font-medium text-primary hover:underline"
          >
            Full ledger
          </button>
        }
      >
        <div className="space-y-5">
          <div className="space-y-3">
            <div className="grid grid-cols-2 divide-y divide-card-border/70 border-y border-card-border/70 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
              {spendSegments.map((segment) => (
                <div key={segment.key} className="px-3 py-2.5 first:pl-0 last:pr-0">
                  <div className="flex items-center gap-1.5 text-caption text-muted">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${segment.dotClass}`} />
                    <span>{segment.label}</span>
                  </div>
                  <div className="mt-1 font-mono text-body font-semibold tabular-nums text-foreground">
                    {formatPacMoney(segment.amount, countryId)}
                  </div>
                </div>
              ))}
            </div>

            {spendBreakdownTotal > 0 && (
              <div
                className="flex h-2 w-full overflow-hidden rounded-full bg-card-border/60"
                role="img"
                aria-label="Spending breakdown bar"
              >
                {spendSegments
                  .filter((segment) => segment.amount > 0)
                  .map((segment) => (
                    <div
                      key={segment.key}
                      className={`h-full transition-all ${segment.barClass}`}
                      style={{
                        width: `${Math.max(2, (segment.amount / spendBreakdownTotal) * 100)}%`,
                      }}
                      title={`${segment.label}: ${formatPacMoney(segment.amount, countryId)}`}
                    />
                  ))}
              </div>
            )}
          </div>

          {recipients.length === 0 && detail.swayOffers.length === 0 ? (
            <p className="py-2 text-body-sm text-muted">
              This group has not spent any money or made any lobby offers yet.
            </p>
          ) : (
            <>
              {recipients.length > 0 && (
                <div>
                  <div className="divide-y divide-card-border md:hidden">
                    {recipients.map((row) => (
                      <div key={row.key} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-medium text-foreground">
                              {row.kind === "candidate" ? (
                                row.name
                              ) : (
                                <PacEntityLink kind={row.kind} id={row.id} name={row.name} />
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <Badge color={recipientBadgeColor(row.category)}>
                                {recipientCategoryLabel(row.category)}
                              </Badge>
                              {row.billId && row.detail && (
                                <Link
                                  href={`/congress/bills/${row.billId}`}
                                  className="text-body-sm text-primary hover:underline"
                                >
                                  {row.detail}
                                </Link>
                              )}
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-mono font-semibold tabular-nums text-foreground">
                            {formatPacMoney(row.amount, countryId)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-body-sm">
                      <thead>
                        <tr className="border-b border-card-border text-muted">
                          <th className="py-2 pr-3 text-left font-medium">Recipient</th>
                          <th className="px-3 py-2 text-left font-medium">What for</th>
                          <th className="px-3 py-2 text-left font-medium">Details</th>
                          <th className="py-2 pl-3 text-right font-medium">Total paid</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recipients.map((row) => (
                          <tr
                            key={row.key}
                            className="border-b border-card-border/40 last:border-b-0"
                          >
                            <td className="py-2.5 pr-3">
                              {row.kind === "candidate" ? (
                                <span className="font-medium text-foreground">{row.name}</span>
                              ) : (
                                <PacEntityLink kind={row.kind} id={row.id} name={row.name} />
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              <Badge color={recipientBadgeColor(row.category)}>
                                {recipientCategoryLabel(row.category)}
                              </Badge>
                            </td>
                            <td className="px-3 py-2.5 text-muted">
                              {row.billId && row.detail ? (
                                <Link
                                  href={`/congress/bills/${row.billId}`}
                                  className="text-primary hover:underline"
                                >
                                  {row.detail}
                                </Link>
                              ) : row.count > 1 ? (
                                `${row.count} payments`
                              ) : (
                                (row.detail ?? "Direct payment")
                              )}
                            </td>
                            <td className="whitespace-nowrap py-2.5 pl-3 text-right font-mono font-semibold tabular-nums text-foreground">
                              {formatPacMoney(row.amount, countryId)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {detail.swayOffers.length > 0 && (
                <div className="space-y-2 border-t border-card-border pt-4">
                  <h3 className="text-body-lg font-semibold text-foreground">
                    Bill lobby offers ({detail.swayOffers.length})
                  </h3>
                  <div className="divide-y divide-card-border md:hidden">
                    {detail.swayOffers.map((offer) => (
                      <div key={offer.offerId} className="space-y-1 py-2.5 first:pt-0 last:pb-0">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <Link
                              href={`/congress/bills/${offer.billId}`}
                              className="font-medium text-primary hover:underline"
                            >
                              {offer.billTitle}
                            </Link>
                            <div className="mt-0.5 text-body-sm text-muted">
                              <PacEntityLink
                                kind={offer.targetKind}
                                id={offer.targetId}
                                name={offer.targetName}
                              />{" "}
                              ({swayDirectionLabel(offer.direction).toLowerCase()})
                            </div>
                          </div>
                          <span className="shrink-0 font-mono font-semibold tabular-nums text-foreground">
                            {formatPacMoney(offer.amount, countryId)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted">
                          <span>{swayModeLabel(offer.mode)}</span>
                          <span>{swayStatusLabel(offer.status)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-body-sm">
                      <thead>
                        <tr className="border-b border-card-border text-muted">
                          <th className="py-1.5 pr-3 text-left font-medium">Bill</th>
                          <th className="px-3 py-1.5 text-left font-medium">Legislator</th>
                          <th className="px-3 py-1.5 text-left font-medium">Pledge</th>
                          <th className="px-3 py-1.5 text-left font-medium">Status</th>
                          <th className="py-1.5 pl-3 text-right font-medium">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.swayOffers.map((offer) => (
                          <tr
                            key={offer.offerId}
                            className="border-b border-card-border/40 last:border-b-0"
                          >
                            <td className="py-2 pr-3">
                              <Link
                                href={`/congress/bills/${offer.billId}`}
                                className="font-medium text-primary hover:underline"
                              >
                                {offer.billTitle}
                              </Link>
                            </td>
                            <td className="px-3 py-2">
                              <PacEntityLink
                                kind={offer.targetKind}
                                id={offer.targetId}
                                name={offer.targetName}
                              />
                            </td>
                            <td className="px-3 py-2 text-muted">
                              {swayDirectionLabel(offer.direction)} ({swayModeLabel(offer.mode)})
                            </td>
                            <td className="px-3 py-2 text-muted">
                              <span
                                className={
                                  offer.status === "broken"
                                    ? "font-medium text-error"
                                    : offer.status === "completed"
                                      ? "font-medium text-success"
                                      : "text-muted"
                                }
                              >
                                {swayStatusLabel(offer.status)}
                              </span>
                            </td>
                            <td className="whitespace-nowrap py-2 pl-3 text-right font-mono font-medium tabular-nums text-foreground">
                              {formatPacMoney(offer.amount, countryId)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <Card className="shadow-card" title="Who controls this group">
            <div className="space-y-4">
              {group.sponsored ? (
                <div className="space-y-2 text-body-sm">
                  <p className="text-muted">
                    Controlled by{" "}
                    {group.sponsor ? (
                      <Link
                        href={group.sponsor.href}
                        className="font-medium text-primary hover:underline"
                      >
                        {group.sponsor.name}
                      </Link>
                    ) : (
                      <span className="font-medium text-foreground">
                        its sponsoring organization
                      </span>
                    )}
                    . The group leader automatically follows the sponsor&apos;s leadership instead
                    of a donor vote.
                  </p>
                  <div className="flex items-center gap-2 rounded-lg border border-card-border bg-background/60 px-3 py-2">
                    <span className="text-muted">Current leader: </span>
                    {group.headHref ? (
                      <span className="inline-flex min-w-0 items-center gap-1.5">
                        <Avatar
                          url={group.headAvatarUrl}
                          name={group.headName ?? "Player"}
                          size="h-5 w-5"
                          initialClassName="text-body-sm"
                          borderKey={group.headBorderKey}
                          tintColor={group.headTintColor}
                        />
                        <Link
                          href={group.headHref}
                          className="truncate font-medium text-primary hover:underline"
                        >
                          {group.headName ?? "Player"}
                        </Link>
                      </span>
                    ) : (
                      <span className="text-foreground">None assigned</span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3 text-body-sm">
                  <p className="text-muted">
                    Controlled by donor vote. Every dollar given equals 1 vote, and a member takes
                    control once they pass {thresholdPct}% of voting power.
                  </p>

                  {headVotes.candidates.length > 0 ? (
                    <div className="space-y-2.5">
                      {headVotes.candidates.map((candidate) => {
                        const isCurrent =
                          candidate.candidateCharacterId === headVotes.currentHeadCharacterId;
                        return (
                          <div
                            key={candidate.candidateCharacterId}
                            className="space-y-1 text-body-sm"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <Avatar
                                  url={candidate.avatarUrl}
                                  name={candidate.name}
                                  size="h-5 w-5"
                                  initialClassName="text-body-sm"
                                  borderKey={candidate.borderKey}
                                  tintColor={candidate.tintColor}
                                />
                                <Link
                                  href={`/character/${candidate.candidateCharacterId}`}
                                  className="truncate font-medium text-primary hover:underline"
                                >
                                  {candidate.name}
                                </Link>
                                {isCurrent && <Badge color="info">Current leader</Badge>}
                              </div>
                              <span className="shrink-0 font-mono tabular-nums text-muted">
                                {formatPercent(candidate.share * 100, 1)} (
                                {formatPacMoney(candidate.weight, countryId)})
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
                    <p className="text-muted">No leadership votes cast yet.</p>
                  )}

                  {viewer &&
                    rules.enabled &&
                    detail.members.length > 0 &&
                    eligibleVoters.length > 0 && (
                      <div className="space-y-2.5 border-t border-card-border/60 pt-3">
                        <div className="flex flex-wrap items-end gap-2">
                          {eligibleVoters.length > 1 && (
                            <label htmlFor="head-voter" className="w-full text-muted sm:w-44">
                              Vote as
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
                          <label
                            htmlFor="head-candidate"
                            className="min-w-[10rem] flex-1 text-muted"
                          >
                            Back member for leader
                            <select
                              id="head-candidate"
                              value={effectiveCandidateId}
                              disabled={busy}
                              onChange={(event) =>
                                setCandidateDraft({
                                  voter: effectiveVoterKey,
                                  id: event.target.value,
                                })
                              }
                              className={`${PAC_SELECT_CLASS} mt-1`}
                            >
                              <option value="">Choose a member</option>
                              {detail.members.map((member) => (
                                <option key={member.characterId} value={member.characterId}>
                                  {member.name}
                                  {member.characterId === currentVoteForVoter
                                    ? " (your current vote)"
                                    : ""}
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
                      </div>
                    )}
                </div>
              )}

              <div className="border-t border-card-border/60 pt-3">
                <div className="mb-2 flex items-baseline justify-between gap-2 text-body-sm">
                  <span className="font-medium text-foreground">Members</span>
                  <span className="text-muted">
                    {detail.members.length} player member{detail.members.length === 1 ? "" : "s"}
                  </span>
                </div>
                {detail.members.length === 0 ? (
                  <p className="text-body-sm text-muted">No player members have joined yet.</p>
                ) : (
                  <div className="divide-y divide-card-border/50">
                    {detail.members.map((member) => {
                      const contrib = contribByMember.get(member.characterId);
                      const isHead = member.characterId === group.headCharacterId;
                      return (
                        <div
                          key={member.characterId}
                          className="flex items-center justify-between gap-2 py-2 text-body-sm"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <Avatar
                              url={member.avatarUrl}
                              name={member.name}
                              size="h-5 w-5"
                              initialClassName="text-body-sm"
                              borderKey={member.borderKey}
                              tintColor={member.tintColor}
                            />
                            <Link
                              href={`/character/${member.characterId}`}
                              className="truncate font-medium text-primary hover:underline"
                            >
                              {member.name}
                            </Link>
                            {isHead && <Badge color="info">Leader</Badge>}
                          </div>
                          <span className="shrink-0 font-mono tabular-nums text-muted">
                            {formatPacMoney(contrib?.amount ?? 0, countryId)} (
                            {formatPercent((contrib?.share ?? 0) * 100, 1)})
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </div>

        <div className="min-w-0">
          <Card
            className="shadow-card"
            title="Who funds it"
            action={
              <span className="font-mono text-body-sm tabular-nums text-muted">
                {formatPacMoney(totalDonated, countryId)} total
              </span>
            }
          >
            {detail.contributions.length === 0 ? (
              <p className="py-2 text-body-sm text-muted">No contributions recorded yet.</p>
            ) : (
              <>
                <div className="divide-y divide-card-border md:hidden">
                  {detail.contributions.map((entry) => (
                    <div
                      key={`${entry.kind}:${entry.id}`}
                      className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0 text-body-sm"
                    >
                      <div className="min-w-0">
                        <div className="truncate">
                          <PacEntityLink
                            kind={entry.kind}
                            id={entry.id}
                            name={entry.name}
                            avatarUrl={entry.avatarUrl}
                            borderKey={entry.borderKey}
                            tintColor={entry.tintColor}
                            showAvatar={entry.kind === "character"}
                          />
                        </div>
                        <div className="text-muted">{contributionKindLabel(entry.kind)}</div>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className="font-semibold text-foreground">
                          {formatPacMoney(entry.amount, countryId)}
                        </div>
                        <div className="text-muted">
                          {formatPercent(entry.share * 100, 1)} control
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-body-sm">
                    <thead>
                      <tr className="border-b border-card-border text-muted">
                        <th className="py-1.5 pr-3 text-left font-medium">Donor</th>
                        <th className="px-3 py-1.5 text-left font-medium">Type</th>
                        <th className="px-3 py-1.5 text-right font-medium">Given</th>
                        <th className="py-1.5 pl-3 text-right font-medium">Control share</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.contributions.map((entry) => (
                        <tr
                          key={`${entry.kind}:${entry.id}`}
                          className="border-b border-card-border/40 last:border-b-0"
                        >
                          <td className="py-2 pr-3">
                            <PacEntityLink
                              kind={entry.kind}
                              id={entry.id}
                              name={entry.name}
                              avatarUrl={entry.avatarUrl}
                              borderKey={entry.borderKey}
                              tintColor={entry.tintColor}
                              showAvatar={entry.kind === "character"}
                            />
                          </td>
                          <td className="px-3 py-2 text-muted">
                            {contributionKindLabel(entry.kind)}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-medium tabular-nums text-foreground">
                            {formatPacMoney(entry.amount, countryId)}
                          </td>
                          <td className="whitespace-nowrap py-2 pl-3 text-right font-mono tabular-nums text-muted">
                            {formatPercent(entry.share * 100, 1)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </Card>
        </div>
      </div>

      <Card className="shadow-card" title={viewer ? "Contribute funds" : "Participate"}>
        {!viewer ? (
          <div className="space-y-3 text-body-sm text-muted">
            <p>
              Sign in with a character to join this group, contribute campaign funds, configure
              corporate giving, or vote for leadership.
            </p>
            <Link href="/login" className={PAC_BTN_PRIMARY}>
              Sign in
            </Link>
          </div>
        ) : !rules.enabled ? (
          <p className="text-body-sm text-muted">
            Political groups are currently disabled in this country.
          </p>
        ) : (
          <div className="space-y-4">
            {viewer.isMember ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-body-sm">
                  <span className="text-muted">Your cumulative gifts</span>
                  <span className="font-mono font-semibold tabular-nums text-foreground">
                    {formatPacMoney(viewer.contribution.amount, countryId)} (
                    {formatPercent(viewer.contribution.share * 100, 1)} control share)
                  </span>
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label
                    htmlFor="pac-contribution-amount"
                    className="min-w-[11rem] flex-1 text-body-sm text-muted"
                  >
                    Give campaign funds ({formatPacMoney(rules.minContribution, countryId)} to{" "}
                    {formatPacMoney(rules.maxContribution, countryId)})
                    <input
                      id="pac-contribution-amount"
                      type="number"
                      inputMode="numeric"
                      min={rules.minContribution}
                      max={rules.maxContribution}
                      value={contributionAmount}
                      disabled={busy}
                      onChange={(event) => setContributionAmount(event.target.value)}
                      className={`${PAC_INPUT_CLASS} mt-1 font-mono tabular-nums`}
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {presets.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={busy}
                        onClick={() => setContributionAmount(String(preset))}
                        className="h-8 rounded-md border border-card-border bg-background px-2 font-mono text-body-sm tabular-nums text-muted transition-colors hover:bg-card-elevated hover:text-foreground disabled:opacity-45"
                      >
                        {formatPacMoney(preset, countryId, { compact: true })}
                      </button>
                    ))}
                    <button
                      type="button"
                      disabled={busy || !contributionAmount}
                      onClick={() => {
                        const parsed = Math.round(Number(contributionAmount));
                        if (Number.isFinite(parsed) && parsed > 0) {
                          void onContribute(parsed);
                        }
                      }}
                      className={PAC_BTN_PRIMARY}
                    >
                      Contribute
                    </button>
                  </div>
                </div>
              </div>
            ) : viewer.memberOfOtherGroup ? (
              <p className="text-body-sm text-muted">
                You currently belong to{" "}
                <Link
                  href={`/pacs/${viewer.memberOfOtherGroup.id}`}
                  className="font-medium text-primary hover:underline"
                >
                  {viewer.memberOfOtherGroup.name}
                </Link>
                . You can belong to one group at a time. Domestic companies you run can still
                contribute below without joining.
              </p>
            ) : (
              <p className="text-body-sm text-muted">
                Join this group in the header to contribute personal campaign funds, vote for the
                leader, and receive member payouts. Domestic companies you run can still contribute
                below without joining.
              </p>
            )}

            {myCorps.length > 0 && (
              <div className="space-y-1 border-t border-card-border pt-4">
                <PacSectionHeader
                  title="Companies you run"
                  meta={String(myCorps.length)}
                  help={`Domestic companies can make a one-time gift or set a recurring target up to ${Math.round(rules.corpTargetPercentCap * 10000) / 100}% of cash or ${formatPacMoney(rules.corpTargetMax, countryId)}/turn. Companies do not receive member payouts.`}
                />
                <div className="divide-y divide-card-border/60">
                  {myCorps.map((corp) => (
                    <CorpControls
                      key={`${corp.corporationId}:${corp.targetForGroup?.mode ?? "none"}:${corp.targetForGroup?.amount ?? 0}:${corp.targetForGroup?.percent ?? 0}`}
                      groupId={group.id}
                      countryId={countryId}
                      corp={corp}
                      rules={rules}
                      onDone={onRefresh}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <details className="rounded-xl border border-card-border bg-card px-4 py-3 text-body-sm">
        <summary className="cursor-pointer font-medium text-foreground">
          How limits, action points, and public scrutiny work
        </summary>
        <div className="mt-3 space-y-3 border-t border-card-border pt-3">
          <p className="text-muted">
            Group leaders spend Action Points (AP) to place lobby offers or buy campaign ads. Heavy
            spending builds Public Scrutiny; reaching {rules.scrutinyThreshold} locks ads and
            lobbying for {rules.scrutinyRestrictionTurns} turns.
          </p>
          <dl>
            <PacKVRow
              label="Action points available"
              value={`${group.actionBudget} / ${rules.actionBudgetCap} AP (+${rules.actionBudgetRegenPerTurn}/turn)`}
            />
            <PacKVRow
              label="Public scrutiny"
              value={`${group.scrutiny} / ${rules.scrutinyThreshold} (-${rules.scrutinyDecayPerTurn}/turn)`}
            />
            <PacKVRow
              label="Contribution range"
              value={`${formatPacMoney(rules.minContribution, countryId)} to ${formatPacMoney(rules.maxContribution, countryId)}`}
            />
            <PacKVRow
              label="Corporate recurring cap"
              value={`${formatPacMoney(rules.corpTargetMax, countryId)}/turn (max ${Math.round(rules.corpTargetPercentCap * 10000) / 100}% cash)`}
            />
            <PacKVRow
              label="Bill lobby offer range"
              value={`${formatPacMoney(rules.minSwayOffer, countryId)} to ${formatPacMoney(rules.maxSwayOffer, countryId)} (max ${rules.maxSwayOffersPerBill}/bill)`}
            />
            <PacKVRow
              label="Election ad cap"
              value={`${formatPacMoney(rules.perRaceSpendCap, countryId)}/race`}
            />
            {group.alignedSectorTypes.length > 0 && (
              <PacKVRow
                label="Aligned industries"
                value={group.alignedSectorTypes.map((sector) => policyAreaLabel(sector)).join(", ")}
                mono={false}
              />
            )}
          </dl>
        </div>
      </details>
    </div>
  );
}
