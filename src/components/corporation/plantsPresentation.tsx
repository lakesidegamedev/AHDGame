"use client";

/**
 * Shared plants-tier presentation.
 *
 * Under `marketSystemMode >= "plants"` a sector is a set of plants:
 * capacity is bought, output is produced, revenue is derived. Formatting and
 * colour bands live here so the six surfaces that describe plants cannot
 * drift.
 *
 * Unit convention: capacity, produced and sold units are OUTPUT UNITS PER
 * DAY, the same 24-turn financial day `revenue` uses, so no rescaling is
 * needed.
 */

import { plantBuildProgress } from "@/lib/corporations/rules/plantBuildProgress";
import {
  buildRunningSoldView,
  type PlacementTone,
} from "@/lib/corporations/rules/runningSoldReading";
import { formatCount } from "@/lib/ui/numbers";
import { OWN_TRUCK_HAUL_TITLE, ownTruckHaulLabel } from "@/lib/corporations/ownTruckHaul";
import { type FillRateBand } from "@/lib/corporations/financialFogOfWar";
import { fillBandSentence, formatFillPercent } from "./fillBand";

export { FILL_BAND_TEXT, fillBandSentence, fillBandShort, formatFillPercent } from "./fillBand";
import type { BuildQueueSummary } from "@/lib/corporations/sectorBuildQueue";
import { soldShareTitle } from "@/lib/corporations/rules/soldShareReading";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import {
  capitalizeFacility,
  facilityPlural,
  facilitySingular,
} from "@/lib/constants/facilityVocabulary";
import {
  plantSizeForSector,
  sectorPlantCount,
  type PlantReadingSector,
  type PlantSizingSector,
} from "@/lib/constants/facilityQuantum";

export { sectorPlantCount, type PlantReadingSector } from "@/lib/constants/facilityQuantum";
import {
  FREIGHT_CLASS_LABELS,
  freightClassAction,
  freightClassExplanation,
  type FreightClass,
} from "@/lib/logistics/freightClass";

/** Canonical noun for capacity across every plants surface. */
export const CAPACITY_UNIT_LABEL = "units/day";

/**
 * Format a unit count compactly. Capacity spans several orders of magnitude
 * across sector types, and a table of raw `1,284,003` numbers is unreadable at
 * a glance, so anything four digits or more collapses to k/M/B — the same
 * shape the money formatter uses, so the two columns scan alike.
 */
export function formatUnits(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(0)}k`;
  if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return Math.round(value).toLocaleString("en-US");
}

/**
 * Below this share, a delivery-limited fraction is rounding and gets no
 * qualifier. One threshold so the row, the sector page and the tooltips all
 * start saying "freight" at the same point.
 */
export const DELIVERY_LIMITED_MIN_SHARE = 0.01;

/**
 * Marker for a sector whose missing fill is a DELIVERY failure.
 *
 * The fill chip on its own reads as demand every time: a player sees 60% and
 * cuts output, when the fix is freight out of the state. This is the one piece
 * of the row that distinguishes "nobody wanted it" from "it could not get
 * there", which are opposite instructions about what to do next.
 */
export function DeliveryLimitedPill({
  fraction,
  freightClass,
  className = "",
}: {
  fraction: number | null | undefined;
  freightClass?: FreightClass | null;
  className?: string;
}) {
  if (fraction == null || !Number.isFinite(fraction) || fraction <= DELIVERY_LIMITED_MIN_SHARE) {
    return null;
  }
  const label = freightClass ? FREIGHT_CLASS_LABELS[freightClass] : "Delivery";
  const explanation = freightClass
    ? freightClassExplanation(freightClass)
    : "This output could not reach buyers outside its state.";
  const action = freightClass
    ? freightClassAction(freightClass)
    : "Add freight capacity out of this state, or site capacity nearer buyers.";
  // The pill must carry the number and the verb, not just the class name.
  // A bare "BULK FREIGHT" in warning colours reads as a category label or a
  // shortage light, and the tooltip does not exist on touch at all.
  return (
    <span
      className={`inline-flex max-w-full flex-wrap items-center justify-end gap-x-1 text-right text-body-sm font-medium leading-tight text-warning ${className}`.trim()}
      title={`${label} limited. For the worst-affected good this sector makes, ${formatFillPercent(fraction)} could not reach buyers outside this state. Its other goods may be moving fine, so this is not the share of the whole sector's output. ${explanation} ${action} Cutting production is not the fix.`}
    >
      {label}
      <span className="font-normal">up to</span>
      <span className="font-mono tabular-nums">{formatFillPercent(fraction)}</span>
      <span className="font-normal">stuck</span>
    </span>
  );
}

/**
 * Small badge for capacity that is paid for and on its way.
 *
 * Mid-build is the state the old growth-slider UI had no way to show at all:
 * money had left the corporation and nothing on screen accounted for it. The
 * badge names both halves — how much, and how long.
 */
/**
 * The one sentence that explains the build-queue pill, shared by its tooltip and
 * its accessible name so a screen reader and a mouse user get the same words.
 */
export function buildQueueBadgeLabel(queue: BuildQueueSummary): string {
  const turns = queue.turnsRemaining;
  return (
    `${Math.round(queue.unitsOrdered).toLocaleString("en-US")} ${CAPACITY_UNIT_LABEL} of capacity is paid for and under construction` +
    (queue.orders > 1 ? ` across ${queue.orders} orders` : "") +
    (turns != null ? `. The next order lands in ${turns} turn${turns === 1 ? "" : "s"}.` : ".")
  );
}

/** Plants (or fractions of a plant) for a count of capacity units. */
function formatPlantCount(plants: number): string {
  if (plants >= 10) return Math.round(plants).toLocaleString("en-US");
  const rounded = Math.round(plants * 10) / 10;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

/** Arrival pace in plain words; a slow pace reads "1 every N turns", never "About 0". */
/** Short arrival rate for a badge: "about 2 a turn", or "1 every 12 turns" when slower than one a turn. */
export function arrivalRateShort(perTurn: number): string {
  if (perTurn < 1) return `1 every ${Math.max(2, Math.round(1 / perTurn))} turns`;
  return `about ${formatPlantCount(perTurn)} a turn`;
}

export function arrivalRateSentence(perTurn: number, singular: string, plural: string): string {
  if (perTurn < 1) {
    const every = Math.max(2, Math.round(1 / perTurn));
    return `About 1 ${singular} arrives every ${every} turns.`;
  }
  return `About ${formatPlantCount(perTurn)} ${perTurn === 1 ? singular : plural} arrive each turn.`;
}

/**
 * Build progress in plants: how many are on order, how many already arrived,
 * and (for smooth orders) how many land each turn. `plantUnits` is the
 * sector's fixed plant size in capacity units.
 */
function buildProgressInPlants(queue: BuildQueueSummary, plantUnits: number) {
  const size = Math.max(1, plantUnits);
  const whole = plantBuildProgress(
    queue.orderUnits ?? [
      {
        unitsOrdered: queue.unitsOrdered,
        unitsDelivered: queue.unitsOrdered - queue.unitsRemaining,
      },
    ],
    size
  );
  return {
    ordered: whole.ordered,
    remaining: whole.building,
    delivered: whole.built,
    perTurn: queue.unitsPerTurn > 0 ? queue.unitsPerTurn / size : null,
  };
}

export function buildProgressLabel(
  queue: BuildQueueSummary,
  plantUnits: number,
  singular: string,
  plural: string
): string {
  const p = buildProgressInPlants(queue, plantUnits);
  const noun = p.ordered === 1 ? singular : plural;
  const done =
    queue.lastOnlineTurn != null ? ` Last one is done on turn ${queue.lastOnlineTurn}.` : "";
  const rate = p.perTurn != null ? ` ${arrivalRateSentence(p.perTurn, singular, plural)}` : "";
  const arrival =
    p.perTurn != null
      ? " Capacity arrives in a slice every turn, so the capacity figure rises each turn until then."
      : " Capacity arrives in one piece when it is done, not a slice each turn.";
  return `${formatPlantCount(p.delivered)} of ${formatPlantCount(p.ordered)} ${noun} in this order finished, ${formatPlantCount(p.remaining)} still under construction.${rate}${done}${arrival}`;
}

export function BuildQueueBadge({
  queue,
  className = "",
  plantUnits,
  plantSingular = "plant",
  plantPlural = "plants",
  compact = false,
}: {
  queue: BuildQueueSummary | null | undefined;
  className?: string;
  /** Capacity units in one plant. When given, the badge counts plants, not units. */
  plantUnits?: number;
  plantSingular?: string;
  plantPlural?: string;
  /** Single-line summary for dense tables; full arrival breakdown stays in the tooltip. */
  compact?: boolean;
}) {
  if (!queue || queue.unitsOrdered <= 0) return null;
  const turns = queue.turnsRemaining;
  if (plantUnits != null) {
    const p = buildProgressInPlants(queue, plantUnits);
    const label = buildProgressLabel(queue, plantUnits, plantSingular, plantPlural);
    if (compact) {
      const countText =
        p.remaining >= 10_000 ? formatUnits(p.remaining) : formatPlantCount(p.remaining);
      return (
        <span
          className={`block whitespace-nowrap text-body-sm font-medium tabular-nums text-primary ${className}`.trim()}
          aria-label={label}
          title={label}
        >
          +{countText} bldg
        </span>
      );
    }
    return (
      <span
        className={`flex flex-col text-body-sm font-medium tabular-nums text-primary ${className}`.trim()}
        aria-label={label}
        title={label}
      >
        <span>
          +{formatPlantCount(p.remaining)} building
          {queue.lastOnlineTurn != null && (
            <span className="font-normal opacity-80"> · done turn {queue.lastOnlineTurn}</span>
          )}
        </span>
        {p.perTurn != null && (
          <span className="font-normal opacity-80">
            {formatPlantCount(p.delivered)} of {formatPlantCount(p.ordered)} finished ·{" "}
            {arrivalRateShort(p.perTurn)}
          </span>
        )}
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-1 text-body-sm font-medium tabular-nums text-primary ${className}`.trim()}
      aria-label={buildQueueBadgeLabel(queue)}
      title={buildQueueBadgeLabel(queue)}
    >
      +{formatUnits(queue.unitsOrdered)}
      {/* Ticket #1141: a player read this pill as part of the freight badge next
          to it and asked what freight meant in sectors. The number and the bare
          "38T" said nothing on their own, and the explanation was hover-only, so
          it did not exist at all on touch. Name the thing on the face of it. */}
      <span className="font-normal opacity-80">building</span>
      {turns != null && (
        <span className="font-normal opacity-80">
          {turns}
          {"T"}
        </span>
      )}
    </span>
  );
}

/**
 * Share of capacity actually used last turn (produced over capacity). Fill only
 * says how much of the OUTPUT sold, so a plant making a sliver of its capacity
 * can still read 100% fill. Returns null when it cannot be known.
 */
export function capacityUsedFraction(
  producedUnits: number | null | undefined,
  capacityUnits: number | null | undefined
): number | null {
  if (producedUnits == null || capacityUnits == null) return null;
  if (!Number.isFinite(producedUnits) || !Number.isFinite(capacityUnits) || capacityUnits <= 0) {
    return null;
  }
  return Math.max(0, Math.min(1, producedUnits / capacityUnits));
}

/** "14 plants", "1 farm", or "No stores yet" for a sector with none. */
export function plantCountLabel(count: number, sectorType: string | null | undefined): string {
  if (count <= 0) return `No ${facilityPlural(sectorType)} yet`;
  const noun = count === 1 ? facilitySingular(sectorType) : facilityPlural(sectorType);
  return `${count.toLocaleString("en-US")} ${noun}`;
}

/** Tooltip for a plant count: the plants, then what they can make in units. */
export function plantCountTitle(sector: PlantReadingSector): string {
  const count = sectorPlantCount(sector);
  if (count <= 0) {
    return `No ${facilityPlural(sector.sectorType)} built yet. Anything under construction is shown below.`;
  }
  const size = plantSizeForSector(sector);
  return `${plantCountLabel(count, sector.sectorType)}. At full run they make about ${formatUnits(sector.capacityUnits)} units of output a day, about ${formatUnits(size)} each.`;
}

/**
 * The plant count a table cell leads with. Raw capacity units are an engine
 * measure, so they live in the tooltip only.
 */
export function PlantCount({
  sector,
  className = "",
  compact = false,
}: {
  sector: PlantReadingSector;
  className?: string;
  /** Numeric count only for dense tables; full facility noun and output remain in the tooltip. */
  compact?: boolean;
}) {
  const count = sectorPlantCount(sector);
  return (
    <span
      className={`whitespace-nowrap tabular-nums ${count <= 0 ? "text-muted" : ""} ${className}`.trim()}
      title={plantCountTitle(sector)}
    >
      {compact ? formatCount(count) : plantCountLabel(count, sector.sectorType)}
    </span>
  );
}

/**
 * Plants' worth of capacity, for "room to build" figures: how many new plants
 * of this sector's size the unmet demand would keep busy. Floored, because a
 * build is whole plants; a sliver under one plant reads as under one.
 */
export function plantsOfRoom(units: number | null | undefined, sector: PlantSizingSector): number {
  if (units == null || !Number.isFinite(units) || units <= 0) return 0;
  return Math.floor(units / Math.max(1, plantSizeForSector(sector)));
}

/** "about 3 plants", "about 1 store", "under 1 store", "none right now". */
export function roomInPlantsLabel(
  units: number | null | undefined,
  sector: PlantSizingSector
): string {
  if (units == null || !Number.isFinite(units) || units <= 0) return "none right now";
  const plants = plantsOfRoom(units, sector);
  if (plants < 1) return `under 1 ${facilitySingular(sector.sectorType)}`;
  const noun =
    plants === 1 ? facilitySingular(sector.sectorType) : facilityPlural(sector.sectorType);
  return `about ${plants.toLocaleString("en-US")} ${noun}`;
}

/** Column heading and its tooltip for the one running and placement reading. */
export const RUNNING_SOLD_HEADING = "Run / placed";
export const RUNNING_SOLD_HEADING_TITLE =
  "Run: share of capacity actually produced last turn. Placed: share of offered output sold to buyers or sent to your own sites.";

const PLACEMENT_TONE_TEXT: Record<PlacementTone, string> = {
  success: "text-success",
  warning: "text-warning",
  error: "text-error",
  internal: "text-info",
  muted: "text-muted",
};

/**
 * Shared reading of how a sector's plants ran and placed their output last turn.
 * Internal deliveries to the company's own sites count as placed rather than
 * failing at 0% sold.
 */
export function RunningSoldReading({
  produced,
  capacity,
  fill,
  band,
  plantCount,
  ownSiteShare,
  ownTruckHaulTeu,
  className = "",
  compact = false,
}: {
  produced: number | null | undefined;
  capacity: number | null | undefined;
  fill: number | null | undefined;
  band: FillRateBand | null | undefined;
  /** Zero reads as "not running yet" instead of two empty figures. */
  plantCount?: number | null;
  /** Share of output (0-1) handed to the company's own sites: not sold, not wasted. */
  ownSiteShare?: number | null;
  /** TEU the company's own trucks hauled out of this state last turn. */
  ownTruckHaulTeu?: number | null;
  className?: string;
  /** Single-line "87% / 66%" (or "100% / 100% int") reading for dense tables. */
  compact?: boolean;
}) {
  const ownTrucks = ownTruckHaulLabel(ownTruckHaulTeu);
  if (plantCount === 0) {
    return (
      <span
        className={`whitespace-nowrap text-body-sm text-muted ${className}`.trim()}
        title="No plants are built yet, so nothing was made or sold."
      >
        {compact ? "Idle" : "Not running yet"}
      </span>
    );
  }
  const used = capacityUsedFraction(produced, capacity);
  const view = buildRunningSoldView({ fill, band, ownSiteShare });
  const toneClass = PLACEMENT_TONE_TEXT[view.tone];
  const ownSiteTitle =
    view.ownSitesPct != null && view.ownSitesPct > 0
      ? `${view.ownSitesPct}% of all output (all products together) went to your company's other sites. It earns no revenue here and is not counted as sold. The plant is supplying the company, not failing. Goods your own trucks haul to other buyers are not part of this figure.`
      : null;

  const placementTitle =
    view.kind === "none"
      ? "Nothing was made last turn, so nothing could be sold."
      : view.kind === "band"
        ? `${fillBandSentence(view.band!)}. You do not have access to this corporation's exact sales.`
        : view.kind === "internal"
          ? `${view.ownSitesPct}% of all output went to your own sites (${view.unsoldPct}% unsold). ${ownSiteTitle}`
          : view.kind === "mixed"
            ? soldShareTitle(
                `${view.placedPct}% placed: ${view.soldPct}% sold to outside buyers, ${view.ownSitesPct}% sent to your own sites, ${view.unsoldPct}% unsold. ${ownSiteTitle}`
              )
            : soldShareTitle(
                `${fillBandSentence(view.band!)}. Share of what these plants offered for sale last turn, made plus stock, that found buyers.`
              );

  if (compact) {
    const runText = used != null ? `${Math.round(used * 100)}%` : "n/a";
    const summaryParts = [
      used != null ? `Running: ${runText} of capacity.` : null,
      placementTitle,
      ownTrucks,
    ].filter(Boolean);
    return (
      <span
        className={`inline-flex flex-col items-end text-body-sm leading-tight ${className}`.trim()}
        title={summaryParts.join(" ")}
      >
        <span className="inline-flex items-center justify-end gap-1 whitespace-nowrap font-mono tabular-nums">
          <span
            className={used != null && used < 0.5 ? "font-medium text-warning" : "text-foreground"}
          >
            {runText}
          </span>
          <span className="text-muted">/</span>
          <span className={view.kind === "none" ? "text-muted" : `font-medium ${toneClass}`}>
            {view.compactValue}
          </span>
        </span>
        {view.compactSub && (
          <span className="whitespace-nowrap font-mono text-body-sm tabular-nums text-muted">
            {view.compactSub}
          </span>
        )}
      </span>
    );
  }
  return (
    <span className={`inline-flex flex-col text-body-sm leading-tight ${className}`.trim()}>
      {used != null && (
        <span
          className="tabular-nums"
          title="Share of what these plants could make that they actually made last turn. Low running means buyers, staff or inputs are holding them back."
        >
          <span className="text-muted">Running </span>
          <span
            className={`font-mono font-medium ${used < 0.5 ? "text-warning" : "text-foreground"}`}
          >
            {Math.round(used * 100)}%
          </span>
        </span>
      )}
      <span className="tabular-nums" title={placementTitle}>
        <span className="text-muted">{view.fullLabel} </span>
        {view.kind === "none" ? (
          <span className="text-muted">n/a</span>
        ) : (
          <span className={`font-mono font-medium ${toneClass}`}>{view.fullValue}</span>
        )}
      </span>
      {view.fullSub && (
        <span className="tabular-nums text-muted" title={ownSiteTitle ?? undefined}>
          {view.fullSub}
        </span>
      )}
      {ownTrucks && (
        <span className="tabular-nums text-muted" title={OWN_TRUCK_HAUL_TITLE}>
          {ownTrucks}
        </span>
      )}
    </span>
  );
}

/**
 * Pill marking a cold-stowed sector. Pairs with row dimming.
 *
 * `sectorType` is optional because a few callers render the pill in an
 * aggregate list with no single type; those get "facilities".
 */
export function MothballedPill({
  className = "",
  sectorType,
}: {
  className?: string;
  sectorType?: OperatingSectorType;
}) {
  const sites = facilityPlural(sectorType);
  return (
    <span
      className={`inline-flex items-center text-body-sm font-medium text-muted ${className}`.trim()}
      title={`Mothballed. ${capitalizeFacility(sites)} here produce nothing and pay reduced upkeep. Reactivating is free.`}
    >
      Mothballed
    </span>
  );
}

/** Deep link to a sector's build dialog. One convention, one place. */
export function sectorBuildUrl(corpId: string, sectorId: string): string {
  return `/corporation/${corpId}/sector/${sectorId}?build=1`;
}

/** The sector page with the rival plant-split planner open, once its quote loads. */
export function sectorSplitUrl(corpId: string, sectorId: string): string {
  return `/corporation/${corpId}/sector/${sectorId}?split=1`;
}
