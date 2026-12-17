// Simplified NPP economy panel for the NPP Management tab.
// The full-featured version with per-NPP CRUD, country breakdown, AP histogram,
// and party filters lives in components/admin/economy/NppEconomyAdminPanel.tsx
// (Economy tab → NPP Economy sub-tab).
"use client";

import { formatMoney } from "@/lib/ui/numbers";
import { formatFundsCompact1dp } from "@/lib/utils/formattersCore";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useCallback } from "react";

interface NppEconomyStats {
  enabled: boolean;
  currentTurn: number;
  nextProcessingTurn: number;
  stats: {
    totalNpps: number;
    nppsWithFunds: number;
    totalFunds: number;
    totalActionPoints: number;
    avgDonorBaseLevel: number;
  };
}

export function NppEconomyPanel() {
  const [data, setData] = useState<NppEconomyStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/npp/economy");
      if (!res.ok) {
        const json = await res.json();
        setError(apiErrorText(json, "Failed to load NPP economy stats"));
        return;
      }
      const json = await res.json();
      setData(json);
      setError(null);
    } catch {
      setError("Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleToggle = async (enable: boolean) => {
    setToggling(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/npp/economy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: enable }),
      });
      if (!res.ok) {
        const json = await res.json();
        setError(apiErrorText(json, "Failed to update NPP economy status"));
        return;
      }
      await fetchData();
    } catch {
      setError("Network error");
    } finally {
      setToggling(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
        <div className="flex items-center gap-2">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <span className="text-body text-muted">Loading NPP economy stats...</span>
        </div>
      </div>
    );
  }

  const isEnabled = data?.enabled ?? false;

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-body-lg">NPP action economy</h3>
        <span
          className="rounded-full px-2.5 py-1 text-body-sm font-semibold uppercase tracking-wider"
          style={{
            background: isEnabled ? "rgba(34, 197, 94, 0.15)" : "rgba(107, 107, 122, 0.15)",
            color: isEnabled ? "var(--success)" : "var(--muted)",
          }}
        >
          {isEnabled ? "Enabled" : "Disabled"}
        </span>
      </div>

      {/* Toggle buttons */}
      <div className="flex gap-2">
        <button
          onClick={() => handleToggle(false)}
          disabled={toggling || !isEnabled}
          className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-body-sm font-medium text-error transition-colors hover:bg-error/20 disabled:opacity-40"
        >
          {toggling && !isEnabled ? "Updating..." : "Disable"}
        </button>
        <button
          onClick={() => handleToggle(true)}
          disabled={toggling || isEnabled}
          className="rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-body-sm font-medium text-success transition-colors hover:bg-success/20 disabled:opacity-40"
        >
          {toggling && isEnabled ? "Updating..." : "Enable"}
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-error/30 bg-error/10 p-2 text-body-sm text-error">
          {error}
        </div>
      )}

      {/* Key Stats */}
      {data && (
        <div className="space-y-2">
          <p className="text-body-sm font-medium text-muted">Key stats</p>
          <div className="rounded-lg border border-card-border bg-background divide-y divide-card-border/50">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">Total NPPs</span>
              <span className="text-body-sm font-medium tabular-nums">
                {data.stats.totalNpps.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">NPPs with funds</span>
              <span className="text-body-sm font-medium tabular-nums">
                {data.stats.nppsWithFunds.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">Total NPP funds</span>
              <span className="text-body-sm font-medium tabular-nums">
                {Math.abs(data.stats.totalFunds) >= 1_000
                  ? formatFundsCompact1dp(data.stats.totalFunds)
                  : formatMoney(data.stats.totalFunds)}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">Action points pooled</span>
              <span className="text-body-sm font-medium tabular-nums">
                {data.stats.totalActionPoints.toLocaleString()}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">Avg donor base level</span>
              <span className="text-body-sm font-medium tabular-nums">
                {data.stats.avgDonorBaseLevel.toFixed(1)}
              </span>
            </div>
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-body-sm text-muted">Next action processing</span>
              <span className="text-body-sm font-medium tabular-nums">
                Turn {data.nextProcessingTurn}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
