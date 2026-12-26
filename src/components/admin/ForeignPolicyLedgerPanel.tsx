"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useCallback, useEffect, useState } from "react";

interface CountRow {
  key: string;
  count: number;
}

interface CountryRow {
  countryId: string;
  decisions: number;
  acted: number;
  rejected: number;
  noAction: number;
}

interface EvilKeirConfigView {
  enabled: boolean;
  mode: "off" | "shadow" | "active";
  aggression: "cautious" | "opportunistic" | "hawkish";
  countries: string[];
  dailyActionCap: number;
  nukeLockoutTurn: number;
}

interface EvilKeirAuditRow {
  countryId: string;
  turn: number;
  action: string;
  status: string;
  modelUsed: string | null;
  fallbackUsed: boolean;
  guardrailBlockReason: string | null;
}

interface LedgerResponse {
  currentTurn: number;
  fromTurn: number;
  throughTurn: number;
  documentLimitReached: boolean;
  rollout: { mode: string; stage: string };
  evilKeirConfig?: EvilKeirConfigView;
  evilKeirAudit?: { updatedBy: string | null; updatedAt: string | null };
  summary: {
    totals: {
      decisions: number;
      acted: number;
      rejected: number;
      noAction: number;
      pendingClaims: number;
      vetoes: number;
      warEntries: number;
    };
    countries: CountryRow[];
    actionMix: CountRow[];
    targets: CountRow[];
    rejectionReasons: CountRow[];
    evilKeir?: {
      decisions: number;
      acted: number;
      blocked: number;
      shadowPlanned: number;
      countries: string[];
      recent: EvilKeirAuditRow[];
    };
  };
  embargoes: {
    active: number;
    activePairs: number;
    averageTemporaryDurationTurns: number;
  };
  trade: {
    currentTurn: number | null;
    grossVolume: number;
    previousGrossVolume: number;
    changePercent: number | null;
  };
  activeConflictCount: number;
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-md border border-card-border bg-background/50 p-3">
      <div className="text-body-sm font-medium text-muted">{label}</div>
      <div className="mt-1 text-heading font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function CountList({ title, rows }: { title: string; rows: CountRow[] }) {
  return (
    <div>
      <h3 className="mb-2 text-body-lg font-semibold text-muted">{title}</h3>
      <div className="space-y-1">
        {rows.slice(0, 8).map((row) => (
          <div key={row.key} className="flex items-center justify-between gap-3 text-body-sm">
            <span className="truncate">{row.key.replaceAll("_", " ")}</span>
            <span className="tabular-nums text-muted">{row.count}</span>
          </div>
        ))}
        {rows.length === 0 ? (
          <p className="text-body-sm text-muted">No records in this window.</p>
        ) : null}
      </div>
    </div>
  );
}

export function ForeignPolicyLedgerPanel() {
  const [data, setData] = useState<LedgerResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingConfig, setSavingConfig] = useState(false);
  const [draftConfig, setDraftConfig] = useState<EvilKeirConfigView | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/admin/npp/foreign-policy", { cache: "no-store" });
      const body = (await response.json()) as LedgerResponse & { error?: string };
      if (!response.ok) {
        setError(apiErrorText(body, "Failed to load foreign policy ledger."));
        return;
      }
      setData(body);
      if (body.evilKeirConfig) setDraftConfig(body.evilKeirConfig);
    } catch {
      setError("Network error while loading foreign policy ledger.");
    } finally {
      setLoading(false);
    }
  }, []);

  const saveEvilKeir = useCallback(async () => {
    if (!draftConfig) return;
    setSavingConfig(true);
    setError("");
    try {
      const response = await fetch("/api/admin/npp/foreign-policy", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: draftConfig.enabled,
          mode: draftConfig.mode,
          aggression: draftConfig.aggression,
          dailyActionCap: draftConfig.dailyActionCap,
          nukeLockoutTurn: draftConfig.nukeLockoutTurn,
        }),
      });
      const body = (await response.json()) as {
        evilKeirConfig?: EvilKeirConfigView;
        error?: string;
      };
      if (!response.ok) {
        setError(apiErrorText(body, "Failed to update Evil Keir controls."));
        return;
      }
      await load();
    } catch {
      setError("Network error while updating Evil Keir controls.");
    } finally {
      setSavingConfig(false);
    }
  }, [draftConfig, load]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="rounded-lg border border-card-border bg-card p-4 text-body text-muted">
        Loading ledger...
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="rounded-lg border border-red-500/30 bg-card p-4 text-body text-red-400">
        {error || "Foreign policy ledger is unavailable."}
      </div>
    );
  }

  const { totals } = data.summary;
  const evilKeirCountries = new Set(data.summary.evilKeir?.countries ?? []);
  const evilKeirRecent = data.summary.evilKeir?.recent ?? [];
  return (
    <div className="rounded-lg border border-card-border bg-card p-4">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-body font-semibold">Autonomous foreign policy ledger</h2>
          <p className="mt-1 text-body-sm text-muted">
            Turns {data.fromTurn} to {data.throughTurn}. Rollout {data.rollout.mode}, capability{" "}
            {data.rollout.stage}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-md border border-card-border px-3 py-1.5 text-body-sm text-muted hover:text-foreground"
        >
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        <Metric label="Decisions" value={totals.decisions} />
        <Metric label="Executed" value={totals.acted} />
        <Metric label="Rejected" value={totals.rejected} />
        <Metric label="No action" value={totals.noAction} />
        <Metric label="Vetoes" value={totals.vetoes} />
        <Metric label="War entries" value={totals.warEntries} />
        <Metric label="Open wars" value={data.activeConflictCount} />
      </div>

      <div className="mt-4 grid gap-4 border-t border-card-border pt-4 md:grid-cols-3">
        <CountList title="Action mix" rows={data.summary.actionMix} />
        <CountList title="Target concentration" rows={data.summary.targets} />
        <CountList title="Rejection reasons" rows={data.summary.rejectionReasons} />
      </div>

      {draftConfig ? (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-card-border pt-4 text-body-sm">
          <span className="font-semibold">Evil Keir</span>
          <button
            type="button"
            onClick={() => setDraftConfig({ ...draftConfig, enabled: !draftConfig.enabled })}
            className="rounded-md border border-card-border px-2.5 py-1 hover:text-foreground"
          >
            {draftConfig.enabled ? "Enabled" : "Disabled"}
          </button>
          <select
            aria-label="Evil Keir mode"
            value={draftConfig.mode}
            onChange={(e) =>
              setDraftConfig({
                ...draftConfig,
                mode: e.target.value as EvilKeirConfigView["mode"],
              })
            }
            className="rounded-md border border-card-border bg-background px-2 py-1"
          >
            <option value="off">off</option>
            <option value="shadow">shadow</option>
            <option value="active">active</option>
          </select>
          <select
            aria-label="Evil Keir aggression"
            value={draftConfig.aggression}
            onChange={(e) =>
              setDraftConfig({
                ...draftConfig,
                aggression: e.target.value as EvilKeirConfigView["aggression"],
              })
            }
            className="rounded-md border border-card-border bg-background px-2 py-1"
          >
            <option value="cautious">cautious</option>
            <option value="opportunistic">opportunistic</option>
            <option value="hawkish">hawkish</option>
          </select>
          <span className="text-muted">
            Cap {draftConfig.dailyActionCap}/24t, nuke lock t{draftConfig.nukeLockoutTurn}
          </span>
          <button
            type="button"
            disabled={savingConfig}
            onClick={() => void saveEvilKeir()}
            className="rounded-md border border-card-border px-2.5 py-1 hover:text-foreground disabled:opacity-50"
          >
            {savingConfig ? "Saving..." : "Save"}
          </button>
        </div>
      ) : null}

      <div className="mt-4 overflow-x-auto border-t border-card-border pt-4">
        <table className="w-full min-w-[32rem] text-left text-body-sm">
          <thead className="text-body-sm font-medium text-muted">
            <tr>
              <th className="pb-2">Country</th>
              <th className="pb-2 text-right">Decisions</th>
              <th className="pb-2 text-right">Executed</th>
              <th className="pb-2 text-right">Rejected</th>
              <th className="pb-2 text-right">No action</th>
            </tr>
          </thead>
          <tbody>
            {data.summary.countries.map((country) => (
              <tr key={country.countryId} className="border-t border-card-border/60">
                <td className="py-2 font-medium">
                  {country.countryId}
                  {evilKeirCountries.has(country.countryId) ? (
                    <span className="ml-2 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-body-sm font-medium text-amber-400">
                      evil-keir
                    </span>
                  ) : null}
                </td>
                <td className="py-2 text-right tabular-nums">{country.decisions}</td>
                <td className="py-2 text-right tabular-nums">{country.acted}</td>
                <td className="py-2 text-right tabular-nums">{country.rejected}</td>
                <td className="py-2 text-right tabular-nums">{country.noAction}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {evilKeirRecent.length > 0 ? (
        <div className="mt-4 border-t border-card-border pt-3 text-body-sm">
          <h3 className="mb-2 font-semibold text-muted">Recent evil-keir decisions</h3>
          <div className="space-y-1">
            {evilKeirRecent.map((row, idx) => (
              <div
                key={`${row.countryId}-${row.turn}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span>
                  T{row.turn} {row.countryId}{" "}
                  <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 py-0.5 text-body-sm text-amber-400">
                    evil-keir
                  </span>{" "}
                  {row.action.replaceAll("_", " ")} ({row.status})
                </span>
                <span className="text-muted">
                  {row.modelUsed ?? "no-model"}
                  {row.fallbackUsed ? " [fallback]" : ""}
                  {row.guardrailBlockReason ? ` [blocked: ${row.guardrailBlockReason}]` : ""}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <p className="mt-4 border-t border-card-border pt-3 text-body-sm text-muted">
        Active embargoes: {data.embargoes.active} across {data.embargoes.activePairs} pairs. Average
        temporary duration: {data.embargoes.averageTemporaryDurationTurns} turns. Latest gross
        trade: {data.trade.grossVolume.toLocaleString()} (
        {data.trade.changePercent == null
          ? "no comparison"
          : `${data.trade.changePercent}% from prior snapshot`}
        ).
      </p>
      {data.documentLimitReached ? (
        <p className="mt-2 text-body-sm text-amber-400">
          The bounded ledger limit was reached. Narrow the operational review window before drawing
          completeness conclusions.
        </p>
      ) : null}
    </div>
  );
}
