"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { dispatchStatusMeta } from "@/components/legislature/dispatch/status";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  US_PRESIDENTIAL_AMENDMENT_METHODS,
  US_PRESIDENTIAL_AMENDMENT_TEXT,
  US_PRESIDENTIAL_METHOD_LABELS,
  type StateRatificationVote,
  type UsPresidentialAmendmentMethod,
  type UsPresidentialElectionMethod,
} from "@/lib/countries/us/elections/presidentialAmendment";

interface AmendmentOverview {
  method: UsPresidentialElectionMethod;
  proposals: {
    id: string;
    title: string;
    status: string;
    progress: {
      approved: number;
      rejected: number;
      pending: number;
      required: number;
      votingEndsOnTurn: number;
      stateVotes: { id: string; vote: StateRatificationVote | "pending" }[];
    } | null;
  }[];
}

export function PresidentialAmendmentPanel({
  chamber,
  canPropose,
  onProposed,
}: {
  chamber: "house" | "senate";
  canPropose: boolean;
  onProposed: () => void;
}) {
  const [data, setData] = useState<AmendmentOverview>();
  const [method, setMethod] = useState<UsPresidentialAmendmentMethod>("national_plurality");
  const [error, setError] = useState<string>();
  const [riskAcknowledgement, setRiskAcknowledgement] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function load(signal?: AbortSignal) {
    const response = await fetch("/api/congress/bills?view=presidential-amendments", { signal });
    if (!response.ok) throw new Error("Amendments unavailable.");
    const overview: AmendmentOverview | null = await response.json();
    if (
      !overview ||
      !Object.hasOwn(US_PRESIDENTIAL_METHOD_LABELS, overview.method) ||
      !Array.isArray(overview.proposals)
    ) {
      throw new Error("Amendments unavailable.");
    }
    if (!signal?.aborted) setData(overview);
  }

  useEffect(() => {
    const request = new AbortController();
    void load(request.signal).catch(() => {
      if (!request.signal.aborted) setError("Amendments unavailable.");
    });
    return () => request.abort();
  }, []);

  async function propose() {
    setSubmitting(true);
    setError(undefined);
    try {
      const request = await fetch("/api/congress/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `${US_PRESIDENTIAL_METHOD_LABELS[method]} amendment`,
          summary: US_PRESIDENTIAL_AMENDMENT_TEXT[method],
          chamber,
          category: "custom",
          provisions: [],
          confirmElectionRisk: riskAcknowledgement,
          usPresidentialAmendmentMethod: method,
        }),
      });
      if (!request.ok) {
        const problem = await request.json();
        setRiskAcknowledgement(problem.requiresElectionRiskConfirmation === true);
        setError(apiErrorText(problem, "The amendment could not be filed."));
        return;
      }
      setRiskAcknowledgement(false);
      onProposed();
      await load();
    } catch {
      setError("The amendment list could not be refreshed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <details className="rounded-xl border border-card-border bg-card px-4 py-3">
      <summary className="cursor-pointer text-body font-semibold text-foreground">
        Presidential election amendments
      </summary>
      <div className="mt-3 space-y-3">
        {data && (
          <p className="text-body-sm text-muted">
            Current method is {US_PRESIDENTIAL_METHOD_LABELS[data.method]}.
          </p>
        )}
        {error && (
          <p role="alert" className="text-body-sm text-danger">
            {error}
          </p>
        )}
        {canPropose && (
          <div className="space-y-2">
            <label
              className="block text-body-sm font-medium text-foreground"
              htmlFor="presidential-amendment"
            >
              Election method
            </label>
            <select
              id="presidential-amendment"
              className="rounded-md border border-card-border bg-background px-2 py-1 text-body-sm text-foreground"
              value={method}
              onChange={(event) => {
                const chosen = US_PRESIDENTIAL_AMENDMENT_METHODS.find(
                  (option) => option === event.target.value
                );
                if (chosen) setMethod(chosen);
                setRiskAcknowledgement(false);
                setError(undefined);
              }}
            >
              {US_PRESIDENTIAL_AMENDMENT_METHODS.map((option) => (
                <option key={option} value={option}>
                  {US_PRESIDENTIAL_METHOD_LABELS[option]}
                </option>
              ))}
            </select>
            <p className="text-body-sm text-muted">{US_PRESIDENTIAL_AMENDMENT_TEXT[method]}</p>
            <Button disabled={submitting || data?.method === method} onClick={propose}>
              {riskAcknowledgement ? "File amendment anyway" : "File amendment"}
            </Button>
          </div>
        )}
        {!!data?.proposals.length && (
          <ul className="divide-y divide-card-border">
            {data.proposals.map((proposal) => (
              <li key={proposal.id} className="space-y-1 py-2 text-body-sm">
                <Link className="font-medium text-primary" href={`/congress/bills/${proposal.id}`}>
                  {proposal.title}
                </Link>
                <p className="text-muted">{dispatchStatusMeta(proposal.status).label}</p>
                {proposal.progress && (
                  <details>
                    <summary className="cursor-pointer text-muted">
                      {proposal.progress.approved} of {proposal.progress.required} required
                      ratifications
                    </summary>
                    <p className="text-muted">
                      {proposal.progress.rejected} rejected, {proposal.progress.pending} pending
                    </p>
                    <ul className="grid gap-x-3 gap-y-1 sm:grid-cols-3">
                      {proposal.progress.stateVotes.map((vote) => (
                        <li key={vote.id}>
                          {vote.id} · {vote.vote}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
