"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";

type Stance = "for" | "against" | "undecided";

interface PledgeState {
  tally: { for: number; against: number; undecided: number; total: number };
  broken: { characterId: string; stance: Stance; vote: string }[];
  myPledge: Stance | null;
  open: boolean;
}

const EMPTY: PledgeState = {
  tally: { for: 0, against: 0, undecided: 0, total: 0 },
  broken: [],
  myPledge: null,
  open: true,
};

/** Public information only: a pledge never writes or binds the vote. */
export function BillPledgePanel({ billId }: { billId: string }) {
  const { showToast } = useToast();
  const [state, setState] = useState<PledgeState>(EMPTY);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/congress/bills/${billId}/pledge`, { cache: "no-store" });
      if (response.ok) setState((await response.json()) as PledgeState);
    } catch {
      // The panel is supplementary; a failed read leaves it empty.
    }
  }, [billId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial public tally load
    void load();
  }, [load]);

  async function pledge(stance: Stance) {
    setBusy(true);
    try {
      const response = await fetch(`/api/congress/bills/${billId}/pledge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stance }),
      });
      const json = await response.json();
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not record the pledge"), "error");
        return;
      }
      setState(json as PledgeState);
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-card-border bg-card p-4" aria-label="Vote pledges">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-body-lg font-semibold text-foreground">Public vote pledges</h2>
        <span className="text-body-sm text-muted">
          {state.tally.total} pledged · {state.tally.for} for · {state.tally.against} against ·{" "}
          {state.tally.undecided} undecided
        </span>
      </div>
      <p className="mt-1 text-body-sm text-muted">
        A pledge is public information. It does not change or bind your vote.
      </p>
      {state.open && (
        <div className="mt-3 flex flex-wrap gap-2">
          {(["for", "against", "undecided"] as const).map((stance) => (
            <button
              key={stance}
              type="button"
              disabled={busy}
              onClick={() => void pledge(stance)}
              className={`rounded-md border px-3 py-1.5 text-body-sm ${
                state.myPledge === stance
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-card-border text-foreground hover:border-foreground"
              }`}
            >
              {stance === "for"
                ? "Pledge for"
                : stance === "against"
                  ? "Pledge against"
                  : "Undecided"}
            </button>
          ))}
        </div>
      )}
      {state.broken.length > 0 && (
        <div className="mt-3 rounded-lg border border-card-border/70 p-2">
          <div className="text-body-sm font-medium text-foreground">Broken pledges</div>
          <ul className="mt-1 space-y-1 text-body-sm text-muted">
            {state.broken.map((row) => (
              <li key={row.characterId}>
                Pledged {row.stance}, voted {row.vote}.
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
