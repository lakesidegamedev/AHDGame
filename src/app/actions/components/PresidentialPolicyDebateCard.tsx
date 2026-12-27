"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { apiErrorText } from "@/lib/errors/catalog";
import type {
  PresidentialDebateResponse,
  PresidentialPolicyDebatePhase,
} from "@/lib/debate/rules/presidentialPolicyDebates";
import { EventItem, EventOutcomeRow } from "./EventsPanel";

export type PolicyDebateView = {
  electionId: string;
  phase: PresidentialPolicyDebatePhase;
  currentTurn: number;
  opensTurn: number;
  closesTurn: number;
  canSubmit: boolean;
  response: PresidentialDebateResponse | null;
  delta: number | null;
};

export default function PresidentialPolicyDebateCard({ view }: { view: PolicyDebateView }) {
  const [economic, setEconomic] = useState(String(view.response?.economic ?? ""));
  const [social, setSocial] = useState(String(view.response?.social ?? ""));
  const [saved, setSaved] = useState(view.response !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const title =
    view.phase === "primary"
      ? "Presidential primary policy debate"
      : "General election policy debate";

  if (view.delta !== null) {
    const formatted = view.delta > 0 ? `+${view.delta}` : String(view.delta);
    return <EventOutcomeRow kind="debate" title={title} outcome={`${formatted} favorability`} />;
  }
  if (view.currentTurn >= view.closesTurn) return null;

  async function submit() {
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(
        `/api/debates/${view.electionId}/strategies?view=presidential-policy`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            phase: view.phase,
            economic: Number(economic),
            social: Number(social),
          }),
        }
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(apiErrorText(body, "Could not save your debate answers."));
      setSaved(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save your debate answers.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <EventItem
      kind="debate"
      status={view.canSubmit && !saved ? "decision" : "active"}
      tone="sky"
      title={title}
    >
      {view.canSubmit ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <p className="text-body-sm text-muted">Answers close on turn {view.closesTurn}.</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1 text-body-sm">
              Economic policy
              <select
                className="w-full rounded-md border border-card-border bg-background px-2 py-2"
                value={economic}
                disabled={busy}
                onChange={(event) => {
                  setEconomic(event.target.value);
                  setSaved(false);
                }}
                required
              >
                <option value="">Choose a position</option>
                <option value="-4">Expand public investment</option>
                <option value="0">Balance public and private investment</option>
                <option value="4">Favor private investment</option>
              </select>
            </label>
            <label className="grid gap-1 text-body-sm">
              Social policy
              <select
                className="w-full rounded-md border border-card-border bg-background px-2 py-2"
                value={social}
                disabled={busy}
                onChange={(event) => {
                  setSocial(event.target.value);
                  setSaved(false);
                }}
                required
              >
                <option value="">Choose a position</option>
                <option value="-4">Expand national protections</option>
                <option value="0">Keep current social policy</option>
                <option value="4">Give states more discretion</option>
              </select>
            </label>
          </div>
          <Button type="submit" disabled={busy || saved || economic === "" || social === ""}>
            Save debate answers
          </Button>
          {saved && (
            <p role="status" className="text-body-sm text-success">
              Answers saved.
            </p>
          )}
          {error && (
            <p role="alert" className="text-body-sm text-error">
              {error}
            </p>
          )}
        </form>
      ) : (
        <p className="text-body-sm text-muted">Opens on turn {view.opensTurn}.</p>
      )}
    </EventItem>
  );
}
