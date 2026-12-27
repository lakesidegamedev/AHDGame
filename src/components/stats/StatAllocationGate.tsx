"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { fetchJson } from "@/lib/observability/fetchJson";
import { Button } from "@/components/ui/Button";
import { defaultStatBuild, pointsRemaining } from "./statBuild";
import type { CharacterStats } from "@/lib/stats/statsConstants";
import { apiErrorText } from "@/lib/errors/catalog";

// The allocator UI only renders for a character that predates the stat system.
// Most page loads never see it, so it stays out of the first-load chunk.
const StatPointAllocator = dynamic(
  () => import("./StatPointAllocator").then((module) => module.StatPointAllocator),
  { ssr: false }
);

/**
 * Global blocking gate for grandfathered characters. When the active character
 * predates the stat system (`needsStatAllocation`), this overlays a one-time
 * allocation modal pre-filled with a career-derived suggested build. Players
 * may either confirm a legal 28-point spread or dismiss to allocate later —
 * dismissing surfaces a persistent "return to stats" banner on the profile.
 */
export function StatAllocationGate() {
  const { user, refetch } = useAuthMe();
  const needs = !!user?.character?.needsStatAllocation;

  const [stats, setStats] = useState<CharacterStats>(defaultStatBuild());
  const [loadingSuggestion, setLoadingSuggestion] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!needs) return;
    let active = true;
    setLoadingSuggestion(true);
    fetchJson<{ suggestion?: CharacterStats }>("/api/character/allocate-stats", {
      credentials: "same-origin",
      cache: "no-store",
      feature: "stat-allocation-suggestion",
    })
      .then((d) => {
        if (active && d?.suggestion) setStats(d.suggestion);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingSuggestion(false);
      });
    return () => {
      active = false;
    };
  }, [needs]);

  if (!needs || done) return null;

  const remaining = pointsRemaining(stats);

  const submit = async () => {
    if (remaining !== 0 || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await fetch("/api/character/allocate-stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stats }),
        credentials: "same-origin",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(apiErrorText(d, "Failed to save your stats. Please try again."));
      }
      setDone(true);
      refetch(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save your stats.");
      setSubmitting(false);
    }
  };

  const dismiss = async () => {
    if (dismissing || submitting) return;
    setDismissing(true);
    setError("");
    try {
      const res = await fetch("/api/character/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ statAllocationDismissed: true }),
        credentials: "same-origin",
      });
      if (!res.ok) throw new Error("Failed to dismiss. Please try again.");
      setDone(true);
      refetch(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to dismiss.");
      setDismissing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex items-start justify-center overflow-y-auto p-4 py-8"
      role="dialog"
      aria-modal
    >
      <div
        className="absolute inset-0 backdrop-blur-[2px]"
        style={{ background: "var(--modal-backdrop)" }}
      />
      <div className="relative z-10 w-full max-w-lg rounded-xl border border-card-border bg-card shadow-2xl">
        <div className="relative px-5 pt-5 pb-4">
          <h2 className="text-heading font-semibold text-foreground">Allocate your stats</h2>
          <p className="mt-1 text-body-sm text-muted">
            Your politician has earned a stat sheet. We&apos;ve suggested a build from your career —
            rearrange it however you like, then lock it in. This is a one-time choice.
          </p>
        </div>

        <div className="px-5 pb-5">
          {loadingSuggestion ? (
            <div className="flex items-center justify-center py-10">
              <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            </div>
          ) : (
            <>
              <StatPointAllocator value={stats} onChange={setStats} />

              {error && (
                <p className="mt-3 rounded-lg border border-error/30 bg-error/5 px-3 py-2 text-body-sm text-error">
                  {error}
                </p>
              )}

              <div className="mt-4 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={dismiss}
                  disabled={dismissing || submitting}
                  className="text-body-sm text-muted transition-colors hover:text-foreground disabled:opacity-50"
                >
                  {dismissing ? "Dismissing…" : "Maybe later"}
                </button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={submit}
                  disabled={remaining !== 0}
                  isLoading={submitting}
                  className="min-w-[160px]"
                >
                  {remaining === 0 ? "Lock in stats" : `${remaining} points left`}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
