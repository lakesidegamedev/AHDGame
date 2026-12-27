"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { quoteOrganizationBatch } from "@/lib/parties/rules/repeatedOrganization";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import { partyApiUrl, regionPartyApiUrl, regionPartyUrl } from "@/lib/urls";
import type { StatePartyRow } from "@/lib/states/buildStatePartyRows";
import { StatePartyTable, type StatePartySortKey } from "./StatePartyTable";
import { StateDrawer } from "./StateDrawer";
import { StatePartyMap, countryHasMap, type MapColorBy } from "./StatePartyMap";
import { sumBulkEstimate, type BulkMode, type BulkPreview } from "./bulkEstimate";
import { orgTier, toneColor } from "./orgTier";
import { CURRENCY_SYMBOLS } from "@/lib/constants/currencyCodes";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import type { CountryId } from "@/lib/constants/countriesCore";
import { apiErrorText } from "@/lib/errors/catalog";
import { fmtMoney } from "./formatters";
import { pillClass } from "@/components/ui/selectedState";

export interface StatePartyHQProps {
  countryId: string;
  partyId: string;
  /** No longer drawn: party color appears only as a swatch beside the name. */
  partyColor?: string;
  /** Chair / vice-chair / admin — may fund + set priority. */
  canManage: boolean;
  /** Chair / vice-chair / admin — may spend national PS (bulk Build Org). */
  canSpendPs: boolean;
  /**
   * National party Political Strength reserve. Bulk Build Org always debits
   * this pool (not the per-state totals shown in the table) — ticket #1059.
   */
  nationalPoliticalStrength: number;
  /**
   * National party treasury, in the party's local currency. Bulk Build Org
   * debits it once per selected state, so it is the cost that scales with the
   * size of the selection and needs checking before the run starts.
   *
   * `undefined` means "not known here", and the cash guard is skipped rather
   * than treating it as an empty treasury — a caller that omits it should get
   * the old behaviour, not a permanently blocked button.
   */
  nationalTreasury?: number;
  /** Refresh national party data after a bulk national-PS spend. */
  onNationalPsSpent?: () => void;
}

/**
 * Currency-correct money for the bulk Build Org readouts.
 *
 * The shared `fmtMoney` hardcodes `$` for `StateDrawer` and
 * `StatePartyTable`, so every HQ money figure reads as dollars regardless of the
 * party's country. That is a pre-existing issue wider than this surface and is
 * left alone here; new copy uses the party's real symbol rather than adding to
 * it.
 */
function fmtLocalMoney(v: number, countryId: string, preset: string): string {
  const code = getSeedCurrencyCode(countryId.toUpperCase() as CountryId, preset);
  const symbol = CURRENCY_SYMBOLS[code as keyof typeof CURRENCY_SYMBOLS] ?? "$";
  if (v >= 1_000_000) return `${symbol}${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `${symbol}${(v / 1_000).toFixed(0)}K`;
  return `${symbol}${Math.round(v).toLocaleString("en-US")}`;
}

export function StatePartyHQ({
  countryId,
  partyId,
  canManage,
  canSpendPs,
  nationalPoliticalStrength,
  nationalTreasury,
  onNationalPsSpent,
}: StatePartyHQProps) {
  const { showToast } = useToast();
  const worldFlags = useWorldFlags();
  const [rows, setRows] = useState<StatePartyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<"table" | "map">("table");
  const [colorBy, setColorBy] = useState<MapColorBy>("org");
  const [sortKey, setSortKey] = useState<StatePartySortKey>("organization");
  const [sortDir, setSortDir] = useState<1 | -1>(-1);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [bulkMode, setBulkMode] = useState<BulkMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [repeatCount, setRepeatCount] = useState(1);
  // Local copy so the bulk bar updates immediately after spends without waiting
  // on a parent refetch.
  const [nationalPs, setNationalPs] = useState(nationalPoliticalStrength);
  useEffect(() => {
    setNationalPs(nationalPoliticalStrength);
  }, [nationalPoliticalStrength]);
  // Same reason as `nationalPs`: the parent's refetch after a bulk run is async,
  // so without a local copy a chair who immediately selects a second batch is
  // checked against the pre-run balance. The server would still refuse the
  // overdraw, but that is exactly the half-finished run this guard exists to
  // avoid.
  const [natTreasury, setNatTreasury] = useState(nationalTreasury);
  useEffect(() => {
    setNatTreasury(nationalTreasury);
  }, [nationalTreasury]);

  // Per-region preview cache for the live bulk Build Org estimate.
  const [buildPreviews, setBuildPreviews] = useState<Record<string, BulkPreview>>({});
  const inFlight = useRef<Set<string>>(new Set());

  const hasMap = countryHasMap(countryId);

  const fetchRows = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${partyApiUrl(countryId, partyId)}/state-parties`);
      const d = await r.json();
      setRows(Array.isArray(d.rows) ? d.rows : []);
    } catch {
      showToast("Failed to load state parties", "error");
    } finally {
      setLoading(false);
    }
  }, [countryId, partyId, showToast]);

  useEffect(() => {
    void fetchRows();
  }, [fetchRows]);

  // Lazily fetch a Build Org preview for newly-selected regions when bulk mode is active.
  useEffect(() => {
    if (!bulkMode || !canSpendPs) return;
    for (const region of sel) {
      const key = `${bulkMode}:${region}`;
      if (buildPreviews[region] || inFlight.current.has(key)) continue;
      inFlight.current.add(key);
      void (async () => {
        try {
          const base = regionPartyApiUrl(countryId, region, partyId);
          // Quote the NATIONAL tier: the bulk run always posts
          // `psPool: "national"`, and the tier sets the cash rate and which
          // treasury pays. Without this an officer who also holds a state seat
          // in a selected state is quoted that state's (half) price.
          const res = await fetch(`${base}/build-org/preview?psPool=national`);
          const d = await res.json();
          setBuildPreviews((c) => ({ ...c, [region]: d }));
        } catch {
          setBuildPreviews((c) => ({ ...c, [region]: { ok: false, reason: "error" } }));
        } finally {
          inFlight.current.delete(key);
        }
      })();
    }
  }, [bulkMode, sel, canSpendPs, countryId, partyId, buildPreviews]);

  const sortedRows = useMemo(() => {
    const out = [...rows];
    out.sort((a, b) => {
      const av = a[sortKey];
      const bv = b[sortKey];
      if (typeof av === "string" && typeof bv === "string") return av.localeCompare(bv) * sortDir;
      return ((av as number) - (bv as number)) * sortDir;
    });
    return out;
  }, [rows, sortKey, sortDir]);

  const onSort = (k: StatePartySortKey) => {
    if (k === sortKey) setSortDir((d) => (d === 1 ? -1 : 1));
    else {
      setSortKey(k);
      setSortDir(k === "name" ? 1 : -1);
    }
  };

  const toggle = (id: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const toggleAll = () =>
    setSel((s) => (s.size === rows.length ? new Set() : new Set(rows.map((r) => r.regionId))));

  // Aggregate tiles.
  const totals = useMemo(() => {
    const n = rows.length || 1;
    const avgOrg = rows.reduce((s, r) => s + r.organization, 0) / n;
    const treasury = rows.reduce((s, r) => s + r.treasury, 0);
    const ps = rows.reduce((s, r) => s + r.politicalStrength, 0);
    return { avgOrg, treasury, ps };
  }, [rows]);

  const weak = useMemo(
    () =>
      rows
        .filter((r) => r.organization < 35 && r.lean > 5)
        .sort((a, b) => a.organization - b.organization),
    [rows]
  );

  // ── Mutations ──
  const onFund = async (regionId: string, amount: number) => {
    try {
      const res = await fetch(`${partyApiUrl(countryId, partyId)}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateId: regionId, amount }),
      });
      const d = await res.json().catch(() => ({}));
      showToast(
        res.ok
          ? (d.message ?? `Transferred ${fmtMoney(amount)}`)
          : apiErrorText(d, "Transfer failed"),
        res.ok ? "success" : "error"
      );
      if (res.ok) await fetchRows();
    } catch {
      showToast("Network error", "error");
    }
  };

  const onTogglePriority = async (regionId: string) => {
    const current = rows.filter((r) => r.isTarget).map((r) => r.regionId);
    const next = current.includes(regionId)
      ? current.filter((id) => id !== regionId)
      : [...current, regionId];
    try {
      const res = await fetch(`${partyApiUrl(countryId, partyId)}/priority-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateIds: next }),
      });
      const d = await res.json().catch(() => ({}));
      showToast(
        res.ok ? "Priority region updated" : apiErrorText(d, "Could not update priority"),
        res.ok ? "success" : "error"
      );
      if (res.ok) await fetchRows();
    } catch {
      showToast("Network error", "error");
    }
  };

  const onRecruit = (regionId: string) => {
    window.location.href = `${regionPartyUrl(countryId, regionId, partyId)}?tab=actions&sub=recruitment`;
  };

  const bulkFund = async () => {
    setBusy(true);
    try {
      for (const region of sel) await onFund(region, 25000);
      showToast(`Funded ${sel.size} states $25K each`, "success");
      setSel(new Set());
    } finally {
      setBusy(false);
    }
  };

  const bulkPriority = async () => {
    const current = new Set(rows.filter((r) => r.isTarget).map((r) => r.regionId));
    for (const r of sel) current.add(r);
    try {
      const res = await fetch(`${partyApiUrl(countryId, partyId)}/priority-region`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stateIds: [...current] }),
      });
      showToast(
        res.ok ? `Flagged ${sel.size} states as priority` : "Could not update priority",
        res.ok ? "success" : "error"
      );
      if (res.ok) await fetchRows();
    } catch {
      showToast("Network error", "error");
    }
  };

  const runBulkSpend = async () => {
    const eligible = [...sel].filter((id) => buildPreviews[id]?.ok);
    if (eligible.length === 0) {
      showToast("No eligible states in selection", "info");
      return;
    }
    if (estimate && estimate.totalPS > nationalPs + 1e-6) {
      showToast(
        `Not enough national PS: need ${estimate.totalPS}, have ${nationalPs.toFixed(1)}`,
        "error"
      );
      return;
    }
    // Cash check mirrors the PS one. Without it the run starts, drains the
    // national treasury partway down the selection, and the remaining states
    // come back refused — a half-done bulk with no warning up front.
    if (overBudget && estimate) {
      showToast(
        `Not enough national funds: need ${fmtLocalMoney(estimate.totalCash, countryId, worldFlags.preset)}, have ${fmtLocalMoney(natTreasury ?? 0, countryId, worldFlags.preset)}`,
        "error"
      );
      return;
    }
    setBusy(true);
    try {
      let done = 0;
      let failed = 0;
      let spent = 0;
      let spentCash = 0;
      let firstError = "";
      const noteFail = async (res?: Response) => {
        failed += 1;
        if (!firstError && res) {
          const d = await res.json().catch(() => ({}));
          if (d?.error) firstError = d.error;
        }
      };
      for (const region of eligible) {
        const base = regionPartyApiUrl(countryId, region, partyId);
        const res = await fetch(`${base}/build-org`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // National HQ bulk Build Org always spends the national reserve —
          // never the per-state PS column shown in the table.
          body: JSON.stringify({ psPool: "national", count: repeatCount }),
        });
        if (res.ok) {
          done += 1;
          const d = await res.json().catch(() => ({}));
          if (d.completed != null && d.completed < repeatCount) {
            failed += 1;
            firstError ||= d.stopReason ?? "Some builds could not be completed.";
          }
          if (typeof d?.psCost === "number") spent += d.psCost;
          if (typeof d?.cashCost === "number") {
            spentCash += d.cashCost;
            // Keep the local balance in step with the run so a second batch
            // selected before the parent refetch lands is checked honestly.
            setNatTreasury((t) => (t === undefined ? t : Math.max(0, t - d.cashCost)));
          }
          if (typeof d?.newPS === "number") setNationalPs(d.newPS);
        } else await noteFail(res);
      }

      if (done === 0) {
        // Nothing succeeded — surface the real reason (e.g. insufficient PS) and
        // keep the selection so the player can retry after fixing it.
        showToast(firstError || "Build Organization failed in all selected states", "error");
        return;
      }

      const cashPart = spentCash > 0 ? ` and ${fmtLocalMoney(spentCash, countryId, worldFlags.preset)}` : "";
      showToast(
        failed > 0
          ? `Built organization in ${done} states with national party PS${cashPart} · ${failed} incomplete${firstError ? `: ${firstError}` : ""}`
          : `Built organization in ${done} states with national party PS` +
              (spent > 0 ? ` (−${spent.toFixed(0)} PS${cashPart})` : ""),
        failed > 0 ? "info" : "success"
      );
      setBulkMode(null);
      setSel(new Set());
      setBuildPreviews({});
      await fetchRows();
      onNationalPsSpent?.();
    } finally {
      setBusy(false);
    }
  };

  const estimate = (() => {
    if (!bulkMode) return null;
    const previews = Object.fromEntries(
      Object.entries(buildPreviews).map(([id, preview]) => {
        if (!preview.ok || repeatCount === 1) return [id, preview];
        const quote = quoteOrganizationBatch({
          countryId: countryId.toUpperCase() as CountryId,
          scope: "national-targeted",
          pressure: preview.pressureValue ?? Math.max(0, preview.effectiveCost - 1),
          count: repeatCount,
          sizeMultiplier: preview.sizeMultiplier ?? 1,
        });
        return [
          id,
          { ...preview, effectiveCost: quote.psCost, cashPrice: quote.cashPrice, projectedGain: 0 },
        ];
      })
    );
    return sumBulkEstimate({ selected: [...sel], previews });
  })();

  /** Only guard when the balance is actually known — see `nationalTreasury`. */
  const overBudget =
    natTreasury !== undefined && estimate !== null && estimate.totalCash > natTreasury + 1e-6;

  const openRow = openId ? (rows.find((r) => r.regionId === openId) ?? null) : null;

  if (loading) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-6 text-body text-muted">
        Loading state parties…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Aggregate tiles */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Avg organization" value={`${totals.avgOrg.toFixed(1)}%`} />
        <Tile label="Total treasury" value={fmtMoney(totals.treasury)} />
        <Tile label="State parties' PS (total)" value={totals.ps.toFixed(0)} />
        <Tile label="National party PS" value={nationalPs.toFixed(1)} />
      </div>

      {/* Priority banner */}
      {weak.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-2 text-body">
          <span className="font-semibold text-warning">
            {weak.length} winnable states are under-organized
          </span>
          <div className="flex flex-wrap gap-1.5">
            {weak.slice(0, 6).map((r) => {
              const t = orgTier(r.organization);
              return (
                <button
                  key={r.regionId}
                  onClick={() => setOpenId(r.regionId)}
                  className="rounded-full border border-card-border px-2 py-0.5 text-body-sm"
                >
                  {displayCanadianRegionCode(r.regionId)}{" "}
                  <span style={{ color: toneColor(t.tone) }}>{r.organization.toFixed(0)}%</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-body-lg font-semibold text-muted">State parties</h3>
        <div className="flex items-center gap-2">
          {view === "map" && (
            <div className="inline-flex rounded-lg border border-card-border p-0.5 text-body-sm">
              {(["org", "reg"] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => setColorBy(c)}
                  className={`rounded px-2 py-1 ${colorBy === c ? "bg-primary text-white" : "text-muted"}`}
                >
                  {c === "org" ? "Organization" : "Registration"}
                </button>
              ))}
            </div>
          )}
          {hasMap && (
            <div className="inline-flex rounded-lg border border-card-border p-0.5 text-body-sm">
              {(["table", "map"] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  className={`rounded px-2 py-1 capitalize ${view === v ? "bg-primary text-white" : "text-muted"}`}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bulk bar (top) */}
      {sel.size > 0 && (
        <div className="sticky top-2 z-10 space-y-2 rounded-xl border border-card-border bg-card-elevated px-4 py-2 shadow-lg">
          {canSpendPs && bulkMode && (
            <fieldset disabled={busy} className="flex gap-2">
              <legend className="text-body-sm text-muted">Builds per selected region</legend>
              {[1, 5, 10].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={repeatCount === value}
                  onClick={() => setRepeatCount(value)}
                  className={`px-3 py-1 ${pillClass(repeatCount === value)}`}
                >
                  x{value}
                </button>
              ))}
            </fieldset>
          )}
          {canSpendPs && bulkMode && estimate && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-2 text-body-sm">
              <span className="font-medium">
                Build organization x{repeatCount} in each of {estimate.states} states with national
                party PS · Est. <b className="tabular-nums">{estimate.totalPS} PS</b>
                <span className="text-muted"> (have {nationalPs.toFixed(1)})</span>
                {estimate.totalCash > 0 ? (
                  <>
                    {" · "}
                    <b className="tabular-nums">{fmtLocalMoney(estimate.totalCash, countryId, worldFlags.preset)}</b>
                    {natTreasury !== undefined ? (
                      <span className="text-muted">
                        {" "}
                        (have {fmtLocalMoney(natTreasury, countryId, worldFlags.preset)})
                      </span>
                    ) : null}
                  </>
                ) : null}{" "}
                ·{" "}
                {repeatCount > 1 ? (
                  <span>Share gains are recalculated after each build.</span>
                ) : estimate.states > 1 ? (
                  <>
                    avg{" "}
                    <b className="tabular-nums">
                      +{(estimate.totalDelta / estimate.states).toFixed(2)}% Organization
                    </b>{" "}
                    each
                  </>
                ) : (
                  <b className="tabular-nums">+{estimate.totalDelta.toFixed(2)}% Organization</b>
                )}
                {estimate.skipped.length > 0 ? ` · ${estimate.skipped.length} skipped` : ""}
                {estimate.pending.length > 0 ? " · estimating…" : ""}
                {estimate.totalPS > nationalPs + 1e-6 ? (
                  <span className="ml-2 font-semibold text-error">Insufficient national PS</span>
                ) : null}
                {overBudget ? (
                  <span className="ml-2 font-semibold text-error">Insufficient national funds</span>
                ) : null}
              </span>
              <span className="flex gap-2">
                <button
                  disabled={
                    busy ||
                    estimate.states === 0 ||
                    estimate.totalPS > nationalPs + 1e-6 ||
                    overBudget
                  }
                  onClick={() => runBulkSpend()}
                  className="rounded-md bg-primary px-3 py-1 font-medium text-primary-foreground disabled:bg-card-border disabled:text-muted"
                >
                  {busy
                    ? "Working…"
                    : `Confirm (${estimate.totalPS} national PS${estimate.totalCash > 0 ? ` · ${fmtLocalMoney(estimate.totalCash, countryId, worldFlags.preset)}` : ""})`}
                </button>
                <button
                  className="text-muted hover:text-foreground"
                  onClick={() => setBulkMode(null)}
                >
                  Cancel
                </button>
              </span>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-body font-semibold">{sel.size} states</span>
            <div className="flex flex-wrap items-center gap-2 text-body-sm">
              {canManage && (
                <>
                  <button
                    onClick={bulkFund}
                    disabled={busy}
                    className="rounded-md border border-card-border bg-card px-3 py-1.5 font-semibold shadow-sm transition-colors hover:border-primary/60 hover:bg-primary/10 hover:text-primary disabled:opacity-50"
                  >
                    Fund $25K each
                  </button>
                  <button
                    onClick={bulkPriority}
                    disabled={busy}
                    className="rounded-md border border-card-border bg-card px-3 py-1.5 font-semibold shadow-sm transition-colors hover:border-primary/60 hover:bg-primary/10 hover:text-primary disabled:opacity-50"
                  >
                    Set priority
                  </button>
                </>
              )}
              {canSpendPs && (
                <button
                  onClick={() => setBulkMode("build")}
                  className={`rounded-md border px-3 py-1.5 font-semibold shadow-sm transition-colors ${bulkMode === "build" ? "border-primary bg-primary/15 text-primary" : "border-card-border bg-card hover:border-primary/60 hover:bg-primary/10"}`}
                >
                  Build org
                </button>
              )}
              <button
                className="text-muted hover:text-foreground"
                onClick={() => {
                  setSel(new Set());
                  setBulkMode(null);
                }}
              >
                Clear
              </button>
            </div>
          </div>
        </div>
      )}

      {view === "map" && hasMap ? (
        <StatePartyMap
          countryId={countryId}
          rows={rows}
          colorBy={colorBy}
          selected={openId}
          onSelect={(id) => setOpenId(id)}
        />
      ) : (
        <StatePartyTable
          rows={sortedRows}
          sel={sel}
          onToggle={toggle}
          onToggleAll={toggleAll}
          onOpen={setOpenId}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={onSort}
        />
      )}

      {openRow && (
        <StateDrawer
          row={openRow}
          countryCode={countryId}
          partyId={partyId}
          canManage={canManage}
          priorityLocked={false}
          onClose={() => setOpenId(null)}
          onFund={onFund}
          onTogglePriority={onTogglePriority}
          onRecruit={onRecruit}
        />
      )}
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-card-border bg-card p-3">
      <div className="text-body-sm text-muted">{label}</div>
      <div className="text-heading font-bold tabular-nums text-foreground">{value}</div>
    </div>
  );
}
