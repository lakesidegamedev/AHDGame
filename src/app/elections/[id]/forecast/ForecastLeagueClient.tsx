"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatScore } from "@/lib/ui/numbers";

interface Candidate {
  id: string;
  name: string;
  party: string;
}

interface Standing {
  characterId: string;
  name: string;
  races: number;
  averageBrier: number;
  bestBrier: number;
}

interface ForecastState {
  candidates: Candidate[];
  locked: boolean;
  entries: number;
  winnerId: string | null;
  myForecast: Record<string, number> | null;
  leaderboard: Standing[];
}

export function ForecastLeagueClient({ electionId }: { electionId: string }) {
  const { showToast } = useToast();
  const [state, setState] = useState<ForecastState | null>(null);
  const [values, setValues] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/elections/${electionId}/forecast`, { cache: "no-store" });
    if (!response.ok) return;
    const json = (await response.json()) as ForecastState;
    setState(json);
    setValues(json.myForecast ?? {});
  }, [electionId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial league load
    void load();
  }, [load]);

  async function submit() {
    setBusy(true);
    try {
      const response = await fetch(`/api/elections/${electionId}/forecast`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ probabilities: values }),
      });
      const json = await response.json();
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not submit the forecast"), "error");
        return;
      }
      setValues((json as ForecastState).myForecast ?? values);
      await load();
      showToast("Forecast submitted", "success");
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setBusy(false);
    }
  }

  if (!state) {
    return <p className="text-body-sm text-muted">Loading the forecast league...</p>;
  }

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="text-body-lg font-semibold text-foreground">Forecast league</h2>
        <p className="mt-1 text-body-sm text-muted">
          Name a chance for each candidate. Scores use a multi-class Brier over the full field, so
          the whole distribution matters, not just the name you put first. Free to enter and it
          never changes the result. The results feed on this page is a simulated call model, not a
          raw vote count.
        </p>
        <div className="mt-4 space-y-2">
          {state.candidates.map((candidate) => (
            <label key={candidate.id} className="flex items-center gap-3 text-body-sm">
              <span className="min-w-0 flex-1 truncate text-foreground">
                {candidate.name} <span className="text-muted">({candidate.party})</span>
              </span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                disabled={state.locked}
                value={Math.round((values[candidate.id] ?? 0) * 100)}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [candidate.id]:
                      Math.max(0, Math.min(100, Number(event.target.value) || 0)) / 100,
                  }))
                }
                className="w-20 rounded border border-card-border bg-background px-2 py-1 text-right text-foreground"
                aria-label={`${candidate.name} chance`}
              />
              <span className="text-muted">%</span>
            </label>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            disabled={busy || state.locked}
            onClick={() => void submit()}
            className="rounded-md bg-primary px-3 py-1.5 text-body-sm text-primary-foreground disabled:opacity-50"
          >
            {state.myForecast ? "Update forecast" : "Submit forecast"}
          </button>
          <span className="text-body-sm text-muted">
            {state.locked
              ? "Forecasts are locked."
              : `${state.entries} ${state.entries === 1 ? "entry" : "entries"} so far.`}
          </span>
        </div>
      </section>

      <section className="rounded-xl border border-card-border bg-card p-4">
        <h3 className="text-body-lg font-semibold text-foreground">League table</h3>
        {state.winnerId ? (
          <p className="text-body-sm text-muted">Scored against the certified result.</p>
        ) : (
          <p className="text-body-sm text-muted">
            The table is scored once the race result is certified. Lower is better.
          </p>
        )}
        {state.leaderboard.length === 0 ? (
          <p className="mt-3 text-body-sm text-muted">No scored forecasts yet.</p>
        ) : (
          <ol className="mt-3 divide-y divide-card-border">
            {state.leaderboard.map((row, index) => (
              <li key={row.characterId} className="flex items-center justify-between gap-3 py-2">
                <span className="text-body-sm text-foreground">
                  {index + 1}. {row.name}
                </span>
                <span className="tabular text-body-sm text-muted">
                  {formatScore(row.averageBrier, 3)} avg · {row.races}{" "}
                  {row.races === 1 ? "race" : "races"}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
