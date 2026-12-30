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
export function RussianPresidentialResultPanel({
  candidates,
  tally,
  countryId,
  ...actions
}: DirectBallotActions & {
  candidates: DirectBallotCandidate[];
  tally: GeneralVotes;
  countryId?: CountryId;
}) {
  const t = useTranslations("elections.russianPresidential");
  const result = tally.russianPresidentialResult;
  const winner =
    result?.outcome === "won" ? candidates.find((c) => c.id === result.winnerCandidateId) : null;
  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <h2 className="text-heading font-semibold">{t("title")}</h2>
      <p>
        {winner
          ? t("winner", { name: winner.characterName })
          : t(
              result?.outcome === "runoff"
                ? "runoff"
                : result?.outcome === "repeat"
                  ? "repeat"
                  : "counting"
            )}
      </p>
      {result && (
        <p className="text-body text-muted">
          {t("participation", {
            participants: result.participants,
            registered: result.registeredVoters,
          })}
        </p>
      )}
      <p className="text-body text-muted">{t("rules")}</p>
      <DirectBallotCandidates
        candidates={candidates}
        totalVotes={tally.totalVotes}
        countryId={countryId}
        winnerId={winner?.id}
        {...actions}
      />
    </section>
  );
}
