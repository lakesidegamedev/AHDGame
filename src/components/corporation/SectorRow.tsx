"use client";

import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { useState } from "react";
import Link from "next/link";
import { InfoTooltip } from "@/components/InfoTooltip";
import {
  getSectorStrategies,
  getStrategy,
  STRATEGY_TRANSITION_TURNS,
  CANCEL_COST_FRACTION,
} from "@/lib/constants/sectorStrategies";
import { type CorporationType, type OperatingSectorType } from "@/lib/constants/corporationsClient";
import { isExtractionStrategyZeroYield } from "@/lib/corporations/extractionStrategyAvailability";
import StrategyChangeConfirm from "./StrategyChangeConfirm";
import { TransitionPanel } from "./TransitionPanel";
import type { SectorDetail } from "./CorporationPageTypes";
import {
  StateFlag,
  GrowthBar,
  GrowthBarReadOnly,
  ActiveRateDisplay,
  StatusBadge,
} from "./SectorRowComponents";
import { SECTOR_TABLE_GRID, PLANTS_SECTOR_TABLE_GRID } from "./SectorTableHeader";
import { ModelledMarginMark } from "./ModelledMarginMark";
import {
  BuildQueueBadge,
  DeliveryLimitedPill,
  MothballedPill,
  RUNNING_SOLD_HEADING,
  RUNNING_SOLD_HEADING_TITLE,
  RunningSoldReading,
  plantCountLabel,
  plantCountTitle,
  sectorBuildUrl,
  sectorPlantCount,
  sectorSplitUrl,
} from "./plantsPresentation";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { GROWTH_RATE_TURNS_PER_YEAR } from "@/lib/constants/corporationsClient";
import { formatPercent } from "@/lib/ui/numbers";
import type { SectorSortKey } from "./sectorSortUtils";
import { SectorMarginDrilldown } from "./SectorMarginDrilldown";
import { CapacityChain } from "./sectors/CapacityChain";

export interface SectorRowProps {
  sector: SectorDetail;
  isCeo: boolean;
  corpId: string;
  currentTurn: number;
  scaleFactor: number;
  scaleLabel: string;
  liquidCurrencyCode?: string | null;
  isMenuOpen: boolean;
  shouldOpenMenuUpward: boolean;
  abandoningSectorId: string | null;
  strategyUpdatingSectorId?: string | null;
  growthUpdatingSectorId?: string | null;
  onMenuToggle: () => void;
  onAbandonSector: (sectorId: string) => void;
  /** Plants tier, CEO: mothball or reactivate from the actions menu (suggestion 412). */
  onMothballSector?: (sectorId: string, action: "mothball" | "reactivate") => void;
  /** Sectors with a mothball or reactivate request in flight. */
  mothballingSectorIds?: ReadonlySet<string>;
  onStrategyChange?: (sectorId: string, strategyId: string) => void;
  onGrowthChange?: (sectorId: string, newRate: number) => void;
  onCancelTransition?: (sectorId: string) => void;
  fmtMoney: (val: number) => string;
  fmtAnchor: (val: number) => string;
  /** Plants tier: swap growth columns for capacity + fill. */
  plantsMode?: boolean;
  sortKey?: SectorSortKey;
  mediaOperatingModelsEnabled?: boolean;
  /** A rival viewer may plan a split of these plants on the sector page. */
  canSplitRivalPlants?: boolean;
  /** May change this sector's strategy; defaults to isCeo (the controlling parent's CEO also may). */
  canChangeStrategy?: boolean;
}

export function SectorRow({
  sector,
  isCeo,
  corpId,
  currentTurn,
  scaleFactor,
  scaleLabel,
  liquidCurrencyCode,
  isMenuOpen,
  shouldOpenMenuUpward,
  abandoningSectorId,
  strategyUpdatingSectorId,
  growthUpdatingSectorId,
  onMenuToggle,
  onAbandonSector,
  onMothballSector,
  mothballingSectorIds,
  onStrategyChange,
  onGrowthChange,
  onCancelTransition,
  fmtMoney,
  fmtAnchor,
  plantsMode = false,
  sortKey,
  mediaOperatingModelsEnabled = false,
  canSplitRivalPlants = false,
  canChangeStrategy = isCeo,
}: SectorRowProps) {
  const [pendingChange, setPendingChange] = useState<{
    sectorId: string;
    targetStrategyId: string;
  } | null>(null);
  const [cancelPending, setCancelPending] = useState(false);
  const [mobileAbandonConfirm, setMobileAbandonConfirm] = useState(false);
  const [drawerAbandonConfirm, setDrawerAbandonConfirm] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const { preset } = useWorldFlags();
  const operatingSectorType = sector.sectorType;
  const strategies = getSectorStrategies(operatingSectorType, mediaOperatingModelsEnabled, preset);
  const currentId = sector.strategyId ?? "standard";
  const currentStrategy = getStrategy(sector.sectorType, currentId, preset);
  const currentStrategyListed = strategies.some((strategy) => strategy.id === currentId);
  const isTransitioning = !!sector.transitionFromStrategyId;
  const isUpdating = strategyUpdatingSectorId === sector._id;
  const isGrowthUpdating = growthUpdatingSectorId === sector._id;
  const isReversing = !!sector.isReversing;
  const isUnavailableExtractionStrategy = (strategy: (typeof strategies)[number]) =>
    sector.sectorType === "extraction" &&
    isExtractionStrategyZeroYield(strategy, sector.stateResources);

  const transitionTurnsRemaining =
    isTransitioning && sector.transitionStartTurn != null
      ? Math.max(0, STRATEGY_TRANSITION_TURNS - (currentTurn - sector.transitionStartTurn))
      : 0;
  const cooldownRemaining =
    sector.transitionCooldownUntilTurn != null
      ? Math.max(0, sector.transitionCooldownUntilTurn - currentTurn)
      : 0;
  const cancelProgress =
    isTransitioning && sector.transitionStartTurn != null
      ? Math.min(
          1,
          Math.max(0, (currentTurn - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
        )
      : 0;
  const cancelCostDisplay = Math.round(
    cancelProgress * CANCEL_COST_FRACTION * (sector.revenue ?? 0)
  );
  const sectorName =
    sector.displayName && sector.displayName !== sector.stateName
      ? sector.displayName
      : sector.stateName;

  // Prefer realized revenue (matches the corp-level total's basis)
  // over the nameplate `revenue` figure for anything shown as "how much this
  // sector makes"; falls back to nameplate pre-reprocessing.
  const displayRevenue = sector.siteStatement?.revenue ?? sector.financialRevenue ?? sector.revenue;

  // `revenue`, `financialRevenue`, `currentGrowthCost`, and `profitMargin` are
  // stripped for private corps viewed by outsiders (redactPrivateSectorRow).
  // Render those as "n/a" rather than "$NaN" / "undefined%".
  const fmtScaled = (val: number | null | undefined) =>
    val == null ? "n/a" : fmtMoney(val * scaleFactor);

  // Revenue reconciliation. The cell shows the realized figure, since
  // profit and effective margin are computed from it. Nameplate is what
  // market-share and commodity screens reference; the gap between the two
  // was invisible, so the tooltip reconciles the full chain.
  const nameplate = sector.revenue as number | null | undefined;
  const realized = displayRevenue as number | null | undefined;
  const realizationGap =
    nameplate != null && realized != null && nameplate > 0 ? realized / nameplate - 1 : null;
  // Only call out a gap the player can actually see in the rounded numbers.
  const showRealizationGap = realizationGap != null && Math.abs(realizationGap) >= 0.005;
  const operatingProfit = realized != null ? (realized * sector.effectiveProfitMargin) / 100 : null;

  // ── Plants tier ──────────────────────────────────────────────────────────
  // Under plants revenue is DERIVED from capacity and sales, so there is no
  // second "nameplate" figure to reconcile against: the realization gap that
  // capital mode explains in its tooltip would be a gap against a number the
  // engine no longer maintains. One revenue, and the chain that
  // produced it moves into the tooltip.
  const isMothballed = plantsMode && sector.mothballed === true;
  const buildQueue = plantsMode ? (sector.buildQueueSummary ?? null) : null;
  // Whole facilities are persisted ownership. Capacity can wear down without
  // deleting a plant, so only fall back to the old capacity-derived count for
  // payloads served during deployment of the ledger migration.
  const plantCount = plantsMode ? sectorPlantCount(sector) : 0;
  const unitsPerPlant = plantSizeForSector(sector);
  const plantLabel = plantCountLabel(plantCount, sector.sectorType);
  // Fill-adjusted margin (query layer): profit over the FULL cost bill, not
  // over sold revenue. Under plants this is the number the row leads with:
  // `effectiveProfitMargin` divides by sold revenue only, so at a low fill it
  // reads 40%+ while the sector loses money. The raw figure stays in the
  // tooltip. Null when redacted/fogged or below plants.
  const fillAdjusted = plantsMode
    ? sector.siteStatement
      ? sector.siteStatement.netMarginPct
      : (sector.fillAdjustedMarginPct ?? null)
    : null;
  // Profit with income and charges between the company's own sites counted
  // (issue 5385). Null without internal lines, so the booked figure shows.
  const shownProfit = sector.siteStatement?.profit ?? sector.managementProfit ?? sector.profit;
  // Free transfers: what this site sent to the company's own sites, at its own
  // asking price. Not booked and excluded from the net margin.
  const ownSiteMemo =
    plantsMode && sector.ownSiteMemoValue != null && sector.ownSiteMemoValue > 0 ? (
      <span
        className="block font-mono text-body-sm tabular-nums text-muted"
        title="Estimated value of free deliveries to your own sites. This estimate is separate from revenue, profit and net margin."
      >
        {fmtMoney(sector.ownSiteMemoValue * scaleFactor)} to own sites
      </span>
    ) : null;
  // The part of the fill shortfall that is a DELIVERY failure. Null outside
  // plants, when redacted/fogged, and until the freight pass writes it.
  const deliveryLimited = plantsMode ? (sector.deliveryLimitedFraction ?? null) : null;
  const capacityChain = (variant: "tooltip" | "block") => (
    <CapacityChain
      sector={sector}
      realized={realized}
      operatingProfit={operatingProfit}
      fillAdjusted={fillAdjusted}
      deliveryLimited={deliveryLimited}
      isMothballed={isMothballed}
      fmtScaled={fmtScaled}
      fmtMoney={fmtMoney}
      scaleFactor={scaleFactor}
      variant={variant}
    />
  );
  const plantsRevenueTooltip = (
    <>
      {capacityChain("tooltip")}
      {isCeo &&
        sector.cutoverTransition &&
        !sector.cutoverTransition.converted &&
        !isMothballed && (
          <div className="mt-2">
            <TransitionPanel
              corpId={corpId}
              sectorId={sector._id}
              currentLane={operatingSectorType as OperatingSectorType}
              turnsLeft={sector.cutoverTransition.turnsLeft}
              freeConversion={sector.cutoverTransition.freeConversion}
              buildUrl={sectorBuildUrl(corpId, sector._id)}
            />
          </div>
        )}
    </>
  );

  const revenueTooltip = (
    <>
      <p className="font-semibold text-foreground mb-1">Nameplate → net profit</p>
      <div className="space-y-0.5 text-muted text-body-sm">
        <div className="flex justify-between gap-3">
          <span>Nameplate revenue</span>
          <span className="tabular-nums">{fmtScaled(nameplate)}</span>
        </div>
        {showRealizationGap && (
          <div className="flex justify-between gap-3">
            <span>Realization</span>
            <span className={`tabular-nums ${realizationGap > 0 ? "text-success" : "text-error"}`}>
              {realizationGap > 0 ? "+" : ""}
              {(realizationGap * 100).toFixed(1)}%
            </span>
          </div>
        )}
        <div className="flex justify-between gap-3 border-t border-card-border pt-0.5">
          <span className="text-foreground">Realized revenue</span>
          <span className="tabular-nums text-success">{fmtScaled(realized)}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span>× effective margin (outside sales only)</span>
          <span className="tabular-nums">
            {sector.effectiveProfitMargin}%
            <ModelledMarginMark modelled={sector.effectiveMarginModelled} />
          </span>
        </div>
        <div className="flex justify-between gap-3">
          <span>Operating profit</span>
          <span className="tabular-nums">{fmtScaled(operatingProfit)}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span>Growth cost</span>
          <span className="tabular-nums text-error">
            {sector.currentGrowthCost == null ? "n/a" : `-${fmtScaled(sector.currentGrowthCost)}`}
          </span>
        </div>
        <div className="flex justify-between gap-3 border-t border-card-border pt-0.5 font-semibold">
          <span className="text-foreground">Net profit</span>
          <span className={`tabular-nums ${shownProfit >= 0 ? "text-success" : "text-error"}`}>
            {fmtMoney(shownProfit * scaleFactor)}
          </span>
        </div>
      </div>
      {showRealizationGap && (
        <p className="mt-1.5 text-body-sm leading-snug text-muted">
          Realization is production policy, commodity prices, throughput and capacity applied to
          your nameplate share. Open the sector for the per-commodity breakdown.
        </p>
      )}
    </>
  );

  const strategySelect = (isMobile = false) =>
    canChangeStrategy && onStrategyChange && strategies ? (
      <select
        value={pendingChange?.sectorId === sector._id ? pendingChange.targetStrategyId : currentId}
        onChange={(e) => {
          const newId = e.target.value;
          if (sector.methodLocks?.[newId]) return;
          if (newId === currentId) {
            setPendingChange(null);
          } else {
            setPendingChange({ sectorId: sector._id, targetStrategyId: newId });
          }
        }}
        disabled={isUpdating || isTransitioning || cooldownRemaining > 0}
        className={`h-6 rounded border border-card-border bg-background px-1.5 text-body-sm text-foreground focus:border-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
          isMobile ? "" : "w-full"
        }`}
        title="Change operating strategy"
        aria-label={`Operating strategy, ${sectorName}`}
      >
        {!currentStrategyListed && (
          <option value={currentId} disabled>
            {currentStrategy.name} (active, selection disabled)
          </option>
        )}
        {strategies.map((s) => {
          const zeroYield = isUnavailableExtractionStrategy(s);
          const lock = sector.methodLocks?.[s.id];
          const lockLabel =
            lock?.reason === "diffusion" && sector.countryId
              ? `Opens in ${getCountryDisplayName(sector.countryId as CountryId, preset)} in ${lock.opensYear}`
              : lock?.reason === "tech"
                ? "Requires research"
                : lock?.reason === "era"
                  ? "Future technology tier"
                  : lock?.reason === "sunset"
                    ? "Retired technology"
                    : zeroYield
                      ? "no deposits"
                      : null;
          return (
            <option key={s.id} value={s.id} disabled={zeroYield || !!lock}>
              {lockLabel ? `${s.name} (${lockLabel})` : s.name}
            </option>
          );
        })}
      </select>
    ) : strategies ? (
      <span
        className={`block truncate text-body-sm ${currentId !== "standard" ? "text-foreground" : "text-muted"}`}
      >
        {currentStrategy.name}
      </span>
    ) : null;

  const statusBadge = (
    <StatusBadge
      sector={sector}
      strategies={strategies}
      currentId={currentId}
      transitionTurnsRemaining={transitionTurnsRemaining}
      cooldownRemaining={cooldownRemaining}
      isTransitioning={isTransitioning}
      isReversing={isReversing}
      isCeo={canChangeStrategy}
      onCancelTransition={onCancelTransition}
      cancelCostDisplay={cancelCostDisplay}
      isCancelPending={cancelPending}
      onCancelPendingSet={() => setCancelPending(true)}
      fmtMoney={fmtMoney}
    />
  );

  // Status words that ride on the name: plain text, coloured by what they mean.
  const markers = (
    <>
      {isMothballed && <MothballedPill sectorType={sector.sectorType as CorporationType} />}
      {sector.forSale && (
        <span
          className="shrink-0 text-body-sm font-medium text-success"
          title={`Listed for sale at ${fmtAnchor(sector.forSale.priceAnchor)}`}
        >
          For sale
        </span>
      )}
      {sector.embargoSuspended && (
        <span
          className="shrink-0 text-body-sm font-medium text-error"
          title="Suspended by a total trade embargo against your nation. This sector earns no revenue until the embargo is lifted. Consider selling or relocating it."
        >
          Embargoed
        </span>
      )}
    </>
  );

  // The identity cell is shared by both desktop layouts, so a marker added to
  // one world cannot go missing in the other.
  const identityCell = (
    <div className="flex min-w-0 items-center gap-2">
      <StateFlag stateId={sector.stateId} stateName={sector.stateName} />
      <div className="flex min-w-0 items-baseline gap-1.5">
        <Link
          href={`/corporation/${corpId}/sector/${sector._id}`}
          className="truncate text-body-sm font-medium text-foreground hover:underline"
          title={sector.displayName ? `${sector.displayName}, ${sector.stateName}` : undefined}
        >
          {sectorName}
        </Link>
        <span className="shrink-0 text-body-sm text-muted">{sector.sectorLabel}</span>
        {markers}
      </div>
    </div>
  );

  const expandButton = (
    <button
      type="button"
      onClick={() => setExpanded((v) => !v)}
      aria-expanded={expanded}
      aria-label={expanded ? "Hide margin breakdown" : "Show margin breakdown"}
      title="Margin build and production policy"
      className="px-1 text-muted hover:text-foreground"
    >
      <svg
        className={`h-4 w-4 transition-transform ${expanded ? "rotate-180" : ""}`}
        viewBox="0 0 20 20"
        fill="currentColor"
        aria-hidden
      >
        <path
          fillRule="evenodd"
          d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
          clipRule="evenodd"
        />
      </svg>
    </button>
  );

  // Suggestion 412: mothball without opening the sector page.
  const canMothball = plantsMode && isCeo && !!onMothballSector;
  const mothballBusy = mothballingSectorIds?.has(sector._id) ?? false;
  const mothballLabel = mothballBusy
    ? isMothballed
      ? "Reactivating…"
      : "Mothballing…"
    : isMothballed
      ? "Reactivate"
      : "Mothball";
  const mothballTitle = isMothballed
    ? "Bring these plants back into production"
    : "Stow these plants: they make nothing and still cost upkeep";

  const actionsCell = (
    <div className="flex items-center justify-end gap-0.5 text-right">
      {expandButton}
      <div className="relative inline-block" data-sector-menu-root>
        <button
          type="button"
          onClick={onMenuToggle}
          aria-expanded={isMenuOpen}
          aria-haspopup="menu"
          aria-label={`Actions for ${sectorName}`}
          className="px-1 text-body text-muted hover:text-foreground"
          title="Actions"
        >
          ⋯
        </button>
        <div
          className={`${isMenuOpen ? "flex" : "hidden"} absolute right-0 z-20 min-w-[132px] flex-col rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-card p-1 shadow-panel ${
            shouldOpenMenuUpward ? "bottom-full mb-1" : "top-full mt-1"
          }`}
          role="menu"
        >
          <Link
            href={`/corporation/${corpId}/sector/${sector._id}`}
            onClick={onMenuToggle}
            className="rounded px-2 py-1 text-left text-body-sm text-foreground hover:bg-card-elevated"
          >
            Details
          </Link>
          {plantsMode && isCeo && (
            <Link
              href={sectorBuildUrl(corpId, sector._id)}
              onClick={onMenuToggle}
              className="rounded px-2 py-1 text-left text-body-sm text-foreground hover:bg-card-elevated"
              title={`Order more capacity for these ${facilityPlural(sector.sectorType as CorporationType)}`}
            >
              Build plants
            </Link>
          )}
          {canMothball && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onMenuToggle();
                onMothballSector!(sector._id, isMothballed ? "reactivate" : "mothball");
              }}
              disabled={mothballBusy}
              aria-busy={mothballBusy}
              className="rounded px-2 py-1 text-left text-body-sm text-foreground hover:bg-card-elevated disabled:opacity-50"
              title={mothballTitle}
            >
              {mothballLabel}
            </button>
          )}
          {isCeo && (
            <button
              type="button"
              onClick={() => {
                onMenuToggle();
                onAbandonSector(sector._id);
              }}
              disabled={abandoningSectorId === sector._id}
              className="rounded px-2 py-1 text-left text-body-sm text-error hover:bg-error/10 disabled:opacity-50"
              title="Abandon sector: an NPP operator takes over most of its plants"
            >
              {abandoningSectorId === sector._id ? "Abandoning…" : "Abandon"}
            </button>
          )}
        </div>
      </div>
    </div>
  );

  const drawerButton =
    "h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border px-2.5 text-body-sm";
  // The phone row already carries Details, Build plants and Abandon, so the
  // drawer repeats them on desktop only; the rival split is drawer-only.
  const desktopOnly = "hidden lg:inline-flex";
  const drawerActions = (
    <div className="flex flex-wrap items-center gap-2">
      {isCeo && (
        <Link
          href={sectorBuildUrl(corpId, sector._id)}
          className={`${drawerButton} ${desktopOnly} border-foreground bg-foreground font-medium text-background hover:bg-foreground/90`}
        >
          Build plants
        </Link>
      )}
      {canSplitRivalPlants && !isCeo && (
        <Link
          href={sectorSplitUrl(corpId, sector._id)}
          className={`${drawerButton} inline-flex border-card-border text-foreground hover:bg-card-elevated`}
          title="Plan a split of these plants on the sector page"
        >
          Split rival plants
        </Link>
      )}
      <Link
        href={`/corporation/${corpId}/sector/${sector._id}`}
        className={`${drawerButton} ${desktopOnly} border-card-border text-foreground hover:bg-card-elevated`}
      >
        Details
      </Link>
      {isCeo &&
        (drawerAbandonConfirm ? (
          <span className="hidden flex-wrap items-center gap-2 text-body-sm text-error lg:inline-flex">
            Abandon? An NPP operator takes over most of its plants.
            <button
              type="button"
              onClick={() => setDrawerAbandonConfirm(false)}
              className={`${drawerButton} inline-flex border-card-border text-foreground hover:bg-card-elevated`}
            >
              Keep
            </button>
            <button
              type="button"
              onClick={() => {
                setDrawerAbandonConfirm(false);
                onAbandonSector(sector._id);
              }}
              disabled={abandoningSectorId === sector._id}
              className={`${drawerButton} inline-flex border-error/50 font-medium text-error hover:bg-error/10 disabled:opacity-50`}
            >
              {abandoningSectorId === sector._id ? "Abandoning…" : "Confirm abandon"}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setDrawerAbandonConfirm(true)}
            disabled={abandoningSectorId === sector._id}
            className={`${drawerButton} ${desktopOnly} ml-auto border-error/50 font-medium text-error hover:bg-error/10 disabled:opacity-50`}
          >
            {abandoningSectorId === sector._id ? "Abandoning…" : "Abandon"}
          </button>
        ))}
    </div>
  );

  const profitTone = shownProfit > 0 ? "text-success" : shownProfit < 0 ? "text-error" : "";
  // The net margin is floored at -999.9 for a sector that sold nothing; past
  // three figures the exact value is in the title, not the column.
  const netMargin =
    fillAdjusted == null
      ? null
      : Math.abs(fillAdjusted) > 999
        ? `${fillAdjusted > 0 ? ">" : "<-"}999%`
        : `${fillAdjusted.toFixed(1)}%`;
  const cellNum = "font-mono text-body-sm tabular-nums";

  return (
    <li key={sector._id} className="hover:bg-card-elevated/40">
      {/* Desktop row (plants) */}
      {plantsMode && (
        <div
          className={`hidden lg:grid ${PLANTS_SECTOR_TABLE_GRID} items-center gap-x-3 px-2 py-1.5 ${
            // Mothballed plants are still yours and still cost you money, so
            // they stay in the table and stay legible: dimmed, not hidden,
            // and not so faint they fail contrast.
            isMothballed ? "opacity-60" : ""
          }`}
        >
          {identityCell}
          <div className="min-w-0">{strategySelect()}</div>
          <div className="min-w-0">{statusBadge}</div>

          {/* Players build and own plants, so plants are the column. Raw
              capacity units are an engine measure and only appear on hover. */}
          <div className="flex min-w-0 flex-col items-end text-right">
            <span
              className={`${cellNum} ${plantCount > 0 ? "text-foreground" : "text-muted"}`}
              title={plantCountTitle(sector)}
            >
              {plantLabel}
            </span>
            <BuildQueueBadge
              queue={buildQueue}
              plantUnits={unitsPerPlant}
              plantSingular={facilitySingular(sector.sectorType)}
              plantPlural={facilityPlural(sector.sectorType)}
              className="items-end"
            />
          </div>

          <div className="flex min-w-0 flex-col items-end text-right">
            <RunningSoldReading
              produced={sector.producedUnits}
              capacity={sector.capacityUnits}
              fill={sector.fillRate}
              band={sector.fillRateBand}
              ownSiteShare={sector.ownSiteShare}
              ownTruckHaulTeu={sector.ownTruckHaulTeu}
              plantCount={plantCount}
              className="items-end"
            />
            <DeliveryLimitedPill
              fraction={deliveryLimited}
              freightClass={sector.deliveryLimitedFreightClass}
            />
          </div>

          {/* Revenue: one figure, the chain behind it in the tooltip */}
          <div className="text-right">
            <InfoTooltip
              trigger={
                <span className={`${cellNum} cursor-help text-foreground`}>
                  {fmtScaled(realized)}
                </span>
              }
              width={230}
            >
              {plantsRevenueTooltip}
            </InfoTooltip>
          </div>

          <div
            className={`${cellNum} text-right ${
              fillAdjusted != null
                ? fillAdjusted < 0
                  ? "text-error"
                  : "text-foreground"
                : sector.effectiveProfitMargin < 0
                  ? "text-error"
                  : "text-foreground"
            }`}
            title={
              fillAdjusted != null
                ? `Net margin, profit over revenue after paying for everything made: ${formatPercent(fillAdjusted)}. Effective margin on sold units only: ${formatPercent(sector.effectiveProfitMargin)}.`
                : `Effective margin applied to this sector's revenue: ${formatPercent(sector.effectiveProfitMargin)}.`
            }
          >
            {netMargin ??
              (sector.siteStatement ? "n/a" : formatPercent(sector.effectiveProfitMargin))}
            {netMargin == null && !sector.siteStatement && (
              <ModelledMarginMark modelled={sector.effectiveMarginModelled} />
            )}
          </div>

          <div className={`${cellNum} text-right ${profitTone}`}>
            {fmtMoney(shownProfit * scaleFactor)}
            {ownSiteMemo}
          </div>

          <div className="text-right font-mono text-body-sm tabular-nums text-muted">
            {sector.workers != null ? sector.workers.toLocaleString("en-US") : "n/a"}
          </div>

          {actionsCell}
        </div>
      )}

      {/* Desktop row (growth) */}
      {!plantsMode && (
        <div className={`hidden lg:grid ${SECTOR_TABLE_GRID} items-center gap-x-3 px-2 py-1.5`}>
          {identityCell}
          <div className="min-w-0">{strategySelect()}</div>
          <div className="min-w-0">{statusBadge}</div>

          <div className="flex justify-end">
            {isCeo && onGrowthChange ? (
              <GrowthBar
                rate={sector.targetGrowthRate}
                disabled={isGrowthUpdating}
                onChange={(newRate) => onGrowthChange(sector._id, newRate)}
              />
            ) : (
              <GrowthBarReadOnly rate={sector.targetGrowthRate} />
            )}
          </div>

          <div className="text-right">
            <ActiveRateDisplay
              currentRate={sector.currentGrowthRate}
              targetRate={sector.targetGrowthRate}
            />
          </div>

          {/* Revenue: realized, with the nameplate to profit chain in the tooltip */}
          <div className="text-right">
            <InfoTooltip
              trigger={
                <span
                  className={`${cellNum} cursor-help text-foreground`}
                  title={
                    showRealizationGap
                      ? `Nameplate revenue before realization: ${fmtScaled(nameplate)}`
                      : undefined
                  }
                >
                  {fmtScaled(displayRevenue)}
                </span>
              }
              width={230}
            >
              {revenueTooltip}
            </InfoTooltip>
          </div>

          <div
            className={`${cellNum} text-right ${sector.effectiveProfitMargin < 0 ? "text-error" : "text-foreground"}`}
            title={[
              sector.profitMargin != null
                ? `Base margin set by CEO: ${sector.profitMargin}%.`
                : "Base margin not disclosed.",
              sector.foreignTariffModifier !== 0
                ? `Foreign tariff penalty: ${sector.foreignTariffModifier > 0 ? "+" : ""}${sector.foreignTariffModifier}%.`
                : sector.domesticTariffMalus !== 0
                  ? `Tariff friction: ${sector.domesticTariffMalus > 0 ? "+" : ""}${sector.domesticTariffMalus}%.`
                  : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {(sector.foreignTariffModifier !== 0 || sector.domesticTariffMalus !== 0) && (
              <span className="mr-1 font-sans text-body-sm text-warning">tariff</span>
            )}
            {sector.effectiveProfitMargin}%
            <ModelledMarginMark modelled={sector.effectiveMarginModelled} />
          </div>

          <div className={`${cellNum} text-right ${profitTone}`}>
            {fmtMoney(shownProfit * scaleFactor)}
          </div>

          <div className="text-right font-mono text-body-sm tabular-nums text-muted">
            {sector.workers != null ? sector.workers.toLocaleString("en-US") : "n/a"}
          </div>

          {actionsCell}
        </div>
      )}

      {/* Phone layout */}
      <div
        className={`space-y-2.5 border-l-2 py-3 pl-2.5 pr-2 lg:hidden ${
          typeof shownProfit === "number" && shownProfit < 0
            ? "border-l-error/70"
            : "border-l-transparent"
        } ${isMothballed ? "opacity-60" : ""}`}
      >
        <div className="flex items-center justify-between gap-2">
          {identityCell}
          <Link
            href={`/corporation/${corpId}/sector/${sector._id}`}
            className="inline-flex h-8 shrink-0 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
          >
            Details
          </Link>
        </div>

        {(strategySelect(true) || statusBadge) && (
          <div className="flex flex-wrap items-center gap-2">
            {strategySelect(true)}
            {statusBadge}
          </div>
        )}

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4">
          {plantsMode ? (
            <>
              <div>
                <dt className="text-body-sm text-muted">Plants</dt>
                <dd
                  className={`${cellNum} ${plantCount > 0 ? "text-foreground" : "text-muted"}`}
                  title={plantCountTitle(sector)}
                >
                  {plantLabel}
                </dd>
                <BuildQueueBadge
                  queue={buildQueue}
                  plantUnits={unitsPerPlant}
                  plantSingular={facilitySingular(sector.sectorType)}
                  plantPlural={facilityPlural(sector.sectorType)}
                />
              </div>
              <div>
                <dt className="text-body-sm text-muted" title={RUNNING_SOLD_HEADING_TITLE}>
                  {RUNNING_SOLD_HEADING}
                </dt>
                <dd>
                  <RunningSoldReading
                    produced={sector.producedUnits}
                    capacity={sector.capacityUnits}
                    fill={sector.fillRate}
                    band={sector.fillRateBand}
                    ownSiteShare={sector.ownSiteShare}
                    ownTruckHaulTeu={sector.ownTruckHaulTeu}
                    plantCount={plantCount}
                  />
                </dd>
                <DeliveryLimitedPill
                  fraction={deliveryLimited}
                  freightClass={sector.deliveryLimitedFreightClass}
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <dt
                  className="text-body-sm text-muted"
                  title={`Growth target is applied over ${GROWTH_RATE_TURNS_PER_YEAR} turns (one game year)`}
                >
                  Growth target
                </dt>
                <dd>
                  {isCeo && onGrowthChange ? (
                    <GrowthBar
                      rate={sector.targetGrowthRate}
                      disabled={isGrowthUpdating}
                      onChange={(newRate) => onGrowthChange(sector._id, newRate)}
                    />
                  ) : (
                    <GrowthBarReadOnly rate={sector.targetGrowthRate} />
                  )}
                </dd>
              </div>
              <div>
                <dt className="text-body-sm text-muted">Active rate</dt>
                <dd>
                  <ActiveRateDisplay
                    currentRate={sector.currentGrowthRate}
                    targetRate={sector.targetGrowthRate}
                    align="left"
                  />
                </dd>
              </div>
            </>
          )}
          <div>
            <dt className="text-body-sm text-muted">Revenue{scaleLabel}</dt>
            <dd className={`${cellNum} text-foreground`}>
              {fmtScaled(plantsMode ? realized : displayRevenue)}
            </dd>
            {!plantsMode && sector.currentGrowthCost != null && (
              <dd className="font-mono text-body-sm tabular-nums text-muted">
                -{fmtScaled(sector.currentGrowthCost)} cost
              </dd>
            )}
          </div>
          <div>
            <dt className="text-body-sm text-muted">Profit{scaleLabel}</dt>
            <dd className={`${cellNum} ${profitTone}`}>{fmtMoney(shownProfit * scaleFactor)}</dd>
            {ownSiteMemo && <dd>{ownSiteMemo}</dd>}
            <dd
              className="font-mono text-body-sm tabular-nums text-muted"
              title={
                fillAdjusted != null
                  ? `Net margin: profit over revenue after paying for everything made. Effective margin on sold units only: ${sector.effectiveProfitMargin}%.`
                  : undefined
              }
            >
              {netMargin != null
                ? `${netMargin} net margin`
                : sector.siteStatement
                  ? "Net margin n/a: no revenue"
                  : `${sector.effectiveProfitMargin}% margin`}
            </dd>
          </div>
          {sortKey === "workers" && (
            <div>
              <dt className="text-body-sm text-muted">Workers</dt>
              <dd className={`${cellNum} text-muted`}>
                {sector.workers != null ? sector.workers.toLocaleString("en-US") : "n/a"}
              </dd>
            </div>
          )}
        </dl>

        <div className="flex flex-wrap items-center gap-2">
          {plantsMode && isCeo && (
            <Link
              href={sectorBuildUrl(corpId, sector._id)}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-foreground bg-foreground px-2.5 text-body-sm font-medium text-background hover:bg-foreground/90"
            >
              Build plants
            </Link>
          )}
          {canMothball && (
            <button
              type="button"
              onClick={() =>
                onMothballSector!(sector._id, isMothballed ? "reactivate" : "mothball")
              }
              disabled={mothballBusy}
              aria-busy={mothballBusy}
              title={mothballTitle}
              className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm text-foreground hover:bg-card-elevated disabled:opacity-50"
            >
              {mothballLabel}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm text-foreground hover:bg-card-elevated"
          >
            {expanded ? "Hide margins" : "Margins"}
          </button>
          {isCeo &&
            (mobileAbandonConfirm ? (
              <span className="inline-flex items-center gap-2 text-body-sm text-error">
                Abandon? An NPP operator takes over most of its plants.
                <button
                  type="button"
                  onClick={() => setMobileAbandonConfirm(false)}
                  className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border px-2.5 text-body-sm text-foreground hover:bg-card-elevated"
                >
                  Keep
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileAbandonConfirm(false);
                    onAbandonSector(sector._id);
                  }}
                  disabled={abandoningSectorId === sector._id}
                  className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-error/50 px-2.5 text-body-sm font-medium text-error hover:bg-error/10 disabled:opacity-50"
                >
                  {abandoningSectorId === sector._id ? "Abandoning…" : "Abandon"}
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setMobileAbandonConfirm(true)}
                disabled={abandoningSectorId === sector._id}
                className="inline-flex h-7 items-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-error/50 px-2.5 text-body-sm font-medium text-error hover:bg-error/10 disabled:opacity-50"
              >
                {abandoningSectorId === sector._id ? "Abandoning…" : "Abandon"}
              </button>
            ))}
        </div>
      </div>

      {/* Margins drawer: under plants the capacity chain leads, then the margin
          build and production policy, then the actions for this sector. */}
      {expanded && (
        <div role="region" aria-label={`Margins, ${sectorName}`}>
          <SectorMarginDrilldown
            sector={sector}
            isCeo={isCeo}
            corpId={corpId}
            lead={plantsMode ? capacityChain("block") : undefined}
            footer={plantsMode ? drawerActions : undefined}
          />
        </div>
      )}

      {/* Strategy change confirmation */}
      {pendingChange && pendingChange.sectorId === sector._id && (
        <div className="px-2 pb-3 pt-1">
          <StrategyChangeConfirm
            sectorType={sector.sectorType as CorporationType}
            currentStrategyId={currentId}
            targetStrategyId={pendingChange.targetStrategyId}
            quoteUrl={`/api/corporations/${encodeURIComponent(corpId)}/sectors/${encodeURIComponent(sector._id)}`}
            mediaOperatingModelsEnabled={mediaOperatingModelsEnabled}
            liquidCurrencyCode={liquidCurrencyCode}
            loading={isUpdating}
            onConfirm={() => {
              onStrategyChange?.(sector._id, pendingChange.targetStrategyId);
              setPendingChange(null);
            }}
            onCancel={() => setPendingChange(null)}
          />
        </div>
      )}

      {/* Cancel transition confirmation */}
      {cancelPending && onCancelTransition && (
        <div className="flex flex-wrap items-center gap-2 px-2 pb-3 pt-1 text-body-sm text-error">
          Cancel the transition? It costs {fmtMoney(cancelCostDisplay)}.
          <button
            type="button"
            onClick={() => setCancelPending(false)}
            className="inline-flex h-6 items-center rounded border border-card-border px-2 text-body-sm text-foreground hover:bg-card-elevated"
          >
            Keep it
          </button>
          <button
            type="button"
            onClick={() => {
              onCancelTransition(sector._id);
              setCancelPending(false);
            }}
            className="inline-flex h-6 items-center rounded border border-error/50 px-2 text-body-sm font-medium text-error hover:bg-error/10"
          >
            Cancel transition
          </button>
        </div>
      )}
    </li>
  );
}
