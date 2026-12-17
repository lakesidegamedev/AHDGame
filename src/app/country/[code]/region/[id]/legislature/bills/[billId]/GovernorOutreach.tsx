"use client";

import { useState, type FormEvent } from "react";
import type { StateBillDetail } from "@/lib/legislature/dto/stateBillDetail";
import type { OutreachDirection } from "@/lib/governorOffice/legislation/rules/outreach";

export function GovernorOutreachForm({
  options,
  onSubmit,
  busy,
}: {
  options: NonNullable<StateBillDetail["governorOutreachOptions"]>;
  onSubmit: (nppId: string, direction: OutreachDirection) => void;
  busy: boolean;
}) {
  const [candidateId, setCandidateId] = useState("");
  const [direction, setDirection] = useState<OutreachDirection>("for");
  const candidate = options.candidates.find(({ id }) => id === candidateId);
  const hasActions = options.availableActions >= options.cost;
  const canSubmit = Boolean(candidate && candidate.vote !== direction && hasActions && !busy);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (candidate && canSubmit) onSubmit(candidate.id, direction);
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-card-border bg-card p-5">
      <h2 className="font-semibold text-foreground">Governor outreach</h2>
      <p className="text-body-sm text-muted">
        Ask one non-player legislator to reconsider or take a position on this bill. The office can
        try once per bill.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-body-sm">
          <span>Legislator</span>
          <select
            value={candidateId}
            onChange={(event) => {
              const next = options.candidates.find(({ id }) => id === event.target.value);
              setCandidateId(event.target.value);
              setDirection(next?.vote === "for" ? "against" : "for");
            }}
            className="block w-full rounded-md border border-card-border bg-background px-3 py-2"
            required
            disabled={busy}
          >
            <option value="">Choose a legislator</option>
            {options.candidates.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-body-sm">
          <span>Request</span>
          <select
            value={direction}
            onChange={(event) => setDirection(event.target.value === "against" ? "against" : "for")}
            className="block w-full rounded-md border border-card-border bg-background px-3 py-2"
            disabled={busy}
          >
            <option value="for" disabled={candidate?.vote === "for"}>
              Vote for the bill
            </option>
            <option value="against" disabled={candidate?.vote === "against"}>
              Vote against the bill
            </option>
          </select>
        </label>
      </div>
      {candidate ? (
        <p className="text-body-sm text-muted">
          {candidate.chance}% chance of persuasion
          {candidate.vote ? ` · Current vote ${candidate.vote}` : ""}
        </p>
      ) : null}
      {!hasActions && (
        <p className="text-body-sm text-muted">The office has insufficient action points.</p>
      )}
      <button
        type="submit"
        disabled={!canSubmit}
        className="rounded-md bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground disabled:opacity-50"
      >
        Contact legislator · {options.cost} office action points
      </button>
    </form>
  );
}

export function GovernorOutreachResult({
  outreach,
}: {
  outreach: NonNullable<StateBillDetail["governorOutreach"]>;
}) {
  return (
    <section className="rounded-xl border border-card-border bg-card p-5">
      <h2 className="font-semibold text-foreground">Governor outreach</h2>
      <p className="mt-2 text-body-sm text-muted">
        {outreach.governorName} asked {outreach.nppName} to vote {outreach.direction} the bill.{" "}
        {outreach.persuaded ? "The legislator agreed." : "The legislator declined."}
      </p>
    </section>
  );
}
