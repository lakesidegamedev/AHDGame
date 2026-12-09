/**
 * Pure commodity cost-push rules for inflation: blends 12-turn and 24-turn
 * annualized changes in a country's national commodity prices, combining the
 * unweighted all-commodity median with the household-basket weighted median
 * whenever the present household basket is broad enough that no single staple
 * carries half or more of its weight.
 *
 * PURE: plain snapshot objects in, plain numbers out.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { HOUSEHOLD_CONSUMER_BASKET } from "@/lib/market/producerMarket/householdRules";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";

/**
 * Lookback windows for the commodity cost-push signal (annualized):
 *
 * Blending the 24-turn (half-year, ^2) and 12-turn (quarter, ^4) windows 50/50
 * keeps broad turning points responsive when prices flip from rising to falling
 * without letting raw quarter-window jitter dominate CPI. On young worlds where
 * only the 12-turn window exists, it falls back cleanly to that single window.
 */
export const COMMODITY_INFLATION_LOOKBACK_TURNS = TURNS_PER_YEAR / 2;
/** Shorter quarter window blended with the half-year window (and fallback on young worlds). */
export const COMMODITY_INFLATION_SHORT_LOOKBACK_TURNS = 12;

/** Minimum distinct household staples required before blending the household weighted median. */
const MIN_HOUSEHOLD_STAPLE_ROWS = 3;

export interface CommodityPriceLike {
  commodity: string;
  nationalPrices?: Record<string, number>;
  nationalSupply?: Record<string, number>;
  nationalDemand?: Record<string, number>;
  globalSupply?: number;
  globalDemand?: number;
  latentShortageMultiple?: number;
  turn?: number;
  updatedAt?: Date;
}

export interface CommodityPriceHistoryLike {
  commodity: string;
  nationalPrices?: Record<string, number>;
}

/** Per-country trade and embargo balance for one commodity from trade clearing. */
export interface CommodityCountryTradeBook {
  supply: number;
  domesticDemand?: number;
  demand?: number;
  imports: number;
  exports: number;
  blockedSupply?: number;
}

/** Country -> commodity -> trade book snapshot shape from tradeFlowSnapshots. */
export type ReachableBooksLike = Partial<
  Record<string, Partial<Record<string, CommodityCountryTradeBook>>>
>;

export interface CommodityPressureSnapshot {
  commodity: string;
  nationalPrices?: Record<string, number>;
  nationalSupply?: Record<string, number>;
  nationalDemand?: Record<string, number>;
  globalSupply?: number;
  globalDemand?: number;
  latentShortageMultiple?: number;
  /** Per-country trade/embargo balance for this commodity when trade clearing ran. */
  reachableBooks?: Record<string, CommodityCountryTradeBook>;
  /** The same commodity's national prices one primary lookback window ago. */
  priorNationalPrices?: Record<string, number>;
  /** Turns between the current and primary prior snapshots, for annualizing the change. */
  lookbackTurns: number;
  /** Optional shorter lookback (12-turn) national prices blended 50/50 when available. */
  shortPriorNationalPrices?: Record<string, number>;
  /** Turns between the current and short prior snapshots, for annualizing the change. */
  shortLookbackTurns?: number;
}

function pickPreferredCommodityDoc<T extends CommodityPriceLike>(
  current: T | undefined,
  candidate: T
): T {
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

function pivotReachableBooks(
  books: ReachableBooksLike | null | undefined,
  commodity: string
): Record<string, CommodityCountryTradeBook> | undefined {
  if (!books) return undefined;
  let out: Record<string, CommodityCountryTradeBook> | undefined;
  for (const [countryId, byCommodity] of Object.entries(books)) {
    const entry = byCommodity?.[commodity];
    if (!entry) continue;
    (out ??= {})[countryId] = entry;
  }
  return out;
}

export function buildCommodityPressureSnapshots(
  commodityPriceDocs: CommodityPriceLike[],
  commodityPriceHistoryDocs: CommodityPriceHistoryLike[],
  priorHistoryDocs: CommodityPriceHistoryLike[],
  lookbackTurns: number,
  shortPriorHistoryDocs?: CommodityPriceHistoryLike[],
  shortLookbackTurns?: number,
  reachableBooks?: ReachableBooksLike | null
): CommodityPressureSnapshot[] {
  const currentByCommodity = new Map<string, CommodityPriceLike>();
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

  return [...currentByCommodity.values()].map((doc) => {
    const commodityReachable = pivotReachableBooks(reachableBooks, doc.commodity);
    return {
      commodity: doc.commodity,
      nationalPrices: historyByCommodity.get(doc.commodity)?.nationalPrices ?? doc.nationalPrices,
      nationalSupply: doc.nationalSupply,
      nationalDemand: doc.nationalDemand,
      globalSupply: doc.globalSupply,
      globalDemand: doc.globalDemand,
      latentShortageMultiple: doc.latentShortageMultiple,
      ...(commodityReachable ? { reachableBooks: commodityReachable } : {}),
      priorNationalPrices: priorByCommodity.get(doc.commodity)?.nationalPrices,
      lookbackTurns,
      ...(shortPriorByCommodity && shortLookbackTurns
        ? {
            shortPriorNationalPrices: shortPriorByCommodity.get(doc.commodity)?.nationalPrices,
            shortLookbackTurns,
          }
        : {}),
    };
  });
}

/** Median of a non-empty numeric list. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Weighted median of positive-weight pairs. Unlike a weighted mean, a single
 * runaway staple cannot drag the basket as long as no single entry holds >= 50%
 * of the total weight present.
 */
export function weightedMedian(entries: readonly { value: number; weight: number }[]): number {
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
  let totalHouseholdWeight = 0;
  let maxHouseholdWeight = 0;
  for (const row of rows) {
    const weight = HOUSEHOLD_CONSUMER_BASKET[row.commodity as CommodityType];
    if (typeof weight === "number" && Number.isFinite(weight) && weight > 0) {
      householdEntries.push({ value: row.change, weight });
      totalHouseholdWeight += weight;
      if (weight > maxHouseholdWeight) maxHouseholdWeight = weight;
    }
  }
  // Guard against partial price history: if fewer than 3 household staples
  // have history, or any single staple holds >= 50% of the present household
  // weight, fall back to the unweighted all-commodity median so one staple can
  // never dominate the signal.
  if (
    householdEntries.length < MIN_HOUSEHOLD_STAPLE_ROWS ||
    !(maxHouseholdWeight < totalHouseholdWeight * 0.5)
  ) {
    return allMedian;
  }
  return 0.5 * allMedian + 0.5 * weightedMedian(householdEntries);
}

/**
 * Annualized commodity cost-push signal for one country; 0 with no lookback.
 * Blends 12-turn and 24-turn windows 50/50 when both exist, and weights each
 * window 50/50 between the unweighted all-commodity median and the
 * household-basket weighted median when the present household basket is broad
 * enough that no single staple carries half or more of its weight.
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

/** Threshold demand/supply ratio above which physical shortage begins contributing to CPI. */
const SHORTAGE_DEADBAND_RATIO = 1.15;
/** Cap per-commodity excess shortage ratio so one micro-good cannot dominate the entire economy. */
const SHORTAGE_PER_ITEM_CAP = 2.0;
const SHORTAGE_MAX_RATIO = SHORTAGE_DEADBAND_RATIO + SHORTAGE_PER_ITEM_CAP;

function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function postImportDomesticRatio(book: CommodityCountryTradeBook): number | null {
  const supply = isFiniteNonNegative(book.supply) ? book.supply : 0;
  const imports = isFiniteNonNegative(book.imports) ? book.imports : 0;
  const exports = isFiniteNonNegative(book.exports) ? book.exports : 0;
  const domesticDemand = isFiniteNonNegative(book.domesticDemand)
    ? book.domesticDemand
    : isFiniteNonNegative(book.demand)
      ? Math.max(0, book.demand - exports + imports)
      : null;
  if (domesticDemand === null) return null;
  if (domesticDemand <= 0) return 0;
  const available = Math.max(0, supply - exports) + imports;
  return available > 0 ? domesticDemand / available : SHORTAGE_MAX_RATIO;
}

function blockedSupplyShare(doc: CommodityPressureSnapshot, blockedSupply: number): number {
  let bookWorldSupply = 0;
  if (doc.reachableBooks) {
    for (const entry of Object.values(doc.reachableBooks)) {
      if (isFinitePositive(entry.supply)) bookWorldSupply += entry.supply;
    }
  }
  const basis =
    bookWorldSupply > 0
      ? bookWorldSupply
      : isFinitePositive(doc.globalSupply)
        ? doc.globalSupply
        : 0;
  return basis > 0 ? Math.min(1, blockedSupply / basis) : 0;
}

/**
 * Effective demand/supply ratio for one country and commodity.
 * Domestic-only services read local balances and guard surpluses from global caps;
 * tradable goods read the global reachable balance and apply embargo isolation when
 * `blockedSupply > 0`.
 */
function shortageRatioForCommodity(
  doc: CommodityPressureSnapshot,
  countryId: string
): number | null {
  const natSupply = doc.nationalSupply?.[countryId];
  const natDemand = doc.nationalDemand?.[countryId];
  const hasGlobal = isFinitePositive(doc.globalSupply) && isFiniteNonNegative(doc.globalDemand);
  const rawGlobalRatio = hasGlobal ? doc.globalDemand! / doc.globalSupply! : null;

  if (isStateScopedCommodity(doc.commodity as CommodityType)) {
    let ratio: number | null = null;
    let hasLocalBalance = false;
    if (isFinitePositive(natSupply) && isFiniteNonNegative(natDemand)) {
      ratio = natDemand / natSupply;
      hasLocalBalance = true;
    } else if (natDemand === 0 && isFiniteNonNegative(natSupply)) {
      ratio = 0;
      hasLocalBalance = true;
    } else if (rawGlobalRatio !== null) {
      ratio = rawGlobalRatio;
    }

    if (
      isFinitePositive(doc.latentShortageMultiple) &&
      (!hasLocalBalance || (ratio !== null && ratio > 1.0)) &&
      doc.latentShortageMultiple > (ratio ?? 0)
    ) {
      ratio = doc.latentShortageMultiple;
    }
    return ratio;
  }

  const book = doc.reachableBooks?.[countryId];
  if (rawGlobalRatio !== null) {
    let globalRatio = rawGlobalRatio;
    if (isFinitePositive(doc.latentShortageMultiple) && doc.latentShortageMultiple > globalRatio) {
      globalRatio = doc.latentShortageMultiple;
    }
    if (book && isFinitePositive(book.blockedSupply)) {
      const blockedShare = blockedSupplyShare(doc, book.blockedSupply);
      const unblockedShare = Math.max(0, 1 - blockedShare);
      const unblockedGlobalRatio =
        unblockedShare > 1e-6 ? globalRatio / unblockedShare : SHORTAGE_MAX_RATIO;
      const postImport = postImportDomesticRatio(book);
      if (postImport !== null) {
        return Math.max(globalRatio, Math.min(unblockedGlobalRatio, postImport));
      }
      return Math.max(globalRatio, unblockedGlobalRatio);
    }
    return globalRatio;
  }

  let fallbackRatio = book ? postImportDomesticRatio(book) : null;
  if (fallbackRatio === null && isFinitePositive(natSupply) && isFiniteNonNegative(natDemand)) {
    fallbackRatio = natDemand / natSupply;
  }
  if (
    isFinitePositive(doc.latentShortageMultiple) &&
    doc.latentShortageMultiple > (fallbackRatio ?? 0)
  ) {
    fallbackRatio = doc.latentShortageMultiple;
  }
  return fallbackRatio;
}

/**
 * Physical shortage pressure index for one country (used by Inflation Regime V2).
 * Uses a capped basket mean (50% all-commodity, 50% household-weighted) over
 * import-aware reachable demand/supply balances so open importers do not register
 * phantom shortages during global surpluses while genuine local service deficits,
 * global shortages, and embargo cutoffs register smoothly.
 */
export function commodityShortagePressureForCountry(
  snapshots: CommodityPressureSnapshot[],
  countryId: string
): number {
  const excesses: { commodity: string; value: number }[] = [];
  let inShortageCount = 0;

  for (const doc of snapshots) {
    const ratio = shortageRatioForCommodity(doc, countryId);
    if (ratio === null || !Number.isFinite(ratio)) continue;
    const excess = Math.max(0, Math.min(SHORTAGE_PER_ITEM_CAP, ratio - SHORTAGE_DEADBAND_RATIO));
    if (excess > 0) inShortageCount += 1;
    excesses.push({ commodity: doc.commodity, value: excess });
  }

  if (excesses.length === 0 || inShortageCount === 0) return 0;

  const allMean = excesses.reduce((sum, row) => sum + row.value, 0) / excesses.length;
  let householdWeightedSum = 0;
  let totalHouseholdWeight = 0;
  let maxHouseholdWeight = 0;
  let householdRows = 0;
  for (const row of excesses) {
    const weight = HOUSEHOLD_CONSUMER_BASKET[row.commodity as CommodityType];
    if (typeof weight === "number" && Number.isFinite(weight) && weight > 0) {
      householdWeightedSum += row.value * weight;
      totalHouseholdWeight += weight;
      householdRows += 1;
      if (weight > maxHouseholdWeight) maxHouseholdWeight = weight;
    }
  }

  const basketExcess =
    householdRows >= MIN_HOUSEHOLD_STAPLE_ROWS &&
    totalHouseholdWeight > 0 &&
    maxHouseholdWeight < totalHouseholdWeight * 0.5
      ? 0.5 * allMean + 0.5 * (householdWeightedSum / totalHouseholdWeight)
      : allMean;

  // Mild breadth amplifier when shortages span more than half the economy simultaneously.
  const shortageShare = inShortageCount / excesses.length;
  const breadthBoost = shortageShare > 0.5 ? (shortageShare - 0.5) * 0.5 : 0;
  return Math.round((basketExcess + breadthBoost) * 1000) / 1000;
}
