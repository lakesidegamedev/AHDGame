"use client";

import {
  consolidateSiteStatements,
  reconcileSiteStatements,
} from "@/lib/corporations/rules/siteStatement";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
  SPRAWL_SECTOR_THRESHOLD,
  SPRAWL_PENALTY_PER_PAIR,
  LOGISTICS_MAX_SPRAWL_EFFECT,
  getSprawlModifier,
  sprawlLimits,
  isSprawlExemptSectorType,
} from "@/lib/constants/corporations";
import { PURE_SPECIALIST_COST_DISCOUNT } from "@/lib/stores/rules/stock/conglomerateScope";
import {
  MONEY_PERIODS,
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_HELP,
  MONEY_PERIOD_LABEL,
  MONEY_PERIOD_SUFFIX,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import { useCurrency } from "@/contexts/CurrencyContext";
import { resolveCorpDisplayCurrency } from "@/lib/corporations/resolveCorpDisplayCurrency";
import type { SectorDetail } from "./CorporationPageTypes";
import ExpandMarketModal from "./ExpandMarketModal";
import { SectorTableHeader, sectorTableGrid } from "./SectorTableHeader";
import { SectorRow } from "./SectorRow";
import {
  sortOptionsFor,
  sortSectors,
  sumSectorDisplayRevenue,
  sectorDisplayProfit,
  type SectorSortKey,
  type SortDir,
} from "./sectorSortUtils";
import {
  CAPACITY_UNIT_LABEL,
  RunningSoldReading,
  formatUnits,
  sectorPlantCount,
} from "./plantsPresentation";
import { computeFillRate, fillRateBand } from "@/lib/corporations/financialFogOfWar";
import {
  buildOnePhrase,
  capitalizeFacility,
  facilityPlural,
} from "@/lib/constants/facilityVocabulary";
import { SectorTypeDossier } from "./SectorTypeDossier";
import { SectorStrategyPanel } from "./SectorStrategyPanel";
import type { SectorTypeMetricContext } from "./sectorTypeMetrics";
import { DenseSection, InlineStatus, Segmented, signTone } from "./dense/DenseKit";
import { Toolbar, ToolbarButton, ToolbarInput, ToolbarSelect } from "@/components/ui/Toolbar";

interface SectorsTabProps {
  sectors: SectorDetail[];
  isCeo: boolean;
  corpId: string;
  /** Primary corporation type — used for expand modal type pre-selection */
  corporationType: OperatingSectorType;
  /** Secondary corporation type — may be null */
  corporationSecondaryType?: OperatingSectorType | null;
  /** Corporation liquid capital — used for afford checks in expand modal */
  liquidCapital: number;
  /** Corp currency code for all per-sector money fields (v0.2.6). */
  liquidCurrencyCode?: string | null;
  /** HQ country — fallback when liquidCurrencyCode is missing (private redaction). */
  countryId?: string | null;
  /** Corporation logistics strength — used for sprawl penalty display */
  logisticsStrength?: number | null;
  /** Size-weighted slots sprawl is charged on; absent until a turn has recorded them. */
  sprawlSlots?: number;
  /** Active industries, given only where the single-industry credit applies. */
  activeIndustryCount?: number;
  onAbandonSector: (sectorId: string) => void;
  abandoningSectorId: string | null;
  /** Plants tier, CEO: mothball or reactivate a sector from its row menu. */
  onMothballSector?: (sectorId: string, action: "mothball" | "reactivate") => void;
  /** Sectors with a mothball or reactivate request in flight. */
  mothballingSectorIds?: ReadonlySet<string>;
  sectorsMessage: { type: "error" | "success"; text: string } | null;
  onStrategyChange?: (sectorId: string, strategyId: string) => void;
  /** May change sector strategies; defaults to isCeo (the controlling parent's CEO also may). */
  canChangeStrategy?: boolean;
  strategyUpdatingSectorId?: string | null;
  onGrowthChange?: (sectorId: string, newRate: number) => void;
  growthUpdatingSectorId?: string | null;
  onCancelTransition?: (sectorId: string) => void;
  cancelTransitionSectorId?: string | null;
  currentTurn: number;
  periodView?: MoneyPeriod;
  onPeriodViewChange?: (v: MoneyPeriod) => void;
  /**
   * Plants tier: sectors are plants you build, so the table swaps its growth
   * columns for Capacity and Fill. Defaults false so every non-plants world
   * renders byte-identically to before.
   */
  plantsMode?: boolean;
  mediaOperatingModelsEnabled?: boolean;
  /** Deep-link from state board: open expand modal on mount. */
  expandOnMount?: boolean;
  /** Deep-link: preselect this sector type in the expand modal. */
  expandSectorType?: OperatingSectorType;
  /** Deep-link: focus this state once suggestions load. */
  expandStateId?: string;
  /** Called after consuming expand deep-link params (clear URL). */
  onExpandDeepLinkConsumed?: () => void;
  /** A rival viewer may plan a split of these plants from the margins drawer. */
  canSplitRivalPlants?: boolean;
  /**
   * Panels shown between the action row and the sector list. The page passes
   * its product panels here so the primary action stays at the top of the tab.
   */
  leadPanels?: ReactNode;
}

export default function SectorsTab({
  sectors,
  isCeo,
  corpId,
  corporationType,
  corporationSecondaryType,
  liquidCapital,
  liquidCurrencyCode,
  countryId,
  logisticsStrength,
  sprawlSlots,
  activeIndustryCount,
  onAbandonSector,
  abandoningSectorId,
  onMothballSector,
  mothballingSectorIds,
  sectorsMessage,
  onStrategyChange,
  canChangeStrategy,
  strategyUpdatingSectorId,
  onGrowthChange,
  growthUpdatingSectorId,
  onCancelTransition,
  cancelTransitionSectorId: _cancelTransitionSectorId,
  currentTurn,
  periodView: periodViewProp,
  onPeriodViewChange,
  plantsMode = false,
  mediaOperatingModelsEnabled = false,
  expandOnMount = false,
  expandSectorType,
  expandStateId,
  onExpandDeepLinkConsumed,
  canSplitRivalPlants = false,
  leadPanels,
}: SectorsTabProps) {
  const { formatAmount, toInternalFrom } = useCurrency();
  // Post-v0.2.6: sector revenue / profit / growthCost are in corp currency.
  const liquidCode = resolveCorpDisplayCurrency({ liquidCurrencyCode, countryId });
  const fmtMoney = (val: number) => {
    const anchor = liquidCode ? toInternalFrom(val, liquidCode) : val;
    return formatAmount(anchor, liquidCode);
  };
  // ₳-anchored amounts (e.g. for-sale listing price) skip the local→anchor pre-conversion.
  const fmtAnchor = (val: number) => formatAmount(val, liquidCode);

  const tableGrid = sectorTableGrid(plantsMode);
  const typeSelectId = useId();
  const [sortKey, setSortKey] = useState<SectorSortKey>("location");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [filterText, setFilterText] = useState("");
  const [filterType, setFilterType] = useState<string>("");
  const [openSectorMenuId, setOpenSectorMenuId] = useState<string | null>(null);
  // CEO identity resolves async after /character/me. Initializing open state from
  // `expandOnMount && isCeo` on first paint drops the deep link (ticket #1004).
  const [expandModalOpen, setExpandModalOpen] = useState(false);
  const [deepLinkType] = useState<OperatingSectorType | undefined>(expandSectorType);
  const [deepLinkState] = useState<string | undefined>(expandStateId);
  // Set when the expand flow is opened from a type dossier, so the modal skips
  // the type picker and opens on the division the player was already reading.
  const [expandTypeOverride, setExpandTypeOverride] = useState<OperatingSectorType | undefined>(
    undefined
  );
  const deepLinkHandledRef = useRef(false);

  const openExpandModal = (type?: OperatingSectorType) => {
    setExpandTypeOverride(type);
    setExpandModalOpen(true);
  };

  useEffect(() => {
    if (!expandOnMount || !isCeo || deepLinkHandledRef.current) return;
    const openTimer = window.setTimeout(() => {
      if (deepLinkHandledRef.current) return;
      deepLinkHandledRef.current = true;
      setExpandModalOpen(true);
      onExpandDeepLinkConsumed?.();
    }, 0);
    return () => window.clearTimeout(openTimer);
  }, [expandOnMount, isCeo, onExpandDeepLinkConsumed]);

  const [localPeriodView, setLocalPeriodView] = useState<MoneyPeriod>("turn");
  const timeScale = periodViewProp ?? localPeriodView;
  const setTimeScale = onPeriodViewChange ?? setLocalPeriodView;

  useEffect(() => {
    if (!openSectorMenuId) return;

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-sector-menu-root]")) return;
      setOpenSectorMenuId(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenSectorMenuId(null);
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openSectorMenuId]);

  const singleIndustryCreditPercent = Math.round(PURE_SPECIALIST_COST_DISCOUNT * 100);
  const totalSectors = sectors.length;
  const hasSecondaryType = !!corporationSecondaryType;
  // Logistics strength is hidden from some viewers, so it can be absent or NaN.
  const lsKnown = typeof logisticsStrength === "number" && Number.isFinite(logisticsStrength);
  const safeLogisticsStrength = lsKnown ? logisticsStrength : 0;
  const sprawl = sprawlLimits(safeLogisticsStrength, hasSecondaryType);
  const effectiveThreshold = Math.round(sprawl.threshold);
  const usedSlots = sprawlSlots ?? totalSectors;
  // Logistics sectors never pay sprawl, so an all-logistics corp carries none.
  const sprawlExposed = sectors.some((sector) => !isSprawlExemptSectorType(sector.sectorType));
  const currentSprawlPenalty =
    sprawlExposed && lsKnown
      ? getSprawlModifier(usedSlots, safeLogisticsStrength, hasSecondaryType)
      : 0;

  // Stored money figures are daily (24-turn) rates; moneyTimescale owns the
  // conversion so every surface shows the same number in the same unit.
  const scaleFactor = MONEY_PERIOD_FACTOR[timeScale];
  const scaleLabel = MONEY_PERIOD_SUFFIX[timeScale];

  const sectorTypes = useMemo(() => {
    const groups = new Map<
      string,
      {
        sectorType: string;
        count: number;
      }
    >();
    for (const sector of sectors) {
      const value = sector.sectorType;
      const group = groups.get(value) ?? {
        sectorType: sector.sectorType,
        count: 0,
      };
      group.count += 1;
      groups.set(value, group);
    }
    return [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([value, group]) => ({
        value,
        ...group,
        label:
          OPERATING_SECTOR_TYPE_LABELS[group.sectorType as OperatingSectorType] ?? group.sectorType,
      }));
  }, [sectors]);

  // A type chip does two jobs with different preconditions.
  //
  // Filtering only needs the type to be one this corporation owns. `sectorType`
  // is a plain string that can predate a rename, and the rail falls back to the
  // raw value for its label, so those chips must still filter or they are dead.
  // Validating against ownership also stops a stale `filterType` from surviving
  // and filtering the table to nothing. Not healed in an effect: clearing state
  // synchronously cascades renders, and the derived value is already correct.
  const activeTypeFilter =
    filterType && sectorTypes.some((t) => t.value === filterType) ? filterType : "";

  // Opening a dossier needs more: a KNOWN type, resolved to the element out of
  // `CORPORATION_TYPES` rather than cast from the control's own string. This
  // value becomes the expand modal's `initialSectorType`, which the modal
  // interpolates into a link href, so passing the raw string through carried
  // DOM text from a `<select>` all the way into a URL (CodeQL
  // js/xss-through-dom). Resolving through the constant means what flows
  // onward is a compile-time string. An unowned or unknown type simply gets no
  // dossier, while the table above still filters.
  const selectedSectorGroup = sectorTypes.find((group) => group.value === activeTypeFilter) ?? null;
  const operatingDossierType = selectedSectorGroup ? selectedSectorGroup.sectorType : null;
  const dossierType = operatingDossierType
    ? (OPERATING_SECTOR_TYPES.find((t) => t === operatingDossierType) ?? null)
    : null;
  const dossierSectors = useMemo(
    () => (activeTypeFilter ? sectors.filter((s) => s.sectorType === activeTypeFilter) : []),
    [sectors, activeTypeFilter]
  );
  const metricContext: SectorTypeMetricContext = {
    plantsMode,
    totalSectors: usedSlots,
    logisticsStrength: safeLogisticsStrength,
    hasSecondaryType,
  };
  // Sectors under the current filter, dossier or not, so the header count and
  // the heading both describe what the table is actually showing.
  const filteredTypeSectors = useMemo(
    () => (activeTypeFilter ? sectors.filter((s) => s.sectorType === activeTypeFilter) : sectors),
    [sectors, activeTypeFilter]
  );
  const dossierPlural = dossierType ? facilityPlural(dossierType) : "";
  // "Extraction & Mining" is the only type label that carries a second half;
  // "Extraction mines" reads, "Extraction & Mining mines" does not.
  const dossierHeading = activeTypeFilter
    ? `${selectedSectorGroup?.label.split(" &")[0] ?? activeTypeFilter} ${dossierPlural}`
    : "Owned sectors";

  const sortedSectors = useMemo(() => {
    let list = sectors;
    if (filterText.trim()) {
      const q = filterText.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.stateName.toLowerCase().includes(q) ||
          s.sectorLabel.toLowerCase().includes(q) ||
          (s.displayName ?? "").toLowerCase().includes(q)
      );
    }
    if (activeTypeFilter) list = list.filter((s) => s.sectorType === activeTypeFilter);
    return sortSectors(list, sortKey, sortDir);
  }, [sectors, filterText, activeTypeFilter, sortKey, sortDir]);

  // A heading click sorts by that column; a second click on the same heading
  // reverses it. Names start A to Z, figures start largest first.
  const handleSort = (key: SectorSortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "location" || key === "type" ? "asc" : "desc");
    }
  };

  const buildLabel = dossierType
    ? capitalizeFacility(buildOnePhrase(dossierType))
    : plantsMode
      ? "New sector"
      : "Expand into new market";

  const cellNum = "font-mono tabular-nums";

  return (
    <div className="space-y-6">
      {expandModalOpen && isCeo && (
        <ExpandMarketModal
          corpId={corpId}
          primaryType={corporationType}
          secondaryType={corporationSecondaryType}
          liquidCapital={liquidCapital}
          plantsMode={plantsMode}
          initialSectorType={expandTypeOverride ?? deepLinkType}
          initialStateId={deepLinkState}
          onClose={() => setExpandModalOpen(false)}
        />
      )}

      {/* One control picks the division, so a corp running mines and
          newsrooms can read them as the separate businesses they are. */}
      <Toolbar justify="between">
        {sectorTypes.length > 0 ? (
          <div className="flex items-center gap-2">
            <label htmlFor={typeSelectId} className="text-body-sm text-muted">
              Sector type
            </label>
            <ToolbarSelect
              id={typeSelectId}
              value={activeTypeFilter}
              onChange={(e) => setFilterType(e.target.value)}
            >
              <option value="">All types ({sectors.length})</option>
              {sectorTypes.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label} ({t.count})
                </option>
              ))}
            </ToolbarSelect>
          </div>
        ) : (
          <span />
        )}
        {isCeo && (
          <ToolbarButton
            tone="primary"
            onClick={() => openExpandModal(operatingDossierType as OperatingSectorType | undefined)}
          >
            + {buildLabel}
          </ToolbarButton>
        )}
      </Toolbar>

      {dossierType && (
        <div className="flex flex-col gap-6">
          <SectorTypeDossier
            sectorType={dossierType}
            sectors={dossierSectors}
            allSectors={sectors}
            timeScale={timeScale}
            scaleFactor={scaleFactor}
            fmtMoney={fmtMoney}
            metricContext={metricContext}
          />
          <SectorStrategyPanel
            key={dossierType}
            sectorType={dossierType}
            sectors={dossierSectors}
            isCeo={isCeo}
            corpId={corpId}
            mediaOperatingModelsEnabled={mediaOperatingModelsEnabled}
          />
        </div>
      )}

      <DenseSection
        title={dossierHeading}
        meta={
          filterText
            ? `${sortedSectors.length} of ${filteredTypeSectors.length}`
            : `${filteredTypeSectors.length} ${filteredTypeSectors.length === 1 ? "sector" : "sectors"}`
        }
        actions={
          <Toolbar>
            <Segmented
              ariaLabel="Money figures shown per"
              options={MONEY_PERIODS.map((p) => ({
                value: p,
                label: MONEY_PERIOD_LABEL[p],
                title: MONEY_PERIOD_HELP,
              }))}
              value={timeScale}
              onChange={setTimeScale}
            />
            {sortedSectors.length > 1 && (
              <div className="flex items-center gap-1.5 lg:hidden">
                <ToolbarSelect
                  aria-label="Sort sectors"
                  value={sortKey}
                  onChange={(e) => handleSort(e.target.value as SectorSortKey)}
                >
                  {sortOptionsFor(plantsMode).map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </ToolbarSelect>
                <ToolbarButton onClick={() => setSortDir((d) => (d === "asc" ? "desc" : "asc"))}>
                  <span>
                    {sortKey === "location" || sortKey === "type"
                      ? sortDir === "asc"
                        ? "A to Z"
                        : "Z to A"
                      : sortDir === "asc"
                        ? "Lowest first"
                        : "Highest first"}
                  </span>
                  <span aria-hidden>{sortDir === "asc" ? "▲" : "▼"}</span>
                </ToolbarButton>
              </div>
            )}
            <ToolbarInput
              type="search"
              placeholder="Filter"
              aria-label="Filter sectors by name or state"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              className="w-32 sm:w-28"
            />
          </Toolbar>
        }
      >
        {/* Single-industry running cost credit */}
        {activeIndustryCount === 1 && (
          <p className="py-1.5 text-body-sm text-muted">
            <span className="font-medium text-foreground">One industry. </span>
            <span className="font-medium text-success">
              Running costs are {singleIndustryCreditPercent}% lower on every site.{" "}
            </span>
            Opening a site in a second industry ends this.
          </p>
        )}

        {/* Logistics sprawl */}
        {usedSlots >= SPRAWL_SECTOR_THRESHOLD - 2 && (
          <p className="py-1.5 text-body-sm text-muted">
            <span className="font-medium text-foreground">Sprawl. </span>
            {currentSprawlPenalty < 0 ? (
              <span className="font-medium text-error">
                {currentSprawlPenalty.toFixed(1)}% on every non-logistics sector margin now.{" "}
              </span>
            ) : !lsKnown ? null : !sprawlExposed ? (
              <span className="text-success">None: logistics sectors are exempt. </span>
            ) : usedSlots >= SPRAWL_SECTOR_THRESHOLD ? (
              <span className="text-success">Offset by Logistics &amp; Operations. </span>
            ) : null}
            Each sector uses up to one slot, and small sites use less (never under 0.2). The penalty
            begins past {lsKnown ? effectiveThreshold : SPRAWL_SECTOR_THRESHOLD} slots. Every 2
            slots over the threshold reduce every non-logistics sector margin by{" "}
            {Math.abs(SPRAWL_PENALTY_PER_PAIR * (hasSecondaryType ? 2 : 1)).toFixed(2)}%
            {hasSecondaryType ? " (doubled because you have a secondary type)" : ""}. Logistics
            &amp; Operations strength raises the threshold and cuts the rate, up to LS{" "}
            {LOGISTICS_MAX_SPRAWL_EFFECT}.
            {lsKnown && (
              <>
                {" "}
                This corporation&apos;s threshold is now{" "}
                <span className={`${cellNum} text-foreground`}>{effectiveThreshold}</span> (the base
                of {SPRAWL_SECTOR_THRESHOLD}
                {effectiveThreshold > SPRAWL_SECTOR_THRESHOLD
                  ? `, plus ${effectiveThreshold - SPRAWL_SECTOR_THRESHOLD} from your Logistics & Operations strength`
                  : ", with no bonus from Logistics & Operations strength"}
                ), with{" "}
                <span className={`${cellNum} text-foreground`}>
                  {usedSlots.toLocaleString(undefined, { maximumFractionDigits: 1 })}
                </span>{" "}
                used by {totalSectors} sectors, and the rate is{" "}
                <span className={`${cellNum} text-foreground`}>
                  {Math.abs(sprawl.penaltyPerPair).toFixed(2)}%
                </span>{" "}
                per pair.
              </>
            )}
          </p>
        )}

        <InlineStatus
          message={sectorsMessage?.text}
          tone={sectorsMessage?.type === "error" ? "error" : "success"}
          className="py-1"
        />

        {sectors.length === 0 ? (
          <p className="py-2 text-body-sm text-muted">No sectors yet.</p>
        ) : (
          <>
            <SectorTableHeader
              timeScale={timeScale}
              plantsMode={plantsMode}
              sortKey={sortKey}
              sortDir={sortDir}
              onSort={handleSort}
            />

            <ul className="list-none divide-y divide-card-border/60" aria-label="Sectors list">
              {sortedSectors.map((sector, index) => (
                <SectorRow
                  key={sector._id}
                  sector={sector}
                  isCeo={isCeo}
                  corpId={corpId}
                  currentTurn={currentTurn}
                  scaleFactor={scaleFactor}
                  scaleLabel={scaleLabel}
                  liquidCurrencyCode={liquidCurrencyCode}
                  isMenuOpen={openSectorMenuId === sector._id}
                  shouldOpenMenuUpward={sortedSectors.length - index <= 2}
                  abandoningSectorId={abandoningSectorId}
                  strategyUpdatingSectorId={strategyUpdatingSectorId}
                  growthUpdatingSectorId={growthUpdatingSectorId}
                  onMenuToggle={() =>
                    setOpenSectorMenuId((cur) => (cur === sector._id ? null : sector._id))
                  }
                  onAbandonSector={onAbandonSector}
                  onMothballSector={onMothballSector}
                  mothballingSectorIds={mothballingSectorIds}
                  onStrategyChange={onStrategyChange}
                  canChangeStrategy={canChangeStrategy ?? isCeo}
                  onGrowthChange={onGrowthChange}
                  onCancelTransition={onCancelTransition}
                  fmtMoney={fmtMoney}
                  fmtAnchor={fmtAnchor}
                  sortKey={sortKey}
                  plantsMode={plantsMode}
                  mediaOperatingModelsEnabled={mediaOperatingModelsEnabled}
                  canSplitRivalPlants={canSplitRivalPlants}
                />
              ))}
            </ul>

            {/* Totals, desktop only */}
            {plantsMode &&
              sortedSectors.length > 1 &&
              (() => {
                // Plants summary. Deliberately ONE row, not the two the growth
                // table carries: an "average growth target" line has nothing to
                // average under plants, and the averages that would survive
                // (mean capacity, mean margin) are not decisions anyone makes.
                //
                // Corp fill is Σsold ÷ Σproduced, not the mean of the row
                // ratios: a mean lets one small plant at 5% drag the headline
                // for a corporation selling everything it makes.
                const financialsRedacted = sortedSectors.some((s) => s.revenue == null);
                const statements = sortedSectors.flatMap((s) =>
                  s.siteStatement ? [s.siteStatement] : []
                );
                const consolidated =
                  statements.length === sortedSectors.length
                    ? consolidateSiteStatements(statements)
                    : null;
                const reconciliation = consolidated ? reconcileSiteStatements(statements) : null;
                const showReconciliation =
                  reconciliation != null && Math.abs(reconciliation.netCharge * scaleFactor) >= 0.5;
                const totalRev = consolidated?.revenue ?? sumSectorDisplayRevenue(sortedSectors);
                const totalProfit =
                  consolidated?.profit ??
                  sortedSectors.reduce((sum, s) => sum + sectorDisplayProfit(s), 0);
                const totalWorkers = sortedSectors.reduce((sum, s) => sum + (s.workers ?? 0), 0);
                const totalCapacity = sortedSectors.reduce(
                  (sum, s) => sum + (s.capacityUnits ?? 0),
                  0
                );
                const totalSites = sortedSectors.reduce((sum, s) => sum + sectorPlantCount(s), 0);
                const totalProduced = sortedSectors.reduce(
                  (sum, s) => sum + (s.producedUnits ?? 0),
                  0
                );
                const totalSold = sortedSectors.reduce((sum, s) => sum + (s.soldUnits ?? 0), 0);
                const totalOwnSiteUnits = sortedSectors.reduce(
                  (sum, s) => sum + (s.producedUnits ?? 0) * (s.ownSiteShare ?? 0),
                  0
                );
                const corpOwnSiteShare =
                  totalProduced > 0 && totalOwnSiteUnits > 0
                    ? Math.min(1, totalOwnSiteUnits / totalProduced)
                    : null;
                const corpFill = computeFillRate(totalProduced, totalSold);
                // A viewer who holds no exact per-row fill cannot be handed an
                // exact corp fill either: that would be the fogged rows
                // averaging back into the number the banding withholds.
                const hasExactFill = sortedSectors.some((s) => s.fillRate != null);
                const n = sortedSectors.length;

                return (
                  <div
                    className={`hidden lg:grid ${tableGrid} items-center gap-x-3 border-t border-card-border px-2 py-1.5 text-body-sm font-medium`}
                  >
                    <span
                      className="text-body-sm text-muted"
                      title="Internal supply income and charges are removed from this total."
                    >
                      Total, {n} sectors
                      {consolidated ? (
                        <span className="block text-body-sm">Internal transfers excluded</span>
                      ) : null}
                    </span>
                    <span></span>
                    <span></span>
                    <span
                      className={`${cellNum} text-right text-foreground`}
                      title={`${formatUnits(totalCapacity)} ${CAPACITY_UNIT_LABEL} at full run`}
                    >
                      {totalSites.toLocaleString("en-US")} {totalSites === 1 ? "plant" : "plants"}
                    </span>
                    <span className="flex flex-col items-end text-right">
                      <RunningSoldReading
                        produced={totalProduced}
                        capacity={totalCapacity}
                        fill={hasExactFill ? corpFill : null}
                        band={fillRateBand(corpFill)}
                        ownSiteShare={hasExactFill ? corpOwnSiteShare : null}
                        plantCount={totalSites}
                        className="items-end"
                      />
                    </span>
                    <span
                      className={`${cellNum} text-right text-foreground`}
                      title="Total revenue excludes transfers between the company's own sites."
                    >
                      {financialsRedacted ? "n/a" : fmtMoney(totalRev * scaleFactor)}
                    </span>
                    <span></span>
                    <span className="flex flex-col items-end text-right">
                      <span className={`${cellNum} ${signTone(totalProfit)}`}>
                        {fmtMoney(totalProfit * scaleFactor)}
                      </span>
                      {showReconciliation ? (
                        <span
                          data-testid="sector-total-reconciliation"
                          className={`${cellNum} text-body-sm font-normal text-muted`}
                          title={`The rows above add up to ${fmtMoney(reconciliation.rowsProfit * scaleFactor)}. Each row is charged ${fmtMoney(reconciliation.charge * scaleFactor)} for supplies from your other sites and credited ${fmtMoney(reconciliation.income * scaleFactor)} for supplies it sent. The total removes both, so it differs from the rows by ${fmtMoney(reconciliation.netCharge * scaleFactor)}.`}
                        >
                          Rows add to {fmtMoney(reconciliation.rowsProfit * scaleFactor)}
                        </span>
                      ) : null}
                    </span>
                    <span className={`${cellNum} text-right text-body-sm text-foreground`}>
                      {financialsRedacted ? "n/a" : totalWorkers.toLocaleString("en-US")}
                    </span>
                    <span></span>
                  </div>
                );
              })()}

            {!plantsMode &&
              sortedSectors.length > 1 &&
              (() => {
                // revenue & workers are stripped for outsider-viewed private
                // corps (redactPrivateSectorRow); avoid NaN totals and show n/a.
                const financialsRedacted = sortedSectors.some((s) => s.revenue == null);
                // Use the same realized-preferring basis as the SectorRows above, so the
                // Total line matches the column (not raw nameplate revenue).
                const totalRev = sumSectorDisplayRevenue(sortedSectors);
                const totalProfit = sortedSectors.reduce(
                  (sum, s) => sum + sectorDisplayProfit(s),
                  0
                );
                const totalWorkers = sortedSectors.reduce((sum, s) => sum + (s.workers ?? 0), 0);
                // Net margin where the engine provides one (plants), else the
                // effective margin, so the average does not hide upkeep.
                const avgMargin =
                  sortedSectors.reduce(
                    (sum, s) => sum + (s.fillAdjustedMarginPct ?? s.effectiveProfitMargin),
                    0
                  ) / sortedSectors.length;
                const avgGrowth =
                  sortedSectors.reduce((sum, s) => sum + s.targetGrowthRate, 0) /
                  sortedSectors.length;
                const avgActiveGrowth =
                  sortedSectors.reduce((sum, s) => sum + s.currentGrowthRate, 0) /
                  sortedSectors.length;
                const n = sortedSectors.length;

                return (
                  <div className="hidden border-t border-card-border text-body-sm font-medium lg:block">
                    <div className={`grid ${tableGrid} items-center gap-x-3 px-2 py-1.5`}>
                      <span className="text-body-sm text-muted">Total, {n} sectors</span>
                      <span></span>
                      <span></span>
                      <span></span>
                      <span></span>
                      <span className={`${cellNum} text-right text-foreground`}>
                        {financialsRedacted ? "n/a" : fmtMoney(totalRev * scaleFactor)}
                      </span>
                      <span></span>
                      <span className={`${cellNum} text-right ${signTone(totalProfit)}`}>
                        {fmtMoney(totalProfit * scaleFactor)}
                      </span>
                      <span className={`${cellNum} text-right text-body-sm text-foreground`}>
                        {financialsRedacted ? "n/a" : totalWorkers.toLocaleString("en-US")}
                      </span>
                      <span></span>
                    </div>
                    <div
                      className={`grid ${tableGrid} items-center gap-x-3 border-t border-card-border/60 px-2 py-1.5 font-normal`}
                    >
                      <span className="text-body-sm text-muted">Average</span>
                      <span></span>
                      <span></span>
                      <span className={`${cellNum} text-right text-foreground`}>
                        {avgGrowth.toFixed(1)}%
                      </span>
                      <span className={`${cellNum} text-right text-foreground`}>
                        {avgActiveGrowth.toFixed(1)}%
                      </span>
                      <span className={`${cellNum} text-right text-foreground`}>
                        {financialsRedacted ? "n/a" : fmtMoney((totalRev / n) * scaleFactor)}
                      </span>
                      <span className={`${cellNum} text-right text-foreground`}>
                        {avgMargin.toFixed(1)}%
                      </span>
                      <span className={`${cellNum} text-right ${signTone(totalProfit / n)}`}>
                        {fmtMoney((totalProfit / n) * scaleFactor)}
                      </span>
                      <span className={`${cellNum} text-right text-body-sm text-foreground`}>
                        {financialsRedacted
                          ? "n/a"
                          : Math.round(totalWorkers / n).toLocaleString("en-US")}
                      </span>
                      <span></span>
                    </div>
                  </div>
                );
              })()}
          </>
        )}
      </DenseSection>

      {leadPanels}
    </div>
  );
}
