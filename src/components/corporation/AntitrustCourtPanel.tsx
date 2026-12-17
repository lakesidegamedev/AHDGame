"use client";

import { useState } from "react";
import { formatShares } from "@/lib/ui/numbers";

export interface CourtAntitrustPair {
  respondentId: string;
  respondentName: string;
  targetId: string;
  targetName: string;
}

export interface CourtAntitrustCaseView extends CourtAntitrustPair {
  id: string;
  decideByTurn: number;
  status: "pending" | "dismissed" | "ordered" | "enforced";
  votingOpen: boolean;
  tally?: { order: number; dismiss: number };
  sharesDivested?: number;
  myVote?: "order" | "dismiss";
}

export function AntitrustCourtPanel({
  eligiblePairs,
  cases,
  canFile,
  canVote,
  onFile,
  onVote,
}: {
  eligiblePairs: readonly CourtAntitrustPair[];
  cases: readonly CourtAntitrustCaseView[];
  canFile: boolean;
  canVote: boolean;
  onFile: (pair: CourtAntitrustPair) => Promise<void>;
  onVote: (caseId: string, vote: "order" | "dismiss") => Promise<void>;
}) {
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const pair = eligiblePairs.find((p) => `${p.respondentId}:${p.targetId}` === selected);
  return (
    <section aria-label="Corporate antitrust cases" className="space-y-4">
      <h2 className="text-heading font-semibold">Corporate antitrust cases</h2>
      {canFile && (
        <div className="space-y-2">
          <label htmlFor="antitrust-pair" className="block text-body-sm">
            Company and holding
          </label>
          <select
            id="antitrust-pair"
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
            className="w-full rounded border border-card-border bg-card p-2 text-body"
          >
            <option value="">Select a holding</option>
            {eligiblePairs.map((item) => (
              <option
                key={`${item.respondentId}:${item.targetId}`}
                value={`${item.respondentId}:${item.targetId}`}
              >
                {item.respondentName} owns shares in {item.targetName}
              </option>
            ))}
          </select>
          <p className="text-body-sm text-muted">
            The Supreme Court will vote on an order to dispose of this holding.
          </p>
          <button
            type="button"
            disabled={!pair || busy}
            onClick={() => pair && void run(() => onFile(pair))}
            className="rounded bg-primary px-3 py-2 text-body-sm text-white disabled:opacity-50"
          >
            File case
          </button>
        </div>
      )}
      {cases.length === 0 && <p className="text-body-sm text-muted">No corporate cases.</p>}
      {cases.map((item) => (
        <div key={item.id} className="rounded border border-card-border bg-card p-3">
          <p className="font-semibold">
            {item.respondentName} / {item.targetName}
          </p>
          <p className="text-body-sm text-muted">
            {item.status === "pending" && `Voting closes on turn ${item.decideByTurn}.`}
            {item.status === "dismissed" && "Case dismissed."}
            {item.status === "ordered" && "Divestiture ordered. Sale pending."}
            {item.status === "enforced" &&
              (item.sharesDivested
                ? `${formatShares(item.sharesDivested)} shares divested.`
                : "Order satisfied. No shares remained to sell.")}
            {item.tally &&
              ` ${item.tally.order} for divestiture, ${item.tally.dismiss} for dismissal.`}
          </p>
          {item.myVote && <p className="text-body-sm">Your vote: {item.myVote}</p>}
          {canVote && item.votingOpen && (
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => onVote(item.id, "order"))}
                className="rounded border border-card-border px-3 py-2 text-body-sm disabled:opacity-50"
              >
                Order disposal
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => onVote(item.id, "dismiss"))}
                className="rounded border border-card-border px-3 py-2 text-body-sm disabled:opacity-50"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      ))}
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}
