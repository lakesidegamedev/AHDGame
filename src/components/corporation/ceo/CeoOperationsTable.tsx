"use client";

import { Fragment, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { STATE_FLAGS } from "@/lib/constants/flags";
import { MAX_GROWTH_RATE, MIN_GROWTH_RATE } from "@/lib/constants/corporationsClient";
import { scaleMoney } from "@/lib/constants/moneyTimescale";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { WAGE_LEVEL_MAX, WAGE_LEVEL_MIN } from "@/lib/labour/laborCost";
import { getPolicyEffectInfo, PRODUCTION_POLICY_STEP_PER_TURN } from "@/lib/utils/productionPolicy";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { formatPercent, formatScore } from "@/lib/ui/numbers";
import { sortableColumnClass } from "@/lib/ui/tableColumns";
import type { CorporationDetail, SectorDetail } from "../CorporationPageTypes";
import {
  BuildQueueBadge,
  PlantCount,
  RUNNING_SOLD_HEADING,
  RUNNING_SOLD_HEADING_TITLE,
  RunningSoldReading,
  sectorBuildUrl,
  sectorPlantCount,
} from "../plantsPresentation";
import { buildRunningSoldView } from "@/lib/corporations/rules/runningSoldReading";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import {
  DenseSection,
  SmallButton,
  TableScroll,
  Td,
  Th,
  signTone,
  useCorpMoney,
} from "../dense/DenseKit";
import { SelectedSitesBar, type SiteCapacityFn } from "./SelectedSitesBar";
import BulkBuildCapacityDialog, {
  type BulkBuildRequestFn,
  type BulkBuildResponse,
} from "./BulkBuildCapacityDialog";
import { apiErrorText } from "@/lib/errors/catalog";
import { MAX_SELECTED_SITES } from "@/lib/corporations/rules/bulkSiteActions";
import BulkSiteActionDialog from "./BulkSiteActionDialog";
import { targetLabel } from "./controls/PricingSliders";

export type { SiteCapacityResult } from "./SelectedSitesBar";

/** Single-sector growth set, with optional preview (projected cost, no write). */
export type SectorGrowthFn = (
  sectorId: string,
  targetGrowthRate: number,
  body?: { preview?: boolean }
) => Promise<{
  ok: boolean;
  projectedCostPerTurn?: number;
  currentCostPerTurn?: number;
  costDeltaPerTurn?: number;
  error?: string;
}>;

export interface SectorLeverResult {
  ok: boolean;
  error?: string;
}

const POLICY_MIN = -25;
const POLICY_MAX = 25;
/** Price targets against the market, in percent. Anything finer is set on the site's own page. */
const PRICE_TARGETS = [100, 50, 25, 20, 15, 10, 5, 0, -5, -10, -15, -20, -25, -50] as const;

function signedPct(n: number): string {
  return `${n > 0 ? "+" : ""}${n}%`;
}

const clampPolicy = (n: number) => Math.max(POLICY_MIN, Math.min(POLICY_MAX, Math.round(n)));

/** Growth-cost previews come back on the daily clock; the table speaks per turn. */
const perTurn = (daily: number) => Math.round(scaleMoney(daily, "turn"));

const cellInput =
  "h-6 rounded-[calc(var(--corp-rad,6px)-2px)] border bg-background px-1 text-right font-mono text-body-sm tabular-nums text-foreground focus:border-foreground focus:outline-none disabled:opacity-50";

interface Pending<T> {
  value: T;
  base: T;
}

function shown<T>(server: T, pending: Pending<T> | null): T {
  return pending && pending.base === server ? pending.value : server;
}

type RowStatus = { tone: "success" | "error" | "muted"; text: string } | null;

interface RowProps {
  sector: SectorDetail;
  corpId: string;
  plantsMode: boolean;
  labourEnabled: boolean;
  selected: boolean;
  onToggleSelect: (sectorId: string) => void;
  fmt: (local: number) => string;
  fmtSigned: (local: number) => string;
  onSavePolicy: (sectorId: string, productionPolicy: number) => Promise<SectorLeverResult>;
  onSetPricing: (sectorId: string, targetPct: number) => Promise<SectorLeverResult>;
  onSetWage: (sectorId: string, wageLevel: number) => Promise<SectorLeverResult>;
  onSectorGrowth: SectorGrowthFn;
  columnCount: number;
  showMarginColumn?: boolean;
}

function OperationsRow({
  sector,
  corpId,
  plantsMode,
  labourEnabled,
  selected,
  onToggleSelect,
  fmt,
  fmtSigned,
  onSavePolicy,
  onSetPricing,
  onSetWage,
  onSectorGrowth,
  columnCount,
  showMarginColumn = false,
}: RowProps) {
  const [status, setStatus] = useState<RowStatus>(null);
  const [busy, setBusy] = useState(false);

  const serverPolicy = sector.productionPolicy ?? 0;
  const [policyDraft, setPolicyDraft] = useState<string | null>(null);
  const [pendingPolicy, setPendingPolicy] = useState<Pending<number> | null>(null);
  const policyValue = shown(serverPolicy, pendingPolicy);

  const serverTarget = Math.round((sector.pricingPosture ?? 0) * 100);
  const [pendingTarget, setPendingTarget] = useState<Pending<number> | null>(null);
  const targetValue = shown(serverTarget, pendingTarget);
  const targets = PRICE_TARGETS.some((target) => target === targetValue)
    ? PRICE_TARGETS
    : [...PRICE_TARGETS, targetValue].sort((a, b) => b - a);

  const serverWage = sector.wageLevel ?? 1;
  const [wageDraft, setWageDraft] = useState<string | null>(null);
  const [pendingWage, setPendingWage] = useState<Pending<number> | null>(null);
  const wageValue = shown(serverWage, pendingWage);

  const [growthDraft, setGrowthDraft] = useState<string | null>(null);
  const [growthPreview, setGrowthPreview] = useState<{
    target: number;
    projected: number;
    current: number;
    delta: number;
  } | null>(null);

  const active = sector.productionPolicyLevel ?? 0;
  const effects = getPolicyEffectInfo(active);
  const scale = (daily: number) => perTurn(daily);
  const revenue = sector.financialRevenue ?? sector.revenue;
  const margin = sector.fillAdjustedMarginPct ?? sector.effectiveProfitMargin;
  const flag = STATE_FLAGS[sector.stateId];

  async function run(action: () => Promise<SectorLeverResult>, success: string) {
    setBusy(true);
    setStatus({ tone: "muted", text: "Saving" });
    try {
      const r = await action();
      setStatus(
        r.ok ? { tone: "success", text: success } : { tone: "error", text: r.error ?? "Failed" }
      );
      return r.ok;
    } finally {
      setBusy(false);
    }
  }

  async function commitPolicy() {
    if (policyDraft === null) return;
    const parsed = Number(policyDraft);
    setPolicyDraft(null);
    if (!Number.isFinite(parsed)) return;
    const next = clampPolicy(parsed);
    if (next === policyValue) return;
    const ok = await run(() => onSavePolicy(sector._id, next), `Output target ${signedPct(next)}`);
    if (ok) setPendingPolicy({ value: next, base: serverPolicy });
  }

  async function commitTarget(next: number) {
    const ok = await run(() => onSetPricing(sector._id, next), targetLabel(next));
    if (ok) setPendingTarget({ value: next, base: serverTarget });
  }

  async function commitWage() {
    if (wageDraft === null) return;
    const parsed = Number(wageDraft);
    setWageDraft(null);
    if (!Number.isFinite(parsed)) return;
    const next = Math.round(Math.max(WAGE_LEVEL_MIN, Math.min(WAGE_LEVEL_MAX, parsed)) * 100) / 100;
    if (next === wageValue) return;
    const ok = await run(() => onSetWage(sector._id, next), `Wages ${formatScore(next, 2)}x`);
    if (ok) setPendingWage({ value: next, base: serverWage });
  }

  async function previewGrowth() {
    if (growthDraft === null) return;
    const parsed = Number(growthDraft);
    if (!Number.isFinite(parsed)) return;
    const target = Math.max(MIN_GROWTH_RATE, Math.min(MAX_GROWTH_RATE, parsed));
    setBusy(true);
    setStatus(null);
    const r = await onSectorGrowth(sector._id, target, { preview: true });
    setBusy(false);
    if (!r.ok) {
      setStatus({ tone: "error", text: r.error ?? "Preview failed" });
      return;
    }
    setGrowthPreview({
      target,
      projected: r.projectedCostPerTurn ?? 0,
      current: r.currentCostPerTurn ?? 0,
      delta: r.costDeltaPerTurn ?? 0,
    });
  }

  async function confirmGrowth() {
    if (!growthPreview) return;
    const target = growthPreview.target;
    setBusy(true);
    const r = await onSectorGrowth(sector._id, target);
    setBusy(false);
    setGrowthPreview(null);
    setGrowthDraft(null);
    setStatus(
      r.ok
        ? { tone: "success", text: `Growth target ${target}%` }
        : { tone: "error", text: r.error ?? "Failed" }
    );
  }

  const growthTarget = sector.targetGrowthRate ?? 0;

  return (
    <Fragment>
      <tr className={selected ? "bg-primary/5" : "hover:bg-card-elevated/40"}>
        <Td numeric={false} className="w-7 pr-1">
          <input
            type="checkbox"
            aria-label={`Select ${sector.stateName} ${sector.sectorLabel}`}
            checked={selected}
            onChange={() => onToggleSelect(sector._id)}
            className="h-3.5 w-3.5 accent-primary"
          />
        </Td>
        <Td numeric={false}>
          <div className="min-w-0 leading-tight">
            <Link
              href={`/corporation/${corpId}/sector/${sector._id}`}
              className="inline-flex max-w-[11.5rem] items-center gap-1.5 truncate font-medium text-foreground hover:underline"
            >
              {flag && (
                <Image
                  src={flag}
                  alt=""
                  width={16}
                  height={11}
                  className="h-[11px] w-4 shrink-0 rounded-[2px] object-cover"
                  unoptimized={bypassNextImageOptimization(flag)}
                />
              )}
              <span className="truncate">{sector.displayName ?? sector.stateName}</span>
            </Link>
            <div className="flex flex-wrap items-center gap-x-1.5 text-body-sm text-muted">
              <span className="truncate">{sector.sectorLabel}</span>
              {sector.mothballed && <span>mothballed</span>}
              {sector.embargoSuspended && <span className="text-error">embargo</span>}
            </div>
          </div>
        </Td>
        <Td align="right">{fmt(scale(revenue))}</Td>
        <Td
          align="right"
          className={`${sortableColumnClass(showMarginColumn, "xl")} ${signTone(margin)}`}
        >
          {Number.isFinite(margin) ? formatPercent(margin, 1) : "n/a"}
        </Td>
        <Td align="right" className={signTone(sector.profit)}>
          {fmtSigned(scale(sector.profit))}
          {sector.companyWorth != null && (
            <span
              className="block whitespace-nowrap text-body-sm text-muted"
              title="Profit plus the goods it gave your other sites for free, less the goods it took from them."
            >
              worth{" "}
              <span className={signTone(sector.companyWorth)}>
                {fmtSigned(scale(sector.companyWorth))}
              </span>{" "}
              to the company
            </span>
          )}
        </Td>
        {plantsMode ? (
          <>
            <Td align="right">
              <PlantCount sector={sector} compact className="block leading-tight" />
              <BuildQueueBadge
                queue={sector.buildQueueSummary}
                plantUnits={plantSizeForSector(sector)}
                plantSingular={facilitySingular(sector.sectorType)}
                plantPlural={facilityPlural(sector.sectorType)}
                compact
                className="leading-tight"
              />
            </Td>
            <Td align="right">
              <RunningSoldReading
                produced={sector.producedUnits}
                capacity={sector.capacityUnits}
                fill={sector.fillRate}
                band={sector.fillRateBand}
                ownSiteShare={sector.ownSiteShare}
                ownTruckHaulTeu={sector.ownTruckHaulTeu}
                plantCount={sectorPlantCount(sector)}
                compact
              />
            </Td>
          </>
        ) : (
          <Td align="right">
            <span className="inline-flex items-center gap-1">
              <span className="text-muted" title="Current growth rate">
                {sector.currentGrowthRate}%
              </span>
              <span aria-hidden className="text-muted/60">
                &rarr;
              </span>
              <input
                type="number"
                min={MIN_GROWTH_RATE}
                max={MAX_GROWTH_RATE}
                step={0.5}
                aria-label={`Growth target, ${sector.stateName} ${sector.sectorLabel}`}
                value={growthDraft ?? String(growthTarget)}
                disabled={busy || growthPreview !== null}
                onChange={(e) => setGrowthDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void previewGrowth();
                  if (e.key === "Escape") setGrowthDraft(null);
                }}
                className={`${cellInput} w-14 ${growthDraft !== null && Number(growthDraft) !== growthTarget ? "border-foreground/70" : "border-card-border"}`}
              />
              {growthDraft !== null && Number(growthDraft) !== growthTarget && !growthPreview && (
                <SmallButton onClick={() => void previewGrowth()} disabled={busy}>
                  Set growth
                </SmallButton>
              )}
            </span>
          </Td>
        )}
        <Td align="right">
          <div
            className="inline-flex flex-col items-end leading-tight"
            title={`Active level ${signedPct(active)}: revenue ${effects.revenue.label}, output ${effects.output.label}, inputs ${effects.input.label}. Moves ${PRODUCTION_POLICY_STEP_PER_TURN} points per turn toward target.`}
          >
            <input
              type="number"
              min={POLICY_MIN}
              max={POLICY_MAX}
              step={1}
              aria-label={`Output target, ${sector.stateName} ${sector.sectorLabel}`}
              value={policyDraft ?? String(policyValue)}
              disabled={busy}
              onChange={(e) => setPolicyDraft(e.target.value)}
              onBlur={() => void commitPolicy()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setPolicyDraft(null);
              }}
              className={`${cellInput} w-12 ${policyValue !== active ? "border-foreground/60" : "border-card-border"}`}
            />
            {policyValue !== active && (
              <span className={`font-mono text-body-sm ${signTone(active)}`}>
                now {signedPct(active)}
              </span>
            )}
          </div>
        </Td>
        {sector.pricingPosture !== undefined && (
          <Td align="right" numeric={false}>
            <select
              aria-label={`Pricing, ${sector.stateName} ${sector.sectorLabel}`}
              value={targetValue}
              disabled={busy}
              onChange={(e) => void commitTarget(Number(e.target.value))}
              className="h-6 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-1 text-body-sm text-foreground focus:border-foreground focus:outline-none disabled:opacity-50"
            >
              {targets.map((target) => (
                <option key={target} value={target}>
                  {target === 0 ? "Market" : signedPct(target)}
                </option>
              ))}
            </select>
          </Td>
        )}
        {labourEnabled && sector.wageLevel !== undefined && (
          <Td align="right">
            <input
              type="number"
              min={WAGE_LEVEL_MIN}
              max={WAGE_LEVEL_MAX}
              step={0.05}
              aria-label={`Wage level, ${sector.stateName} ${sector.sectorLabel}`}
              value={wageDraft ?? formatScore(wageValue, 2)}
              disabled={busy}
              onChange={(e) => setWageDraft(e.target.value)}
              onBlur={() => void commitWage()}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                if (e.key === "Escape") setWageDraft(null);
              }}
              className={`${cellInput} w-14 border-card-border`}
            />
          </Td>
        )}
        <Td align="right" numeric={false} className="whitespace-nowrap text-body-sm">
          <div className="inline-flex flex-col items-end leading-tight">
            {plantsMode && (
              <Link
                href={sectorBuildUrl(corpId, sector._id)}
                className="font-medium text-primary hover:underline"
              >
                Build
              </Link>
            )}
            {status && (
              <span
                className={`max-w-[7.5rem] truncate ${status.tone === "success" ? "text-success" : status.tone === "error" ? "text-error" : "text-muted"}`}
                title={status.text}
                role={status.tone === "error" ? "alert" : "status"}
              >
                {status.text}
              </span>
            )}
          </div>
        </Td>
      </tr>
      {growthPreview && (
        <tr>
          <td colSpan={columnCount} className="border-b border-card-border/60 px-2 py-1.5">
            <div
              className="flex flex-wrap items-center justify-end gap-2 text-body-sm"
              role="status"
            >
              <span className="text-foreground">
                Growth {growthPreview.target}%: about {fmt(perTurn(growthPreview.projected))}/turn
                once ramped, now {fmt(perTurn(growthPreview.current))}/turn (
                {fmtSigned(perTurn(growthPreview.delta))}).
              </span>
              <SmallButton tone="primary" onClick={() => void confirmGrowth()} disabled={busy}>
                {busy ? "Applying" : "Confirm"}
              </SmallButton>
              <SmallButton onClick={() => setGrowthPreview(null)} disabled={busy}>
                Cancel
              </SmallButton>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

type SortKey = "revenue" | "margin" | "profit" | "fill";

interface CeoOperationsTableProps {
  corporation: CorporationDetail;
  sectors: SectorDetail[];
  corpId: string;
  onSavePolicy: (sectorId: string, productionPolicy: number) => Promise<SectorLeverResult>;
  onSetPricing: (sectorId: string, targetPct: number) => Promise<SectorLeverResult>;
  onSetWage: (sectorId: string, wageLevel: number) => Promise<SectorLeverResult>;
  onCapacity: SiteCapacityFn;
  onSectorGrowth: SectorGrowthFn;
  onCapacityBuilt?: () => void;
}

/**
 * Every holding on one compact desktop-fit row with inline output, pricing,
 * wage, and build controls. Company-wide settings live on the controls above;
 * row checkboxes act on several sites at once.
 */
export default function CeoOperationsTable({
  corporation,
  sectors,
  corpId,
  onSavePolicy,
  onSetPricing,
  onSetWage,
  onCapacity,
  onSectorGrowth,
  onCapacityBuilt,
}: CeoOperationsTableProps) {
  const plantsMode = corporation.plantsMode === true;
  const labourEnabled = corporation.labourEnabled === true;
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const countryName = useCountryDisplayName();
  const [sortKey, setSortKey] = useState<SortKey>("revenue");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [typeFilter, setTypeFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkBuildOpen, setBulkBuildOpen] = useState(false);
  const [siteAction, setSiteAction] = useState<{
    action: "abandon" | "strategy";
    ids: string[];
    sectorType?: string;
  } | null>(null);

  const requestBulkBuild: BulkBuildRequestFn = async (body) => {
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/bulk-build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        // The status keeps a gateway cut-off (no JSON body) distinguishable
        // from a refusal the route explained in words.
        return {
          ok: false,
          error: apiErrorText(data, `Could not price these builds (HTTP ${res.status})`),
        };
      }
      return { ok: true, data: data as unknown as BulkBuildResponse };
    } catch {
      return { ok: false, error: "Network error" };
    }
  };

  const hasRowPricing = sectors.some((s) => s.pricingPosture !== undefined);
  const wagesEnabled = labourEnabled && sectors.some((s) => s.wageLevel !== undefined);

  const sectorIdSet = useMemo(() => new Set(sectors.map((s) => s._id)), [sectors]);
  const activeSelectedIds = useMemo(
    () => [...selectedIds].filter((id) => sectorIdSet.has(id)),
    [selectedIds, sectorIdSet]
  );

  const selectedTypes = new Set(
    sectors.filter((sector) => selectedIds.has(sector._id)).map((sector) => sector.sectorType)
  );
  const selectedType = selectedTypes.size === 1 ? [...selectedTypes][0] : undefined;

  const homeCountry = corporation.countryId;
  const typeOptions = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const s of sectors) {
      const existing = counts.get(s.sectorType);
      if (existing) existing.count += 1;
      else counts.set(s.sectorType, { label: s.sectorLabel, count: 1 });
    }
    return [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
  }, [sectors]);

  const sorted = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = sectors.filter((s) => {
      if (typeFilter !== "all" && s.sectorType !== typeFilter) return false;
      if (q) {
        const hay =
          `${s.displayName ?? ""} ${s.stateName} ${s.stateId} ${s.sectorLabel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const value: Record<SortKey, (s: SectorDetail) => number> = {
      revenue: (s) => s.financialRevenue ?? s.revenue,
      margin: (s) => s.fillAdjustedMarginPct ?? s.effectiveProfitMargin,
      profit: (s) => s.profit,
      fill: (s) => {
        const view = buildRunningSoldView({
          fill: s.fillRate,
          band: s.fillRateBand,
          ownSiteShare: s.ownSiteShare,
        });
        return view.placedPct ?? -1;
      },
    };
    const dir = sortDir === "asc" ? 1 : -1;
    return filtered.sort((a, b) => (value[sortKey](a) - value[sortKey](b)) * dir);
  }, [sectors, typeFilter, searchQuery, sortKey, sortDir]);

  const sortBy = (key: SortKey) => {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("desc");
    }
  };
  const sortState = (key: SortKey) => (key === sortKey ? sortDir : null);

  function toggleSelect(sectorId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sectorId)) next.delete(sectorId);
      else if (next.size < MAX_SELECTED_SITES) next.add(sectorId);
      return next;
    });
  }

  const allVisibleSelected = sorted.length > 0 && sorted.every((s) => selectedIds.has(s._id));

  function selectVisible(checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => sectorIdSet.has(id)));
      for (const sector of sorted) {
        if (!checked) next.delete(sector._id);
        else if (next.size < MAX_SELECTED_SITES) next.add(sector._id);
      }
      return next;
    });
  }

  // Checkbox, sector, revenue, margin, profit, (plants + run/placed | growth),
  // output, [pricing], [wages], build/status.
  const columnCount =
    5 + (plantsMode ? 2 : 1) + 1 + (hasRowPricing ? 1 : 0) + (wagesEnabled ? 1 : 0) + 1;

  return (
    <DenseSection
      id="ceo-operations"
      title="Operations"
      meta={`${sectors.length} sector${sectors.length === 1 ? "" : "s"}, per turn`}
      actions={
        sectors.length > 0 ? (
          <>
            {plantsMode && (
              <SmallButton tone="primary" onClick={() => setBulkBuildOpen(true)}>
                {activeSelectedIds.length > 0
                  ? `Build plants (${activeSelectedIds.length})`
                  : "Build plants"}
              </SmallButton>
            )}
          </>
        ) : undefined
      }
    >
      {sectors.length === 0 ? (
        <p className="py-2 text-body-sm text-muted">
          No sectors yet. Found the first plant from the Sectors tab.
        </p>
      ) : (
        <div className="space-y-2 pt-1">
          {sectors.length > 3 && (
            <div className="flex flex-wrap items-center gap-2 text-body-sm">
              {typeOptions.length > 1 && (
                <select
                  aria-label="Filter operations by sector type"
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
                >
                  <option value="all">All sector types ({sectors.length})</option>
                  {typeOptions.map(([typeKey, info]) => (
                    <option key={typeKey} value={typeKey}>
                      {info.label} ({info.count})
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                aria-label="Filter operations by state"
                placeholder="Filter by state..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-7 w-40 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground placeholder:text-muted focus:border-foreground focus:outline-none"
              />
              <SmallButton onClick={() => selectVisible(true)}>
                Select visible ({Math.min(sorted.length, MAX_SELECTED_SITES)})
              </SmallButton>
            </div>
          )}

          {activeSelectedIds.length > 0 && (
            <SelectedSitesBar
              selectedIds={activeSelectedIds}
              onClear={() => setSelectedIds(new Set())}
              onCapacity={plantsMode ? onCapacity : undefined}
              actions={
                <>
                  <SmallButton
                    disabled={!selectedType}
                    title={!selectedType ? "Select sites of the same sector type" : undefined}
                    onClick={() =>
                      setSiteAction({
                        action: "strategy",
                        ids: activeSelectedIds,
                        sectorType: selectedType,
                      })
                    }
                  >
                    Change strategy
                  </SmallButton>
                  <SmallButton
                    onClick={() => setSiteAction({ action: "abandon", ids: activeSelectedIds })}
                  >
                    Abandon sites
                  </SmallButton>
                  {activeSelectedIds.length === MAX_SELECTED_SITES && (
                    <span className="text-body-sm text-muted">
                      Up to {MAX_SELECTED_SITES} sites can be selected.
                    </span>
                  )}
                </>
              }
            />
          )}

          {siteAction && (
            <BulkSiteActionDialog
              corpId={corpId}
              sectorIds={siteAction.ids}
              sectorType={siteAction.sectorType}
              action={siteAction.action}
              fmt={money.fmt}
              onClose={() => setSiteAction(null)}
              onApplied={(ids) => {
                const applied = new Set(ids);
                setSelectedIds((prev) => new Set([...prev].filter((id) => !applied.has(id))));
                onCapacityBuilt?.();
              }}
            />
          )}

          {plantsMode && bulkBuildOpen && (
            <BulkBuildCapacityDialog
              corpId={corpId}
              open={bulkBuildOpen}
              onClose={() => setBulkBuildOpen(false)}
              sectors={sectors}
              initialSelectedIds={activeSelectedIds}
              homeCountry={homeCountry}
              countryLabel={(c) => countryName(c as CountryId)}
              fmt={money.fmt}
              cashLocal={corporation.liquidCapital}
              onRequest={requestBulkBuild}
              onApplied={() => {
                setSelectedIds(new Set());
                onCapacityBuilt?.();
              }}
            />
          )}

          <TableScroll>
            <table className="w-full border-collapse">
              <thead>
                <tr>
                  <Th className="w-7 pr-1">
                    <input
                      type="checkbox"
                      aria-label="Select all visible sectors"
                      checked={allVisibleSelected}
                      onChange={(event) => selectVisible(event.target.checked)}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                  </Th>
                  <Th>Sector</Th>
                  <Th align="right" onClick={() => sortBy("revenue")} sorted={sortState("revenue")}>
                    Revenue
                  </Th>
                  <Th
                    align="right"
                    className={sortableColumnClass(sortKey === "margin", "xl")}
                    onClick={() => sortBy("margin")}
                    sorted={sortState("margin")}
                  >
                    Margin
                  </Th>
                  <Th align="right" onClick={() => sortBy("profit")} sorted={sortState("profit")}>
                    Profit
                  </Th>
                  {plantsMode ? (
                    <>
                      <Th
                        align="right"
                        title="Plants built, and plants paid for and still being built."
                      >
                        Plants
                      </Th>
                      <Th
                        align="right"
                        onClick={() => sortBy("fill")}
                        sorted={sortState("fill")}
                        title={RUNNING_SOLD_HEADING_TITLE}
                      >
                        {RUNNING_SOLD_HEADING}
                      </Th>
                    </>
                  ) : (
                    <Th align="right" title="Current growth rate, and the target it moves toward.">
                      Growth
                    </Th>
                  )}
                  <Th
                    align="right"
                    title="Output target (-25 to +25). Active level moves 5 points per turn toward target."
                  >
                    Output
                  </Th>
                  {hasRowPricing && (
                    <Th
                      align="right"
                      title="Price target against the market. The site's own page also sets a lowest price and how it handles unsold stock."
                    >
                      Price
                    </Th>
                  )}
                  {wagesEnabled && (
                    <Th
                      align="right"
                      title="Wage multiplier. 1.00 is baseline pay; floors still apply."
                    >
                      Wage
                    </Th>
                  )}
                  <Th align="right">
                    {plantsMode ? "Build" : <span className="sr-only">Status</span>}
                  </Th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((s) => (
                  <OperationsRow
                    key={s._id}
                    sector={s}
                    corpId={corpId}
                    plantsMode={plantsMode}
                    labourEnabled={wagesEnabled}
                    selected={selectedIds.has(s._id)}
                    onToggleSelect={toggleSelect}
                    fmt={money.fmt}
                    fmtSigned={money.fmtSigned}
                    onSavePolicy={onSavePolicy}
                    onSetPricing={onSetPricing}
                    onSetWage={onSetWage}
                    onSectorGrowth={onSectorGrowth}
                    columnCount={columnCount}
                    showMarginColumn={sortKey === "margin"}
                  />
                ))}
              </tbody>
            </table>
          </TableScroll>
        </div>
      )}
    </DenseSection>
  );
}
