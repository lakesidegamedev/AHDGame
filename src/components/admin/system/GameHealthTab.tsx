"use client";

import dynamic from "next/dynamic";
import { useEffect, useState, useCallback } from "react";
import { GameHealthSummaryCards } from "./GameHealthSummaryCards";
import { GameHealthPopulationEconomy } from "./GameHealthPopulationEconomy";
import { GameHealthWarningsLog } from "./GameHealthWarningsLog";

const GameHealthTrendChart = dynamic(
  () => import("./GameHealthTrendChart").then((m) => ({ default: m.GameHealthTrendChart })),
  { ssr: false }
);
import { formatCount, formatScore } from "@/lib/ui/numbers";
import type { StorageHealth } from "@/lib/observability/storageHealth";
import type { ProcStatsSnapshot } from "@/lib/observability/procStats";
import type { GameHealthSnapshot } from "@/lib/db/types/gameHealthSnapshot";

export function GameHealthTab() {
  const [storage, setStorage] = useState<StorageHealth | null>(null);
  const [procStats, setProcStats] = useState<ProcStatsSnapshot | null>(null);
  const [latest, setLatest] = useState<GameHealthSnapshot | null>(null);
  const [snapshots, setSnapshots] = useState<GameHealthSnapshot[]>([]);
  const [cadence, setCadence] = useState(1);
  const [cadenceLoading, setCadenceLoading] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [latestRes, snapshotsRes, settingsRes, procStatsRes] = await Promise.all([
          fetch("/api/admin/health/snapshots/latest?storage=1"),
          fetch("/api/admin/health/snapshots?limit=48"),
          fetch("/api/admin/health/settings"),
          fetch("/api/admin/health/procstats"),
        ]);

        if (latestRes.ok) {
          const data = await latestRes.json();
          setLatest(data.snapshot);
          setStorage(data.storage);
        }
        if (snapshotsRes.ok) {
          const data = await snapshotsRes.json();
          setSnapshots(data.snapshots);
        }
        if (settingsRes.ok) {
          const data = await settingsRes.json();
          setCadence(data.integrityCheckCadenceTurns);
        }
        if (procStatsRes.ok) {
          const data = await procStatsRes.json();
          setProcStats(data);
        }
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const updateCadence = useCallback(async (newCadence: number) => {
    setCadenceLoading(true);
    try {
      const res = await fetch("/api/admin/health/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ integrityCheckCadenceTurns: newCadence }),
      });
      if (res.ok) {
        setCadence(newCadence);
      }
    } finally {
      setCadenceLoading(false);
    }
  }, []);

  if (loading) {
    return <p className="text-body text-muted">Loading game health data...</p>;
  }

  return (
    <div className="space-y-6">
      <GameHealthSummaryCards snapshot={latest} />
      <GameHealthPopulationEconomy snapshot={latest} />
      <GameHealthTrendChart snapshots={snapshots} />

      {procStats && (
        <section className="space-y-2 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Process memory (ProcStats)</h3>
            <span className="text-body-sm text-muted">
              Status: {procStats.budget.status} (target RSS {procStats.floor.targetRssMb} MiB)
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 text-body-sm sm:grid-cols-4">
            <div>
              <span className="text-muted">RSS:</span> {procStats.memory.rssMb} MiB
            </div>
            <div>
              <span className="text-muted">Heap used:</span> {procStats.memory.heapUsedMb} /{" "}
              {procStats.memory.heapSizeLimitMb} MiB ({procStats.memory.heapUsedPct}%)
            </div>
            <div>
              <span className="text-muted">External:</span> {procStats.memory.externalMb} MiB
            </div>
            <div>
              <span className="text-muted">Uptime:</span>{" "}
              {Math.round(procStats.runtime.uptimeSec / 60)}m
            </div>
          </div>
        </section>
      )}

      <div className="flex items-center gap-3 rounded-lg border border-border bg-card p-4 shadow-sm">
        <span className="text-body font-medium text-foreground">
          Data integrity check — Run every
        </span>
        <select
          value={cadence}
          onChange={(e) => updateCadence(Number(e.target.value))}
          disabled={cadenceLoading}
          className="rounded border border-border bg-background px-2 py-1 text-body"
        >
          {[1, 2, 4, 6, 12, 24, 48].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <span className="text-body text-muted">
          turn(s) — Last run: Turn {latest?.dataIntegrity?.lastCheckTurn ?? "—"}
        </span>
      </div>

      <section className="space-y-2 rounded-lg border border-border bg-card p-4">
        <h3 className="font-medium">Database storage</h3>
        <p className={storage?.mongoDisk.lowSpace ? "text-destructive" : "text-muted"}>
          {storage?.mongoDisk.freeMb == null
            ? "Mongo disk space unavailable"
            : `${formatCount(storage.mongoDisk.freeMb)} MiB free on the Mongo disk`}
        </p>
        {storage?.inventoryAvailable ? (
          <details>
            <summary className="cursor-pointer">Collection counts and storage</summary>
            <table className="mt-2 w-full text-left text-body">
              <thead>
                <tr>
                  <th>Collection</th>
                  <th>Documents</th>
                  <th>Storage (MiB)</th>
                </tr>
              </thead>
              <tbody>
                {storage.collections.map((row) => (
                  <tr
                    key={row.name}
                    className={row.overCount || row.overStorage ? "text-destructive" : undefined}
                  >
                    <th scope="row" className="font-normal">
                      {row.name}
                    </th>
                    <td>
                      {row.documentCount === null ? "Unavailable" : formatCount(row.documentCount)}
                    </td>
                    <td>{row.storageMb === null ? "Unavailable" : formatScore(row.storageMb)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ) : (
          <p className="text-muted">Collection statistics unavailable</p>
        )}
      </section>

      <GameHealthWarningsLog />
    </div>
  );
}
