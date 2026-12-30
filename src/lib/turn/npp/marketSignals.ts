/**
 * Market-signal and target-selection helpers for the NPP corporation brain.
 *
 * Split out of `nppCorporationBehavior` when the v5 strategy loop pushed that
 * file past the 2000 LOC architecture cap. These belong together and apart from
 * the decision sections: they answer "what does the market look like and where
 * could this corp go", with no reference to the corp's budgets, cash rails or
 * strategy. The decision sections consume them.
 */

import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { MarketCandidate } from "@/lib/turn/npp/marketCandidates";
import type { CorporationType, OperatingSectorType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import { adjacentStates } from "@/lib/constants/stateAdjacency";
import { foundingStarterUnits } from "@/lib/corporations/foundingPlant";
import { bucketKey } from "@/lib/market/marketBuckets";
import {
  isMarketSaturated,
  isPhysicallyShort,
  type SaturationSectorLike,
} from "@/lib/turn/npp/rules/marketSaturation";
import {
  EXTRACTABLE_RESOURCES,
  SECTOR_DEMAND,
  SECTOR_SUPPLY,
  type CommodityType,
  type ExtractableResource,
} from "@/lib/constants/commodities";
import { clampProductionPolicy } from "@/lib/utils/productionPolicy";
import { isInputStarved } from "@/lib/turn/npp/rules/inputAvailability";
import { isStateShortfallCommodity } from "@/lib/turn/npp/rules/stateShortfallSignal";
import {
  peakOutputShortage,
  plantOutputFlows,
  weightedOutputShortage,
} from "@/lib/turn/npp/rules/plantOutputShortage";

// Macro-aware production policy (SP5). A +33% price premium saturates to the
// +25 policy bound; sub-5% moves are ignored so the policy does not churn on
// market noise.
const PRODUCTION_POLICY_SENSITIVITY = 75;
const PRODUCTION_POLICY_DEADBAND = 0.05;

/**
 * Shortage score at or above which a commodity is CRITICALLY short and its
 * producer sector jumps the founding-type cascade for any cash-healthy NPP.
 * Needed because single-sector commodities (e.g. freight ← logistics) have
 * no builder pool otherwise: freight feeds six sector classes yet only
 * logistics makes it, and type tiers never surface it for other corps. Set
 * at 1.6 to clear genuine shortages without firing on mild premiums; it
 * self-disarms as capacity lands. Output remains bounded by the corp's
 * logistics-supported footprint.
 */
export const ESSENTIAL_SHORTAGE_SCORE = 1.6;

/**
 * Markets selected for the bounded supply-breadth treatment. Not a general
 * concentration rule: each has a measured shortage and a known supply
 * response path. Advertising and freight need more producer breadth,
 * fertilizers need dedicated chemical capacity, and rare earths need
 * focused extraction in states with deposit headroom. Healthcare
 * services are produced only by their own sector type, so a
 * chronic all-NPP shortage has no other builder pool; each sector lists
 * every commodity it answers, scanned in order.
 */
export const FRAGILE_MARKET_COMMODITIES_BY_SECTOR: Readonly<
  Partial<Record<OperatingSectorType, readonly CommodityType[]>>
> = {
  media: ["advertising"],
  healthcare: ["healthcare_services"],
  chemical_industries: ["fertilizers"],
  logistics: ["freight"],
  extraction: ["rare_earth"],
  construction: ["construction_services"],
};

/** Use the existing critical-shortage bar so the treatment self-disarms. */
export const FRAGILE_MARKET_SHORTAGE_SCORE = ESSENTIAL_SHORTAGE_SCORE;

/** The sector's most-short fragile commodity at or above the bar, else null. */
export function fragileMarketCommodityForSector(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn,
  canSupply?: (commodity: CommodityType) => boolean
): CommodityType | null {
  let best: CommodityType | null = null;
  let bestRatio = FRAGILE_MARKET_SHORTAGE_SCORE;
  for (const commodity of FRAGILE_MARKET_COMMODITIES_BY_SECTOR[sectorType] ?? []) {
    if (canSupply && !canSupply(commodity)) continue;
    const ratio = priceRatioOf(commodity, countryId);
    if (ratio != null && ratio >= bestRatio) {
      best = commodity;
      bestRatio = ratio;
    }
  }
  return best;
}

/** Focus a new plant on the diagnosed commodity when the sector has a dedicated recipe. */
export function fragileMarketFoundingStrategy(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn,
  canSupply?: (commodity: CommodityType) => boolean
): string | undefined {
  const commodity = fragileMarketCommodityForSector(sectorType, countryId, priceRatioOf, canSupply);
  if (commodity === "fertilizers") return "fertilizers";
  if (commodity === "rare_earth") return "rare_earth_mining";
  return undefined;
}

/**
 * Deposit headroom a fragile-market mine in `stateId` would have for
 * `commodity`. Non-extractable commodities are not deposit-bound (1). Without
 * the per-resource signal the state reads as uncapped (1), which is the legacy
 * behavior for callers that do not load capacity documents.
 */
export function fragileDepositHeadroom(
  signals: PlacementSignals | undefined,
  stateId: string,
  commodity: CommodityType
): number {
  if (!(EXTRACTABLE_RESOURCES as readonly string[]).includes(commodity)) return 1;
  const headroom = signals?.extractionResourceHeadroomOf?.(
    stateId,
    commodity as ExtractableResource
  );
  return headroom === undefined ? 1 : Math.max(0, Math.min(1, headroom));
}

/**
 * Deposit gate for the fragile-market treatment: an extraction founding may
 * only target a resource its state actually holds unclaimed deposit of. Other
 * sector types are not deposit-bound, so they get no gate.
 */
export function fragileSupplyGate(
  sectorType: string,
  stateId: string,
  signals: PlacementSignals | undefined
): ((commodity: CommodityType) => boolean) | undefined {
  if (sectorType === "construction" && !signals?.materialCapexEnabled) {
    return () => false;
  }
  if (sectorType !== "extraction") return undefined;
  return (commodity) => fragileDepositHeadroom(signals, stateId, commodity) > 0;
}

/**
 * Price signal an extraction candidate in `stateId` can actually answer: an
 * extractable resource the state holds no unclaimed deposit of reads as
 * unpriced (null), which every shortage score skips. Without this a timber
 * state scored as a critical rare earth shortage and founded a mine that
 * could only add timber. Other sector types, and callers that do not load
 * the per-resource signal, get the price function back unchanged.
 */
export function depositAwarePriceRatioOf(
  sectorType: string,
  stateId: string,
  signals: PlacementSignals | undefined,
  priceRatioOf: CommodityPriceRatioFn
): CommodityPriceRatioFn {
  if (sectorType !== "extraction" || !signals?.extractionResourceHeadroomOf) return priceRatioOf;
  return (commodity, countryId) =>
    fragileDepositHeadroom(signals, stateId, commodity) > 0
      ? priceRatioOf(commodity, countryId)
      : null;
}

/** A function that returns currentPrice/basePrice for a commodity in a country,
 *  or null when no price signal is available. */
export type CommodityPriceRatioFn = (commodity: CommodityType, countryId: string) => number | null;

/**
 * Optional state-resolution placement signals (supply-dislocation remediation,
 * t202). Without these the expansion ranking runs at country resolution, which
 * is exactly what concentrated supply into a handful of states while others
 * starved: a US corp saw one national iron ratio, so MN's idle deposits and
 * NY's starvation were the same number. Both signals are optional so callers
 * without the data (tests, hasEnterableHeadroom) degrade to country scope.
 */
export interface PlacementSignals {
  /** Finite calibrated gross local demand; absent observations stay unknown. */
  stateDemandOf?: (commodity: CommodityType, stateId: string) => number | null;
  /** currentPrice/basePrice for a commodity in a STATE; null falls back to the
   *  country-scope ratio for that commodity. */
  statePriceRatioOf?: (commodity: CommodityType, stateId: string) => number | null;
  /** Live market unit price (anchor currency) for a commodity in a state/country. */
  marketUnitPriceOf?: (
    commodity: CommodityType,
    countryId: string,
    stateId?: string
  ) => number | null;
  /**
   * Deposit headroom factor in [0, 1] for founding an extraction sector in a
   * state: 1 = deposits wide open, 0 = no unclaimed capacity. Candidates at 0
   * are dropped outright — a depositless extraction founding clamps at zero
   * output forever, it is never the right build.
   */
  extractionHeadroomOf?: (stateId: string) => number;
  /**
   * Unclaimed share of ONE resource's deposit in a state, in [0, 1]: 0 when
   * the state holds none of it, 1 for an uncapped legacy state. The aggregate
   * signal above cannot tell a timber state from a rare earth state, so a
   * shortage-driven founding or growth step must read this one for the
   * resource the mine would actually extract.
   */
  extractionResourceHeadroomOf?: (stateId: string, resource: ExtractableResource) => number;
  /** Treatment gate: route an existing entry slot to uncovered markets first. */
  preferEmptyMarkets?: boolean;
  /** Treatment gate: route an existing entry slot to one of four diagnosed fragile markets. */
  preferFragileMarketSupply?: boolean;
  /** Material-gated capex active (`materialCapexStage >= 1`): enables domestic construction bottleneck escalation. */
  materialCapexEnabled?: boolean;
  /** Preserve planned-economy restrictions when the market treatment is active. */
  fragileMarketCountryEligible?: (countryId: string) => boolean;
  /** Active state-sector cells, updated as this cohort founds new sectors. */
  activeMarketBuckets?: Set<string>;
  /** Number of NPP foundings placed into each state-sector cell during this turn pass. */
  inPassFoundingsByCell?: Map<string, number>;
  /** Existing distinct corporate competitors operating in a state-sector cell. */
  competitorCountOf?: (cell: { stateId: string; sectorType: string }) => number;
  /**
   * Capacity-weighted demand throttle of the plants already serving a cell, in
   * [0, 1]; null without evidence. See rules/marketSaturation: a cell below
   * NPP_SATURATED_MARKET_THROTTLE is never founded into or grown on a price
   * signal alone.
   */
  marketSaturationOf?: (
    cell: {
      stateId: string;
      sectorType: string;
    },
    excluding?: SaturationSectorLike
  ) => number | null;
  /**
   * Unmet demand in a cell, in sector output units (rules/marketSaturation
   * cellUnmetDemandUnits); null when unreadable. Caps an AI founding's size.
   */
  unmetDemandUnitsOf?: (
    cell: {
      stateId: string;
      countryId: string;
      sectorType: string;
    },
    options?: { strategyId?: string | null; aggregate?: "mean" | "max" }
  ) => number | null;
  /**
   * Record units a founding or growth order claims in a cell this pass, so the
   * unmet demand later corporations read is net of it. Two corporations must
   * not both found into a gap that fits one plant.
   */
  claimDemandUnits?: (
    cell: {
      stateId: string;
      countryId: string;
      sectorType: string;
      strategyId?: string | null;
    },
    units: number
  ) => void;
  /**
   * Units of new capacity NPP corporations may still order in a cell this turn
   * (rules/buildPacing). `pending` is what the deciding corporation has already
   * ordered in this decision but the pass has not yet claimed. Unwired (isolated
   * callers) never caps.
   */
  paceRoomUnitsOf?: (
    cell: {
      stateId: string;
      countryId: string;
      sectorType: string;
    },
    pending: readonly {
      stateId: string;
      countryId: string;
      sectorType: string;
      strategyId?: string | null;
      units: number;
    }[],
    options?: { strategyId?: string | null; aggregate?: "mean" | "max" }
  ) => number;
  /**
   * Whether the cell's price signal has held above base on the last two
   * snapshots, which a new founding requires. Unwired never blocks.
   */
  priceSignalPersistedOf?: (
    cell: {
      stateId: string;
      countryId: string;
      sectorType: string;
    },
    options?: { strategyId?: string | null }
  ) => boolean;
  /** Turn-scoped memo of per-candidate facts that do not move during the pass. */
  sectorFacts?: PlacementSectorFacts;
  /**
   * Delivered share of an input's demand in a state last turn, in [0, 1]; null
   * when unknown. The same lagged fill the corporation turn throttles against.
   */
  stateInputAvailabilityOf?: (commodity: CommodityType, stateId: string) => number | null;
  /**
   * Expected fill of the scarcest input of the recipe a founding would build in
   * a candidate cell (foundingRecipeChoice.foundingInputAvailability); null
   * when not gated. A starved cell is never founded into: the plant could not
   * run, whatever its output sells for (rules/inputAvailability).
   */
  foundingInputAvailabilityOf?: (candidate: MarketCandidate) => number | null;
  /**
   * Whether an NPP corp whose primary or secondary type is `sectorType`
   * operates in `countryId`. Gates the essential-shortage valve: it crosses a
   * corp's own field only when no same-type builder exists there.
   */
  hasSameTypeNppIn?: (countryId: string, sectorType: string) => boolean;
}

/**
 * Room a demand-side bucket still has, in capacity units: unmet demand net of
 * capacity already ordered or claimed this pass. A bucket whose demand cannot
 * be read has no room. Without a demand signal wired at all (isolated callers)
 * every bucket reads as open, so the price-based shortage score ranks alone.
 */
export function marketRoomUnits(
  signals: PlacementSignals | undefined,
  cell: MarketCandidate,
  options?: { strategyId?: string | null; aggregate?: "mean" | "max" }
): number {
  if (!signals?.unmetDemandUnitsOf) return 1;
  const exhausted = options === undefined ? signals.sectorFacts?.exhaustedMarketRoom : undefined;
  if (exhausted?.has(cell)) return 0;
  const room = Math.max(0, signals.unmetDemandUnitsOf(cell, options) ?? 0);
  // Only new claims change the turn's opening demand, so exhausted room stays exhausted.
  if (room === 0) exhausted?.add(cell);
  return room;
}

/**
 * Candidate facts that depend only on the turn's snapshot: the two shortage
 * scores behind the ranking. Every NPP corp ranks the same pool, so re-deriving
 * them per corp spent a handful of price reads on each candidate a few hundred
 * times a turn.
 *
 * Market SIZE and the fragile score are deliberately NOT here: both read the
 * bucket's live room, which founding claims move between corporations in the
 * same pass. Remembering them would hand a later corp the market an earlier one
 * already built into.
 */
export interface PlacementSectorFacts {
  exhaustedMarketRoom: WeakSet<MarketCandidate>;
  shortage: Map<string, number>;
  peakShortage: Map<string, number>;
  inputAvailability: Map<string, number | null>;
  fragileTarget: Map<string, { commodity: CommodityType; ratio: number } | null>;
}

export function createPlacementSectorFacts(): PlacementSectorFacts {
  return {
    exhaustedMarketRoom: new WeakSet(),
    shortage: new Map(),
    peakShortage: new Map(),
    inputAvailability: new Map(),
    fragileTarget: new Map(),
  };
}

/** Read a remembered value, or compute and remember it. */
function remembered(store: Map<string, number> | undefined, key: string, compute: () => number) {
  if (!store) return compute();
  const cached = store.get(key);
  if (cached !== undefined) return cached;
  const value = compute();
  store.set(key, value);
  return value;
}

export function buildActiveMarketBuckets(sectors: readonly CorporateSector[]): Set<string> {
  return new Set(
    sectors
      .filter((sector) => sector.mothballed !== true)
      .map((sector) => bucketKey(sector.stateId, sector.sectorType))
  );
}

export function markMarketsActive(
  signals: PlacementSignals,
  sectors: readonly Pick<CorporateSector, "stateId" | "sectorType">[] | undefined
): void {
  for (const sector of sectors ?? []) {
    const key = bucketKey(sector.stateId, sector.sectorType);
    signals.activeMarketBuckets?.add(key);
    if (signals.inPassFoundingsByCell) {
      signals.inPassFoundingsByCell.set(key, (signals.inPassFoundingsByCell.get(key) ?? 0) + 1);
    }
  }
}

/**
 * Neighboring states on the corporation's current geographic frontier.
 * Expansion radiates from every occupied home-country state. A corporation
 * with no sectors starts from its headquarters.
 */
export function expansionFrontierStates(
  countryId: CountryId,
  headquartersState: string,
  sectors: readonly CorporateSector[]
): ReadonlySet<string> {
  const occupied = new Set(
    sectors
      .filter((sector) => (sector.countryId ?? countryId) === countryId)
      .map((sector) => sector.stateId)
  );
  const origins = occupied.size > 0 ? occupied : new Set([headquartersState]);
  const frontier = new Set<string>();

  for (const stateId of origins) {
    for (const adjacentState of adjacentStates(countryId, stateId)) {
      if (!occupied.has(adjacentState)) frontier.add(adjacentState);
    }
  }

  return frontier;
}

/**
 * Score multiplier for a candidate in the corp's HQ state. Replaces the old
 * unconditional HQ-first pick, which returned any open HQ bucket before scoring
 * ran at all — every NPP corp piled supply into its HQ state regardless of
 * where demand was (the single biggest driver of the t202 geographic supply
 * concentration: e.g. 95% of rare_earth supply in 3 states). A bonus keeps the
 * home-market pull as a preference the shortage signal can overrule.
 */
export const HQ_STATE_SCORE_BONUS = 1.3;

/**
 * Is there any bucket this corp could actually enter? The strategy loop needs
 * to tell "healthy and boxed in" (defend) from "healthy with somewhere to go"
 * (expand), and unmet demand is the difference. Reuses the same ranking the
 * expansion path spends against, so the signal and the action agree.
 */
export function hasEnterableHeadroom(
  corp: Corporation,
  sectors: CorporateSector[],
  candidatesByCountry: Map<string, MarketCandidate[]>,
  stateControlled: ReadonlySet<string>,
  _plantsEnabled: boolean,
  _eraUnitScale: number,
  signals?: PlacementSignals
): boolean {
  const countryCandidates = candidatesByCountry.get(corp.countryId);
  if (!countryCandidates || countryCandidates.length === 0) return false;
  const existingBuckets = new Set(sectors.map((sec) => bucketKey(sec.stateId, sec.sectorType)));
  const facts = signals?.sectorFacts;
  const inputAvailabilityOf = (us: MarketCandidate): number | null | undefined => {
    if (!signals?.foundingInputAvailabilityOf) return undefined;
    if (!facts) return signals.foundingInputAvailabilityOf(us);
    const cached = facts.inputAvailability.get(us.key);
    if (cached !== undefined) return cached;
    const val = signals.foundingInputAvailabilityOf(us);
    facts.inputAvailability.set(us.key, val);
    return val;
  };
  for (const us of countryCandidates) {
    if (existingBuckets.has(us.key)) continue;
    if (us.sectorType === "extraction" && !((signals?.extractionHeadroomOf?.(us.stateId) ?? 0) > 0))
      continue;
    if (!(marketRoomUnits(signals, us) > 0)) continue;
    if (stateControlled.has(us.key)) continue;
    if (isMarketSaturated(signals?.marketSaturationOf?.(us))) continue;
    const isUncoveredEnergy =
      us.sectorType === "energy" &&
      signals?.activeMarketBuckets != null &&
      !signals.activeMarketBuckets.has(us.key);
    if (!isUncoveredEnergy && isInputStarved(inputAvailabilityOf(us))) continue;
    return true;
  }
  return false;
}

/**
 * Find the best candidate market for expansion, prioritizing sectors that
 * match the corp's primary type, then secondary type; only a physically
 * confirmed critical shortage crosses types.
 *
 * Within each tier candidates are ranked by revenue × shortage score
 * (smarter-NPP, t879): revenue alone routed every expansion to the biggest
 * bucket regardless of market condition, flooding gluts while shortage
 * commodities went unserved. Weighting by the outputs' price-over-base ratio
 * points new capacity at unmet demand — the price signal then decays as the
 * shortage fills, so the herd self-disperses.
 */
/**
 * Per-filter exclusion counts for one `findBestMarketCandidate` scan. Passed by
 * the caller and mutated in place, so the entry funnel can report WHICH
 * filter bound when no candidate survives instead of a bare miss.
 */
export interface CandidateExclusionStats {
  occupiedExcluded?: number;
  noRoomExcluded?: number;
  stateControlledExcluded?: number;
  depositExcluded?: number;
  saturatedExcluded?: number;
  inputStarvedExcluded?: number;
}

export function findBestMarketCandidate(
  countryId: CountryId,
  hqState: string,
  primaryType: string,
  secondaryType: string | null | undefined,
  existingBuckets: ReadonlySet<string>,
  candidatesByCountry: Map<string, MarketCandidate[]>,
  stateControlled: ReadonlySet<string>,
  priceRatioOf: CommodityPriceRatioFn,
  plantsEnabled: boolean = false,
  _eraUnitScale: number = 1,
  signals?: PlacementSignals,
  preferredStateIds?: ReadonlySet<string>,
  stats?: CandidateExclusionStats,
  openMarketFallback: boolean = false,
  outputBoost?: (sectorType: string) => number
): MarketCandidate | null {
  const countryCandidates = candidatesByCountry.get(countryId);
  if (!countryCandidates || countryCandidates.length === 0) return null;

  // Candidates are every region x lane of the country; none is stored. A
  // bucket the corp already occupies or a state controls is out. "Market size"
  // for ranking and candidacy is the room the goods market still has: unmet
  // demand net of capacity already ordered or founded this pass. EXTRACTION
  // reads the same room for the resources its state can mine, and additionally
  // needs an unclaimed deposit (`extractionHeadroomOf`): a deposit caps a mine,
  // it never justifies one. Without a demand signal wired (isolated callers) a
  // bucket reads as open and the shortage score alone ranks it.
  const hasDeposit = (us: MarketCandidate) =>
    us.sectorType !== "extraction" || (signals?.extractionHeadroomOf?.(us.stateId) ?? 0) > 0;
  const roomByCandidate = new Map<MarketCandidate, number>();
  const marketSizeOf = (candidate: MarketCandidate) => roomByCandidate.get(candidate)!;

  const facts = signals?.sectorFacts;
  const inputAvailabilityOf = (us: MarketCandidate): number | null | undefined => {
    if (!signals?.foundingInputAvailabilityOf) return undefined;
    if (!facts) return signals.foundingInputAvailabilityOf(us);
    const cached = facts.inputAvailability.get(us.key);
    if (cached !== undefined) return cached;
    const val = signals.foundingInputAvailabilityOf(us);
    facts.inputAvailability.set(us.key, val);
    return val;
  };
  const candidates: MarketCandidate[] = [];
  const frontierCandidates: MarketCandidate[] = [];
  if (stats) {
    stats.occupiedExcluded = 0;
    stats.noRoomExcluded = 0;
    stats.stateControlledExcluded = 0;
    stats.depositExcluded = 0;
    stats.saturatedExcluded = 0;
    stats.inputStarvedExcluded = 0;
  }
  for (const us of countryCandidates) {
    if (existingBuckets.has(us.key)) {
      if (stats) stats.occupiedExcluded! += 1;
      continue;
    }
    const deposit = hasDeposit(us);
    const room = deposit ? marketRoomUnits(signals, us) : 0;
    if (!(room > 0)) {
      if (stats) {
        if (!deposit) stats.depositExcluded! += 1;
        else stats.noRoomExcluded! += 1;
      }
      continue;
    }
    if (stateControlled.has(us.key)) {
      if (stats) stats.stateControlledExcluded! += 1;
      continue;
    }
    // Incumbents held deep under capacity by the demand throttle: the cell has
    // no buyers for another plant whatever the price ratio says.
    if (isMarketSaturated(signals?.marketSaturationOf?.(us))) {
      if (stats) stats.saturatedExcluded! += 1;
      continue;
    }
    // A plant whose scarcest input the state cannot deliver runs a fraction of
    // nameplate and deepens the shortage starving it. Uncovered energy cells
    // bypass this gate so power generation can bootstrap an unserved state
    // rather than deadlocking against local fuel delivery history.
    const isUncoveredEnergy =
      us.sectorType === "energy" &&
      signals?.activeMarketBuckets != null &&
      !signals.activeMarketBuckets.has(us.key);
    if (!isUncoveredEnergy && isInputStarved(inputAvailabilityOf(us))) {
      if (stats) stats.inputStarvedExcluded! += 1;
      continue;
    }
    roomByCandidate.set(us, room);
    candidates.push(us);
    if (preferredStateIds?.has(us.stateId)) frontierCandidates.push(us);
  }

  if (candidates.length === 0) return null;

  // Prefer the adjacent frontier when it has an enterable market. If topology
  // data is absent, an island has no open neighbor, or every neighboring pool
  // is blocked, fall back to the country pool so geography does not become a
  // permanent ceiling.
  const rankedCandidates = frontierCandidates.length > 0 ? frontierCandidates : candidates;
  const activeMarketBuckets = signals?.activeMarketBuckets;
  // Coverage treatment: within a list, prefer markets no active firm serves yet.
  // Applied per type tier below, so an uncovered market of the wrong type never
  // hides an enterable market of the corp's own type.
  const uncoveredIn = (list: MarketCandidate[]): MarketCandidate[] => {
    if (!signals?.preferEmptyMarkets || !activeMarketBuckets) return [];
    return list.filter(
      (candidate) =>
        !activeMarketBuckets.has(candidate.key) &&
        (!plantsEnabled ||
          marketSizeOf(candidate) >= foundingStarterUnits(candidate.sectorType as CorporationType))
    );
  };
  const preferUncovered = (
    list: MarketCandidate[],
    countryFallback?: MarketCandidate[]
  ): MarketCandidate[] => {
    const uncovered = uncoveredIn(list);
    if (uncovered.length > 0) return uncovered;
    if (countryFallback) {
      const countryUncovered = uncoveredIn(countryFallback);
      if (countryUncovered.length > 0) return countryUncovered;
    }
    return list;
  };
  const entryCandidates = preferUncovered(rankedCandidates, candidates);

  // Shortage at the candidate's own state when a state price exists, country
  // otherwise. This is what routes a founding to the state that is actually
  // starved instead of treating every state in the country as one market.
  const factKey = (c: MarketCandidate) => `${c.key}|${countryId}`;
  const shortageOf = (c: MarketCandidate) =>
    remembered(facts?.shortage, factKey(c), () =>
      sectorShortageScore(
        c.sectorType,
        countryId,
        depositAwarePriceRatioOf(c.sectorType, c.stateId, signals, (commodity, cid) => {
          const stateRatio = signals?.statePriceRatioOf?.(commodity, c.stateId);
          return stateRatio ?? priceRatioOf(commodity, cid);
        })
      )
    );
  const score = (c: MarketCandidate) => {
    // Every sector ranks on demand-room x shortage, tempered by same-pass
    // entry crowding (prevents an entire cohort stampeding into one state)
    // and existing competitor density (steers entrants to underserved states).
    let s = marketSizeOf(c) * shortageOf(c);
    if (outputBoost) s *= outputBoost(c.sectorType);
    if (c.stateId === hqState) s *= HQ_STATE_SCORE_BONUS;
    const inPassCount = signals?.inPassFoundingsByCell?.get(c.key) ?? 0;
    if (inPassCount > 0) s /= 1 + inPassCount * 2;
    const rivals = signals?.competitorCountOf?.(c) ?? 0;
    if (rivals > 0) s /= 1 + rivals * 0.15;
    return s;
  };
  // The tier checks share scores within a scan. A new scan reads live demand claims.
  const memoOf = <T>(compute: (candidate: MarketCandidate) => T) => {
    const cache = new Map<MarketCandidate, T>();
    return (candidate: MarketCandidate): T => {
      if (cache.has(candidate)) return cache.get(candidate)!;
      const value = compute(candidate);
      cache.set(candidate, value);
      return value;
    };
  };
  const candidatePriceRatioOf =
    (c: MarketCandidate): CommodityPriceRatioFn =>
    (commodity, cid) =>
      signals?.statePriceRatioOf?.(commodity, c.stateId) ?? priceRatioOf(commodity, cid);
  const resolveFragileTarget = (
    c: MarketCandidate
  ): { commodity: CommodityType; ratio: number } | null => {
    if (signals?.fragileMarketCountryEligible?.(c.countryId) === false) return null;
    const fKey = factKey(c);
    if (facts && facts.fragileTarget.has(fKey)) return facts.fragileTarget.get(fKey)!;
    const priceFn = candidatePriceRatioOf(c);
    const commodity = fragileMarketCommodityForSector(
      c.sectorType,
      c.countryId,
      priceFn,
      fragileSupplyGate(c.sectorType, c.stateId, signals)
    );
    const result = commodity ? { commodity, ratio: priceFn(commodity, c.countryId) ?? 0 } : null;
    facts?.fragileTarget.set(fKey, result);
    return result;
  };
  const fragileScore = (c: MarketCandidate): number => {
    const target = resolveFragileTarget(c);
    if (!target) return 0;
    // A mine is sized by the deposit of the resource it is founded to extract,
    // not by the state's other deposits: a timber state has no rare earth room.
    const size =
      c.sectorType === "extraction" && signals?.extractionResourceHeadroomOf
        ? fragileDepositHeadroom(signals, c.stateId, target.commodity)
        : marketSizeOf(c);
    let result = size * target.ratio;
    if (c.stateId === hqState) result *= HQ_STATE_SCORE_BONUS;
    return result;
  };
  // Peak shortage = the price ratio of this sector's SHORTEST single output.
  // The blended `shortageOf` averages a short output against healthy ones
  // (logistics makes freight 0.45 AND consulting 0.25), which would hide a
  // genuine single-input crisis behind a co-product. The essential-shortage
  // override gates on the peak so freight at 2.0x triggers logistics even
  // though consulting is at base.
  // Freight reads its own state: a national average of 107% hid states that
  // were 9% supplied, and freight cannot be shipped in from the surplus ones.
  const peakShortageOf = (c: MarketCandidate): number =>
    remembered(facts?.peakShortage, factKey(c), () =>
      sectorPeakShortageScore(
        c.sectorType,
        countryId,
        depositAwarePriceRatioOf(c.sectorType, c.stateId, signals, (commodity, cid) =>
          isStateShortfallCommodity(commodity)
            ? (signals?.statePriceRatioOf?.(commodity, c.stateId) ?? priceRatioOf(commodity, cid))
            : priceRatioOf(commodity, cid)
        )
      )
    );
  const candidatePeakShortage = memoOf(peakShortageOf);
  const candidateFragileScore = memoOf(fragileScore);
  // Highest market-weighted score wins; the HQ state gets a score bonus, not
  // the old unconditional first pick (see HQ_STATE_SCORE_BONUS). Strictly `>`
  // preserves the first-element tie-break of stable sort in O(n) without sorting.
  const bestBy = (list: MarketCandidate[], scoreFn: (c: MarketCandidate) => number) => {
    let winner = list[0];
    let winnerScore = scoreFn(winner);
    for (let i = 1; i < list.length; i++) {
      const candidate = list[i];
      const s = scoreFn(candidate);
      if (s > winnerScore) {
        winner = candidate;
        winnerScore = s;
      }
    }
    return winner;
  };
  const best = (list: MarketCandidate[]) => bestBy(list, score);

  const physicallyShort = memoOf((c: MarketCandidate) =>
    isPhysicallyShort(signals?.unmetDemandUnitsOf, () =>
      signals!.unmetDemandUnitsOf!(c, { aggregate: "max" })
    )
  );

  const isPrimary = (c: MarketCandidate) => c.sectorType === primaryType;
  const inType = (c: MarketCandidate) =>
    isPrimary(c) || (secondaryType != null && c.sectorType === secondaryType);

  // The governed fragile-market treatment keeps its priority (it reallocates an
  // existing eligible slot; no extra slot, cost waiver, frontier or headroom
  // bypass), but crossing types needs a physical shortage.
  if (signals?.preferFragileMarketSupply) {
    const fragileCandidates = entryCandidates.filter(
      (c) => candidateFragileScore(c) > 0 && (inType(c) || physicallyShort(c))
    );
    if (fragileCandidates.length > 0) {
      return bestBy(fragileCandidates, candidateFragileScore);
    }
  }

  // Essential-shortage valve, ahead of the corp's own field only where no NPP
  // of the producing type operates in that country: then a same-type builder
  // does not exist, so whichever cash-healthy NPP can enter builds (the freight
  // case this valve was made for). Needs a physical shortage; a high price
  // alone is not one (price memory held most prices above the bar). Without
  // the signal (isolated callers) the valve keeps its old reach.
  const noSameTypeBuilder = (c: MarketCandidate) =>
    signals?.hasSameTypeNppIn ? !signals.hasSameTypeNppIn(c.countryId, c.sectorType) : true;
  const critical = entryCandidates.filter(
    (c) =>
      noSameTypeBuilder(c) &&
      candidatePeakShortage(c) >= ESSENTIAL_SHORTAGE_SCORE &&
      physicallyShort(c)
  );
  if (critical.length > 0) return best(critical);

  // Then the corp's own field. A sector outside the primary or secondary type
  // carries SECTOR_TYPE_MISMATCH_PENALTY for as long as it runs: on
  // live turn 262 AI corps ran 3,826 such sectors, 51% losing against 20%
  // in-type, and with every shortage ahead of the type tiers 37 of 41
  // foundings on turn 264 still crossed types into shortages a same-type
  // corp could fill.
  const primaryMatch = rankedCandidates.filter(isPrimary);
  const countryPrimaryMatch = candidates.filter(isPrimary);
  if (primaryMatch.length > 0) {
    return best(preferUncovered(primaryMatch, countryPrimaryMatch));
  }
  if (countryPrimaryMatch.length > 0) {
    const countryPrimaryUncovered = uncoveredIn(countryPrimaryMatch);
    if (countryPrimaryUncovered.length > 0) return best(countryPrimaryUncovered);
  }
  if (secondaryType) {
    const isSecondary = (c: MarketCandidate) => c.sectorType === secondaryType;
    const secondaryMatch = rankedCandidates.filter(isSecondary);
    const countrySecondaryMatch = candidates.filter(isSecondary);
    if (secondaryMatch.length > 0) {
      return best(preferUncovered(secondaryMatch, countrySecondaryMatch));
    }
    if (countrySecondaryMatch.length > 0) {
      const countrySecondaryUncovered = uncoveredIn(countrySecondaryMatch);
      if (countrySecondaryUncovered.length > 0) return best(countrySecondaryUncovered);
    }
  }

  // A corp with no market in its own field may still fill another essential
  // shortage, physically confirmed.
  const otherCritical = entryCandidates.filter(
    (c) => candidatePeakShortage(c) >= ESSENTIAL_SHORTAGE_SCORE && physicallyShort(c)
  );
  if (otherCritical.length > 0) return best(otherCritical);

  // No open-market tier for founding: a sector outside the corp's primary or
  // secondary type carries SECTOR_TYPE_MISMATCH_PENALTY for as long as
  // it runs, so ordinary diversification founded structural losers. Only the
  // critical tier above crosses types; otherwise the corp grows what it has.
  // `openMarketFallback` keeps the old answer for callers asking whether ANY
  // market is open (the strategy's room-to-invest signal), so a healthy corp
  // is not reclassified as boxed in and denied growth capex on its own plants.
  return openMarketFallback ? best(entryCandidates) : null;
}

/**
 * Macro-aware production-policy target for a sector, derived from the
 * price-vs-base ratio of the commodities its type SUPPLIES. Returns an integer
 * in [0, 25], or null when the sector type produces no priced commodity (so
 * the caller leaves the existing policy untouched).
 *
 * Elevated price (shortage/premium) → positive policy (ramp output to capture
 * the premium and add supply). Depressed price (glut) → 0, not negative:
 * productionPolicy's intentional lean-ops asymmetry cuts input demand (−15% at
 * −25) harder than output (−10%), so economy-wide NPP contraction worsens
 * gluts and pins sectors at max contraction. Glut capacity is reduced via
 * targetGrowthRate instead.
 */
export function computeMacroProductionPolicy(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number | null {
  const supply = SECTOR_SUPPLY[sectorType];
  if (!supply || supply.length === 0) return null;

  let weightedDeviation = 0;
  let totalWeight = 0;
  for (const { commodity, rate } of supply) {
    const ratio = priceRatioOf(commodity, countryId);
    if (ratio == null || !Number.isFinite(ratio)) continue;
    weightedDeviation += rate * (ratio - 1);
    totalWeight += rate;
  }
  if (totalWeight === 0) return null;

  const deviation = weightedDeviation / totalWeight;
  if (Math.abs(deviation) < PRODUCTION_POLICY_DEADBAND) return 0;
  // Floor at 0: never command lean-ops contraction from a glut price signal.
  return Math.max(0, clampProductionPolicy(deviation * PRODUCTION_POLICY_SENSITIVITY));
}

/**
 * Supply-weighted mean price-over-base ratio of a sector type's outputs —
 * the market's "how badly is this wanted" signal. > 1 = shortage premium,
 * < 1 = glut. Returns 1 (neutral) when no output is priced, so unpriced
 * sector types rank neither up nor down.
 *
 * Smarter-NPP remediation (t879): expansion and growth were market-blind —
 * capital flowed to whatever bucket had the highest revenue, flooding gluts
 * while shortage commodities stayed unserved. Pricing the shortage into the
 * decision routes NPP capital toward unmet demand, which grows aggregate
 * cleared volume under BOTH ledger and clearing modes.
 */
export function sectorShortageScore(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number {
  const supply = SECTOR_SUPPLY[sectorType];
  if (!supply || supply.length === 0) return 1;
  return weightedOutputShortage(supply, countryId, priceRatioOf);
}

/**
 * Shortage score of what one existing plant sells: a mine running a focused
 * recipe is scored on that recipe's outputs, not the broad extraction mix
 * (rules/plantOutputShortage). Other plants read sectorShortageScore.
 */
export function plantShortageScore(
  sector: { sectorType: string; strategyId?: string | null },
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number {
  const flows = plantOutputFlows(sector.sectorType, sector.strategyId);
  if (flows.length === 0) return 1;
  return weightedOutputShortage(flows, countryId, priceRatioOf);
}

/** Peak output shortage of one existing plant, read like plantShortageScore. */
export function plantPeakShortageScore(
  sector: { sectorType: string; strategyId?: string | null },
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number {
  return peakOutputShortage(
    plantOutputFlows(sector.sectorType, sector.strategyId),
    countryId,
    priceRatioOf
  );
}

/**
 * Highest live price-over-base ratio among the commodities a sector type buys
 * as inputs (1 when none is priced). A lane whose input is the scarcest good in
 * the country cannot fill its plants however well its output sells.
 */
export function sectorInputPressure(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number {
  let peak = 1;
  for (const { commodity } of SECTOR_DEMAND[sectorType] ?? []) {
    const ratio = priceRatioOf(commodity, countryId);
    if (ratio != null && Number.isFinite(ratio) && ratio > peak) peak = ratio;
  }
  return peak;
}

/**
 * Highest live price-over-base ratio among a sector type's outputs. This is the
 * essential-shortage signal used for entry: a critical single output must not
 * be hidden by a balanced co-product in the weighted sector average.
 */
export function sectorPeakShortageScore(
  sectorType: OperatingSectorType,
  countryId: string,
  priceRatioOf: CommodityPriceRatioFn
): number {
  const supply = SECTOR_SUPPLY[sectorType];
  if (!supply || supply.length === 0) return 0;
  return peakOutputShortage(supply, countryId, priceRatioOf);
}
