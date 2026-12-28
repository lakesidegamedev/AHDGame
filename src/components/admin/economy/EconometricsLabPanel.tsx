"use client";

import { useEffect, useState } from "react";
import {
  formatMoney,
  formatPercent,
  formatPercentDelta,
  formatPercentagePoints,
  formatScore,
} from "@/lib/ui/numbers";
import { toneBg, toneBorder, toneText, type Tone } from "@/lib/ui/tone";

type SubTab = "report" | "what-if" | "bundles" | "hypothesis" | "flags";

interface ScorecardItem {
  id: string;
  category: string;
  question: string;
  status: "PASS" | "WARN" | "FAIL";
  headlineMetric: string;
  eli5Finding: string;
}

interface FlagItem {
  severity: "critical" | "warn" | "info";
  code: string;
  subject: string;
  countryId?: string;
  summary: string;
}

interface AuditPayload {
  year: number;
  turns: number;
  countries: string[];
  lawsAudited: number;
  taxSlidersAudited: number;
  gate: { passed: boolean; failCount: number; directDeadLeverCount: number; reasons: string[] };
  counts: { pass: number; warn: number; fail: number; totalFlags: number };
  scorecard: ScorecardItem[];
  crossCountrySkew: Array<{
    metricId: string;
    maxCountry: string;
    minCountry: string;
    ratio: number;
  }>;
  marginHighlights: Array<{
    category: string;
    topSector: string;
    topDeltaPp: number;
  }>;
  showdowns: Array<{ nodeId: string; eli5Summary: string }>;
  flags: FlagItem[];
}

interface WhatIfPayload {
  summary: string;
  rows: Array<{
    multiplier: number;
    perCapitaSpend: number;
    currentSaturation: number;
    proposedSaturation: number;
    currentResponse: number;
    proposedResponse: number;
    currentMortalityMod?: number;
    proposedMortalityMod?: number;
  }>;
}

interface BundlePayload {
  summary: string;
  baselineCostPctGdp: number;
  bundleCostPctGdp: number;
  deltaCostPctGdp: number;
  lafferKneePct: number;
  exceedsLafferKnee: boolean;
  approvalDeltaLeft: number;
  approvalDeltaCenter: number;
  approvalDeltaRight: number;
  fiscalDeficitPenalty: number;
  netApprovalCenter: number;
  topSectorImpacts: Array<{ sector: string; deltaPp: number }>;
}

interface HypothesisPayload {
  verdict: string;
  interpretation: string;
  rSquared: number;
  pValue: number;
  n: number;
  elasticityAtMean: number | null;
  terms: Array<{ name: string; estimate: number; stdError: number; tStat: number; pValue: number }>;
}

const CHANNELS = [
  "healthcare",
  "education",
  "infrastructure",
  "publicSafety",
  "social",
  "environment",
  "defense",
] as const;

const COUNTRIES = ["US", "UK", "RU", "DE", "CA", "JP", "CN"] as const;

function toneForStatus(status: string): Tone {
  if (status === "PASS" || status === "supported") return "gain";
  if (status === "WARN" || status === "warn" || status === "weak_or_diminishing") return "warning";
  if (status === "FAIL" || status === "critical" || status === "inverted") return "loss";
  return "action";
}

function badgeClasses(status: string): string {
  const tone = toneForStatus(status);
  return `${toneBg(tone)} ${toneText(tone)} ${toneBorder(tone)} border`;
}

export function EconometricsLabPanel() {
  const [subTab, setSubTab] = useState<SubTab>("report");
  const [year, setYear] = useState<number>(2027);
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const [audit, setAudit] = useState<AuditPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flagFilter, setFlagFilter] = useState("");
  const [whatIfForm, setWhatIfForm] = useState({ channel: "healthcare", proposedHalfSat: 6000 });
  const [bundleForm, setBundleForm] = useState({
    countryId: "US",
    presetName: "welfare_expansion",
  });
  const [hypForm, setHypForm] = useState({
    x: "spending.healthcare.pctGdp",
    y: "healthcare.preventableMortality",
    method: "dose_response",
    expectedDirection: "negative",
  });
  const [simResult, setSimResult] = useState<{
    whatIf?: WhatIfPayload;
    bundle?: BundlePayload;
    hypothesis?: HypothesisPayload;
  }>({});

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/admin/econometrics?year=${year}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error ?? "Failed to run audit");
        if (!cancelled) {
          setAudit(json as AuditPayload);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load econometrics audit");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [year, refreshTick]);

  async function runAction(body: Record<string, unknown>, key: "whatIf" | "bundle" | "hypothesis") {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/econometrics", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error ?? "Simulation failed");
      setSimResult((prev) => ({ ...prev, [key]: json.result }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Simulation failed");
    } finally {
      setLoading(false);
    }
  }

  const filteredFlags = (audit?.flags ?? []).filter((f) => {
    const q = flagFilter.trim().toLowerCase();
    if (!q) return true;
    return `${f.code} ${f.subject} ${f.summary} ${f.countryId ?? ""}`.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["report", "Report card"],
              ["what-if", "What-If tuner"],
              ["bundles", "Policy bundles"],
              ["hypothesis", "Hypothesis lab"],
              ["flags", "Flags & margins"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`rounded-md px-3 py-1.5 text-body-sm font-medium transition-colors ${
                subTab === id
                  ? "bg-primary text-primary-foreground"
                  : "border border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={year}
            onChange={(e) => {
              setLoading(true);
              setYear(Number(e.target.value));
            }}
            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
          >
            <option value={2027}>2027</option>
            <option value={1991}>1991</option>
            <option value={1953}>1953</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              setRefreshTick((t) => t + 1);
            }}
            disabled={loading}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
          >
            {loading ? "Running..." : "Re-run"}
          </button>
        </div>
      </div>

      {error && (
        <div
          className={`rounded-lg border p-3 text-body-sm ${toneBg("loss")} ${toneBorder("loss")} ${toneText("loss")}`}
        >
          {error}
        </div>
      )}

      {audit && subTab === "report" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-caption text-muted-foreground">Balance gate</div>
              <div
                className={`mt-1 text-heading font-bold ${toneText(audit.gate.passed ? "gain" : "loss")}`}
              >
                {audit.gate.passed ? "PASS" : "FAIL"}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-caption text-muted-foreground">Scorecard</div>
              <div className="mt-1 text-heading font-bold text-foreground">
                {audit.counts.pass}P / {audit.counts.warn}W / {audit.counts.fail}F
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-caption text-muted-foreground">Program laws</div>
              <div className="mt-1 text-heading font-bold text-foreground">{audit.lawsAudited}</div>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-caption text-muted-foreground">Tax sliders</div>
              <div className="mt-1 text-heading font-bold text-foreground">
                {audit.taxSlidersAudited}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <div className="text-caption text-muted-foreground">Total flags</div>
              <div className="mt-1 text-heading font-bold text-foreground">
                {audit.counts.totalFlags}
              </div>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {audit.scorecard.map((q) => (
              <div key={q.id} className="space-y-1.5 rounded-lg border border-border bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption font-semibold text-muted-foreground">
                    {q.id} · {q.category}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-caption font-bold ${badgeClasses(q.status)}`}
                  >
                    {q.status}
                  </span>
                </div>
                <div className="text-body-sm font-medium text-foreground">{q.question}</div>
                <div className={`font-mono text-caption ${toneText("action")}`}>
                  {q.headlineMetric}
                </div>
                <div className="text-caption text-muted-foreground">{q.eli5Finding}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === "what-if" && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Spending channel</div>
              <select
                value={whatIfForm.channel}
                onChange={(e) => setWhatIfForm((p) => ({ ...p, channel: e.target.value }))}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
              >
                {CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Proposed half-saturation ($)</div>
              <input
                type="number"
                min={1}
                step={100}
                value={whatIfForm.proposedHalfSat}
                onChange={(e) =>
                  setWhatIfForm((p) => ({ ...p, proposedHalfSat: Number(e.target.value) }))
                }
                className="w-36 rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
              />
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                void runAction(
                  {
                    action: "what_if",
                    channel: whatIfForm.channel,
                    proposedHalfSat: whatIfForm.proposedHalfSat,
                  },
                  "whatIf"
                )
              }
              className="rounded-md bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground"
            >
              Simulate
            </button>
          </div>
          {simResult.whatIf && (
            <div className="space-y-2">
              <p className="text-body-sm text-foreground">{simResult.whatIf.summary}</p>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-caption">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th className="p-2">Mult</th>
                      <th className="p-2">$/cap</th>
                      <th className="p-2">Current Sat</th>
                      <th className="p-2">Proposed Sat</th>
                      <th className="p-2">Current Resp</th>
                      <th className="p-2">Proposed Resp</th>
                      <th className="p-2">Mortality Mod</th>
                    </tr>
                  </thead>
                  <tbody>
                    {simResult.whatIf.rows.map((r) => (
                      <tr key={r.multiplier} className="border-b border-border/50">
                        <td className="p-2 font-mono">{r.multiplier}x</td>
                        <td className="p-2">{formatMoney(r.perCapitaSpend)}</td>
                        <td className="p-2">{formatPercent(r.currentSaturation * 100, 1)}</td>
                        <td className="p-2">{formatPercent(r.proposedSaturation * 100, 1)}</td>
                        <td className="p-2">{formatScore(r.currentResponse, 1)}</td>
                        <td className="p-2">{formatScore(r.proposedResponse, 1)}</td>
                        <td className="p-2">
                          {r.currentMortalityMod !== undefined &&
                          r.proposedMortalityMod !== undefined
                            ? `${formatScore(r.currentMortalityMod, 3)} -> ${formatScore(r.proposedMortalityMod, 3)}`
                            : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === "bundles" && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Country</div>
              <select
                value={bundleForm.countryId}
                onChange={(e) => setBundleForm((p) => ({ ...p, countryId: e.target.value }))}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
              >
                {COUNTRIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Preset bundle</div>
              <select
                value={bundleForm.presetName}
                onChange={(e) => setBundleForm((p) => ({ ...p, presetName: e.target.value }))}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
              >
                <option value="welfare_expansion">Welfare expansion</option>
                <option value="fiscal_austerity">Fiscal austerity</option>
                <option value="defense_buildup">Defense buildup</option>
              </select>
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() =>
                void runAction(
                  {
                    action: "bundle",
                    countryId: bundleForm.countryId,
                    year,
                    presetName: bundleForm.presetName,
                  },
                  "bundle"
                )
              }
              className="rounded-md bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground"
            >
              Stress test
            </button>
          </div>
          {simResult.bundle && (
            <div className="space-y-3">
              <p className="text-body-sm text-foreground">{simResult.bundle.summary}</p>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <div className="rounded border border-border p-2.5 text-caption">
                  <div className="text-muted-foreground">Delta cost</div>
                  <div className="text-body font-bold">
                    {formatPercentDelta(simResult.bundle.deltaCostPctGdp, 2)} GDP
                  </div>
                </div>
                <div className="rounded border border-border p-2.5 text-caption">
                  <div className="text-muted-foreground">Approval (L/C/R)</div>
                  <div className="text-body font-bold">
                    {formatScore(simResult.bundle.approvalDeltaLeft, 2)} /{" "}
                    {formatScore(simResult.bundle.approvalDeltaCenter, 2)} /{" "}
                    {formatScore(simResult.bundle.approvalDeltaRight, 2)}
                  </div>
                </div>
                <div className="rounded border border-border p-2.5 text-caption">
                  <div className="text-muted-foreground">Deficit penalty</div>
                  <div className="text-body font-bold">
                    {formatScore(simResult.bundle.fiscalDeficitPenalty, 2)}
                  </div>
                </div>
                <div className="rounded border border-border p-2.5 text-caption">
                  <div className="text-muted-foreground">Net center approval</div>
                  <div className="text-body font-bold">
                    {formatScore(simResult.bundle.netApprovalCenter, 2)}
                  </div>
                </div>
              </div>
              <div className="text-caption text-muted-foreground">
                Top impacted sectors:{" "}
                {simResult.bundle.topSectorImpacts
                  .map((s) => `${s.sector} (${formatPercentagePoints(s.deltaPp, 2)})`)
                  .join(", ")}
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === "hypothesis" && (
        <div className="space-y-3 rounded-lg border border-border bg-card p-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Predictor (X)</div>
              <input
                value={hypForm.x}
                onChange={(e) => setHypForm((p) => ({ ...p, x: e.target.value }))}
                className="w-56 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-caption text-foreground"
              />
            </label>
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Outcome (Y)</div>
              <input
                value={hypForm.y}
                onChange={(e) => setHypForm((p) => ({ ...p, y: e.target.value }))}
                className="w-56 rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-caption text-foreground"
              />
            </label>
            <label className="space-y-1 text-caption text-muted-foreground">
              <div>Method</div>
              <select
                value={hypForm.method}
                onChange={(e) => setHypForm((p) => ({ ...p, method: e.target.value }))}
                className="rounded-md border border-border bg-background px-2.5 py-1.5 text-body-sm text-foreground"
              >
                <option value="dose_response">dose_response</option>
                <option value="panel_fe">panel_fe</option>
                <option value="ols">ols</option>
                <option value="did">did</option>
              </select>
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() => void runAction({ action: "hypothesis", ...hypForm }, "hypothesis")}
              className="rounded-md bg-primary px-3 py-1.5 text-body-sm font-medium text-primary-foreground"
            >
              Test hypothesis
            </button>
          </div>
          {simResult.hypothesis && (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-caption font-bold uppercase ${badgeClasses(simResult.hypothesis.verdict)}`}
                >
                  {simResult.hypothesis.verdict}
                </span>
                <span className="font-mono text-caption text-muted-foreground">
                  n={simResult.hypothesis.n} | R2={formatScore(simResult.hypothesis.rSquared, 3)} |
                  p=
                  {simResult.hypothesis.pValue < 0.001
                    ? "<0.001"
                    : formatScore(simResult.hypothesis.pValue, 3)}
                </span>
              </div>
              <p className="text-body-sm text-foreground">{simResult.hypothesis.interpretation}</p>
            </div>
          )}
        </div>
      )}

      {audit && subTab === "flags" && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-lg border border-border bg-card p-3">
              <h3 className="mb-2 text-body-lg font-semibold text-foreground">
                Corporate margin shockwaves (+30 pts)
              </h3>
              <div className="space-y-1 text-caption">
                {audit.marginHighlights.map((m) => (
                  <div key={m.category} className="flex justify-between">
                    <span className="text-muted-foreground">
                      {m.category} -&gt; {m.topSector}
                    </span>
                    <span className="font-mono text-foreground">
                      {formatPercentagePoints(m.topDeltaPp, 2)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-border bg-card p-3">
              <h3 className="mb-2 text-body-lg font-semibold text-foreground">
                Cross-country cost skew
              </h3>
              <div className="space-y-1 text-caption">
                {audit.crossCountrySkew.slice(0, 9).map((s) => (
                  <div key={s.metricId} className="flex justify-between">
                    <span className="truncate text-muted-foreground">{s.metricId}</span>
                    <span className="font-mono text-foreground">
                      {s.maxCountry} {formatScore(s.ratio, 1)}x {s.minCountry}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-lg border border-border bg-card p-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-body-lg font-semibold text-foreground">
                Red flags ({filteredFlags.length})
              </h3>
              <input
                type="search"
                placeholder="Filter flags..."
                value={flagFilter}
                onChange={(e) => setFlagFilter(e.target.value)}
                className="w-56 rounded-md border border-border bg-background px-2.5 py-1 text-caption text-foreground"
              />
            </div>
            <div className="max-h-96 overflow-y-auto">
              <table className="w-full text-left text-caption">
                <thead>
                  <tr className="border-b border-border text-muted-foreground">
                    <th className="p-1.5">Severity</th>
                    <th className="p-1.5">Code</th>
                    <th className="p-1.5">Subject</th>
                    <th className="p-1.5">Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredFlags.slice(0, 100).map((f, idx) => (
                    <tr key={`${f.subject}-${idx}`} className="border-b border-border/40">
                      <td className="p-1.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-caption font-bold ${badgeClasses(f.severity)}`}
                        >
                          {f.severity}
                        </span>
                      </td>
                      <td className="p-1.5 font-mono">{f.code}</td>
                      <td className="p-1.5">{f.subject}</td>
                      <td className="p-1.5 text-muted-foreground">{f.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
