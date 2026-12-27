"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";

interface AiDecisionRow {
  id: string;
  countryId: string;
  turn: number;
  mode: string;
  source: string;
  actionKind: string;
  targetCountryId: string | null;
  organizationId: string | null;
  conflictId: string | null;
  acted: boolean;
  executed: boolean;
  executionStatus: string;
  executionNote: string;
  guardrailBlockReason: string | null;
  rationale: string | null;
  modelUsed: string | null;
  fallbackUsed: boolean;
  createdAt: string;
}

const STATUS_COLOR: Record<string, "success" | "warning" | "error" | "info" | "default"> = {
  executed: "success",
  planned: "info",
  rejected: "error",
  no_action: "default",
};

export default function AiDiplomacyInspectorClient() {
  const [rows, setRows] = useState<AiDecisionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [country, setCountry] = useState("");
  const [source, setSource] = useState("");
  const [blockedOnly, setBlockedOnly] = useState(false);

  const fetchDecisions = useCallback(async () => {
    const params = new URLSearchParams();
    if (country.trim()) params.set("country", country.trim().toUpperCase());
    if (source) params.set("source", source);
    if (blockedOnly) params.set("blockedOnly", "true");
    params.set("limit", "100");
    const res = await fetch(`/api/admin/diplomacy/ai-decisions?${params.toString()}`, {
      cache: "no-store",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `HTTP ${res.status}`);
    }
    const data = (await res.json()) as { decisions: AiDecisionRow[] };
    return data.decisions ?? [];
  }, [country, source, blockedOnly]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await fetchDecisions());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load AI decisions.");
    } finally {
      setLoading(false);
    }
  }, [fetchDecisions]);

  useEffect(() => {
    let active = true;
    fetchDecisions()
      .then((nextRows) => {
        if (!active) return;
        setRows(nextRows);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load AI decisions.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchDecisions]);

  const blockedCount = rows.filter((r) => r.guardrailBlockReason !== null).length;
  const fallbackCount = rows.filter((r) => r.fallbackUsed).length;

  return (
    <div className="min-h-screen bg-background pb-16">
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <div className="text-body-sm text-muted">
              <Link href="/control" className="hover:text-foreground">
                Control
              </Link>{" "}
              / AI Diplomacy Inspector
            </div>
            <h1 className="mt-1 text-heading-lg font-bold text-foreground">
              AI Diplomacy Inspector
            </h1>
            <p className="mt-0.5 text-body-sm text-muted">
              Audit ledger for Evil Keir and autonomous NPP foreign-policy decisions.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/world/diplomacy">
              <Button variant="secondary" size="sm">
                Diplomacy hub
              </Button>
            </Link>
            <Button variant="secondary" size="sm" onClick={load} isLoading={loading}>
              Refresh
            </Button>
          </div>
        </header>

        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border">
          <div className="bg-card px-4 py-2.5">
            <div className="text-body-sm text-muted">Loaded rows</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-foreground">
              {rows.length}
            </div>
          </div>
          <div className="bg-card px-4 py-2.5">
            <div className="text-body-sm text-muted">Guardrail blocks</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-warning">
              {blockedCount}
            </div>
          </div>
          <div className="bg-card px-4 py-2.5">
            <div className="text-body-sm text-muted">Model fallbacks</div>
            <div className="font-mono text-body-lg font-bold tabular-nums text-info">
              {fallbackCount}
            </div>
          </div>
        </div>

        <Card title="Filters">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              placeholder="Country (e.g. RU, CN)"
              className="w-40 rounded-lg border border-card-border bg-card-muted px-3 py-1.5 text-body-sm text-foreground placeholder:text-muted"
            />
            <select
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="rounded-lg border border-card-border bg-card-muted px-3 py-1.5 text-body-sm text-foreground"
            >
              <option value="">All sources</option>
              <option value="evil-keir">Evil Keir</option>
              <option value="npp-autonomy">NPP Autonomy</option>
            </select>
            <label className="flex items-center gap-2 text-body-sm text-foreground">
              <input
                type="checkbox"
                checked={blockedOnly}
                onChange={(e) => setBlockedOnly(e.target.checked)}
                className="rounded border-card-border"
              />
              Guardrail-blocked only
            </label>
          </div>
        </Card>

        {error && (
          <div className="rounded-lg border border-error/30 bg-error/10 p-3 text-body-sm text-error">
            {error}
          </div>
        )}

        <Card title="Decision ledger" padding="none">
          {!loading && rows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No matching AI decisions"
                description="Decisions appear here as Evil Keir or autonomous NPP foreign policy runs."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-body-sm">
                <thead className="border-b border-card-border bg-card-muted text-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">Turn</th>
                    <th className="px-3 py-2 font-medium">Country</th>
                    <th className="px-3 py-2 font-medium">Mode / Source</th>
                    <th className="px-3 py-2 font-medium">Action &amp; Target</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Model</th>
                    <th className="px-3 py-2 font-medium">Rationale / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-card-border">
                  {rows.map((r) => (
                    <tr key={r.id} className="align-top hover:bg-card-elevated/40">
                      <td className="px-3 py-2 font-mono tabular-nums text-foreground">{r.turn}</td>
                      <td className="px-3 py-2 font-mono font-semibold text-foreground">
                        {r.countryId}
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex flex-col gap-1">
                          <Badge color={r.mode === "active" ? "error" : "info"}>{r.mode}</Badge>
                          <span className="text-body-sm text-muted">{r.source}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-mono text-foreground">{r.actionKind}</div>
                        <div className="text-muted">
                          {[r.targetCountryId, r.organizationId, r.conflictId]
                            .filter(Boolean)
                            .join(" · ") || "—"}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <Badge color={STATUS_COLOR[r.executionStatus] ?? "default"}>
                          {r.executionStatus}
                        </Badge>
                        {r.guardrailBlockReason && (
                          <div className="mt-1 text-warning">{r.guardrailBlockReason}</div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted">
                        <div>{r.modelUsed ?? "heuristic"}</div>
                        {r.fallbackUsed && <Badge color="warning">fallback</Badge>}
                      </td>
                      <td className="max-w-xs px-3 py-2 text-muted">
                        <div className="text-foreground">{r.rationale ?? "—"}</div>
                        <div className="mt-0.5">{r.executionNote}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
