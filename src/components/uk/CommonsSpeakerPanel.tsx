"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CommonsSpeakerCandidateResult } from "@/lib/countries/uk/speaker/rules";
import { apiErrorText } from "@/lib/errors/catalog";

interface SpeakerDisplay {
  speaker: { name: string } | null;
  phase: "nominations" | "voting" | "closed";
  canNominate: boolean;
  nominated: boolean;
  canVote: boolean;
  nominationEndsOnTurn?: number;
  votingEndsOnTurn?: number;
  myVote: string | null;
  candidates: (CommonsSpeakerCandidateResult & { name: string })[];
  lastResult: (CommonsSpeakerCandidateResult & { name?: string })[];
}

export function CommonsSpeakerPanel({ countryId }: { countryId: CountryId }) {
  const endpoint = `/api/country/${countryId.toLowerCase()}/legislature/presiding-officers?view=commons-election`;
  const [data, setData] = useState<SpeakerDisplay>();
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    fetch(endpoint, { signal: request.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Speaker election unavailable.");
        setData(await response.json());
      })
      .catch(() => {
        if (!request.signal.aborted) setError("Speaker election unavailable.");
      });
    return () => request.abort();
  }, [endpoint]);

  async function submit(action: { action: "nominate" } | { action: "vote"; candidateId: string }) {
    setSubmitting(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      });
      if (!response.ok) {
        setError(apiErrorText(await response.json(), "The Speaker election could not be updated."));
        return;
      }
      const refreshed = await fetch(endpoint);
      if (!refreshed.ok) throw new Error("Speaker election unavailable.");
      setData(await refreshed.json());
    } catch {
      setError("The Speaker election could not be refreshed.");
    } finally {
      setSubmitting(false);
    }
  }

  const results = data?.phase === "voting" ? data.candidates : data?.lastResult;
  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-card p-4">
      <h2 className="text-heading font-semibold text-foreground">
        Speaker of the House of Commons
      </h2>
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          {error}
        </p>
      )}
      {!data && !error && <p className="text-body-sm text-muted">Loading the Speaker election…</p>}
      {data && (
        <>
          <p className="text-body font-medium text-foreground">{data.speaker?.name ?? "Vacant"}</p>
          {data.phase === "nominations" && (
            <div className="space-y-2">
              <p className="text-body-sm text-muted">
                Nominations close on turn {data.nominationEndsOnTurn}. Voting closes on turn{" "}
                {data.votingEndsOnTurn}.
              </p>
              {data.canNominate && (
                <Button disabled={submitting} onClick={() => submit({ action: "nominate" })}>
                  Stand for Speaker
                </Button>
              )}
              {data.nominated && (
                <p className="text-body-sm text-muted">Your nomination is recorded.</p>
              )}
            </div>
          )}
          {data.phase === "voting" && (
            <p className="text-body-sm text-muted">
              Voting closes on turn {data.votingEndsOnTurn}.
            </p>
          )}
          {results && results.length > 0 && (
            <ul className="divide-y divide-card-border">
              {results.map((candidate) => (
                <li
                  key={candidate.memberId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div>
                    <p className="text-body font-medium text-foreground">
                      {candidate.name ?? "Former MP"}
                    </p>
                    <p className="text-body-sm text-muted">
                      {candidate.totalVotes} votes ({candidate.playerVotes} player,{" "}
                      {candidate.nonPlayerVotes} non-player)
                    </p>
                  </div>
                  {data.canVote && (
                    <Button
                      variant="secondary"
                      disabled={submitting || data.myVote === candidate.memberId}
                      onClick={() => submit({ action: "vote", candidateId: candidate.memberId })}
                    >
                      {data.myVote === candidate.memberId ? "Your vote" : "Vote"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
