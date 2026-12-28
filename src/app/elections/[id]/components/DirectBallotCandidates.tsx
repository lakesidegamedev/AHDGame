"use client";

import React from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Avatar } from "@/components/Avatar";
import { PartyLogo } from "@/components/PartyLogo";
import { formatPercent } from "@/lib/ui/numbers";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CandidateDetail } from "./ElectionDetailTypes";

export type DirectBallotCandidate = Pick<CandidateDetail, "id" | "characterName" | "partyName"> &
  Partial<CandidateDetail>;

export interface DirectBallotActions {
  canEndorse?: boolean;
  endorsedCandidateId?: string | null;
  endorsing?: boolean;
  onEndorse?: (id: string) => void;
  canSupport?: boolean;
  supporting?: boolean;
  onSupport?: (campaignId: string) => void;
}

const FALLBACK_COLOR = "#9CA3AF";

const colorOf = (candidate: DirectBallotCandidate) =>
  candidate.campaignColor || candidate.partyColor || FALLBACK_COLOR;

function profileHref(candidate: DirectBallotCandidate): string | null {
  if (candidate.isNPP) return candidate.nppId ? `/politicians/npp/${candidate.nppId}` : null;
  return candidate.characterId ? `/character/${candidate.characterId}` : null;
}

/** Portrait, party, share and actions for each name on a nationwide presidential ballot. */
export function DirectBallotCandidates({
  candidates,
  totalVotes,
  countryId,
  winnerId = null,
  canEndorse = false,
  endorsedCandidateId,
  endorsing = false,
  onEndorse,
  canSupport = false,
  supporting = false,
  onSupport,
}: DirectBallotActions & {
  candidates: DirectBallotCandidate[];
  totalVotes: Record<string, number>;
  countryId?: CountryId;
  winnerId?: string | null;
}) {
  const t = useTranslations("elections.russianPresidential");
  const votesOf = (id: string) => totalVotes[id] ?? 0;
  const total = candidates.reduce((sum, candidate) => sum + votesOf(candidate.id), 0);
  const shareOf = (id: string) => (total > 0 ? (votesOf(id) / total) * 100 : 0);

  return (
    <div className="space-y-4">
      {total > 0 && (
        <div className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-card-elevated" aria-hidden>
          {candidates.map((candidate) => (
            <div
              key={candidate.id}
              style={{ width: `${shareOf(candidate.id)}%`, backgroundColor: colorOf(candidate) }}
            />
          ))}
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {candidates.map((candidate) => {
          const href = profileHref(candidate);
          const endorsed = endorsedCandidateId === candidate.id;
          const showEndorse = canEndorse && onEndorse && !candidate.isYou;
          const showSupport = canSupport && candidate.campaignId && onSupport;
          return (
            <li
              key={candidate.id}
              className="flex flex-col gap-4 rounded-xl border border-card-border bg-card-elevated p-4"
              style={{ borderTopColor: colorOf(candidate), borderTopWidth: 3 }}
            >
              <div className="flex items-center gap-3">
                <Avatar
                  url={candidate.avatarUrl}
                  name={candidate.characterName}
                  size="h-16 w-16"
                  initialClassName="text-heading"
                  borderKey={candidate.borderKey}
                  tintColor={candidate.tintColor}
                />
                <div className="min-w-0 flex-1">
                  <p className="break-words font-semibold">
                    {href ? (
                      <Link href={href} className="hover:text-primary hover:underline">
                        {candidate.characterName}
                      </Link>
                    ) : (
                      candidate.characterName
                    )}
                  </p>
                  <div className="mt-0.5 flex items-center gap-1.5 text-body-sm text-muted">
                    <PartyLogo
                      partyId={candidate.party}
                      partyColor={candidate.partyColor || FALLBACK_COLOR}
                      size="h-4 w-4"
                      countryId={countryId}
                    />
                    <span className="truncate">{candidate.partyName}</span>
                  </div>
                  {candidate.runningMateName && (
                    <p className="text-body-sm text-muted">
                      {t("runningMate", { name: candidate.runningMateName })}
                    </p>
                  )}
                  {winnerId === candidate.id && (
                    <span className="mt-1 inline-block rounded bg-success/15 px-1.5 py-0.5 text-body-sm font-medium text-success">
                      {t("winnerTag")}
                    </span>
                  )}
                </div>
              </div>
              <div>
                <p className="text-display font-bold tabular-nums">
                  {formatPercent(shareOf(candidate.id))}
                </p>
                <p className="text-body-sm tabular-nums text-muted">
                  {t("voteCount", { votes: votesOf(candidate.id) })}
                </p>
              </div>
              {(showEndorse || showSupport) && (
                <div className="mt-auto flex flex-wrap gap-2">
                  {showEndorse && (
                    <button
                      type="button"
                      disabled={endorsing}
                      aria-pressed={endorsed}
                      onClick={() => onEndorse(candidate.id)}
                      className={`rounded-lg border px-3 py-2 text-body-sm font-medium transition-colors disabled:opacity-50 ${
                        endorsed
                          ? "border-primary bg-primary/10 text-primary hover:bg-primary/15"
                          : "border-muted/50 text-foreground hover:border-primary hover:text-primary"
                      }`}
                    >
                      {t(endorsed ? "withdrawEndorsement" : "endorse")}
                    </button>
                  )}
                  {showSupport && (
                    <button
                      type="button"
                      disabled={supporting}
                      onClick={() => onSupport(candidate.campaignId!)}
                      className="rounded-lg bg-primary px-3 py-2 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted"
                    >
                      {t("supportCampaign")}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
