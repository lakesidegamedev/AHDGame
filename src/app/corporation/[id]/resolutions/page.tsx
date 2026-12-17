"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount } from "@/lib/ui/numbers";
import {
  RESOLUTION_KINDS,
  resolutionKindLabel,
  type ResolutionKind,
} from "@/lib/corporations/resolutions/rules";

interface Resolution {
  id: string;
  title: string;
  kind: ResolutionKind;
  kindLabel: string;
  proposerName: string;
  opensTurn?: number;
  openedTurn: number;
  closesTurn: number;
  open: boolean;
  outcome: "open" | "passed" | "failed";
  tally: {
    yes: number;
    no: number;
    eligibleShares: number;
    castShares: number;
    quorumMet: boolean;
  };
}

export default function ResolutionsPage() {
  const params = useParams<{ id: string }>();
  const corporationId = typeof params?.id === "string" ? params.id : "";
  const { showToast } = useToast();
  const [resolutions, setResolutions] = useState<Resolution[]>([]);
  const [kind, setKind] = useState<ResolutionKind>("dividend");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!corporationId) return;
    const response = await fetch(`/api/corporations/${corporationId}/resolutions`, {
      cache: "no-store",
    });
    if (response.ok) {
      setResolutions(((await response.json()) as { resolutions: Resolution[] }).resolutions);
    }
  }, [corporationId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial resolution load
    void load();
  }, [load]);

  async function propose() {
    setBusy(true);
    try {
      const response = await fetch(`/api/corporations/${corporationId}/resolutions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, title }),
      });
      const json = await response.json();
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not open the resolution"), "error");
        return;
      }
      setTitle("");
      await load();
      showToast("Resolution opened", "success");
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setBusy(false);
    }
  }

  async function vote(resolutionId: string, value: "yes" | "no") {
    const response = await fetch(
      `/api/corporations/${corporationId}/resolutions/${resolutionId}/vote`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote: value }),
      }
    );
    const json = await response.json();
    if (!response.ok) {
      showToast(apiErrorText(json, "Could not record the vote"), "error");
      return;
    }
    await load();
  }

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
      <header>
        <h1 className="text-display-sm font-semibold text-foreground">Shareholder resolutions</h1>
        <p className="mt-1 text-body-sm text-muted">
          Advisory only. A passed resolution changes no cash, shares or office. Votes are weighted
          by shares held when the resolution opened; there are no proxies.
        </p>
      </header>

      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="text-body-lg font-semibold text-foreground">Propose a resolution</h2>
        <div className="mt-3 flex flex-wrap gap-2">
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as ResolutionKind)}
            className="rounded border border-card-border bg-background px-2 py-1.5 text-body-sm text-foreground"
            aria-label="Resolution kind"
          >
            {RESOLUTION_KINDS.map((id) => (
              <option key={id} value={id}>
                {resolutionKindLabel(id)}
              </option>
            ))}
          </select>
          <input
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="What the board should consider"
            className="min-w-[16rem] flex-1 rounded border border-card-border bg-background px-2 py-1.5 text-body-sm text-foreground"
            aria-label="Resolution title"
          />
          <button
            type="button"
            disabled={busy || title.trim().length < 8}
            onClick={() => void propose()}
            className="rounded-md bg-primary px-3 py-1.5 text-body-sm text-primary-foreground disabled:opacity-50"
          >
            Open resolution
          </button>
        </div>
      </section>

      <section className="space-y-3">
        {resolutions.length === 0 && (
          <p className="text-body-sm text-muted">No shareholder resolutions yet.</p>
        )}
        {resolutions.map((resolution) => {
          const pct =
            resolution.tally.eligibleShares > 0
              ? Math.round((resolution.tally.castShares / resolution.tally.eligibleShares) * 100)
              : 0;
          return (
            <article
              key={resolution.id}
              className="rounded-xl border border-card-border bg-card p-4"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-body-lg font-semibold text-foreground">{resolution.title}</h3>
                <span className="text-body-sm uppercase tracking-wide text-muted">
                  {resolution.outcome}
                </span>
              </div>
              <p className="text-body-sm text-muted">
                {resolution.kindLabel} · proposed by {resolution.proposerName} · closes turn{" "}
                {resolution.closesTurn}
              </p>
              <div className="mt-2 flex flex-wrap gap-4 text-body-sm text-muted">
                <span>{formatCount(resolution.tally.yes)} yes</span>
                <span>{formatCount(resolution.tally.no)} no</span>
                <span>{pct}% of eligible shares voted</span>
                <span>{resolution.tally.quorumMet ? "Quorum met" : "Quorum not met"}</span>
              </div>
              {resolution.open && (
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => void vote(resolution.id, "yes")}
                    className="rounded-md border border-card-border px-3 py-1 text-body-sm text-foreground"
                  >
                    Vote yes
                  </button>
                  <button
                    type="button"
                    onClick={() => void vote(resolution.id, "no")}
                    className="rounded-md border border-card-border px-3 py-1 text-body-sm text-foreground"
                  >
                    Vote no
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </section>
    </main>
  );
}
