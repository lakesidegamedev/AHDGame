/**
 * Shared placement reading for plants-tier sector tables and tiles.
 *
 * External sales and internal deliveries to the company's own sites both place
 * output. Colour bands and labels therefore judge truly unsold output rather
 * than painting captive supply plants as failing at 0% sold.
 */
import { outputPlacement, placementPercents } from "./outputPlacement";

export type PlacementBand = "high" | "medium" | "low";

export type PlacementTone = "success" | "warning" | "error" | "internal" | "muted";

export type RunningSoldKind = "external" | "internal" | "mixed" | "band" | "none";

export interface RunningSoldView {
  kind: RunningSoldKind;
  /** Whole percents summing to 100 when exact fill is available. */
  soldPct: number | null;
  ownSitesPct: number | null;
  placedPct: number | null;
  unsoldPct: number | null;
  /** Band judging placed output (sold + own sites), never punishing internal supply. */
  band: PlacementBand | null;
  /** Visual tone for the headline figure. */
  tone: PlacementTone;
  /** Short headline for compact tables ("99%", "100% int", "100%", "High", "n/a"). */
  compactValue: string;
  /** Optional muted split shown beneath compactValue only for mixed sectors. */
  compactSub: string | null;
  /** Label for full multi-line display ("Sold", "Internal", "Placed"). */
  fullLabel: string;
  /** Value for full multi-line display. */
  fullValue: string;
  /** Optional muted split shown beneath full display only for mixed sectors. */
  fullSub: string | null;
}

const BAND_HIGH_MIN = 0.8;
const BAND_MEDIUM_MIN = 0.4;

const BAND_SHORT: Record<PlacementBand, string> = {
  high: "High",
  medium: "Medium",
  low: "Low",
};

export function placementBandFor(fraction: number): PlacementBand {
  if (fraction >= BAND_HIGH_MIN) return "high";
  if (fraction >= BAND_MEDIUM_MIN) return "medium";
  return "low";
}

function bandTone(band: PlacementBand): "success" | "warning" | "error" {
  if (band === "high") return "success";
  if (band === "medium") return "warning";
  return "error";
}

export function buildRunningSoldView(input: {
  fill: number | null | undefined;
  band: PlacementBand | null | undefined;
  ownSiteShare?: number | null;
}): RunningSoldView {
  const exactFill = input.fill != null && Number.isFinite(input.fill);

  if (exactFill) {
    const placement = outputPlacement({
      sold: input.fill,
      ownSites: input.ownSiteShare,
    })!;
    const pct = placementPercents(placement);
    const placedPct = Math.min(100, pct.sold + pct.ownSites);
    const effectiveBand = placementBandFor(placement.sold + placement.ownSites);

    if (pct.ownSites > 0 && pct.sold === 0) {
      return {
        kind: "internal",
        soldPct: 0,
        ownSitesPct: pct.ownSites,
        placedPct,
        unsoldPct: pct.unsold,
        band: effectiveBand,
        tone: effectiveBand === "high" ? "internal" : bandTone(effectiveBand),
        compactValue: `${pct.ownSites}% int`,
        compactSub: null,
        fullLabel: "Internal",
        fullValue: `${pct.ownSites}%`,
        fullSub: null,
      };
    }

    if (pct.ownSites > 0 && pct.sold > 0) {
      return {
        kind: "mixed",
        soldPct: pct.sold,
        ownSitesPct: pct.ownSites,
        placedPct,
        unsoldPct: pct.unsold,
        band: effectiveBand,
        tone: bandTone(effectiveBand),
        compactValue: `${placedPct}%`,
        compactSub: `${pct.sold}% sold · ${pct.ownSites}% int`,
        fullLabel: "Placed",
        fullValue: `${placedPct}%`,
        fullSub: `${pct.sold}% sold · ${pct.ownSites}% own`,
      };
    }

    return {
      kind: "external",
      soldPct: pct.sold,
      ownSitesPct: 0,
      placedPct: pct.sold,
      unsoldPct: pct.unsold,
      band: effectiveBand,
      tone: bandTone(effectiveBand),
      compactValue: `${pct.sold}%`,
      compactSub: null,
      fullLabel: "Sold",
      fullValue: `${pct.sold}%`,
      fullSub: null,
    };
  }

  if (input.band != null) {
    const label = BAND_SHORT[input.band];
    return {
      kind: "band",
      soldPct: null,
      ownSitesPct: null,
      placedPct: null,
      unsoldPct: null,
      band: input.band,
      tone: bandTone(input.band),
      compactValue: label,
      compactSub: null,
      fullLabel: "Sold",
      fullValue: label,
      fullSub: null,
    };
  }

  return {
    kind: "none",
    soldPct: null,
    ownSitesPct: null,
    placedPct: null,
    unsoldPct: null,
    band: null,
    tone: "muted",
    compactValue: "n/a",
    compactSub: null,
    fullLabel: "Sold",
    fullValue: "n/a",
    fullSub: null,
  };
}

/**
 * Concise value string for the Sector Detail "Selling" tile.
 * Avoids leading with "0% sold" when output was wholly absorbed by own sites.
 */
export function formatSellingTileValue(input: {
  sold: number | null | undefined;
  ownSites?: number | null;
}): string {
  const placement = outputPlacement(input);
  if (!placement) return "n/a";
  const pct = placementPercents(placement);
  if (pct.sold === 0 && pct.ownSites > 0) return `${pct.ownSites}% to own sites`;
  if (pct.ownSites > 0) return `${pct.sold}% sold, ${pct.ownSites}% to own sites`;
  return `${pct.sold}% sold`;
}
