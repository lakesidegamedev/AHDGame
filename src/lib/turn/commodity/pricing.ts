import { commodityPricingOpening, freezeCommodityPricingOpening } from "./rules/pricingOpening";
import type { CommodityPrice } from "@/lib/db/types";
import type { State } from "@/lib/db/types/state";
import type { CommodityPriceHistory } from "@/lib/db/types/commodityPriceHistory";
import {
  COMMODITIES_NATIONAL_REGIONAL_PRICE_BLEND,
  COMMODITY_PRICE_DRIFT_RATE,
  COMMODITY_TYPES,
  NATIONAL_COMMODITY_STABILIZER,
  NATIONAL_PRICE_ADJUSTMENT_RATE,
  blendPrice,
  computeMarketPrice,
  type CommodityType,
} from "@/lib/constants/commodities";
import { costPassThroughMultiplier } from "@/lib/market/costPassThrough";
import { computeGlobalCommodityPrice } from "@/lib/market/globalCommodityPrice";
import { clampFundedPrice, type FundedPricePace } from "@/lib/market/fundedPriceClamp";
import {
  driftFundedPrice,
  FUNDED_NATIONAL_CALM_DRIFT_RATE,
  FUNDED_NATIONAL_SHOCK_DRIFT_RATE,
  fundedDriftRate,
} from "@/lib/market/rules/fundedPriceDrift";
import { getPriceSoftKnee } from "@/lib/constants/commodities";
import {
  FUNDED_SCARCITY_MAX,
  FUNDED_SCARCITY_MIN,
  updateScarcityMultiplier,
  updateScarcityMultiplierFunded,
  updateScarcityMultiplierMomentum,
} from "@/lib/market/scarcityDrift";
import { laneKeyOf } from "@/lib/market/producerMarket/laneKey";
import { resolveTradedGlobalLanePrice } from "./rules/compositeLanePrice";
import {
  resolveFundedCountryWorldAnchor,
  shouldUseTradedWorldPrice,
  tradeInclusiveCountryBook,
} from "./rules/fundedCountryPricing";
import { COMMODITY_FIX_STAGE, commodityFixStageActive } from "@/lib/market/commodityFixStages";
import { dampedMemoryMultiplier } from "@/lib/market/marketRecoveryStages";
import { administeredNationalPrice, dualTrackPrice } from "@/lib/economy/administeredPricing";
import { isPlannedEconomy, plannedShare } from "@/lib/economy/rules/commandEconomy";
import { buildReachableBooks } from "@/lib/trade/reachableBook";
import type { CountryId } from "@/lib/constants/countries";
import { relativeLaggedPriceRatio } from "@/lib/market/commodityNominalIndex";
import { latentShortageFields, latentShortagePersistence } from "@/lib/turn/latentShortage";
import type { FreightSettlement } from "@/lib/logistics/settlement";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { applyExportPriceFeedback } from "./rules/exportPriceFeedback";
import type { CountryLedger, GlobalLedger, StateLedger } from "./ledgerTypes";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveScarcitySpikeBuffer } from "@/lib/turn/corporation/lawLeverLookups";

/** Strategic energy and mineral commodities buffered by L76 scarcitySpikeBuffer. */
export const STRATEGIC_SCARCITY_BUFFER_COMMODITIES: ReadonlySet<CommodityType> = new Set([
  "oil",
  "natural_gas",
  "coal",
  "iron",
  "rare_earth",
]);

/** Dampen upward scarcity spikes (> 1) on strategic commodities by buffer in [0, 0.30]. */
export function applyScarcitySpikeBuffer(
  commodity: CommodityType,
  scarcityMultiplier: number,
  buffer: number
): number {
  if (
    !STRATEGIC_SCARCITY_BUFFER_COMMODITIES.has(commodity) ||
    !(scarcityMultiplier > 1) ||
    !(buffer > 0)
  ) {
    return scarcityMultiplier;
  }
  const clamped = Math.max(0, Math.min(0.3, Number.isFinite(buffer) ? buffer : 0));
  if (clamped === 0) return scarcityMultiplier;
  return 1 + (scarcityMultiplier - 1) * (1 - clamped);
}

/** Admin-set one-turn global price nudges, keyed by commodity. */
export function buildNudgeMap(
  nudgeDocs: Pick<CommodityPrice, "commodity" | "nudgePrice">[]
): Map<string, number> {
  return new Map<string, number>(
    nudgeDocs
      .filter((d): d is typeof d & { nudgePrice: number } => d.nudgePrice != null)
      .map((d) => [d.commodity, d.nudgePrice])
  );
}

/**
 * One partial-adjustment step of a national price from last turn's value
 * toward this turn's target. No usable previous price (new country, first
 * turn, seeded world) takes the target as is.
 */
export function adjustNationalPrice(previous: number | undefined, target: number): number {
  if (previous == null || !Number.isFinite(previous) || previous <= 0) return target;
  if (!Number.isFinite(target)) return previous;
  return Math.round((previous + NATIONAL_PRICE_ADJUSTMENT_RATE * (target - previous)) * 100) / 100;
}

/**
 * Lagged price ratios for producer cost pass-through: PRIOR turn's global
 * price over base — the same one-turn lag the input bill itself is priced
 * with (buildLookups.priceRatioByCommodity), so there is no same-turn
 * circularity between a commodity's price and its producers' costs.
 */
export function buildLaggedRatios(
  ledgerBasePrices: Record<CommodityType, number>,
  existingPriceMap: Map<string, CommodityPrice>,
  laggedNominalIndex: Parameters<typeof relativeLaggedPriceRatio>[2]
): Map<CommodityType, number> {
  const laggedRatios = new Map<CommodityType, number>();
  for (const commodity of COMMODITY_TYPES) {
    const base = ledgerBasePrices[commodity];
    const prior = existingPriceMap.get(commodity)?.globalPrice;
    const ratio = relativeLaggedPriceRatio(prior, base, laggedNominalIndex);
    if (ratio != null) laggedRatios.set(commodity, ratio);
  }
  return laggedRatios;
}

export interface CommodityPricingContext {
  ledgerBasePrices: Record<CommodityType, number>;
  commodityNominalPriceIndex: number;
  scarcityDriftEnabled: boolean;
  /** Commodity treadmill fix stage (0..6); >= 1 switches the ratchet to momentum mode. */
  commodityFixStage?: number;
  /**
   * Funded producer turn: the ledger is the funded market's real book, so the
   * scarcity multipliers move by updateScarcityMultiplierFunded instead of the
   * formula-era level or momentum ratchet.
   */
  fundedPricing?: boolean;
  /** Real traded clearing prices per `commodity:book` lane on funded turns. */
  laneClearingPrices?: Readonly<Record<string, number>>;
  /** Funded price pace (gameConfig.producerPriceMaxMove / producerPriceMaxMultiplier). */
  fundedPricePace?: FundedPricePace;
  /** Market recovery stage; stages 3 and 4 damp price memory. */
  marketRecoveryStage?: number;
  commandEconomyEnabled: boolean;
  priceCurrentYear: number | null;
  freightRampFraction: number;
  /** Per-country law levers (already loaded from federalBudgets); absent means neutral. */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  /** Corporation ids behind each own-route identity, to persist owner-level delivery figures. */
  ownRouteCorporationIds?: ReadonlyMap<string, readonly string[]>;
  freightSettlement: FreightSettlement | null;
  existingPriceMap: Map<string, CommodityPrice>;
  nudgeMap: Map<string, number>;
  laggedRatios: Map<CommodityType, number>;
  reachableBooks: ReturnType<typeof buildReachableBooks>;
  global: GlobalLedger;
  byCountry: CountryLedger;
  byState: StateLedger;
  allStates: Pick<State, "_id">[];
  stateToCountry: Map<string, string>;
  demandTruncated: Map<CommodityType, number>;
  capGaps?: ReadonlyMap<
    CommodityType,
    import("@/lib/market/rules/buildDemandCap").BuildDemandCapGap
  >;
  /** Mutated: per-commodity world scarcity multiplier, for history rows. */
  scarcityMultByCommodity: Map<CommodityType, number>;
  /** Mutated: actual applied prices, for history rows and trade valuation. */
  appliedGlobalPrices: Map<CommodityType, number>;
  appliedStatePrices: Map<CommodityType, Record<string, number>>;
  appliedNationalPrices: Map<CommodityType, Record<string, number>>;
  turn: number;
  now: Date;
}

export interface PricedCommodity {
  commodity: CommodityType;
  priceOp: {
    updateOne: {
      filter: { commodity: CommodityType };
      update: {
        $set: Omit<CommodityPrice, "commodity">;
        $unset?: Record<string, "">;
      };
      upsert: boolean;
    };
  };
}

/**
 * Full pricing pass for one commodity: global price with drift and
 * peg/nudge precedence, per-country national prices (administered for
 * planned economies), per-country reachable wide legs, and per-state
 * 50/25/25 blended prices with drift. Returns the commodityPrices upsert;
 * records applied prices and scarcity multipliers on the context maps and
 * accumulates states with activity into the caller-owned set.
 */
export function priceCommodity(
  ctx: CommodityPricingContext,
  commodity: CommodityType,
  statesWithActivity: Set<string>
): PricedCommodity {
  const {
    ledgerBasePrices,
    commodityNominalPriceIndex,
    scarcityDriftEnabled,
    commodityFixStage,
    fundedPricing,
    laneClearingPrices,
    fundedPricePace,
    marketRecoveryStage,
    commandEconomyEnabled,
    priceCurrentYear,
    freightRampFraction,
    ownRouteCorporationIds,
    freightSettlement,
    existingPriceMap,
    laggedRatios,
    reachableBooks,
    global,
    byCountry,
    byState,
    allStates,
    stateToCountry,
    demandTruncated,
    scarcityMultByCommodity,
    appliedGlobalPrices,
    appliedStatePrices,
    appliedNationalPrices,
    turn,
    now,
  } = ctx;
  const basePrice = ledgerBasePrices[commodity];
  const globalBal = global.get(commodity)!;
  const existing = commodityPricingOpening(existingPriceMap.get(commodity), turn);
  const nudge =
    ctx.nudgeMap.get(commodity) ??
    (existing?.nudgeTurn === turn ? (existing.nudgePrice ?? undefined) : undefined);

  // Scarcity drift: advance this commodity's multiplier on the CURRENT
  // aggregate balance, then scale the base price so the global, national
  // and state legs (and the price/base realization ratio) all inherit the
  // scarcity memory consistently. Pegs/nudges still take precedence below.
  // Momentum mode (commodity treadmill fix stage 1): the ratchet integrates
  // the CHANGE in imbalance against a trailing window, so a residual pinned by
  // the final-demand caps no longer reads as an ever-worsening shortage.
  const momentumMode =
    !fundedPricing &&
    commodityFixStageActive(commodityFixStage, COMMODITY_FIX_STAGE.RATCHET_MOMENTUM);
  let scarcityImbalanceHistory: number[] | undefined;
  let scarcityMult = 1;
  if (scarcityDriftEnabled && fundedPricing) {
    scarcityMult = updateScarcityMultiplierFunded(
      existing?.scarcityMult,
      globalBal.supply,
      globalBal.demand,
      fundedPricePace
    );
  } else if (scarcityDriftEnabled && momentumMode) {
    const next = updateScarcityMultiplierMomentum(
      existing?.scarcityMult,
      globalBal.supply,
      globalBal.demand,
      existing?.scarcityImbalanceHistory
    );
    scarcityMult = next.multiplier;
    scarcityImbalanceHistory = next.history;
  } else if (scarcityDriftEnabled) {
    scarcityMult = updateScarcityMultiplier(
      existing?.scarcityMult,
      globalBal.supply,
      globalBal.demand
    );
  }
  scarcityMultByCommodity.set(commodity, scarcityMult);
  // Per-country scarcity drift on the REACHABLE book (#1077 follow-up).
  // The wide leg already prices the reachable market, but the base it
  // scaled was `basePrice × world scarcityMult` — so a West that is 33%
  // short of food still had its base CRUSHED by the Eastern bloc's
  // unreachable surplus (world integrator 0.71 at t167 while the market
  // bloc ran S/D 0.67). Each country now integrates its own reachable
  // imbalance; the first partitioned turn seeds from the world multiplier
  // so prices drift apart rather than stepping. Stabilizer matches the
  // wide-leg pricing below so the integrator and the level formula read
  // the same book.
  const scarcityMultByCountry: Record<string, number> = {};
  const scarcityImbalanceHistoryByCountry: Record<string, number[]> = {};
  if (scarcityDriftEnabled) {
    for (const countryId of reachableBooks.keys()) {
      const book = reachableBooks.get(countryId)?.get(commodity);
      if (!book || (book.supply <= 0 && book.demand <= 0)) continue;
      const prevCountry = existing?.scarcityMultByCountry?.[countryId] ?? existing?.scarcityMult;
      if (fundedPricing) {
        const tradeBal = tradeInclusiveCountryBook(book);
        scarcityMultByCountry[countryId] = updateScarcityMultiplierFunded(
          prevCountry,
          tradeBal.supply,
          tradeBal.demand,
          fundedPricePace
        );
      } else if (momentumMode) {
        const next = updateScarcityMultiplierMomentum(
          prevCountry,
          book.supply + NATIONAL_COMMODITY_STABILIZER,
          book.demand + NATIONAL_COMMODITY_STABILIZER,
          existing?.scarcityImbalanceHistoryByCountry?.[countryId]
        );
        scarcityMultByCountry[countryId] = next.multiplier;
        scarcityImbalanceHistoryByCountry[countryId] = next.history;
      } else {
        scarcityMultByCountry[countryId] = updateScarcityMultiplier(
          prevCountry,
          book.supply + NATIONAL_COMMODITY_STABILIZER,
          book.demand + NATIONAL_COMMODITY_STABILIZER
        );
      }
    }
  }
  // Producer cost pass-through (>= 1, capped): when the inputs to MAKE this
  // commodity trade above base, part of that squeeze lifts the price floor
  // so producers are not structurally forced below cost. See
  // src/lib/market/costPassThrough.ts for the full rationale (the 62%-of-
  // farms-negative incident).
  // Market recovery stages 3 and 4 damp the memory terms in price formation
  // only; the persisted scarcity multipliers keep integrating unchanged.
  const costMult = dampedMemoryMultiplier(
    costPassThroughMultiplier(commodity, laggedRatios),
    marketRecoveryStage
  );
  const nominalBasePrice = basePrice * commodityNominalPriceIndex;
  const bufferForCountry = (countryId: string | undefined): number =>
    countryId && ctx.lawLeversByCountry
      ? resolveScarcitySpikeBuffer(ctx.lawLeversByCountry.get(countryId))
      : 0;
  let worldScarcityBuffer = 0;
  if (
    STRATEGIC_SCARCITY_BUFFER_COMMODITIES.has(commodity) &&
    ctx.lawLeversByCountry &&
    ctx.lawLeversByCountry.size > 0
  ) {
    let weightedBuf = 0;
    let totalWeight = 0;
    for (const [countryId, countryBals] of byCountry) {
      const bal = countryBals.get(commodity);
      const weight = Math.max(0, (bal?.demand ?? 0) + (bal?.supply ?? 0));
      if (!(weight > 0)) continue;
      weightedBuf += bufferForCountry(countryId) * weight;
      totalWeight += weight;
    }
    if (totalWeight > 0) worldScarcityBuffer = weightedBuf / totalWeight;
  }
  const dampedGlobalScarcity = dampedMemoryMultiplier(scarcityMult, marketRecoveryStage);
  // Country-scoped effective base: the country's own reachable-scarcity
  // multiplier when it has one, the world base otherwise. Every
  // country-scoped leg (national, wide, regional, administered) reads this
  // so a country's price level carries ITS market's scarcity memory.
  const effBaseFor = (countryId: string | undefined): number => {
    const raw = countryId != null ? scarcityMultByCountry[countryId] : undefined;
    const damped = raw != null ? dampedMemoryMultiplier(raw, marketRecoveryStage) : undefined;
    if (damped != null) {
      const m = applyScarcitySpikeBuffer(commodity, damped, bufferForCountry(countryId));
      return Math.round(nominalBasePrice * m * costMult * 100) / 100;
    }
    const countryBuf = bufferForCountry(countryId);
    if (countryBuf > 0 && dampedGlobalScarcity > 1) {
      const m = applyScarcitySpikeBuffer(commodity, dampedGlobalScarcity, countryBuf);
      return Math.round(nominalBasePrice * m * costMult * 100) / 100;
    }
    return effBasePrice;
  };
  const priceKnee = getPriceSoftKnee(commodity);

  // Global price with drift and peg/nudge precedence, plus an exact
  // explanation of every formula stage.
  const globalResult = computeGlobalCommodityPrice({
    realBasePrice: basePrice,
    nominalIndex: commodityNominalPriceIndex,
    scarcityMultiplier: applyScarcitySpikeBuffer(
      commodity,
      dampedGlobalScarcity,
      worldScarcityBuffer
    ),
    costPassThroughMultiplier: costMult,
    supply: globalBal.supply,
    demand: globalBal.demand,
    priceKnee,
    previousPrice: existing?.globalPrice,
    hardPeg: existing?.hardPeg ?? undefined,
    nudge,
    resolveDriftRate: fundedPricing ? (prev, target) => fundedDriftRate(prev, target) : undefined,
  });
  // Funded turns: the configured pace bounds the published price, not only
  // the scarcity multiplier. Admin pegs and nudges are never clamped.
  const paced = (next: number, previous: number | undefined) =>
    fundedPricing ? clampFundedPrice(next, previous, nominalBasePrice, fundedPricePace) : next;
  const globalPegged = existing?.hardPeg != null || nudge !== undefined;
  const tradedLanePrice = (book: string): number | undefined => {
    if (!fundedPricing || !laneClearingPrices) return undefined;
    const p = laneClearingPrices[laneKeyOf(commodity, book)];
    return typeof p === "number" && Number.isFinite(p) && p > 0 ? p : undefined;
  };
  const tradedWorldPrice =
    fundedPricing && laneClearingPrices
      ? resolveTradedGlobalLanePrice({ commodity, laneClearingPrices, byCountry })
      : undefined;
  const directWorldPrice = tradedLanePrice("world");
  const useTradedWorld = shouldUseTradedWorldPrice({
    tradedWorldPrice,
    globalSupply: globalBal.supply,
    globalDemand: globalBal.demand,
    fallbackGlobalPrice: globalResult.appliedPrice,
  });
  const scarcityCeiling =
    typeof fundedPricePace?.maxMultiplier === "number" && fundedPricePace.maxMultiplier >= 1
      ? fundedPricePace.maxMultiplier
      : FUNDED_SCARCITY_MAX;

  const globalMktPrice = globalPegged
    ? globalResult.appliedPrice
    : useTradedWorld && tradedWorldPrice != null
      ? paced(driftFundedPrice(existing?.globalPrice, tradedWorldPrice), existing?.globalPrice)
      : paced(globalResult.appliedPrice, existing?.globalPrice);
  if (
    !globalPegged &&
    useTradedWorld &&
    tradedWorldPrice != null &&
    nominalBasePrice > 0 &&
    costMult > 0
  ) {
    // Keep persisted scarcity multiplier aligned with actual traded clearing
    // instead of letting legacy scarcity drift freeze balanced goods at the cap.
    const implied = globalMktPrice / (nominalBasePrice * costMult);
    scarcityMult = Math.max(FUNDED_SCARCITY_MIN, Math.min(scarcityCeiling, implied));
  }
  const worldCountryAnchorPrice =
    directWorldPrice != null
      ? useTradedWorld
        ? directWorldPrice
        : globalResult.appliedPrice
      : undefined;
  const effBasePrice = globalResult.effectiveBasePrice;
  // When funded pacing/ceiling clamps the global price, reconcile attribution so
  // appliedPrice equals the published globalPrice while appliedPrice - adjustmentLag
  // still recovers marketTargetPrice exactly for cappedGoodTarget.
  const priceAttribution =
    !globalPegged && globalMktPrice !== globalResult.appliedPrice
      ? {
          ...globalResult.attribution,
          appliedPrice: globalMktPrice,
          adjustmentLag:
            globalResult.attribution.adjustmentLag + (globalMktPrice - globalResult.appliedPrice),
        }
      : globalResult.attribution;
  appliedGlobalPrices.set(commodity, globalMktPrice);

  // ── National prices per country ───────────────────────────────────────
  // Computed before state prices because the state-leg blend uses the
  // country's national price as one of its three legs.
  let nationalPrices: Record<string, number> = {};
  const marketCountries = new Set<string>();
  const nationalSupply: Record<string, number> = {};
  const nationalDemand: Record<string, number> = {};
  for (const [countryId, countryBals] of byCountry) {
    const bal = countryBals.get(commodity)!;
    // NATIONAL_COMMODITY_STABILIZER floors both sides so countries with minimal
    // sector activity don't produce degenerate ratios (same role as STATE_COMMODITY_SUPPLY_DEMAND).
    const tradedCountryPrice = tradedLanePrice(`country:${countryId}`);
    const countryBook = reachableBooks.get(countryId as CountryId)?.get(commodity);
    const pricingBalance =
      fundedPricing && countryBook ? tradeInclusiveCountryBook(countryBook) : bal;
    const localMarketNationalPrice = computeMarketPrice(
      effBaseFor(countryId),
      pricingBalance.supply + NATIONAL_COMMODITY_STABILIZER,
      pricingBalance.demand + NATIONAL_COMMODITY_STABILIZER,
      priceKnee
    );
    const useTradedCountry =
      tradedCountryPrice != null &&
      shouldUseTradedWorldPrice({
        tradedWorldPrice: tradedCountryPrice,
        globalSupply: pricingBalance.supply,
        globalDemand: pricingBalance.demand,
        fallbackGlobalPrice: localMarketNationalPrice,
      });
    const worldAnchor =
      !useTradedCountry && worldCountryAnchorPrice != null
        ? resolveFundedCountryWorldAnchor({
            worldAnchorPrice: worldCountryAnchorPrice,
            localMarketPrice: localMarketNationalPrice,
            book: countryBook,
            globalSupply: globalBal.supply,
          })
        : null;
    const marketNationalPrice =
      useTradedCountry && tradedCountryPrice != null
        ? tradedCountryPrice
        : worldAnchor != null
          ? worldAnchor.targetPrice
          : localMarketNationalPrice;
    // Planned economies: the national price is ADMINISTERED (held at the era
    // base + turnover-tax wedge, no S/D response). Dual-track economies blend
    // administered and market by the dial's plannedShare. Fully country-scoped
    // — the market global/regional legs are untouched. Off / market → market.
    if (
      commandEconomyEnabled &&
      isPlannedEconomy(countryId, priceCurrentYear, commandEconomyEnabled)
    ) {
      const administered = administeredNationalPrice(effBaseFor(countryId));
      const share = plannedShare(countryId, priceCurrentYear, commandEconomyEnabled);
      nationalPrices[countryId] = dualTrackPrice(administered, marketNationalPrice, share);
    } else {
      marketCountries.add(countryId);
      nationalPrices[countryId] = marketNationalPrice;
    }
    // Partial adjustment from last turn's price damps the exporter cobweb (#4605).
    // Funded turns use shock-responsive drift so ordinary noise stays calm even
    // under a wider published-price pace while genuine shocks reprice quickly.
    const previousNational = existing?.nationalPrices?.[countryId];
    nationalPrices[countryId] = paced(
      fundedPricing
        ? driftFundedPrice(
            previousNational,
            nationalPrices[countryId],
            FUNDED_NATIONAL_CALM_DRIFT_RATE,
            FUNDED_NATIONAL_SHOCK_DRIFT_RATE
          )
        : adjustNationalPrice(previousNational, nationalPrices[countryId]),
      previousNational
    );
    if (useTradedCountry && nominalBasePrice > 0 && costMult > 0) {
      const implied = nationalPrices[countryId] / (nominalBasePrice * costMult);
      scarcityMultByCountry[countryId] = Math.max(
        FUNDED_SCARCITY_MIN,
        Math.min(scarcityCeiling, implied)
      );
    } else if (
      scarcityDriftEnabled &&
      worldAnchor != null &&
      worldAnchor.worldAccess > 0 &&
      nominalBasePrice > 0 &&
      costMult > 0
    ) {
      const implied = Math.max(
        FUNDED_SCARCITY_MIN,
        Math.min(scarcityCeiling, nationalPrices[countryId] / (nominalBasePrice * costMult))
      );
      const localMult = scarcityMultByCountry[countryId] ?? implied;
      scarcityMultByCountry[countryId] =
        worldAnchor.worldAccess * implied + (1 - worldAnchor.worldAccess) * localMult;
    }
    nationalSupply[countryId] = Math.round(bal.supply * 100) / 100;
    nationalDemand[countryId] = Math.round(bal.demand * 100) / 100;
  }
  if (freightSettlement?.sourcing.foreignQuotes) {
    nationalPrices = applyExportPriceFeedback({
      commodity,
      prices: nationalPrices,
      marketCountries,
      destinations: freightSettlement.sourcing.destinationAggregates,
      pairs: freightSettlement.sourcing.pairAggregates,
      quotes: freightSettlement.sourcing.foreignQuotes,
    });
  }
  appliedNationalPrices.set(commodity, nationalPrices);

  // Macro-driven commodities have meaningless state-level S/D; the regional
  // leg falls through to national, making the effective blend 50/50.
  const isMacroPriceBlend = COMMODITIES_NATIONAL_REGIONAL_PRICE_BLEND.has(commodity);

  // Per-country reachable wide leg: the price of the market each country can
  // actually reach (see the blend note below). Computed for EVERY country up
  // front — not lazily per state — because it is also PERSISTED as
  // `reachablePrices` for lagged consumers (clearing's price-realization
  // factor). A hard peg or nudge overrides every country to the pegged
  // value, matching the precedence the state/global legs apply.
  const reachablePrices: Record<string, number> = {};
  {
    const pegged = existing?.hardPeg ?? nudge;
    for (const countryId of reachableBooks.keys()) {
      const book = reachableBooks.get(countryId)?.get(commodity);
      if (!book || (book.supply <= 0 && book.demand <= 0)) continue;
      // Plants take their reference price from this book, so it moves at the
      // same pace as the published global and national prices. On funded turns,
      // apply the same shock-responsive drift so ordinary S/D noise does not
      // whipsaw plant reference prices while genuine gluts/shortages still
      // close rapidly.
      const reachBalance = fundedPricing ? tradeInclusiveCountryBook(book) : book;
      const localReachTarget = computeMarketPrice(
        effBaseFor(countryId),
        reachBalance.supply + NATIONAL_COMMODITY_STABILIZER,
        reachBalance.demand + NATIONAL_COMMODITY_STABILIZER,
        priceKnee
      );
      const reachTarget =
        fundedPricing && worldCountryAnchorPrice != null
          ? resolveFundedCountryWorldAnchor({
              worldAnchorPrice: worldCountryAnchorPrice,
              localMarketPrice: localReachTarget,
              book,
              globalSupply: globalBal.supply,
            }).targetPrice
          : localReachTarget;
      const previousReachable = existing?.reachablePrices?.[countryId];
      reachablePrices[countryId] =
        pegged ??
        paced(
          fundedPricing ? driftFundedPrice(previousReachable, reachTarget) : reachTarget,
          previousReachable
        );
    }
  }

  const statePrices: Record<string, number> = {};
  // Reference captured after loop populates it — stored for history snapshots
  appliedStatePrices.set(commodity, statePrices);
  const stateSupply: Record<string, number> = {};
  const stateDemand: Record<string, number> = {};

  // Write a state price for every state. Even states with no local activity
  // get a composite price so the regional map can always render a full view.
  const deliveredByState = freightSettlement?.deliveredSupplyByCommodity.get(commodity);
  for (const state of allStates) {
    if (NATIONAL_SCOPE_IDS.has(state._id)) continue;
    const stateId = state._id;
    const stateBal = byState.get(stateId)?.get(commodity) ?? { supply: 0, demand: 0 };
    if (stateBal.supply > 0 || stateBal.demand > 0) {
      statesWithActivity.add(stateId);
    }

    // ── State price with drift + peg/nudge precedence ──
    // Precedence: state peg > state nudge > global peg > global nudge > drift
    let statePrice: number;
    if (existing?.stateHardPegs?.[stateId] != null) {
      statePrice = existing.stateHardPegs[stateId];
    } else if (existing?.stateNudges?.[stateId] != null) {
      statePrice = existing.stateNudges[stateId];
    } else if (existing?.hardPeg != null) {
      statePrice = existing.hardPeg;
    } else if (nudge !== undefined) {
      statePrice = nudge;
    } else {
      // Three-leg blend: 50% reachable-market + 25% national + 25% regional.
      // For macro-driven commodities the regional leg redirects to national.
      // The wide leg is the reachable book the clearing engine fills sellers
      // from, not the planet-wide aggregate. Partitioned clearing with
      // unpartitioned pricing let unreachable supply crush prices; countries
      // without a reachable book keep the world aggregate.
      const countryId = stateToCountry.get(stateId);
      const nationalLeg =
        countryId && nationalPrices[countryId] != null ? nationalPrices[countryId] : globalMktPrice;
      // Ramp the cap in: blend from full supply (R=0) toward the
      // freight-limited delivered supply (R=1). At R=1 this is the plain
      // capped value; a partial ramp softens the sales cap proportionally.
      const cappedDelivered = deliveredByState?.get(stateId) ?? stateBal.supply;
      const deliveredSupply =
        stateBal.supply + freightRampFraction * (cappedDelivered - stateBal.supply);
      const regionalLeg = isMacroPriceBlend
        ? nationalLeg
        : computeMarketPrice(effBaseFor(countryId), deliveredSupply, stateBal.demand, priceKnee);
      const wideLeg =
        (countryId != null ? reachablePrices[countryId] : undefined) ?? globalMktPrice;
      const tradedStatePrice = tradedLanePrice(`state:${stateId}`);
      let targetPrice =
        tradedStatePrice != null ? tradedStatePrice : blendPrice(wideLeg, nationalLeg, regionalLeg);
      // Planned economy: the PLAN sets prices for the whole state price, not
      // just the national leg. With the iron curtain closed, bloc internal
      // surpluses would otherwise crater market legs and starve state farms of
      // planned revenue; the state absorbs the imbalance and overhang machinery
      // accounts it. Dual-track economies blend by plannedShare.
      if (
        countryId &&
        commandEconomyEnabled &&
        isPlannedEconomy(countryId, priceCurrentYear, commandEconomyEnabled)
      ) {
        targetPrice = dualTrackPrice(
          administeredNationalPrice(effBaseFor(countryId)),
          targetPrice,
          plannedShare(countryId, priceCurrentYear, commandEconomyEnabled)
        );
      }
      const previousState = existing?.statePrices?.[stateId];
      const previousPrice = previousState ?? targetPrice;
      statePrice = paced(
        fundedPricing
          ? driftFundedPrice(previousState, targetPrice)
          : Math.round(
              (previousPrice + COMMODITY_PRICE_DRIFT_RATE * (targetPrice - previousPrice)) * 100
            ) / 100,
        previousState
      );
    }

    statePrices[stateId] = statePrice;
    stateSupply[stateId] = Math.round(stateBal.supply * 100) / 100;
    stateDemand[stateId] = Math.round(stateBal.demand * 100) / 100;
  }

  const deliveredSupply = Object.fromEntries(deliveredByState?.entries() ?? []);
  const inputAvailability = Object.fromEntries(
    freightSettlement?.inputAvailabilityByCommodity.get(commodity)?.entries() ?? []
  );
  // Sell side of the same settlement: how much of each state's OWN output
  // found a buyer. Persisted next to the buy-side pair above so next turn's
  // corporation phase can offer only what a network could actually move.
  // Without it, clearing (country-scoped) and freight (state-scoped) keep
  // contradicting each other, which at t225 left 60.4% of world production
  // stranded in a state that did not need it.
  const placedSupply = Object.fromEntries(
    freightSettlement?.placedSupplyByCommodity.get(commodity)?.entries() ?? []
  );
  // Why this is persisted separately and not derived as supply minus placed:
  // the difference lumps a glut in with a delivery failure, and the player
  // copy built on it says opposite things in the two cases.
  const deliveryLimitedSupply = Object.fromEntries(
    freightSettlement?.deliveryLimitedSupplyByCommodity.get(commodity)?.entries() ?? []
  );

  // The state figure above covers every seller. Each route owner's own slice of
  // it is persisted per corporation so a sector shows its owner's goods, not
  // the whole state's. Only owners the sourcing pass measured appear.
  const ownerDeliveryLimited = (() => {
    if (!ownRouteCorporationIds) return undefined;
    const byState = freightSettlement?.sourcing.ownerDeliveryLimitedFractionByState?.get(commodity);
    if (!byState) return undefined;
    const out: Record<string, Record<string, number>> = {};
    for (const [stateId, byRoute] of byState) {
      for (const [routeId, fraction] of byRoute) {
        for (const corpId of ownRouteCorporationIds.get(routeId) ?? [routeId]) {
          (out[stateId] ??= {})[corpId] = Math.round(fraction * 1000) / 1000;
        }
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  })();

  const latentShortage = latentShortagePersistence(globalBal, demandTruncated.get(commodity));
  const buildDemandCapGap = ctx.capGaps?.get(commodity);
  const unset: Record<string, ""> = {
    ...latentShortage.unset,
    ...(!buildDemandCapGap && existing?.buildDemandCapGap ? { buildDemandCapGap: "" } : {}),
  };

  return {
    commodity,
    priceOp: {
      updateOne: {
        filter: { commodity },
        update: {
          $set: {
            pricingOpening: freezeCommodityPricingOpening(
              existing
                ? {
                    ...existing,
                    ...(nudge !== undefined ? { nudgePrice: nudge, nudgeTurn: turn } : {}),
                  }
                : undefined
            ),
            basePrice,
            globalPrice: globalMktPrice,
            globalSupply: Math.round(globalBal.supply * 100) / 100,
            globalDemand: Math.round(globalBal.demand * 100) / 100,
            ...latentShortage.set,
            ...(buildDemandCapGap ? { buildDemandCapGap } : {}),
            statePrices,
            stateSupply,
            stateDemand,
            ...(deliveredSupply ? { stateDeliveredSupply: deliveredSupply } : {}),
            ...(inputAvailability ? { stateInputAvailability: inputAvailability } : {}),
            ...(placedSupply ? { statePlacedSupply: placedSupply } : {}),
            ...(deliveryLimitedSupply ? { stateDeliveryLimitedSupply: deliveryLimitedSupply } : {}),
            ...(ownerDeliveryLimited ? { stateOwnerDeliveryLimited: ownerDeliveryLimited } : {}),
            nationalPrices,
            nationalSupply,
            nationalDemand,
            turn,
            // Clear consumed nudges — pegs are preserved (not included in $set)
            nudgePrice: null,
            nudgeTurn: null,
            stateNudges: {},
            scarcityMult,
            scarcityMultByCountry,
            ...(momentumMode
              ? {
                  scarcityImbalanceHistory: scarcityImbalanceHistory ?? [],
                  scarcityImbalanceHistoryByCountry,
                }
              : {}),
            reachablePrices,
            priceAttribution,
            updatedAt: now,
          },
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        },
        upsert: true,
      },
    },
  };
}

export interface PriceHistoryInputs {
  global: GlobalLedger;
  demandTruncated: Map<CommodityType, number>;
  appliedGlobalPrices: Map<CommodityType, number>;
  appliedStatePrices: Map<CommodityType, Record<string, number>>;
  appliedNationalPrices: Map<CommodityType, Record<string, number>>;
  scarcityMultByCommodity: Map<CommodityType, number>;
  ledgerBasePrices: Record<CommodityType, number>;
  commodityNominalPriceIndex: number;
  turn: number;
  now: Date;
}

/**
 * Price history snapshots for charting — uses the actual applied price
 * (including drift, pegs, and nudges) so charts match what players see.
 */
export function buildPriceHistoryDocs(
  inputs: PriceHistoryInputs
): (Omit<CommodityPriceHistory, "commodity"> & { commodity: CommodityType })[] {
  const {
    global,
    demandTruncated,
    appliedGlobalPrices,
    appliedStatePrices,
    appliedNationalPrices,
    scarcityMultByCommodity,
    ledgerBasePrices,
    commodityNominalPriceIndex,
    turn,
    now,
  } = inputs;
  return COMMODITY_TYPES.map((commodity) => {
    const globalBal = global.get(commodity)!;
    return {
      commodity,
      turn,
      globalPrice:
        appliedGlobalPrices.get(commodity) ??
        computeMarketPrice(
          ledgerBasePrices[commodity] * commodityNominalPriceIndex,
          globalBal.supply,
          globalBal.demand
        ),
      globalSupply: Math.round(globalBal.supply * 100) / 100,
      globalDemand: Math.round(globalBal.demand * 100) / 100,
      ...latentShortageFields(globalBal, demandTruncated.get(commodity)),
      statePrices: appliedStatePrices.get(commodity) ?? {},
      nationalPrices: appliedNationalPrices.get(commodity) ?? {},
      scarcityMult: scarcityMultByCommodity.get(commodity) ?? 1,
      createdAt: now,
    };
  });
}
