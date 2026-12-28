"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import {
  BULK_BUILD_MAX_FACILITIES,
  BULK_BUILD_MAX_PERCENT,
  BULK_BUILD_MAX_SECTORS,
  selectBulkBuildSectors,
  type BulkBuildRule,
} from "@/lib/corporations/rules/bulkBuildCapacity";
import { buildRunningSoldView } from "@/lib/corporations/rules/runningSoldReading";
import { runAfterBuildMessage } from "@/lib/corporations/rules/operatingReserve";
import { pacedBuildTurns } from "@/lib/corporations/rules/capexPacing";
import { plantSizeForSector, sectorPlantCount } from "@/lib/constants/facilityQuantum";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import type { BuildQueueSummary } from "@/lib/corporations/sectorBuildQueue";
import type { FillRateBand } from "@/lib/corporations/financialFogOfWar";
import { formatCount } from "@/lib/ui/numbers";
import {
  BuildQueueBadge,
  CAPACITY_UNIT_LABEL,
  PlantCount,
  RunningSoldReading,
  capacityUsedFraction,
  formatUnits,
} from "../plantsPresentation";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { PlantsData } from "@/app/corporation/[id]/sector/[sectorId]/types";
import {
  buildReturnSummary,
  forecastBlocker,
  type BuildReturnSummary,
  type ForecastBlocker,
} from "@/app/corporation/[id]/sector/[sectorId]/lib/investment";

function bulkRowPlantsLabel(units: number, plantUnits: number, sectorType: string): string {
  const plants = Math.max(1, Math.round(units / plantUnits));
  return `${formatCount(plants)} ${plants === 1 ? facilitySingular(sectorType) : facilityPlural(sectorType)}`;
}

/** The fields of a holding this dialog reads. */
export interface BulkBuildSectorOption {
  _id: string;
  stateId: string;
  stateName: string;
  countryId?: string;
  sectorType: string;
  mothballed?: boolean;
  strategyId?: string;
  capacityUnits?: number | null;
  plantCount?: number | null;
  producedUnits?: number | null;
  fillRate?: number | null;
  fillRateBand?: FillRateBand | null;
  ownSiteShare?: number | null;
  profit?: number;
  buildQueueSummary?: BuildQueueSummary | null;
}

/** One row of the bulk-build response, preview or result. */
export interface BulkBuildRow {
  sectorId: string;
  stateId: string;
  countryId: string;
  sectorType: string;
  capacityUnits: number;
  units: number;
  plantUnits?: number;
  plantCount?: number;
  costLocal: number;
  understaffed: boolean;
  status: "ready" | "over_budget" | "blocked" | "built" | "skipped";
  reason: string | null;
}

export interface BulkBuildResponse {
  mode: "preview" | "apply";
  cashLocal?: number;
  readyCount?: number;
  readyCostLocal?: number;
  cashAfterLocal?: number;
  builtCount?: number;
  spentLocal?: number;
  runCutPercent?: number;
  rows: BulkBuildRow[];
}

export type BulkBuildRequestFn = (body: {
  countryId: string | null;
  sectorType: string | null;
  sectorIds?: string[];
  rule: BulkBuildRule;
  mode: "preview" | "apply";
  maxTotalLocal?: number;
  overrideOperatingReserve?: boolean;
}) => Promise<{ ok: true; data: BulkBuildResponse } | { ok: false; error: string }>;

export type BulkRowForecast =
  | { kind: "loading" }
  | { kind: "ok"; summary: BuildReturnSummary }
  | { kind: "none"; reason: string };

const FORECAST_REASON: Record<ForecastBlocker | "unavailable", string> = {
  noCapacity: "No forecast yet: no plants running here",
  notRun: "No forecast yet: nothing produced last turn",
  mothballed: "No forecast while mothballed",
  ramping: "No forecast yet: still in its market support ramp",
  transition: "No forecast yet: changing strategy",
  upkeepBasis: "No forecast yet: standing running cost not recorded",
  other: "No forecast yet: last turn's results are incomplete",
  unavailable: "Forecast unavailable",
};

const FORECAST_CONCURRENCY = 4;

export function rowForecast(
  plants: PlantsData | null | undefined,
  units: number,
  plantUnits?: number
): BulkRowForecast {
  if (!plants) return { kind: "none", reason: FORECAST_REASON.unavailable };
  const buildTurnsOverride =
    typeof plantUnits === "number" && Number.isFinite(plantUnits) && plantUnits > 0
      ? pacedBuildTurns({
          baseTurns: plants.buildTurns,
          unitsOrdered: units,
          plantUnits,
          queuedUndeliveredUnits: plants.buildQuote.queuedUndeliveredUnits ?? 0,
        })
      : undefined;
  const summary = buildReturnSummary(plants, units, buildTurnsOverride);
  if (summary) return { kind: "ok", summary };
  return { kind: "none", reason: FORECAST_REASON[forecastBlocker(plants)] };
}

interface BulkBuildCapacityDialogProps {
  corpId?: string;
  open: boolean;
  onClose: () => void;
  sectors: BulkBuildSectorOption[];
  /** Sector ids pre-checked from the Operations table. */
  initialSelectedIds?: readonly string[];
  homeCountry: string;
  countryLabel: (countryId: string) => string;
  fmt: (local: number) => string;
  cashLocal: number;
  onRequest: BulkBuildRequestFn;
  onApplied: () => void;
}

const ALL = "*";
const PLANT_PRESETS = [1, 5, 10, 25] as const;
const PERCENT_PRESETS = [5, 10, 25, 50] as const;

const STATUS_LABEL: Record<BulkBuildRow["status"], string> = {
  ready: "Will build",
  over_budget: "Not enough cash",
  blocked: "Cannot build",
  built: "Built",
  skipped: "Skipped",
};

const STATUS_TONE: Record<BulkBuildRow["status"], string> = {
  ready: "text-success",
  over_budget: "text-warning",
  blocked: "text-muted",
  built: "text-success",
  skipped: "text-warning",
};

const CHIP_BASE =
  "inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border px-2 text-body-sm transition-colors disabled:opacity-50";
const CHIP_IDLE = "border-card-border bg-background text-muted hover:text-foreground";
const CHIP_ACTIVE = "border-primary bg-primary/15 font-medium text-foreground";

/**
 * Multi-sector capacity builder. Lets the CEO pick exact sectors via checkboxes,
 * country/type chips, state search, or presets, price the selected orders on
 * demand, and build in one confirmed pass.
 */
export default function BulkBuildCapacityDialog({
  corpId,
  open,
  onClose,
  sectors,
  initialSelectedIds,
  homeCountry,
  countryLabel,
  fmt,
  cashLocal,
  onRequest,
  onApplied,
}: BulkBuildCapacityDialogProps) {
  const [country, setCountry] = useState(ALL);
  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(initialSelectedIds ?? [])
  );
  const [ruleKind, setRuleKind] = useState<BulkBuildRule["kind"]>("facilities");
  const [facilities, setFacilities] = useState("1");
  const [percent, setPercent] = useState("10");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<BulkBuildResponse | null>(null);
  const [quotedIds, setQuotedIds] = useState<string[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<BulkBuildResponse | null>(null);

  const { formatAmount } = useCurrency();
  const [forecasts, setForecasts] = useState<Record<string, BulkRowForecast>>({});

  useEffect(() => {
    if (!corpId || !preview) return;
    const targets = preview.rows.filter((r) => r.units > 0 && r.status !== "blocked");
    let cancelled = false;
    let next = 0;
    async function worker() {
      while (!cancelled && next < targets.length) {
        const row = targets[next++];
        let value: BulkRowForecast;
        try {
          const res = await fetch(`/api/corporations/${corpId}/sectors/${row.sectorId}`);
          const data = (await res.json()) as { plants?: PlantsData | null };
          value = res.ok
            ? rowForecast(data.plants, row.units, row.plantUnits)
            : { kind: "none", reason: FORECAST_REASON.unavailable };
        } catch {
          value = { kind: "none", reason: FORECAST_REASON.unavailable };
        }
        if (!cancelled) setForecasts((prev) => ({ ...prev, [row.sectorId]: value }));
      }
    }
    void Promise.all(Array.from({ length: FORECAST_CONCURRENCY }, () => worker()));
    return () => {
      cancelled = true;
    };
  }, [corpId, preview]);

  const countries = useMemo(() => {
    const ids = [...new Set(sectors.map((s) => s.countryId ?? homeCountry))];
    return ids.sort((a, b) =>
      a === homeCountry ? -1 : b === homeCountry ? 1 : a.localeCompare(b)
    );
  }, [sectors, homeCountry]);

  const countrySectors = useMemo(
    () => sectors.filter((s) => country === ALL || (s.countryId ?? homeCountry) === country),
    [sectors, country, homeCountry]
  );

  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of countrySectors) {
      counts.set(s.sectorType, (counts.get(s.sectorType) ?? 0) + 1);
    }
    return [...counts.entries()].sort(
      (a, b) => b[1] - a[1] || typeLabel(a[0]).localeCompare(typeLabel(b[0]))
    );
  }, [countrySectors]);

  const visibleSectors = useMemo(() => {
    const q = search.trim().toLowerCase();
    return countrySectors
      .filter((s) => {
        if (!q) return true;
        return (
          s.stateName.toLowerCase().includes(q) ||
          s.stateId.toLowerCase().includes(q) ||
          typeLabel(s.sectorType).toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          (a.countryId ?? homeCountry).localeCompare(b.countryId ?? homeCountry) ||
          typeLabel(a.sectorType).localeCompare(typeLabel(b.sectorType)) ||
          a.stateName.localeCompare(b.stateName)
      );
  }, [countrySectors, search, homeCountry]);

  const orderedSelected = useMemo(
    () =>
      selectedIds.size === 0
        ? []
        : selectBulkBuildSectors(
            sectors.map((s) => ({
              sectorId: s._id,
              countryId: s.countryId ?? homeCountry,
              sectorType: s.sectorType,
              stateId: s.stateId,
            })),
            { sectorIds: [...selectedIds] }
          ).map((s) => s.sectorId),
    [sectors, selectedIds, homeCountry]
  );

  // The quote stays on screen after the selection changes so the CEO can compare
  // sector costs. It only prices the current selection when the same sectors
  // were quoted.
  const quoteFresh = useMemo(() => {
    if (!preview || !quotedIds) return false;
    if (quotedIds.length !== orderedSelected.length) return false;
    const current = new Set(orderedSelected);
    return quotedIds.every((id) => current.has(id));
  }, [preview, quotedIds, orderedSelected]);

  const rule = useMemo<BulkBuildRule | null>(() => {
    if (ruleKind === "facilities") {
      const n = wholeIn(facilities, 1, BULK_BUILD_MAX_FACILITIES);
      return n != null ? { kind: "facilities", count: n } : null;
    }
    const p = wholeIn(percent, 1, BULK_BUILD_MAX_PERCENT);
    return p != null ? { kind: "percent", percent: p } : null;
  }, [ruleKind, facilities, percent]);

  function invalidate() {
    setPreview(null);
    setQuotedIds(null);
    setConfirming(false);
    setResult(null);
    setError("");
  }

  function close() {
    if (busy) return;
    invalidate();
    onClose();
  }

  function updateSelection(next: Set<string>) {
    setSelectedIds(next);
    setConfirming(false);
    setResult(null);
    setError("");
  }

  function toggleSector(id: string) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    updateSelection(next);
  }

  function toggleTypeGroup(sectorType: string) {
    const group = countrySectors.filter((s) => s.sectorType === sectorType && !s.mothballed);
    const allIn = group.length > 0 && group.every((s) => selectedIds.has(s._id));
    const next = new Set(selectedIds);
    for (const s of group) {
      if (allIn) next.delete(s._id);
      else next.add(s._id);
    }
    updateSelection(next);
  }

  function applyPreset(preset: "hot" | "profitable" | "all" | "clear") {
    if (preset === "clear") {
      updateSelection(new Set());
      return;
    }
    const eligible = visibleSectors.filter((s) => !s.mothballed);
    let picked: BulkBuildSectorOption[];
    if (preset === "all") {
      picked = eligible;
    } else if (preset === "profitable") {
      picked = eligible.filter((s) => (s.profit ?? 0) > 0);
    } else {
      picked = eligible.filter((s) => {
        const run = capacityUsedFraction(s.producedUnits, s.capacityUnits);
        const placement = buildRunningSoldView({
          fill: s.fillRate,
          band: s.fillRateBand,
          ownSiteShare: s.ownSiteShare,
        });
        return (run ?? 0) >= 0.9 && (placement.placedPct ?? 0) >= 90;
      });
    }
    updateSelection(new Set(picked.slice(0, BULK_BUILD_MAX_SECTORS).map((s) => s._id)));
  }

  async function runPreview(overrideIds?: string[]) {
    const ids = overrideIds ?? orderedSelected;
    if (!rule || ids.length === 0 || ids.length > BULK_BUILD_MAX_SECTORS) return;
    setBusy(true);
    setError("");
    setResult(null);
    setConfirming(false);
    const r = await onRequest({
      countryId: null,
      sectorType: null,
      sectorIds: ids,
      rule,
      mode: "preview",
      overrideOperatingReserve: true,
    });
    setBusy(false);
    if (r.ok) {
      setPreview(r.data);
      setQuotedIds(ids);
    } else {
      setPreview(null);
      setQuotedIds(null);
      setError(r.error);
    }
  }

  const autoQuotedRef = useRef(false);
  useEffect(() => {
    if (!open || autoQuotedRef.current) return;
    if (
      initialSelectedIds &&
      initialSelectedIds.length > 0 &&
      initialSelectedIds.length <= BULK_BUILD_MAX_SECTORS &&
      rule
    ) {
      autoQuotedRef.current = true;
      const ids = selectBulkBuildSectors(
        sectors.map((s) => ({
          sectorId: s._id,
          countryId: s.countryId ?? homeCountry,
          sectorType: s.sectorType,
          stateId: s.stateId,
        })),
        { sectorIds: [...initialSelectedIds] }
      ).map((s) => s.sectorId);
      if (ids.length === 0) return;
      let cancelled = false;
      void onRequest({
        countryId: null,
        sectorType: null,
        sectorIds: ids,
        rule,
        mode: "preview",
        overrideOperatingReserve: true,
      }).then((r) => {
        if (cancelled) return;
        if (r.ok) {
          setPreview(r.data);
          setQuotedIds(ids);
        } else setError(r.error);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [open, initialSelectedIds, sectors, homeCountry, rule, onRequest]);

  async function runApply() {
    if (!rule || !preview || !quoteFresh || orderedSelected.length === 0) return;
    setBusy(true);
    setError("");
    const r = await onRequest({
      countryId: null,
      sectorType: null,
      sectorIds: orderedSelected,
      rule,
      mode: "apply",
      maxTotalLocal: preview.readyCostLocal,
      overrideOperatingReserve: true,
    });
    setBusy(false);
    setConfirming(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setPreview(null);
    setQuotedIds(null);
    setResult(r.data);
    setSelectedIds(new Set());
    if ((r.data.builtCount ?? 0) > 0) onApplied();
  }

  const shown = result ?? preview;
  const quotedBySector = useMemo(
    () => new Map((shown?.rows ?? []).map((r) => [r.sectorId, r])),
    [shown]
  );
  const selectedCount = orderedSelected.length;
  const tooMany = selectedCount > BULK_BUILD_MAX_SECTORS;
  const readyCount = preview?.readyCount ?? 0;
  const readyCost = preview?.readyCostLocal ?? 0;
  const cash = preview?.cashLocal ?? cashLocal;
  const allVisibleSelected =
    visibleSectors.length > 0 && visibleSectors.every((s) => selectedIds.has(s._id));
  const showForecastCol = Boolean(corpId && preview && !result);

  function plannedAddLabel(sector: BulkBuildSectorOption, quoted?: BulkBuildRow): string {
    if (quoted) {
      return quoted.plantUnits != null && quoted.plantUnits > 0
        ? `+${bulkRowPlantsLabel(quoted.units, quoted.plantUnits, quoted.sectorType)}`
        : `+${formatUnits(quoted.units)}`;
    }
    if (!rule) return "n/a";
    if (rule.kind === "facilities") {
      return `+${formatCount(rule.count)} ${rule.count === 1 ? facilitySingular(sector.sectorType) : facilityPlural(sector.sectorType)}`;
    }
    const plantsNow = sectorPlantCount({
      sectorType: sector.sectorType,
      strategyId: sector.strategyId,
      plantCount: sector.plantCount,
      capacityUnits: sector.capacityUnits,
    });
    const rawEst = Math.ceil((plantsNow * rule.percent) / 100);
    const est = Number.isFinite(rawEst) ? Math.max(1, rawEst) : Number.MAX_SAFE_INTEGER;
    return `+${formatCount(est)} (${rule.percent}%)`;
  }

  return (
    <Modal
      open={open}
      onClose={close}
      scrollable
      maxWidthClass="max-w-4xl max-h-[calc(100dvh-4rem)] flex flex-col"
      bodyClassName="flex min-h-0 flex-1 flex-col"
      title="Build plants across sectors"
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-5">
        {/* Quick selection filters: country, sector-type chips, state search, presets */}
        <div className="space-y-2.5">
          {countries.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 text-body-sm">
              <span className="font-medium text-muted">Country</span>
              <select
                aria-label="Country"
                value={country}
                disabled={busy}
                onChange={(e) => setCountry(e.target.value)}
                className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
              >
                <option value={ALL}>All countries ({sectors.length})</option>
                {countries.map((c) => (
                  <option key={c} value={c}>
                    {countryLabel(c)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {types.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-body-sm">
              <span className="font-medium text-muted">Toggle type</span>
              {types.map(([typeKey, count]) => {
                const group = countrySectors.filter(
                  (s) => s.sectorType === typeKey && !s.mothballed
                );
                const allIn = group.length > 0 && group.every((s) => selectedIds.has(s._id));
                return (
                  <button
                    key={typeKey}
                    type="button"
                    disabled={busy || group.length === 0}
                    onClick={() => toggleTypeGroup(typeKey)}
                    className={`${CHIP_BASE} ${allIn ? CHIP_ACTIVE : CHIP_IDLE}`}
                  >
                    {typeLabel(typeKey)} ({count})
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-body-sm">
            <input
              type="text"
              aria-label="Filter sectors by state or type"
              placeholder="Filter by state or sector..."
              value={search}
              disabled={busy}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 w-48 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
            />
            <span className="text-muted">Presets</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => applyPreset("hot")}
              className={`${CHIP_BASE} ${CHIP_IDLE}`}
            >
              High run (&ge;90%)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => applyPreset("profitable")}
              className={`${CHIP_BASE} ${CHIP_IDLE}`}
            >
              Profitable
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => applyPreset("all")}
              className={`${CHIP_BASE} ${CHIP_IDLE}`}
            >
              All visible ({visibleSectors.filter((s) => !s.mothballed).length})
            </button>
            {selectedCount > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => applyPreset("clear")}
                className={`${CHIP_BASE} ${CHIP_IDLE}`}
              >
                Clear ({selectedCount})
              </button>
            )}
          </div>
        </div>

        {/* Sizing controls: segmented + Plants / + % capacity with quick presets */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-card-border bg-card-muted/50 px-3.5 py-2.5 text-body-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-muted">Build per sector</span>
            <div className="inline-flex rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border p-0.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRuleKind("facilities");
                  invalidate();
                }}
                className={`h-6 rounded-[calc(var(--corp-rad,6px)-3px)] px-2 text-body-sm ${
                  ruleKind === "facilities"
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                + Plants
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setRuleKind("percent");
                  invalidate();
                }}
                className={`h-6 rounded-[calc(var(--corp-rad,6px)-3px)] px-2 text-body-sm ${
                  ruleKind === "percent"
                    ? "bg-primary/15 font-medium text-foreground"
                    : "text-muted hover:text-foreground"
                }`}
              >
                + % capacity
              </button>
            </div>

            {ruleKind === "facilities" ? (
              <>
                <div className="inline-flex items-center gap-1">
                  {PLANT_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setFacilities(String(n));
                        invalidate();
                      }}
                      className={`${CHIP_BASE} font-mono ${
                        facilities === String(n) ? CHIP_ACTIVE : CHIP_IDLE
                      }`}
                    >
                      +{n}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Facilities per sector"
                  value={facilities}
                  disabled={busy}
                  onChange={(e) => {
                    setFacilities(e.target.value);
                    invalidate();
                  }}
                  className="h-7 w-28 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-center font-mono tabular-nums text-foreground"
                />
              </>
            ) : (
              <>
                <div className="inline-flex items-center gap-1">
                  {PERCENT_PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setPercent(String(p));
                        invalidate();
                      }}
                      className={`${CHIP_BASE} font-mono ${
                        percent === String(p) ? CHIP_ACTIVE : CHIP_IDLE
                      }`}
                    >
                      +{p}%
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Percent of current capacity"
                  value={percent}
                  disabled={busy}
                  onChange={(e) => {
                    setPercent(e.target.value);
                    invalidate();
                  }}
                  className="h-7 w-20 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-center font-mono tabular-nums text-foreground"
                />
                <span className="text-muted">%</span>
              </>
            )}
          </div>
          <span className="text-muted">
            Cash <strong className="font-mono tabular-nums text-foreground">{fmt(cash)}</strong>
          </span>
        </div>

        {(tooMany || !rule) && (
          <div className="space-y-1 text-body-sm text-warning">
            {tooMany && (
              <p>
                {selectedCount} sectors selected. Narrow to {BULK_BUILD_MAX_SECTORS} or fewer.
              </p>
            )}
            {!rule && (
              <p>
                {ruleKind === "facilities"
                  ? "Enter a valid whole number of facilities (at least 1)."
                  : "Enter a valid whole percentage (at least 1%)."}
              </p>
            )}
          </div>
        )}

        {/* Direct interactive checklist table */}
        <div className="overflow-x-auto rounded-lg border border-card-border">
          <table className="w-full border-collapse text-body-sm">
            <thead className="bg-card-muted/60 text-body-sm text-muted">
              <tr>
                <th className="w-8 py-2 pl-3 pr-2 text-left">
                  <input
                    type="checkbox"
                    aria-label="Select all visible sectors"
                    checked={allVisibleSelected}
                    disabled={busy || visibleSectors.length === 0}
                    onChange={(e) => {
                      const next = new Set(selectedIds);
                      for (const s of visibleSectors) {
                        if (e.target.checked) next.add(s._id);
                        else next.delete(s._id);
                      }
                      updateSelection(next);
                    }}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                </th>
                <th className="px-2 py-2 text-left font-medium">Sector</th>
                <th className="px-2 py-2 text-right font-medium">Plants</th>
                <th className="px-2 py-2 text-right font-medium">Run / placed</th>
                <th className="px-2 py-2 text-right font-medium">Build</th>
                <th className="px-2 py-2 text-right font-medium">Cost</th>
                {showForecastCol && (
                  <th
                    className="px-2 py-2 text-right font-medium"
                    title="Estimate from last turn's results, the same as the build dialog on the sector page"
                  >
                    Profit/turn, payback
                  </th>
                )}
                <th className="py-2 pl-2 pr-3 text-left font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleSectors.map((sector) => {
                const isSelected = selectedIds.has(sector._id);
                const quoted = quotedBySector.get(sector._id);
                const hasPlantMetrics = sector.capacityUnits != null || sector.plantCount != null;
                return (
                  <tr
                    key={sector._id}
                    className={`border-t border-card-border ${
                      isSelected ? "bg-primary/5" : "hover:bg-card-elevated/40"
                    } ${sector.mothballed ? "opacity-65" : ""}`}
                  >
                    <td className="py-1.5 pl-3 pr-2">
                      <input
                        type="checkbox"
                        aria-label={`Select ${sector.stateName} ${typeLabel(sector.sectorType)}`}
                        checked={isSelected}
                        disabled={busy}
                        onChange={() => toggleSector(sector._id)}
                        className="h-3.5 w-3.5 accent-primary"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-foreground">
                      <span className="font-medium">
                        {displayCanadianRegionCode(sector.stateName)}
                      </span>{" "}
                      <span className="text-muted">{typeLabel(sector.sectorType)}</span>
                      {sector.mothballed && <span className="ml-1.5 text-muted">mothballed</span>}
                      {quoted?.understaffed &&
                        (quoted.status === "ready" || quoted.status === "built") && (
                          <span
                            className="ml-1.5 inline-flex items-center gap-0.5 text-warning"
                            title="This sector already cannot fill all its jobs. New jobs may stay vacant unless you raise pay or the local workforce grows."
                          >
                            <AlertTriangle className="h-3 w-3" aria-hidden />
                            short of workers
                          </span>
                        )}
                    </td>
                    <td
                      className="px-2 py-1.5 text-right font-mono tabular-nums text-muted"
                      title={
                        quoted
                          ? `${formatUnits(quoted.capacityUnits)} ${CAPACITY_UNIT_LABEL} at full run`
                          : undefined
                      }
                    >
                      {quoted?.plantCount != null ? (
                        formatCount(quoted.plantCount)
                      ) : hasPlantMetrics ? (
                        <>
                          <PlantCount sector={sector} compact className="block leading-tight" />
                          <BuildQueueBadge
                            queue={sector.buildQueueSummary}
                            plantUnits={plantSizeForSector(sector)}
                            plantSingular={facilitySingular(sector.sectorType)}
                            plantPlural={facilityPlural(sector.sectorType)}
                            compact
                            className="leading-tight"
                          />
                        </>
                      ) : quoted ? (
                        formatUnits(quoted.capacityUnits)
                      ) : (
                        "n/a"
                      )}
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      {hasPlantMetrics ? (
                        <RunningSoldReading
                          produced={sector.producedUnits}
                          capacity={sector.capacityUnits}
                          fill={sector.fillRate}
                          band={sector.fillRateBand}
                          ownSiteShare={sector.ownSiteShare}
                          plantCount={sectorPlantCount(sector)}
                          compact
                        />
                      ) : (
                        <span className="text-muted">n/a</span>
                      )}
                    </td>
                    <td
                      className={`px-2 py-1.5 text-right font-mono tabular-nums ${
                        isSelected ? "font-medium text-foreground" : "text-muted"
                      }`}
                    >
                      {isSelected || quoted ? plannedAddLabel(sector, quoted) : "n/a"}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums text-foreground">
                      {quoted ? (quoted.costLocal > 0 ? fmt(quoted.costLocal) : "n/a") : "n/a"}
                    </td>
                    {showForecastCol && (
                      <td
                        className="px-2 py-1.5 text-right tabular-nums text-muted"
                        data-testid={`bulk-forecast-${sector._id}`}
                      >
                        <ForecastCell
                          forecast={forecasts[sector._id]}
                          applicable={
                            quoted != null && quoted.units > 0 && quoted.status !== "blocked"
                          }
                          fmtAnchor={formatAmount}
                        />
                      </td>
                    )}
                    <td className="py-1.5 pl-2 pr-3">
                      {quoted ? (
                        <>
                          <span className={`font-medium ${STATUS_TONE[quoted.status]}`}>
                            {STATUS_LABEL[quoted.status]}
                          </span>
                          {quoted.reason && (
                            <span className="block text-muted">{quoted.reason}</span>
                          )}
                        </>
                      ) : isSelected ? (
                        <span className="text-muted">Selected</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {preview && !result && (
          <div className="rounded-lg border border-card-border bg-card-muted/60 p-4 text-body-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-semibold text-foreground">
                {quoteFresh
                  ? `${readyCount} of ${preview.rows.length} sectors can be built`
                  : `Last quote: ${readyCount} of ${preview.rows.length} sectors could be built`}
              </p>
              <p className="text-heading font-bold tabular-nums text-foreground">
                {fmt(readyCost)}
              </p>
            </div>
            <p className="mt-1 text-muted">
              Cash {fmt(cash)}, leaving {fmt(preview.cashAfterLocal ?? cash - readyCost)}.
            </p>
            {!quoteFresh && (
              <p className="mt-1 text-warning">
                Selection changed since this quote. Requote to price the sectors selected now.
              </p>
            )}
            {preview.runCutPercent !== undefined && preview.runCutPercent > 0 && readyCount > 0 && (
              <p className="mt-2 text-body-sm text-warning">
                {runAfterBuildMessage({
                  cashAfterText: fmt(preview.cashAfterLocal ?? cash - readyCost),
                  cutPercent: preview.runCutPercent,
                  belowReserve: false,
                })}
              </p>
            )}
          </div>
        )}

        {result && (
          <div className="rounded-lg border border-success/30 bg-success/10 p-4 text-body-sm">
            <p className="font-semibold text-foreground">
              Built {result.builtCount ?? 0} of {result.rows.length} sectors for{" "}
              {fmt(result.spentLocal ?? 0)}.
            </p>
            {result.cashAfterLocal != null && (
              <p className="mt-1 text-muted">Cash left: {fmt(result.cashAfterLocal)}.</p>
            )}
          </div>
        )}

        {confirming && preview && (
          <div
            className="rounded-lg border border-warning/30 bg-warning/10 p-4 text-body-sm"
            role="alertdialog"
            aria-label="Confirm bulk build"
          >
            <p className="font-semibold text-foreground">
              Spend up to {fmt(readyCost)} building in {readyCount} sector
              {readyCount === 1 ? "" : "s"}?
            </p>
          </div>
        )}

        {error && (
          <p className="rounded-lg border border-error/30 bg-error/10 px-3 py-2 text-body-sm text-error">
            {error}
          </p>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-b-xl border-t border-card-border bg-card px-5 py-3.5">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <div>
            <p className="text-body-sm text-muted">Selected</p>
            <p className="text-body font-bold tabular-nums text-foreground">
              {selectedCount} sector{selectedCount === 1 ? "" : "s"}
            </p>
          </div>
          <div>
            <p className="text-body-sm text-muted">
              {result ? "Spent" : quoteFresh ? "Quoted total" : "Last quote"}
            </p>
            <p className="text-body font-bold tabular-nums text-foreground">
              {fmt(result ? (result.spentLocal ?? 0) : readyCost)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={confirming ? () => setConfirming(false) : close}
            disabled={busy}
          >
            {result ? "Close" : confirming ? "Back" : "Cancel"}
          </Button>
          {!result &&
            (confirming ? (
              <Button
                variant="primary"
                onClick={() => void runApply()}
                disabled={busy}
                isLoading={busy}
              >
                Confirm {fmt(readyCost)}
              </Button>
            ) : preview ? (
              <>
                <Button
                  variant="secondary"
                  onClick={() => void runPreview()}
                  disabled={busy || !rule || selectedCount === 0 || tooMany}
                  isLoading={busy}
                >
                  {quoteFresh
                    ? "Requote"
                    : `Requote ${selectedCount} sector${selectedCount === 1 ? "" : "s"}`}
                </Button>
                {quoteFresh && (
                  <Button
                    variant="primary"
                    onClick={() => setConfirming(true)}
                    disabled={busy || readyCount === 0}
                  >
                    Build plants in {readyCount} sector{readyCount === 1 ? "" : "s"}
                  </Button>
                )}
              </>
            ) : (
              <Button
                variant="primary"
                onClick={() => void runPreview()}
                disabled={busy || !rule || selectedCount === 0 || tooMany}
                isLoading={busy}
              >
                Quote {selectedCount} sector{selectedCount === 1 ? "" : "s"}
              </Button>
            ))}
        </div>
      </div>
    </Modal>
  );
}

function ForecastCell({
  forecast,
  applicable,
  fmtAnchor,
}: {
  forecast: BulkRowForecast | undefined;
  applicable: boolean;
  fmtAnchor: (anchor: number) => string;
}) {
  if (!applicable) return <>n/a</>;
  if (!forecast || forecast.kind === "loading") return <>Estimating</>;
  if (forecast.kind === "none") return <>{forecast.reason}</>;
  const { profitPerTurn, paybackTurn } = forecast.summary;
  return (
    <>
      <span className={profitPerTurn <= 0 ? "text-warning" : "text-foreground"}>
        {fmtAnchor(profitPerTurn)}
      </span>
      <span className="block">
        {paybackTurn != null ? `payback in ${paybackTurn} turns` : "no payback in the forecast"}
      </span>
    </>
  );
}

function typeLabel(type: string): string {
  return OPERATING_SECTOR_TYPE_LABELS[type as OperatingSectorType] ?? type;
}

function wholeIn(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}
