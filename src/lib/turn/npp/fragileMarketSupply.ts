import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types";
import type { MarketCandidate } from "@/lib/turn/npp/marketCandidates";
import type { CommodityType } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import {
  extractionRevenueAnchorOf,
  loadExtractionRevenueAnchorOf,
} from "@/lib/extraction/revenueAnchor";
import type { Corporation } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getExtractionOutputScaleEnabled } from "@/lib/market/featureFlag";
import {
  computeExtractionHeadroomByState,
  computeExtractionHeadroomByStateResource,
  extractionHeadroomForSupply,
} from "@/lib/turn/nppExtractionOpportunity";
import {
  depositAwarePriceRatioOf,
  fragileMarketCommodityForSector,
  fragileMarketFoundingStrategy,
  fragileSupplyGate,
  type CommodityPriceRatioFn,
  type PlacementSignals,
} from "@/lib/turn/npp/marketSignals";
import {
  resolveLiveExtractionRebalanceShare,
  scaleCapacityDocForRebalance,
} from "@/lib/extraction/rules/extractionRebalance";
import { extractionCapacityRebased } from "@/lib/extraction/rules/extractionCapacityRebase";
import {
  buildSlidingDepositContextForState,
  loadSlidingDepositRuntimeInputs,
} from "@/lib/extraction/slidingDepositContext";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";

export async function loadNppPlacementSignals(
  db: Db,
  turn: number,
  sectors: CorporateSector[],
  statePriceRatioOf: NonNullable<PlacementSignals["statePriceRatioOf"]>,
  globalSectors?: readonly CorporateSector[],
  corporations?: readonly Corporation[],
  fxByCurrency?: ReadonlyMap<CurrencyCode, number>,
  marketUnitPriceOf?: PlacementSignals["marketUnitPriceOf"]
): Promise<PlacementSignals> {
  const extractionSectors = sectors.filter((sector) => sector.sectorType === "extraction");
  const [capacity, eraUnitScale, config, gameState, revenueAnchorOf] = await Promise.all([
    stateResourceCapacityCollection(db)
      .find({}, { projection: { stateId: 1, countryId: 1, resources: 1 } })
      .toArray(),
    loadWorldEraUnitScale(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          extractionOutputScaleEnabled: 1,
          producerExtractionRebalanceStage: 1,
          producerExtractionRebalanceStartTurn: 1,
          producerExtractionCapacityRebasedTurn: 1,
          nppMarketCoverageEnabled: 1,
          nppFragileMarketSupplyEnabled: 1,
          materialCapexStage: 1,
          commandEconomyEnabled: 1,
        },
      }
    ),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, startingYear: 1, currentTurn: 1 } }
    ),
    corporations && fxByCurrency
      ? Promise.resolve(
          extractionRevenueAnchorOf(
            new Map(corporations.map((corp) => [corp._id.toString(), corp])),
            fxByCurrency
          )
        )
      : loadExtractionRevenueAnchorOf(db, extractionSectors),
  ]);
  const extractionOutputScaleEnabled = await getExtractionOutputScaleEnabled(config);
  const rebalanceShare = resolveLiveExtractionRebalanceShare(config, turn);
  let effectiveCapacity = capacity;
  if (rebalanceShare > 0) {
    const preset = await loadWorldPreset(db).catch(() => "");
    const slidingRuntime = await loadSlidingDepositRuntimeInputs(db, preset, globalSectors).catch(
      () => null
    );
    effectiveCapacity = capacity.map((doc) =>
      scaleCapacityDocForRebalance(
        doc,
        rebalanceShare,
        buildSlidingDepositContextForState({
          countryId: doc.countryId,
          stateId: doc.stateId,
          preset,
          econScaleByCountry: slidingRuntime?.econScaleByCountry,
          marketHeatByResource: slidingRuntime?.marketHeatByResource,
        })
      )
    );
  }
  const capacityRebased = extractionCapacityRebased(config);
  const extractionHeadroomByState = computeExtractionHeadroomByState(
    effectiveCapacity,
    extractionSectors,
    eraUnitScale,
    extractionOutputScaleEnabled,
    revenueAnchorOf,
    rebalanceShare,
    capacityRebased
  );
  const extractionHeadroomByStateResource = computeExtractionHeadroomByStateResource(
    effectiveCapacity,
    extractionSectors,
    eraUnitScale,
    extractionOutputScaleEnabled,
    revenueAnchorOf,
    rebalanceShare,
    capacityRebased
  );
  const currentYear =
    gameState?.currentYear ??
    (gameState?.startingYear ?? STARTING_YEAR) +
      Math.floor(((gameState?.currentTurn ?? turn) - 1) / TURNS_PER_YEAR);

  return {
    statePriceRatioOf,
    ...(marketUnitPriceOf ? { marketUnitPriceOf } : {}),
    // No capacity document means an uncapped legacy state, not an exhausted
    // deposit. A present document with no resources still resolves to 0.
    extractionHeadroomOf: (stateId) => extractionHeadroomByState.get(stateId) ?? 1,
    extractionResourceHeadroomOf: (stateId, resource) => {
      const byResource = extractionHeadroomByStateResource.get(stateId);
      return byResource ? (byResource[resource] ?? 0) : 1;
    },
    preferEmptyMarkets: config?.nppMarketCoverageEnabled === true,
    preferFragileMarketSupply: config?.nppFragileMarketSupplyEnabled === true,
    materialCapexEnabled: (config?.materialCapexStage ?? 0) >= 1,
    fragileMarketCountryEligible: (countryId) =>
      !isPlannedEconomy(countryId, currentYear, config?.commandEconomyEnabled === true),
  };
}

export function resolveFragileEntryTreatment(
  entryCandidate: MarketCandidate | null,
  placementSignals: PlacementSignals | undefined,
  priceRatioOf: CommodityPriceRatioFn
): {
  candidatePriceRatioOf: CommodityPriceRatioFn;
  interventionTargetCommodity: CommodityType | null;
  foundingStrategyId: string | undefined;
} {
  const statePriceRatioOf: CommodityPriceRatioFn = (commodity, countryId) =>
    entryCandidate
      ? (placementSignals?.statePriceRatioOf?.(commodity, entryCandidate.stateId) ??
        priceRatioOf(commodity, countryId))
      : priceRatioOf(commodity, countryId);
  // The entry gates (critical shortage, glut) score the candidate on what its
  // state can actually extract, not on a resource it holds no deposit of.
  const candidatePriceRatioOf: CommodityPriceRatioFn = entryCandidate
    ? depositAwarePriceRatioOf(
        entryCandidate.sectorType,
        entryCandidate.stateId,
        placementSignals,
        statePriceRatioOf
      )
    : statePriceRatioOf;
  const treatmentEligible =
    entryCandidate !== null &&
    placementSignals?.preferFragileMarketSupply === true &&
    placementSignals.fragileMarketCountryEligible?.(entryCandidate.countryId) !== false;
  // A founding is only steered onto a resource its state holds: a rare earth
  // recipe in a timber state extracts nothing and still buys its inputs.
  const canSupply = entryCandidate
    ? fragileSupplyGate(entryCandidate.sectorType, entryCandidate.stateId, placementSignals)
    : undefined;

  return {
    candidatePriceRatioOf,
    interventionTargetCommodity: treatmentEligible
      ? fragileMarketCommodityForSector(
          entryCandidate.sectorType,
          entryCandidate.countryId,
          candidatePriceRatioOf,
          canSupply
        )
      : null,
    foundingStrategyId: treatmentEligible
      ? fragileMarketFoundingStrategy(
          entryCandidate.sectorType,
          entryCandidate.countryId,
          candidatePriceRatioOf,
          canSupply
        )
      : undefined,
  };
}

export function fragileReinvestmentPriority(
  sector: CorporateSector,
  countryId: string,
  placementSignals: PlacementSignals | undefined,
  priceRatioOf: CommodityPriceRatioFn,
  turn: number
): number {
  if (
    !placementSignals?.preferFragileMarketSupply ||
    placementSignals.fragileMarketCountryEligible?.(countryId) === false
  ) {
    return 0;
  }
  const localPriceRatioOf: CommodityPriceRatioFn = (commodity, fallbackCountryId) =>
    placementSignals.statePriceRatioOf?.(commodity, sector.stateId) ??
    priceRatioOf(commodity, fallbackCountryId);
  const operatingSectorType = sector.sectorType;
  const commodity = fragileMarketCommodityForSector(
    operatingSectorType as OperatingSectorType,
    countryId,
    localPriceRatioOf,
    // A mine whose state holds none of the commodity (or has no room left)
    // sells none of it, so it must not jump the reinvestment queue.
    fragileSupplyGate(sector.sectorType, sector.stateId, placementSignals)
  );
  if (!commodity) return 0;
  const effectiveSupply = getEffectiveStrategyRates(
    sector.sectorType,
    sector.strategyId ?? "standard",
    sector.transitionFromStrategyId,
    sector.transitionStartTurn,
    turn
  ).supply;
  if ((effectiveSupply[commodity] ?? 0) <= 0) return 0;
  return localPriceRatioOf(commodity, countryId) ?? 0;
}

/**
 * Deposit headroom that gates an existing mine's growth, in [0, 1]. Read over
 * the resources the mine's own recipe extracts, so a rare earth mine in a
 * timber state reads 0 instead of the timber deposit's room. Falls back to the
 * aggregate state signal when the per-resource one is not loaded.
 */
export function extractionGrowthHeadroom(
  sector: CorporateSector,
  placementSignals: PlacementSignals | undefined,
  turn: number
): number {
  const resourceHeadroomOf = placementSignals?.extractionResourceHeadroomOf;
  if (!resourceHeadroomOf) {
    return Math.max(0, Math.min(1, placementSignals?.extractionHeadroomOf?.(sector.stateId) ?? 1));
  }
  const supply = getEffectiveStrategyRates(
    sector.sectorType,
    sector.strategyId ?? "standard",
    sector.transitionFromStrategyId,
    sector.transitionStartTurn,
    turn
  ).supply;
  return extractionHeadroomForSupply(supply, (resource) =>
    resourceHeadroomOf(sector.stateId, resource)
  );
}
