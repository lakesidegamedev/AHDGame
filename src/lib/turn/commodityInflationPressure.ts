/**
 * Commodity cost-push signal for inflation: blends 12-turn and 24-turn
 * annualized changes in a country's national commodity prices, combining the
 * unweighted all-commodity median with the household-basket weighted median.
 * Shared by the turn's inflation step, central-bank detail breakdown, and
 * admin inflation diagnostics so every surface reads the same number.
 */
import type { Db } from "mongodb";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";
import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";
import { HOUSEHOLD_CONSUMER_BASKET } from "@/lib/market/producerMarket/householdRules";

/**
 * Lookback windows for the commodity cost-push signal (annualized):
 *
 * Blending the 24-turn (half-year, ^2) and 12-turn (quarter, ^4) windows 50/50
 * keeps broad turning points responsive when prices flip from rising to falling
 * without letting raw quarter-window jitter dominate CPI. On young worlds where
 * only the 12-turn window exists, it falls back cleanly to that single window.
 */
const COMMODITY_INFLATION_LOOKBACK_TURNS = TURNS_PER_YEAR / 2;
/** Shorter quarter window blended with the half-year window (and fallback on young worlds). */
const COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS = 12;

export interface CommodityPressureSnapshot {
  commodity: string;
  nationalPrices?: Record<string, number>;
  /** The same commodity's national prices one primary lookback window ago. */
  priorNationalPrices?: Record<string, number>;
  /** Turns between the current and primary prior snapshots, for annualizing the change. */
  lookbackTurns: number;
  /** Optional shorter lookback (12-turn) national prices blended 50/50 when available. */
  shortPriorNationalPrices?: Record<string, number>;
  /** Turns between the current and short prior snapshots, for annualizing the change. */
  shortLookbackTurns?: number;
}

function pickPreferredCommodityDoc(
  current: CommodityPrice | undefined,
  candidate: CommodityPrice
): CommodityPrice {
  if (!current) return candidate;
  const currentTurn = typeof current.turn === "number" ? current.turn : -1;
  const candidateTurn = typeof candidate.turn === "number" ? candidate.turn : -1;
  if (candidateTurn !== currentTurn) {
    return candidateTurn > currentTurn ? candidate : current;
  }
  const currentUpdated = current.updatedAt instanceof Date ? current.updatedAt.getTime() : 0;
  const candidateUpdated = candidate.updatedAt instanceof Date ? candidate.updatedAt.getTime() : 0;
  return candidateUpdated > currentUpdated ? candidate : current;
}

export function buildCommodityPressureSnapshots(
  commodityPriceDocs: CommodityPrice[],
  commodityPriceHistoryDocs: CommodityPriceHistory[],
  priorHistoryDocs: CommodityPriceHistory[],
  lookbackTurns: number,
  shortPriorHistoryDocs?: CommodityPriceHistory[],
  shortLookbackTurns?: number
): CommodityPressureSnapshot[] {
  const currentByCommodity = new Map<string, CommodityPrice>();
  for (const doc of commodityPriceDocs) {
    currentByCommodity.set(
      doc.commodity,
      pickPreferredCommodityDoc(currentByCommodity.get(doc.commodity), doc)
    );
  }

  const historyByCommodity = new Map(
    commodityPriceHistoryDocs.map((doc) => [doc.commodity, doc] as const)
  );
  const priorByCommodity = new Map(priorHistoryDocs.map((doc) => [doc.commodity, doc] as const));
  const shortPriorByCommodity =
    shortPriorHistoryDocs && shortPriorHistoryDocs.length > 0 && shortLookbackTurns
      ? new Map(shortPriorHistoryDocs.map((doc) => [doc.commodity, doc] as const))
      : null;

  return [...currentByCommodity.values()].map((doc) => ({
    commodity: doc.commodity,
    nationalPrices: historyByCommodity.get(doc.commodity)?.nationalPrices ?? doc.nationalPrices,
    priorNationalPrices: priorByCommodity.get(doc.commodity)?.nationalPrices,
    lookbackTurns,
    ...(shortPriorByCommodity && shortLookbackTurns
      ? {
          shortPriorNationalPrices: shortPriorByCommodity.get(doc.commodity)?.nationalPrices,
          shortLookbackTurns,
        }
      : {}),
  }));
}

/** Median of a non-empty numeric list. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Weighted median of positive-weight pairs. Unlike a weighted mean, a single
 * runaway staple (e.g. a 100x spike on one commodity) cannot drag the basket
 * while household staples still carry their consumption share.
 */
function weightedMedian(entries: readonly { value: number; weight: number }[]): number {
  const sorted = [...entries].sort((a, b) => a.value - b.value);
  const totalWeight = sorted.reduce((sum, entry) => sum + entry.weight, 0);
  if (!(totalWeight > 0)) return 0;
  let cumulative = 0;
  for (let i = 0; i < sorted.length; i++) {
    cumulative += sorted[i].weight;
    if (cumulative > totalWeight * 0.5) return sorted[i].value;
    if (cumulative === totalWeight * 0.5 && i + 1 < sorted.length) {
      return (sorted[i].value + sorted[i + 1].value) / 2;
    }
  }
  return sorted[sorted.length - 1].value;
}

/**
 * Per-commodity clamp on the ANNUALIZED price change. A row moving more than
 * +200%/yr or less than -50%/yr is a market pathology (or corrupt data), not a
 * consumer-price signal. The median is already robust to a handful of
 * outliers, so this only guards against garbage.
 */
const COMMODITY_PRESSURE_ROW_FLOOR = -0.5;
const COMMODITY_PRESSURE_ROW_CEILING = 2.0;

/**
 * Load the current and lookback national prices for `priceTurn`. When both
 * half-year (24t) and quarter (12t) snapshots exist, both are attached so the
 * signal blends them 50/50 without extra DB round-trips; younger worlds fall
 * back cleanly to whichever window exists.
 */
export async function loadCommodityPressureSnapshots(
  db: Db,
  priceTurn: number
): Promise<CommodityPressureSnapshot[]> {
  const historyAt = (turn: number): Promise<CommodityPriceHistory[]> =>
    commodityPriceHistoryCollection(db)
      .find({ turn }, { projection: { commodity: 1, nationalPrices: 1 } })
      .toArray();
  const [commodityPriceDocs, commodityPriceHistoryDocs, priorYearDocs, priorQuarterDocs] =
    await Promise.all([
      commodityPricesCollection(db)
        .find(
          {},
          { projection: { commodity: 1, basePrice: 1, nationalPrices: 1, turn: 1, updatedAt: 1 } }
        )
        .toArray(),
      historyAt(priceTurn),
      historyAt(priceTurn - COMMODITY_INFLATION_LOOKBACK_TURNS),
      historyAt(priceTurn - COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS),
    ]);
  if (priorYearDocs.length > 0 && priorQuarterDocs.length > 0) {
    return buildCommodityPressureSnapshots(
      commodityPriceDocs,
      commodityPriceHistoryDocs,
      priorYearDocs,
      COMMODITY_INFLATION_LOOKBACK_TURNS,
      priorQuarterDocs,
      COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS
    );
  }
  const usableLookback =
    priorYearDocs.length > 0
      ? { docs: priorYearDocs, turns: COMMODITY_INFLATION_LOOKBACK_TURNS }
      : { docs: priorQuarterDocs, turns: COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS };
  return buildCommodityPressureSnapshots(
    commodityPriceDocs,
    commodityPriceHistoryDocs,
    usableLookback.docs,
    usableLookback.turns
  );
}

function windowCommodityPressure(
  snapshots: CommodityPressureSnapshot[],
  countryId: string,
  pickPrior: (doc: CommodityPressureSnapshot) => {
    priorPrices: Record<string, number> | undefined;
    lookbackTurns: number | undefined;
  }
): number | null {
  const rows: { commodity: string; change: number }[] = [];
  for (const doc of snapshots) {
    const nationalPrice = doc.nationalPrices?.[countryId];
    const { priorPrices, lookbackTurns } = pickPrior(doc);
    const priorPrice = priorPrices?.[countryId];
    if (
      typeof nationalPrice === "number" &&
      Number.isFinite(nationalPrice) &&
      nationalPrice > 0 &&
      typeof priorPrice === "number" &&
      Number.isFinite(priorPrice) &&
      priorPrice > 0 &&
      typeof lookbackTurns === "number" &&
      Number.isFinite(lookbackTurns) &&
      lookbackTurns > 0
    ) {
      // Scale a partial-year window up to an annual rate.
      const annualized = Math.pow(nationalPrice / priorPrice, TURNS_PER_YEAR / lookbackTurns) - 1.0;
      const clamped = Math.max(
        COMMODITY_PRESSURE_ROW_FLOOR,
        Math.min(COMMODITY_PRESSURE_ROW_CEILING, annualized)
      );
      if (Number.isFinite(clamped)) rows.push({ commodity: doc.commodity, change: clamped });
    }
  }
  if (rows.length === 0) return null;
  const allMedian = median(rows.map((row) => row.change));
  const householdEntries: { value: number; weight: number }[] = [];
  for (const row of rows) {
    const weight = HOUSEHOLD_CONSUMER_BASKET[row.commodity as CommodityType];
    if (typeof weight === "number" && Number.isFinite(weight) && weight > 0) {
      householdEntries.push({ value: row.change, weight });
    }
  }
  if (householdEntries.length === 0) return allMedian;
  return 0.5 * allMedian + 0.5 * weightedMedian(householdEntries);
}

/**
 * Annualized commodity cost-push signal for one country; 0 with no lookback.
 * Blends 12-turn and 24-turn windows 50/50 when both exist, and weights each
 * window 50/50 between the unweighted all-commodity median and the
 * household-basket weighted median.
 */
export function commodityPressureForCountry(
  snapshots: CommodityPressureSnapshot[],
  countryId: string
): number {
  const primary = windowCommodityPressure(snapshots, countryId, (doc) => ({
    priorPrices: doc.priorNationalPrices,
    lookbackTurns: doc.lookbackTurns,
  }));
  const short = windowCommodityPressure(snapshots, countryId, (doc) => ({
    priorPrices: doc.shortPriorNationalPrices,
    lookbackTurns: doc.shortLookbackTurns,
  }));
  if (primary != null && short != null) return 0.5 * short + 0.5 * primary;
  return primary ?? short ?? 0.0;
}
