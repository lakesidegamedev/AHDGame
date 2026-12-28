"use client";

import React from "react";
import { useTranslations } from "next-intl";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  DirectBallotCandidates,
  type DirectBallotActions,
  type DirectBallotCandidate,
} from "./DirectBallotCandidates";
import type { GeneralVotes } from "./ElectionDetailTypes";

/** Head-to-head view of a two-person presidential runoff. Candidates arrive sorted by votes. */
export function PresidentialRunoffPanel({
  candidates,
  tally,
  countryId,
  isEnded,
  ...actions
}: DirectBallotActions & {
  candidates: DirectBallotCandidate[];
  tally: Pick<GeneralVotes, "totalVotes">;
  countryId?: CountryId;
  isEnded: boolean;
}) {
  const t = useTranslations("elections.presidentialRunoff");
  const leader = candidates[0];
  const leaderVotes = leader ? (tally.totalVotes[leader.id] ?? 0) : 0;
  const margin = leaderVotes - (candidates[1] ? (tally.totalVotes[candidates[1].id] ?? 0) : 0);
  const status =
    !leader || leaderVotes === 0
      ? isEnded
        ? null
        : t("waiting")
      : isEnded
        ? t("winner", { name: leader.characterName })
        : margin > 0
          ? t("lead", { name: leader.characterName, votes: margin })
          : t("tied");

  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div>
        <h2 className="text-heading font-semibold">{t(isEnded ? "finalTitle" : "title")}</h2>
        <p className="mt-0.5 text-body-sm text-muted">{t("rules")}</p>
      </div>
      {status && <p className="font-medium">{status}</p>}
      <DirectBallotCandidates
        candidates={candidates}
        totalVotes={tally.totalVotes}
        countryId={countryId}
        winnerId={isEnded && leaderVotes > 0 ? leader?.id : null}
        {...actions}
      />
    </section>
  );
}
