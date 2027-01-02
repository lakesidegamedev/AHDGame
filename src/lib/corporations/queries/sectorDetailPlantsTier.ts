/** The plants-tier panels of the sector detail view. */
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { Character } from "@/lib/db/types/character";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import type { CountryId } from "@/lib/constants/countries";
import {
  type StateMetricValues,
  TURNS_PER_DAY,
  calculateWorkers,
  managementOverheadPp,
} from "@/lib/constants/corporations";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { buildSectorPlantsSection } from "@/lib/corporations/queries/sectorDetailSections";
import {
  type OwnSupplyRow,
  explainOwnSupplyReach,
} from "@/lib/corporations/queries/sectorDetailOwnSupply";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import {
  buildFundedFreightState,
  buildSourcingFreightState,
  type SectorFreightState,
} from "@/lib/logistics/rules/stateFreightView";
import { withFundedNationalBalances } from "@/lib/market/producerMarket/loadFundedCountryBooks";
import {
  demandAdjustedSharePercent,
  shareCoverages,
} from "@/lib/corporations/rules/dominanceDemandCoverage";
import {
  buildNationalDominanceShareBySectorId,
  fetchAttackerDefenderShares,
} from "@/lib/corporations/marketShare";
import { isStrategyBuildSite } from "@/lib/corporations/sectorLocation";
import { buildMarketContext } from "@/lib/market/marketContext";
import {
  hasFundedCostPlusReceipt,
  supportsCostPlusPricing,
  validCostPlusBasis,
} from "@/lib/market/costPlusPricing/rules";
import { isStorable } from "@/lib/market/inventory";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import {
  resolveCountryPrimeRate,
  resolveCountryPrimeRatesFromBanks,
} from "@/lib/corporations/sectorGrowthCost";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import {
  getStrategyAvailability,
  type StrategyAvailabilityWorld,
} from "@/lib/constants/techTree/strategyAvailability";
import { upkeptDominanceShield } from "@/lib/corporations/strengthUpkeep";
import { loadReachableBooks, bookFor } from "@/lib/trade/queries/loadReachableBooks";
import { sectorDemandGapUnits } from "@/lib/market/sectorDemandGap";
import { isStateScopedCommodity, commodityDemandGap } from "@/lib/market/commodityMarketScope";
import { loadFundedBuildDemand } from "@/lib/corporations/loadFundedBuildDemand";
import { type CommodityType, eraScaledBasePrices } from "@/lib/constants/commodities";
import { getSectorStrategies } from "@/lib/constants/sectorStrategies";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import {
  buildAdviceOutputMultiplier,
  buildDemandProducer,
} from "@/lib/corporations/rules/buildDemandProducers";
import {
  sizeBuildDemand,
  fullMixBuildRoom,
  indexBuildDemandProducers,
} from "@/lib/corporations/rules/buildDemandCapacity";
import { deliveredFraction } from "@/lib/corporations/buildDelivery";
import { expansionOperatingReserve } from "@/lib/corporations/investment/expansion/rules";
import { runningFlowsPerTurn } from "@/lib/corporations/rules/operatingReserve";
import {
  corpLiquidCapitalToAnchor,
  resolveSectorHostCurrencyCode,
  fxRateForSectorHostFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { computeRetoolHint } from "@/lib/corporations/retoolHint";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import { capacityRescaleRatio } from "@/lib/constants/capacityEconomy";
import {
  loadCommodityDominanceContext,
  commodityTollModels,
} from "@/lib/corporations/commodityDominanceContext";
import { ownSiteDeliveries } from "@/lib/corporations/ownSiteDeliveries";
import {
  matchingSiteReceipt,
  scaleSiteStatement,
  sectorSiteStatement,
} from "@/lib/corporations/rules/siteStatement";
import { sectorEconomicRevenue } from "@/lib/corporations/sectorRevenueBasis";
import { buildPolicyStackRows } from "@/lib/corporations/plantsPnlBasis";
import { corpToSectorCountrySpread } from "@/lib/currency/sectorFxSpread";
import { withRunReport } from "@/lib/corporations/queries/sectorRunReport";
import { loadInvestmentBondReference } from "@/lib/corporations/investment/bondReference";
import type { Db, Document, WithId } from "mongodb";
import type { CommodityPriceAttribution } from "@/lib/market/priceAttribution";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { LegacyTechContext } from "@/lib/techTree/rules/legacyTech";
import type { TechCorpView } from "@/lib/constants/techTree/selectorsTables";
import type { EffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import type { StateMetricMarginContribution } from "@/lib/corporations/stateMetricMarginTypes";
import type { OwnershipMarginTerms } from "@/lib/nationalization/ownershipMarginTerms";
import { resolvePlantBuildPriceScale } from "@/lib/corporations/rules/capacityEconomy";
import { loadPlantBuildPriceScale } from "@/lib/corporations/plantBuildPriceScale";
import { loadBuildCapexMultiplier } from "@/lib/corporations/commands/sectorOperations/capacityBuildBatchContext";
import {
  resolveCapexLivePriceMap,
  resolveLiveCapexBomShare,
} from "@/lib/corporations/rules/capexBom";
import { fundedCostParts } from "@/lib/corporations/rules/fundedCostParts";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";

/** Builds the plants-tier view: capacity, own supply and freight. Null below plants. */
export async function buildSectorDetailPlantsTier({
  shouldRedact,
  publicFinancialFog,
  db,
  isCeo,
  corporation,
  sector,
  allCorpSectors,
  governorConfig,
  currentTurn,
  demandsWithShortage,
  allStates,
  commodityPrices,
  allSectorsRaw,
  siblingFxByCurrency,
  pricing,
  sectorCountryId,
  ceo,
  techTreesEnabled,
  techCorpView,
  legacyTech,
  sectorType,
  techCurrentYear,
  effectiveSupply,
  stateBalances,
  globalBalances,
  corpByIdForLookup,
  sectorDetailPreset,
  effectiveRates,
  gameState,
  enginePnl,
  corpLevelCosts,
  corporationFxRate,
  strategyWorld,
  stateResources,
  sectorDetailUnitScale,
  profit,
  sectorAmountAnchor,
  marketShare,
  siblingsSectors,
  metrics,
  sectorRevenueAnchor,
  thisRevenueShare,
  sectorFederalRate,
  sectorStateRate,
  maintenanceNet,
  sectorLaborCost,
  mods,
  ownershipTerms,
  crisisMarginPenalty,
  thisSectorMultipliers,
  centralBanks,
}: {
  shouldRedact: boolean;
  publicFinancialFog: boolean;
  db: Db;
  isCeo: boolean;
  corporation: Corporation;
  sector: WithId<CorporateSector>;
  allCorpSectors: WithId<CorporateSector>[];
  governorConfig: WithId<GameConfig> | null;
  currentTurn: number;
  demandsWithShortage: {
    shortageRatio: number | null;
    inputAvailability?: number | undefined;
    billedUnitPrice: number;
    basePrice: number;
    globalPrice: number;
    nationalPrice: number;
    regionalPrice: number;
    marketPrice: number;
    priceAttribution: CommodityPriceAttribution | undefined;
    commodity:
      | "retail"
      | "energy"
      | "vehicles"
      | "steel"
      | "electronics"
      | "chemicals"
      | "pharmaceuticals"
      | "fertilizers"
      | "food"
      | "building_materials"
      | "construction_services"
      | "healthcare_services"
      | "real_estate_services"
      | "software"
      | "financial_services"
      | "advertising"
      | "freight"
      | "consulting_services"
      | "iron"
      | "coal"
      | "oil"
      | "rare_earth"
      | "timber"
      | "natural_gas"
      | "ordnance"
      | "plastics"
      | "network_services"
      | "consumer_goods";
    label: string;
    icon: string;
    colors: string;
    unit: string;
    units: number;
    rate: number;
    weight: number;
    priceImpact: number;
  }[];
  allStates: Pick<State, "_id" | "countryId" | "name" | "gdp">[];
  commodityPrices: WithId<CommodityPrice>[];
  allSectorsRaw: WithId<CorporateSector>[];
  siblingFxByCurrency: Map<CurrencyCode, number>;
  pricing:
    | {
        posture: number | null;
        salesBasis?: "settlement" | "estimate";
        effectivePosture: number | null;
        soldFraction: number | null;
        ownSiteFraction?: number | null;
        clearingFactor: number | null;
        brandPostureNorm?: number | null;
        costPlusEnabled?: boolean;
        costPlusReady?: boolean;
        pricingMode?: "market" | "costPlus";
      }
    | undefined;
  sectorCountryId: CountryId;
  ceo: WithId<Document> | WithId<Character> | null;
  techTreesEnabled: boolean;
  techCorpView: TechCorpView;
  legacyTech: LegacyTechContext;
  sectorType:
    | "financial"
    | "media"
    | "manufacturing"
    | "chemical_industries"
    | "healthcare"
    | "retail"
    | "technology"
    | "energy"
    | "agriculture"
    | "real_estate"
    | "construction"
    | "defense"
    | "telecommunications"
    | "logistics"
    | "extraction";
  techCurrentYear: number;
  effectiveSupply: Partial<
    Record<
      | "retail"
      | "energy"
      | "vehicles"
      | "steel"
      | "electronics"
      | "chemicals"
      | "pharmaceuticals"
      | "fertilizers"
      | "food"
      | "building_materials"
      | "construction_services"
      | "healthcare_services"
      | "real_estate_services"
      | "software"
      | "financial_services"
      | "advertising"
      | "freight"
      | "consulting_services"
      | "iron"
      | "coal"
      | "oil"
      | "rare_earth"
      | "timber"
      | "natural_gas"
      | "ordnance"
      | "plastics"
      | "network_services"
      | "consumer_goods",
      number
    >
  >;
  stateBalances: Map<
    | "retail"
    | "energy"
    | "vehicles"
    | "steel"
    | "electronics"
    | "chemicals"
    | "pharmaceuticals"
    | "fertilizers"
    | "food"
    | "building_materials"
    | "construction_services"
    | "healthcare_services"
    | "real_estate_services"
    | "software"
    | "financial_services"
    | "advertising"
    | "freight"
    | "consulting_services"
    | "iron"
    | "coal"
    | "oil"
    | "rare_earth"
    | "timber"
    | "natural_gas"
    | "ordnance"
    | "plastics"
    | "network_services"
    | "consumer_goods",
    { supply: number; demand: number }
  >;
  globalBalances: Map<
    | "retail"
    | "energy"
    | "vehicles"
    | "steel"
    | "electronics"
    | "chemicals"
    | "pharmaceuticals"
    | "fertilizers"
    | "food"
    | "building_materials"
    | "construction_services"
    | "healthcare_services"
    | "real_estate_services"
    | "software"
    | "financial_services"
    | "advertising"
    | "freight"
    | "consulting_services"
    | "iron"
    | "coal"
    | "oil"
    | "rare_earth"
    | "timber"
    | "natural_gas"
    | "ordnance"
    | "plastics"
    | "network_services"
    | "consumer_goods",
    { supply: number; demand: number }
  >;
  corpByIdForLookup: Map<string, WithId<Corporation>>;
  sectorDetailPreset: string;
  effectiveRates: EffectiveStrategyRates;
  gameState: WithId<GameState> | null;
  enginePnl:
    | ({
        costModel?: "legacyResidual" | "explicit";
        plantOverhead?: number;
        revenue: number;
        inventoryRevenue: number;
        inventoryCarry: number;
        source?: "funded";
        stockAddedAtCost?: number;
        transitionSupport?: number;
        internalSupplyIncome?: number;
        internalSupplyCharge?: number;
        inputs: number;
        labour: number;
        upkeep: number;
        compliance: number;
        otherOpex: number;
        otherOpexCreditCapped?: boolean;
        otherOpexUncapped?: number;
        internalSupplyDiscountCost?: number;
        financialLegs: number;
        policyCredit: number;
        policyPp: number;
        operatingCost: number;
        totalCost: number;
        profit: number;
        turn: number;
      } & { policyPp: number })
    | null;
  corpLevelCosts: number;
  corporationFxRate: number;
  strategyWorld: StrategyAvailabilityWorld;
  stateResources:
    | Partial<Record<"iron" | "coal" | "oil" | "rare_earth" | "timber" | "natural_gas", number>>
    | undefined;
  sectorDetailUnitScale: number;
  profit: number;
  sectorAmountAnchor: (amount: number) => number;
  marketShare: number;
  siblingsSectors: WithId<CorporateSector>[];
  metrics: StateMetricValues;
  sectorRevenueAnchor: number;
  thisRevenueShare: number;
  sectorFederalRate: number;
  sectorStateRate: number;
  maintenanceNet: number;
  sectorLaborCost: number;
  mods: {
    effective: number;
    unemploymentModifier: number;
    gridReliabilityModifier: number;
    corruptionModifier: number;
    workforceSkillModifier: number | null;
    crimeRateModifier: number | null;
    broadbandModifier: number | null;
    roadConditionModifier: number | null;
    carbonEmissionsModifier: number | null;
    costOfLivingModifier: number | null;
    commodityModifier: number;
    homeLocationModifier: number;
    stateSectorSpecializationModifier: number;
    sectorTypeMatchModifier: number;
    sprawlModifier: number;
    inflationModifier: number;
    debtToGdpModifier: number;
    deficitToGdpModifier: number;
    typeSwitchModifier: number;
    strategyTransitionModifier: number;
    foreignTariffModifier: number;
    domesticTariffMalus: number;
    subsidyModifier: number;
    dominanceMarginPenalty: number;
    dominanceRegulatoryBurdenPp: number;
    sustainedNegativeProductionPenalty: number;
    stateMetricsModifier?: number;
    legacyStateMetricsModifier?: number;
    stateMetricContributions?: StateMetricMarginContribution[];
    regionalConditionsModifier?: number;
    regionalConditionModifiers?: { label: string; marginEffect: number }[];
  };
  ownershipTerms: OwnershipMarginTerms;
  crisisMarginPenalty: number;
  thisSectorMultipliers: Partial<
    Record<"iron" | "coal" | "oil" | "rare_earth" | "timber" | "natural_gas", number>
  >;
  centralBanks?: CentralBank[];
}) {
  const marketMode = await getMarketSystemMode();
  const plantsEnabled = marketAtLeast(marketMode, "plants");
  let plants: Awaited<ReturnType<typeof buildSectorPlantsSection>> | null = null;
  let freightState: SectorFreightState | undefined;
  const ownSupplyByCommodity = new Map<string, OwnSupplyRow>();
  if (plantsEnabled && !shouldRedact && !publicFinancialFog) {
    const isFundedWorld =
      typeof governorConfig?.producerMarketLiveFromTurn === "number" &&
      currentTurn >= governorConfig.producerMarketLiveFromTurn;
    const freightPrice = commodityPrices.find((price) => price.commodity === "freight");
    const shortInputs = isCeo
      ? demandsWithShortage
          .filter((d) => typeof d.inputAvailability === "number" && d.inputAvailability < 0.999)
          .map((d) => d.commodity)
      : [];
    const stateNameById = isCeo
      ? new Map(allStates.map((s) => [s._id, s.name ?? s._id]))
      : new Map<string, string>();

    const sourcingAndOwnSupplyPromise = isFundedWorld
      ? (async () => {
          if (isCeo) {
            await explainOwnSupplyReach({
              db,
              corporation,
              sector,
              siblings: allCorpSectors,
              funded: true,
              shortInputs,
              stateNameById,
              ownRouteDelivered: [],
              ownRouteTurn: null,
              currentTurn,
              out: ownSupplyByCommodity,
            });
          }
          return undefined;
        })()
      : (async () => {
          const latest = (
            await sourcingNetworkLoadCollection<SourcingNetworkDoc>(db)
              .find({})
              .sort({ turn: -1 })
              .limit(1)
              .toArray()
          )[0];
          if (isCeo) {
            await explainOwnSupplyReach({
              db,
              corporation,
              sector,
              siblings: allCorpSectors,
              funded: false,
              shortInputs,
              stateNameById,
              ownRouteDelivered: latest?.ownRouteDelivered ?? [],
              ownRouteTurn: latest?.turn ?? null,
              currentTurn,
              out: ownSupplyByCommodity,
            });
          }
          return latest;
        })();

    const [
      latestSourcingNetwork,
      fundedFreight,
      primeRate,
      reachableBooks,
      fundedBuild,
      activeLoan,
      activeBond,
      commodityDominanceCtx,
      buildMarketShare,
      buildPriceScale,
      lawCapexBuildCostMult,
    ] = await Promise.all([
      sourcingAndOwnSupplyPromise,
      isFundedWorld && freightPrice
        ? withFundedNationalBalances(db, [freightPrice], gameState?.worldEpochId).then(
            (rows) => rows[0] ?? null
          )
        : Promise.resolve(null),
      resolveCountryPrimeRatesFromBanks([sectorCountryId], centralBanks ?? []).get(
        sectorCountryId
      ) ?? resolveCountryPrimeRate(db, sectorCountryId),
      loadReachableBooks(db, currentTurn),
      loadFundedBuildDemand(db, gameState, true),
      bankLoansCollection(db).findOne(
        {
          borrowerType: "corporation",
          borrowerId: corporation._id,
          status: { $in: ["pending", "current", "arrears", "defaulted"] },
          $or: [{ outstanding: { $gt: 0 } }, { principal: { $gt: 0 } }],
        },
        { projection: { _id: 1 } }
      ),
      bondsCollection(db).findOne(
        { corporationId: corporation._id, matured: false },
        { projection: { _id: 1 } }
      ),
      loadCommodityDominanceContext(db, {
        corporation,
        sector,
        turn: currentTurn,
        currentYear: techCurrentYear,
      }),
      isStrategyBuildSite(sector)
        ? fetchAttackerDefenderShares(db, sector, corporation, corporation._id).then(
            (shares) => shares.attackerSharePercent
          )
        : Promise.resolve(marketShare),
      governorConfig
        ? Promise.resolve(resolvePlantBuildPriceScale(governorConfig.plantBuildPriceScale))
        : loadPlantBuildPriceScale(db),
      loadBuildCapexMultiplier(
        db,
        sectorCountryId,
        sector.stateId,
        undefined,
        corporation.countryId !== sectorCountryId
      ),
    ]);

    if (isFundedWorld) {
      const countryBook = fundedFreight?.fundedCountryBooks?.[sectorCountryId];
      const countryStateIds = allStates
        .filter((s) => s.countryId === sectorCountryId)
        .map((s) => s._id);
      const fallbackCountrySupply = countryStateIds.reduce(
        (sum, id) => sum + Math.max(0, freightPrice?.stateSupply?.[id] ?? 0),
        0
      );
      const fallbackCountryDemand = countryStateIds.reduce(
        (sum, id) => sum + Math.max(0, freightPrice?.stateDemand?.[id] ?? 0),
        0
      );
      freightState = buildFundedFreightState({
        stateSupplyDaily: freightPrice?.stateSupply?.[sector.stateId],
        stateDemandDaily: freightPrice?.stateDemand?.[sector.stateId],
        countryId: sectorCountryId,
        nationalSource: countryBook ? "funded_book" : "modelled",
        countrySupplyDaily:
          countryBook?.supply ??
          fundedFreight?.nationalSupply?.[sectorCountryId] ??
          fallbackCountrySupply,
        countryDemandDaily:
          countryBook?.demand ??
          fundedFreight?.nationalDemand?.[sectorCountryId] ??
          fallbackCountryDemand,
        turn: freightPrice?.turn ?? currentTurn,
      });
    } else {
      const observedFreight = latestSourcingNetwork?.freightTeuByState[sector.stateId];
      freightState = buildSourcingFreightState({
        observedBulk: observedFreight?.bulk,
        observedSpecial: observedFreight?.special,
        stateSupplyDaily: freightPrice?.stateSupply?.[sector.stateId],
        turn: latestSourcingNetwork?.turn ?? null,
      });
    }
    const stateById = new Map(allStates.map((candidate) => [candidate._id, candidate]));
    const stateCountry = new Map(
      allStates.map((candidate) => [candidate._id, candidate.countryId])
    );
    const nationalMarketShare =
      buildNationalDominanceShareBySectorId({
        sectors: allSectorsRaw.filter(
          (candidate) =>
            candidate.sectorType === sector.sectorType &&
            ((candidate.countryId ?? stateCountry.get(candidate.stateId)) === sectorCountryId ||
              candidate.stateId === sector.stateId)
        ),
        stateById,
        exchangeRatesByCurrency: siblingFxByCurrency,
      }).get(sector._id.toString()) ?? 0;
    // Same governor bounds the turn processor resolves (turn/corporation
    // index.ts), read from gameConfig, not gameState, so the "market support"
    // pill counts down against the ramp the engine is actually applying.
    const marketCtx = buildMarketContext(marketMode, {
      cap: governorConfig?.marketGovernorCap,
      rampTurns: governorConfig?.marketGovernorRampTurns,
      currentTurn,
      glideStartTurn: governorConfig?.marketGovernorGlideStartTurn,
      glideTurns: governorConfig?.marketGovernorGlideTurns,
      glideMode: governorConfig?.marketGovernorGlideMode,
      glideFloor: governorConfig?.marketGovernorGlideFloor,
    });
    if (
      pricing &&
      (governorConfig?.explicitPlantCostsEnabled === true || isFundedWorld) &&
      supportsCostPlusPricing(sector.sectorType)
    ) {
      pricing.costPlusEnabled = true;
      pricing.costPlusReady =
        validCostPlusBasis(sector.costPlusCostBasis) ||
        hasFundedCostPlusReceipt(sector.producerSettlement);
      pricing.pricingMode = sector.pricingMode === "costPlus" ? "costPlus" : "market";
    }
    const ceoAcumen =
      (ceo as { stats?: { businessAcumen?: number } } | null)?.stats?.businessAcumen ??
      NEUTRAL_STAT;
    const techBuildEffects = techTreesEnabled
      ? getSectorTechEffects(techCorpView, sectorType, legacyTech)
      : null;
    const techBuildCostMultiplier = techBuildEffects?.growthCostMultiplier ?? 1;
    const techDominanceShield = techBuildEffects
      ? upkeptDominanceShield(
          techCorpView,
          sectorType,
          techCurrentYear,
          governorConfig?.strengthUpkeepStage,
          legacyTech
        )
      : 0;
    // The physical input bill: the same demand rows the Inputs panel renders,
    // priced at the BILLED unit price (base x realization factor, the price
    // computeInputsCost actually charges), so the panel and the engine's
    // booked bill cannot disagree. Raw `marketPrice` is context, not the bill.
    const inputsAnchor = demandsWithShortage.reduce(
      (sum, d) => sum + (d.units > 0 ? d.units * (d.billedUnitPrice ?? d.marketPrice) : 0),
      0
    );
    // Funded domestic buyers determine demand room, independently of unclaimed
    // market share. Older worlds retain their reachable-book estimate.
    const buildDemand = fundedBuild?.rows(effectiveSupply, sector.stateId, sectorCountryId);
    const buildShareCoverage = shareCoverages(buildDemand);
    const fundedGap = new Map(buildDemand?.map((row) => [row.commodity, row.unmet]));
    const priceDocByCommodity = new Map(commodityPrices.map((cp) => [cp.commodity, cp]));
    const demandGapUnits = sectorDemandGapUnits(effectiveSupply, (gapCommodity) => {
      if (fundedBuild) return fundedGap.get(gapCommodity) ?? 0;
      return commodityDemandGap({
        commodity: gapCommodity,
        stateBalance: stateBalances.get(gapCommodity),
        reachableBook: bookFor(reachableBooks, sectorCountryId, gapCommodity),
        globalBalance: globalBalances.get(gapCommodity),
      });
    });

    // The sizing shortcut uses actual buyers for every output, not the
    // weighted expansion appetite or latent price-cap demand above.
    // Include all output competitors, not just this state/type cell. Reachable
    // goods clear nationally and several sector types can make the same commodity.
    const supplyCommodities = Object.entries(effectiveSupply)
      .filter(([, rate]) => (rate ?? 0) > 0)
      .map(([commodity]) => commodity as CommodityType);
    const relevantProducerTypes = new Set<string>(
      OPERATING_SECTOR_TYPES.filter((type) =>
        getSectorStrategies(type, true).some((strategy) =>
          supplyCommodities.some((commodity) => (strategy.supply[commodity] ?? 0) > 0)
        )
      )
    );
    const outputContext = {
      techEnabled: techTreesEnabled,
      legacyTech,
      turn: currentTurn,
      preset: sectorDetailPreset,
    };
    const focalOutputMultiplier = buildAdviceOutputMultiplier({
      ...outputContext,
      sector,
      supply: effectiveRates.supply,
      owner: corporation,
    });
    const existingProducers = allSectorsRaw
      .filter(
        (candidate) =>
          relevantProducerTypes.has(candidate.sectorType) &&
          (candidate.stateId === sector.stateId ||
            (candidate.countryId ?? stateCountry.get(candidate.stateId)) === sectorCountryId)
      )
      .map((candidate) =>
        buildDemandProducer({
          ...outputContext,
          sector: candidate,
          countryId: stateCountry.get(candidate.stateId),
          owner:
            candidate.corporationId.toString() === corporation._id.toString()
              ? corporation
              : corpByIdForLookup.get(candidate.corporationId.toString()),
          hardwareInputReliefStartTurn: gameState?.hardwareInputReliefStartTurn,
        })
      );
    const existingProducerIndex = indexBuildDemandProducers(existingProducers);
    const sizedDemand = buildDemand
      ? sizeBuildDemand({
          rows: buildDemand,
          supply: effectiveSupply,
          outputMultiplier: focalOutputMultiplier,
          stateId: sector.stateId,
          countryId: sectorCountryId,
          producers: existingProducers,
          producerIndex: existingProducerIndex,
        })
      : undefined;
    const currentDemand = Object.entries(effectiveSupply)
      .filter(([, rate]) => (rate ?? 0) > 0)
      .every(([commodity]) => {
        const key = commodity as CommodityType;
        if (fundedBuild) return fundedBuild.turn === currentTurn && fundedGap.get(key) != null;
        return isStateScopedCommodity(key)
          ? priceDocByCommodity.get(key)?.turn === currentTurn
          : !!bookFor(reachableBooks, sectorCountryId, key);
      });
    const sizingRows =
      sizedDemand ??
      sizeBuildDemand({
        rows: Object.entries(effectiveSupply)
          .filter(([, rate]) => (rate ?? 0) > 0)
          .map(([commodity]) => {
            const key = commodity as CommodityType;
            return {
              commodity: key,
              scope: isStateScopedCommodity(key) ? ("regional" as const) : ("national" as const),
              funded: null,
              delivered: null,
              unmet: commodityDemandGap({
                commodity: key,
                stateBalance: stateBalances.get(key),
                reachableBook: bookFor(reachableBooks, sectorCountryId, key),
                globalBalance: globalBalances.get(key),
              }),
            };
          }),
        supply: effectiveSupply,
        outputMultiplier: focalOutputMultiplier,
        stateId: sector.stateId,
        countryId: sectorCountryId,
        producers: existingProducers,
        producerIndex: existingProducerIndex,
      });
    const measuredDemandGapUnits = currentDemand ? fullMixBuildRoom(sizingRows) : null;
    // Existing debt needs a repayment budget, which this operating scenario
    // does not model. Do not offer automatic sizing for an indebted company.
    const unsettled =
      (corporation.producerPayables?.claims ?? []).some((claim) => claim.amount > 0) ||
      !!activeLoan ||
      !!activeBond ||
      corporation.imfBailoutActive === true ||
      (corporation.shareEscrowBalance ?? 0) < 0 ||
      Object.values(corporation.operatingCashArrearsByCurrency ?? {}).some((value) => value > 0) ||
      Object.values(corporation.federalTaxArrearsAnchorByCountry ?? {}).some((value) => value > 0);
    // What next turn's run costs and earns, for the build warning.
    const runFlows = runningFlowsPerTurn(
      allCorpSectors.flatMap((s) => (s.producerSettlement ? [s.producerSettlement] : [])),
      currentTurn
    );
    const operatingReserveAnchor =
      unsettled || !enginePnl
        ? null
        : expansionOperatingReserve({
            overheadPerTurnAnchor:
              corpLiquidCapitalToAnchor(
                corpLevelCosts + (corporation.rdBudget ?? 0),
                corporation,
                corporationFxRate
              ) / TURNS_PER_DAY,
            sectors: allCorpSectors.map((s) => ({
              current: s.plantsPnl?.turn === currentTurn,
              capacityUnits: s.operatingCapacityUnits ?? s.capitalStock ?? 0,
              queuedUnits: (s.buildQueue ?? []).reduce(
                (sum, order) =>
                  sum + order.unitsOrdered * (1 - deliveredFraction(order, currentTurn)),
                0
              ),
              costPerTurnAnchor:
                readCorpEconomicAnchor(
                  (s.plantsPnl?.totalCost ?? NaN) +
                    Math.max(0, s.plantsPnl?.policyCredit ?? 0) +
                    Math.max(0, s.freightBillingCharge ?? 0),
                  resolveSectorHostCurrencyCode(s, corporation),
                  fxRateForSectorHostFromMap(s, corporation, siblingFxByCurrency)
                ) / TURNS_PER_DAY,
            })),
          });

    // When the plant is held back because the
    // valuable part of its output is oversupplied, name the strategy whose
    // output this market is short of. Advisory only. Prices and books are the
    // sector's own market, the same ones the throttle and clearing read.
    const marketRatioFor = (commodity: CommodityType): number | null => {
      const doc = priceDocByCommodity.get(commodity);
      if (!doc || !(doc.basePrice > 0)) return null;
      const price = isStateScopedCommodity(commodity)
        ? doc.statePrices?.[sector.stateId]
        : (doc.reachablePrices?.[sectorCountryId] ?? doc.nationalPrices?.[sectorCountryId]);
      const value = typeof price === "number" && price > 0 ? price : doc.globalPrice;
      return typeof value === "number" && value > 0 ? value / doc.basePrice : null;
    };
    const marketBookFor = (commodity: CommodityType) => {
      const doc = priceDocByCommodity.get(commodity);
      if (!doc) return null;
      if (isStateScopedCommodity(commodity)) {
        return {
          supply: doc.stateSupply?.[sector.stateId] ?? 0,
          demand: doc.stateDemand?.[sector.stateId] ?? 0,
        };
      }
      const supply = doc.nationalSupply?.[sectorCountryId];
      const demand = doc.nationalDemand?.[sectorCountryId];
      return typeof supply === "number" && typeof demand === "number"
        ? { supply, demand }
        : { supply: doc.globalSupply, demand: doc.globalDemand };
    };
    const strategyOptions = getSectorStrategies(
      sectorType,
      governorConfig?.mediaOperatingModelsEnabled === true,
      sectorDetailPreset
    );
    const isStrategyAvailable = (candidate: (typeof strategyOptions)[number]) =>
      !getStrategyAvailability(
        techCorpView,
        candidate,
        techCurrentYear,
        techTreesEnabled,
        strategyWorld
      ).locked;
    const strategySupply = (candidate: (typeof strategyOptions)[number]) =>
      applyExtractionResourceCapacityToSupply(
        sectorType,
        candidate.supply,
        stateResources === undefined ? undefined : (stateResources ?? {})
      );
    const strategyBuildRoom =
      isCeo && fundedBuild?.turn === currentTurn && sectorType !== "logistics"
        ? Object.fromEntries(
            strategyOptions.filter(isStrategyAvailable).map((candidate) => {
              const supply = strategySupply(candidate);
              const strategyId = candidate.id;
              const outputMultiplier = buildAdviceOutputMultiplier({
                ...outputContext,
                sector: { sectorType, strategyId },
                supply,
                owner: corporation,
              });
              const capacity = fullMixBuildRoom(
                sizeBuildDemand({
                  rows: fundedBuild.rows(supply, sector.stateId, sectorCountryId),
                  supply,
                  outputMultiplier,
                  stateId: sector.stateId,
                  countryId: sectorCountryId,
                  producers: existingProducers,
                })
              );
              const facilitySize = plantSizeForSector({ sectorType, strategyId });
              return [strategyId, capacity == null ? null : Math.floor(capacity / facilitySize)];
            })
          )
        : undefined;
    const retoolHint = computeRetoolHint({
      currentStrategyId: sector.strategyId ?? "standard",
      currentSupply: effectiveSupply,
      soldByCommodity: sector.soldByCommodity,
      soldByCommodityTurn: sector.soldByCommodityTurn,
      settlement: sector.producerSettlement,
      demandThrottleFactor: sector.demandThrottleFactor,
      mothballed: sector.mothballed === true,
      isTransitioning: effectiveRates.isTransitioning,
      producedUnits: sector.producedUnits,
      capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock,
      strategies: strategyOptions,
      isAvailable: isStrategyAvailable,
      supplyFor: strategySupply,
      rescaleRatio: (toStrategyId) =>
        capacityRescaleRatio(sectorType, sector.strategyId, toStrategyId),
      priceRatioFor: marketRatioFor,
      balanceFor: marketBookFor,
      basePrices: eraScaledBasePrices(sectorDetailUnitScale),
    });

    const ownSite = ownSiteDeliveries(sector.producerSettlement, currentTurn);
    const matchingReceipt = matchingSiteReceipt(sector);
    const statement = scaleSiteStatement(
      sectorSiteStatement(sector, {
        revenue: sectorEconomicRevenue(sector),
        totalCost:
          sectorEconomicRevenue(sector) -
          profit +
          (sector.freightBillingCredit ?? 0) -
          (sector.freightBillingCharge ?? 0),
        freightIncome: sector.freightBillingCredit ?? 0,
        freightCost: sector.freightBillingCharge ?? 0,
        ownSiteValue: ownSite ? (ownSite.valueAnchor * TURNS_PER_DAY) / sectorAmountAnchor(1) : 0,
      }),
      sectorAmountAnchor(1)
    );
    const fundedParts = matchingReceipt
      ? fundedCostParts(matchingReceipt, sector.plantsPnl, TURNS_PER_DAY, sectorAmountAnchor)
      : null;
    plants = buildSectorPlantsSection({
      localPerAnchor: 1 / sectorAmountAnchor(1),
      sector,
      sectorType,
      worldBuildSettledTurn: gameState?.buildDeliverySettledTurn,
      commodityTollModels: commodityDominanceCtx ? commodityTollModels(commodityDominanceCtx) : [],
      currentTurn,
      currentYear: techCurrentYear,
      governorCap: marketCtx.governorCap,
      governorRampTurns: marketCtx.governorRampTurns,
      worldGovernorAnchorTurn: marketCtx.worldGovernorAnchorTurn,
      governorGlideEndTurn: marketCtx.governorGlideEndTurn,
      governorGlide: marketCtx.governorGlide,
      marketSharePercent: demandAdjustedSharePercent(buildMarketShare, buildShareCoverage.local),
      nationalMarketSharePercent: demandAdjustedSharePercent(
        nationalMarketShare,
        buildShareCoverage.national
      ),
      // Distinct RIVAL corps in this (state, type) cell. `siblingsSectors` is
      // already scoped to exactly that cell, so this needs no extra read,
      // but it must be distinct CORPS, not sectors, or a rival holding two
      // sectors here would read as two competitors. Same definition as
      // `fetchSectorCompetitorCount`, which the build command charges from.
      competitorCount: new Set(
        siblingsSectors
          .filter((s) => s.corporationId.toString() !== corporation._id.toString())
          .map((s) => s.corporationId.toString())
      ).size,
      primeRate,
      ceoAcumen,
      hostCostOfLivingIndex: metrics.costOfLiving,
      techGrowthCostMultiplier: techBuildCostMultiplier,
      techDominanceShield,
      buildPriceScale,
      lawCapexBuildCostMult,
      materialCapexEnabled: (governorConfig?.materialCapexStage ?? 0) >= 1,
      liveBomShare: resolveLiveCapexBomShare(governorConfig, currentTurn),
      livePrices: resolveCapexLivePriceMap(commodityPrices, sectorCountryId, sectorDetailUnitScale),
      eraUnitScale: sectorDetailUnitScale,
      preset: sectorDetailPreset,
      corpCapitalAnchor: corpLiquidCapitalToAnchor(
        corporation.liquidCapital,
        corporation,
        corporationFxRate
      ),
      demandGapUnits,
      measuredDemandGapUnits,
      buildDemand: sizedDemand,
      buildDemandTurn: fundedBuild?.turn,
      strategyBuildRoom,
      retoolHint,
      workers: sector.workers ?? calculateWorkers(sectorRevenueAnchor, metrics.workforceSkill),
      investment: {
        operatingReserveAnchor,
        indebted: unsettled,
        overheadDailyAnchor:
          corpLiquidCapitalToAnchor(
            corpLevelCosts + (corporation.rdBudget ?? 0),
            corporation,
            corporationFxRate
          ) * thisRevenueShare,
        taxRatePercent: sectorFederalRate + sectorStateRate,
        inventoryRevenueDailyAnchor: sectorAmountAnchor(enginePnl?.inventoryRevenue ?? 0),
        freightNetCostDailyAnchor: sectorAmountAnchor(
          (sector.freightBillingCharge ?? 0) - (sector.freightBillingCredit ?? 0)
        ),
      },
      money: {
        statement,
        nameplateRevenueAnchor: sectorAmountAnchor(sector.revenue),
        realizedRevenueAnchor: statement.revenue,
        maintenanceNetAnchor: sectorAmountAnchor(maintenanceNet) + statement.charge,
        labourAnchor: matchingReceipt
          ? (matchingReceipt.labourPaid + (matchingReceipt.labourArrears ?? 0)) * TURNS_PER_DAY
          : sectorAmountAnchor(sectorLaborCost),
        growthCostAnchor: fundedParts?.growthAnchor ?? sectorAmountAnchor(sector.currentGrowthCost),
        fundedParts,
        profitAnchor: statement.profit,
        inputsAnchor: matchingReceipt
          ? matchingReceipt.inputsConsumed * TURNS_PER_DAY
          : inputsAnchor,
        internalSupplyIncomeAnchor: sectorAmountAnchor(sector.plantsPnl?.internalSupplyIncome ?? 0),
        internalSupplyChargeAnchor: sectorAmountAnchor(sector.plantsPnl?.internalSupplyCharge ?? 0),
        groupSupplyRebatePaidAnchor: sectorAmountAnchor(
          sector.plantsPnl?.groupSupplyRebatePaid ?? 0
        ),
        groupSupplyRebateReceivedAnchor: sectorAmountAnchor(
          sector.plantsPnl?.groupSupplyRebateReceived ?? 0
        ),
        ...(sector.plantsPnl?.source === "funded" && Array.isArray(sector.plantsPnl.revenueEffects)
          ? {
              salesRevenueAnchor: sectorAmountAnchor(sector.plantsPnl.salesRevenue ?? 0),
              revenueEffects: sector.plantsPnl.revenueEffects.map((line) => ({
                key: line.key,
                label: line.label,
                anchor: sectorAmountAnchor(line.amount),
              })),
              subsidyReceivedAnchor: sectorAmountAnchor(sector.plantsPnl.subsidyReceived ?? 0),
              rivalPayoutAnchor: sectorAmountAnchor(sector.plantsPnl.rivalPayout ?? 0),
            }
          : {}),
        freightCostAnchor: sectorAmountAnchor(sector.freightBillingCharge ?? 0),
        freightIncomeAnchor: sectorAmountAnchor(sector.freightBillingCredit ?? 0),
        fundedComplianceAnchor:
          sector.plantsPnl?.source === "funded" &&
          typeof sector.plantsPnl.compliance === "number" &&
          Number.isFinite(sector.plantsPnl.compliance)
            ? sectorAmountAnchor(sector.plantsPnl.compliance)
            : null,
        // The turn's own lines, normalized to ₳. Present on any
        // sector that has run a plants turn since the field shipped; the
        // builder falls back to reconstruction when it is null.
        enginePnl: enginePnl
          ? {
              revenue: sectorAmountAnchor(enginePnl.revenue),
              inputs: sectorAmountAnchor(enginePnl.inputs),
              labour: sectorAmountAnchor(enginePnl.labour),
              upkeep: sectorAmountAnchor(enginePnl.upkeep),
              compliance: sectorAmountAnchor(enginePnl.compliance),
              otherOpex: sectorAmountAnchor(enginePnl.otherOpex),
              financialLegs: sectorAmountAnchor(enginePnl.financialLegs),
              internalSupplyDiscountAnchor: sectorAmountAnchor(
                enginePnl.internalSupplyDiscountCost ?? 0
              ),
              inventoryCarry: sectorAmountAnchor(enginePnl.inventoryCarry ?? 0),
              policyCredit: sectorAmountAnchor(enginePnl.policyCredit),
              policyPp: enginePnl.policyPp,
              operatingCost: sectorAmountAnchor(enginePnl.operatingCost),
              totalCost: sectorAmountAnchor(enginePnl.totalCost),
              profit: sectorAmountAnchor(enginePnl.profit),
            }
          : null,
      },
      // The modifier stack behind that credit, already in money and summing
      // to it exactly, so the panel can show WHY the profit is what it is
      // rather than one opaque line. Same rows the corporation page's margin
      // drilldown lists, minus commodity pressure, which the physical model
      // prices directly as the input bill and the sale price.
      policyStack: enginePnl
        ? buildPolicyStackRows({
            policyCreditAnchor: sectorAmountAnchor(enginePnl.policyCredit),
            revenueAnchor: sectorAmountAnchor(enginePnl.revenue),
            mods: {
              ...mods,
              ...ownershipTerms,
              // The overhead the turn applied (group basis when on, SOEs
              // exempt); before the first turn writes it, the corp's own
              // plant count.
              managementOverheadModifier: -(
                corporation.managementOverheadPp ??
                managementOverheadPp(
                  allSectorsRaw.reduce(
                    (sum, s) =>
                      s.corporationId.equals(corporation._id) && Number.isFinite(s.plantCount)
                        ? sum + (s.plantCount as number)
                        : sum,
                    0
                  ),
                  governorConfig?.managementOverheadPpPerDoubling ?? 0
                )
              ),
            },
            appliedPolicyPp: enginePnl.policyPp,
          })
        : [],
      regulatoryBurdenPp: mods.dominanceRegulatoryBurdenPp ?? 0,
      crisisMarginPenaltyPp: crisisMarginPenalty,
      autopilotEnabled: corporation.autopilot != null,
      // C9: the same spread `buildCapacity` charges on top of the build cost.
      // Priced off 1 ₳ so the result is the RATE, which is all the quote needs
      // (the spread is strictly proportional to the construction cost).
      fxSpreadRate: corpToSectorCountrySpread(corporation, sectorCountryId, 1).spreadAnchor,
      depositBound:
        sectorType === "extraction" &&
        Object.values(thisSectorMultipliers).some((m) => typeof m === "number" && m < 0.999),
      hasStorableOutput: Object.entries(effectiveSupply).some(
        ([commodity, rate]) => (rate ?? 0) > 0 && isStorable(commodity as CommodityType)
      ),
    });
    plants.buildQuote.runningBillsAnchor = runFlows.bills;
    plants.buildQuote.runRevenueAnchor = runFlows.revenue;
    withRunReport(plants, sector.producerSettlement, currentTurn, governorConfig);
  }

  if (
    plants &&
    isCeo &&
    governorConfig?.privateBankingEnabled === true &&
    governorConfig.bankConstructionFinanceEnabled === true &&
    governorConfig.treasuryCashLedgerEnabled === true &&
    Number.isFinite(corporationFxRate) &&
    corporationFxRate > 0
  ) {
    const currency = resolveCorpLiquidCurrencyCode(corporation);
    if (currency)
      plants.buildQuote.financing = {
        corporationId: String(corporation._id),
        currency,
        localPerAnchor: corporationFxRate,
        ...(sector.constructionFinancing?.status === "awaiting_approval" ||
        sector.constructionFinancing?.status === "funding"
          ? {
              pendingRequest: {
                claimId: sector.constructionFinancing.claimId,
                status: sector.constructionFinancing.status,
              },
            }
          : {}),
      };
  }

  if (plants?.investment) {
    plants.investment.bondReference = await loadInvestmentBondReference(
      db,
      resolveCorpLiquidCurrencyCode(corporation),
      currentTurn
    );
  }
  return { plantsEnabled, plants, ownSupplyByCommodity, freightState };
}
