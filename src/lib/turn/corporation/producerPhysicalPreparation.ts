import type { CurrencyCode } from "@/lib/constants/currencies";
/** Prepare work, recipes and plant constraints before any product money is moved. */
import {
  sectorIdHex,
  stateMarginCacheFor,
  turnCacheEntry,
  type SectorTurnSharedCache,
} from "./sectorTurnSharedCache";
import { STORE_THROUGHPUT_BASIS } from "@/lib/stores/rules/storeRules";
import { costPlusUnitCosts } from "@/lib/market/costPlusPricing/rules";
import { legacyTechContextFromLookups } from "./sectorTurn/legacyTechContext";
import { operatingCrewFactor } from "@/lib/societyPressures/rules/automation";
import { presetUsesSocietyPressures } from "@/lib/societyPressures/preset";
import { producerInputBidLimit } from "@/lib/market/producerMarket/inputBidRules";
import { ownDemandRunShare } from "@/lib/market/producerMarket/captiveDeliveryRules";
import { captivePlanningReceipt } from "./rules/producerPlanningReceipt";
import { plantPressure, shortageGrowth } from "@/lib/market/producerMarket/shortageGrowthRules";
import { jointRunShare, lineSlices } from "@/lib/market/producerMarket/jointRunRules";
import { lossWithUnsoldOutput } from "@/lib/market/producerMarket/oversupplyCutRules";
import { applyStockpileRunOverride } from "@/lib/market/producerMarket/rules/stockpileRunShare";
import {
  inTransitionWindow,
  TRANSITION_WINDOW_TURNS,
  transitionReliefEligible,
} from "@/lib/market/producerMarket/transitionRules";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { InternalSupplyPolicy } from "@/lib/market/internalSupply/rules";
import {
  COMMODITY_BASE_PRICES,
  COMMODITY_TYPES,
  type ExtractableResource,
  eraScaledBasePrices,
  EXTRACTABLE_RESOURCES,
  type CommodityType,
} from "@/lib/constants/commodities";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import {
  applyPrecursorRecipePull,
  consumerEconomyShare,
} from "@/lib/market/producerMarket/consumerEconomyRules";
import {
  applyExtractionIntensityRebalance,
  extractionRebalanceShare,
} from "@/lib/extraction/rules/extractionRebalance";
import { effectiveExtractionSupplyScale } from "@/lib/extraction/rules/extractionCapacityRebase";
import { RESILIENT_WAGE_SHARE_SURPLUS_CAP } from "@/lib/market/producerMarket/profitabilityRules";
import { getSectorTechEffectsForYear } from "@/lib/techTree/rules/selectors";
import { NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree/effects";
import { withSunsetPenalty } from "@/lib/constants/techTree/sunset";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { withEnergyTransition } from "@/lib/energyTransition/policies";
import { lawAdjustedLabourFactor, lawWageCostMultiplier } from "@/lib/automationPolicy/policies";
import { retainedLabourFactor } from "@/lib/automationPolicy/rules";
import { createSectorAutomationResolver } from "./sectorTurn/turnCache";
import { activeCapacityConstraintFactor } from "@/lib/corporations/investment/rules";
import {
  LOW_USE_COLD_UPKEEP_FRACTION,
  standingProducerSiteBills,
} from "@/lib/corporations/plantCosts/rules";
import { retoolOperatingCapacityRatio } from "@/lib/corporations/retooling/rules";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import { nationalizationProductivityFactor } from "@/lib/nationalization/transitionShock";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { computeSoeEfficiencyPenalty } from "@/lib/nationalization/soeEfficiency";
import { resolveSectorMandate } from "@/lib/nationalization/soeMandates";
import { sociMultiplier } from "@/lib/nationalization/concentration";
import { politicalSoeInputs } from "@/lib/politicalLegislation/marginAdapter";
import { organisationalOutputFactor } from "@/lib/market/producerMarket/efficiencyRules";
import {
  expectedUnitRevenue,
  type SalesAdvanceLine,
} from "@/lib/market/producerMarket/salesAdvanceRules";
import { stockBackedExtractionRunShare } from "@/lib/market/producerMarket/rules/extractionRunShare";
import {
  demandPlanRunShare,
  liveLineReceipt,
  pacedRunShare,
  LOW_USE_RUN_FLOOR,
  nextRunShare,
  planBaseRunShare,
  planRecoveryRunShare,
  glutTurnsThrough,
  OUTPUT_RUN_FLOOR,
} from "@/lib/market/producerMarket/outputResponseRules";
import {
  idleRetireActive,
  idleRetireSectorShare,
} from "@/lib/market/producerMarket/idleRetirementRules";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import { STRATEGY_TRANSITION_TURNS } from "@/lib/constants/sectorStrategyTypes";
import { resolveSectorHostCurrencyCode } from "@/lib/currency/corporationCapital";
import {
  computeDisasterPenaltySplit,
  disasterProductionFactor,
} from "@/lib/crises/disasterMarginPenalty";
import {
  getInputMultiplier,
  getOutputMultiplier,
  trendProductionPolicy,
} from "@/lib/utils/productionPolicy";
import { plantThroughputMultiplier } from "@/lib/corporations/rules/plantThroughput";
import {
  commodityBookScope,
  isStateScopedCommodity,
} from "@/lib/market/rules/commodityMarketScope";
import { producerRecipe } from "@/lib/market/producerMarket/recipeRules";
import {
  WAGE_SHARE_DEFAULT_SURPLUS_CAP,
  labourLinkedWageShareTarget,
  wageShareLabourCost,
  type LabourWageParams,
  type WageShareReceipt,
} from "@/lib/market/producerMarket/wageShareRules";
import {
  prepareProducerSector,
  producerPlanInputs,
  remapProducerStockBooks,
} from "./producerSectorPlan";
import { producerWalletId, type ProducerWalletScope } from "./producerWallets";
import { remapShadowLaneRecord, shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import {
  resolveSectorHeadcount,
  createSectorPayrollRates,
  resolveSectorPayroll,
  resolveSectorLabourProductionEffects,
} from "./sectorLabour";
import type { SectorTurnEnv } from "./sectorTurnTypes";
import type { CorporationLookups } from "./types";

export type ProducerPhysicalEnv = Pick<
  SectorTurnEnv,
  | "currentTurn"
  | "currentYear"
  | "techTreesEnabled"
  | "labour"
  | "wageIndexByState"
  | "automationIndexByState"
  | "pendingStrikeEvents"
  | "labourDemandByState"
  | "labourDemandWageIndexByState"
> & {
  /** Funded producer turns and the shadow: advertising as a paid input. */
  advertisingInput?: boolean;
  /** First funded turn of this world, when the cutover transition window applies. */
  transitionFirstFundedTurn?: number;
  /** gameConfig.producerDemandPlanStage: >= 1 plans output from expected sales. 0 or absent = off. */
  demandPlanStage?: number;
  /** gameConfig.producerDemandCurveStage >= 1: household demand curves and income-shifted baskets. */
  demandCurve?: boolean;
  /** gameConfig.producerSpilloverStage share: substitution share for same-turn spillover (0 or absent = off). */
  spilloverShare?: number;
  /** gameConfig.producerOwnSitesFirstStage >= 1: own sites take own output first, nearest first. */
  ownSitesFirst?: boolean;
  electricityNetworkMode?: import("@/lib/electricityNetwork/rules/types").ElectricityNetworkMode;
  /** Share of unfilled public budget kept per line for next turn (0 = off). */
  publicCarryShare?: number;
  /** gameConfig.producerPublicCarryReleaseStage >= 1: release carry over several turns. */
  publicCarryRelease?: boolean;
  /** gameConfig.wideEconomyStage >= 1: every plant-country state gets a wider-economy buyer. */
  wideEconomyStage?: number;
  /** gameConfig.wideEconomySurplusStage: >= 1 (absent = 1) the buyer grows on oversupplied lanes. */
  wideEconomySurplusStage?: number;
  /** gameConfig.newHouseholdIncomeStage: >= 1 (absent = 1) households get new income by real growth. */
  newHouseholdIncomeStage?: number;
  /** gameConfig.householdSpendingPowerStage: >= 1 (absent = 1) households are topped up toward population times wage. */
  householdSpendingPowerStage?: number;
  householdSpendingPowerShare?: number;
  householdSpendingPowerRampTurns?: number;
  householdSpendingPowerStartTurn?: number;
  /** gameConfig.storeMarkup, already kept inside its allowed band. */
  storeMarkup?: number;
  /** gameConfig.wideEconomyPricingStage: >= 1 (absent = 1) the price counts wider-economy sales as supply. */
  wideEconomyPricingStage?: number;
  /** gameConfig.fiscalScaleStage: >= 2 pays public buyers from Treasury cash instead of minting. */
  fiscalScaleStage?: number;
  /** gameConfig.producerProcurementSpillStage share: leftover public funding paid to households (0 = off). */
  procurementSpillShare?: number;
  /** gameConfig.producerWageShareStage target: wage share of value added a plant moves toward (0 or absent = off). */
  wageShareTarget?: number;
  /** gameConfig.producerWageShareSurplusCap: largest share of surplus after base wages the raise takes. */
  wageShareSurplusCap?: number;
  /** gameConfig.producerLabourWageStage settings: the target follows state unemployment (null or absent = off). */
  labourWage?: LabourWageParams | null;
  /** gameConfig.producerRunPaceDrop: largest share of last turn's run a plant may shed in one turn (0 or absent = off). */
  runPaceDrop?: number;
  /** gameConfig.producerHouseholdIncomeFloor: target household income per turn, anchor (0 or absent = off). */
  householdIncomeFloor?: number;
  /** gameConfig.producerConsumerEconomyStage: >= 1 runs the consumer-driven economy umbrella (0 = off). */
  consumerEconomyStage?: number;
  /** gameConfig.producerConsumerEconomyStartTurn: first turn of the consumer-economy phase-in. */
  consumerEconomyStartTurn?: number;
  /** gameConfig.producerExtractionRebalanceStage: >= 1 phases in extraction intensity rebalance (0 = off). */
  extractionRebalanceStage?: number;
  /** gameConfig.producerExtractionRebalanceStartTurn: first turn of the 24-turn extraction rebalance ramp. */
  extractionRebalanceStartTurn?: number;
  /** True once extraction capacity has been permanently rebased onto the post-rebalance 100% basis. */
  extractionCapacityRebased?: boolean;
  /** gameConfig.producerJointValueCostStage: >= 1 allocates multi-product plant costs by relative sales value. */
  jointValueCostStage?: number;
  /** gameConfig.producerStateBudgetsStage: >= 1 routes enacted state welfare and healthcare budgets to local consumers. */
  stateBudgetsStage?: number;
  /** gameConfig.producerHouseholdBankDepositsStage: >= 1 moves household savings with centralBanks.externalBroadMoney. */
  householdBankDepositsStage?: number;
  /** gameConfig.producerIncomeTiersStage: >= 1 splits each state's households across low/middle/high tiers. */
  incomeTiersStage?: number;
  /** gameConfig.producerFloatIncomeStage: >= 1 distributes newly collected public-float dividends & bond coupons. */
  floatIncomeStage?: number;
  /** gameConfig.producerExternalConsumerStage: >= 1 enables the residual external national consumer buyer. */
  externalConsumerStage?: number;
  /** gameConfig.producerWholeUnitOrdersStage: >= 1 settles whole purchases per household and commodity. */
  wholeUnitOrdersStage?: number;
  /** gameConfig.producerPublicTransitStage: >= 1 enables public transit vs. automobiles & highways mobility demand. */
  publicTransitStage?: number;
  /** gameConfig.producerDemandScaleRampStage: 0 = off (hard kill switch), 1 = measure only, 2 = active M4 plateau ramp. */
  demandScaleRampStage?: number;
  /** gameConfig.producerDemandScaleRampPaused: soft freeze kill switch locking demandScale & plateau unlocks. */
  demandScaleRampPaused?: boolean;
  /** gameConfig.producerDemandScaleRampMax: hard GDP-share ceiling (default 0.25). */
  demandScaleRampMax?: number;
  /** gameConfig.producerDemandScaleRampHoldTurns: consecutive green turns per plateau (default 12). */
  demandScaleRampHoldTurns?: number;
  /** gameConfig.producerDemandScaleRampPlateaus: ordered GDP-share plateaus (default [0.01, 0.05, 0.1, 0.25]). */
  demandScaleRampPlateaus?: readonly number[];
  /** gameConfig.producerDemandScaleRampConserveM2: transfer spending power from externalBroadMoney (default true). */
  demandScaleRampConserveM2?: boolean;
  /** gameConfig.producerDemandScaleRampMaxRise: max per-turn rise of demandScale (default 0.035). */
  demandScaleRampMaxRise?: number;
  /** gameConfig.producerDemandScaleRampMaxLead: max lead premium for capacityTarget (default 0.14). */
  demandScaleRampMaxLead?: number;
  /** gameConfig.producerDemandScaleRampGlideShare: glide blend toward activeCeiling while brakeHeat === 0 (supersedes maxLead; snaps to 0 on any brake heat; default 0). */
  demandScaleRampGlideShare?: number;
  /** gameConfig.producerStockCover: turns of recent sales a seller may carry before marking down (0 or absent = off). */
  stockCoverTurns?: number;
  /** gameConfig.producerCreditRunTurns: credit cap in turns of wage and site bills (absent = default, 0 = off). */
  creditRunTurns?: number;
  /** gameConfig.producerCreditStuckTurns: turns without shrinking payables before credit stops (absent = default). */
  creditStuckTurns?: number;
  /** gameConfig.producerClearingReferenceStage: >= 1 floors a buyer's reference at the last funded clearing price of a reachable good. */
  clearingReferenceStage?: number;
  /** gameConfig.producerFundedBookStage: >= 1 prices the funded market from its own orders and cross-border fills. */
  fundedBookStage?: number;
  /** gameConfig.producerNationalPublicDemandStage: >= 1 counts stateless national buyers in their country's national book. */
  nationalPublicDemandStage?: number;
  /** gameConfig.producerPublicHomeFirstStage: >= 1 lets public buyers clear their own country's sellers first. */
  publicHomeFirstStage?: number;
  /** gameConfig.producerDemandFloorStage: >= 1 floors the plant share that scales public buying and household transfers. */
  demandFloorStage?: number;
  /** gameConfig.producerPublicFairShareStage: >= 1 shares world-book levels across public buyers pro rata. */
  publicFairShareStage?: number;
  /** gameConfig.producerShortageGrowthStage: >= 1 grows a sold-out line by its book's shortage. */
  shortageGrowthStage?: number;
  /** gameConfig.producerCaptiveDeliveryStage: >= 1 counts internal deliveries as sales for planning. */
  captiveDeliveryStage?: number;
  /** gameConfig.fundedValuationOwnSiteCreditStage >= 1: own-site deliveries credited to the sector valuation only. */
  ownSiteValuationCredit?: boolean;
  /** gameConfig.producerJointRunStage: >= 1 runs a multi-product plant at its best paying line plan; >= 2 on its marginal cost. */
  jointRunStage?: number;
  /** gameConfig.producerRunPlanStage: >= 1 plans the run from last turn's plan, recovers in steps of capacity, floors only a lasting glut. */
  runPlanStage?: number;
  /** gameConfig.producerTariffStage: >= 1 charges import tariffs in the funded market (tariffRules). */
  tariffStage?: number;
  /** gameConfig.producerSalesAdvancePriceStage >= 1: the sales advance judges a run on its inputs' clearing prices. */
  salesAdvanceAtClearing?: boolean;
  /** gameConfig.producerSalesAdvanceRevenueShare: expected sales a run may borrow against (default 0.9). */
  salesAdvanceRevenueShare?: number;
  /** gameConfig.producerZombieRestartStage >= 1: idle plants with no sales may run a restart probe. */
  restartProbes?: boolean;
  /** gameConfig.producerHouseholdIncomeSpendStage >= 1: households spend from income (householdSpendRules). */
  householdIncomeSpendStage?: number;
  /** gameConfig.producerHouseholdSavingsDrawShare: share of savings spent a turn (default 0.3). */
  householdSavingsDrawShare?: number;
  /** gameConfig.producerAskBuyerTieStage >= 1: near-equal-profit asks prefer the price more buyers can pay. */
  askBuyerTieStage?: number;
  /** gameConfig.producerSellerPreferenceStage: >= 1 free-choice orders lean toward cheaper sellers; >= 2 also weighs brand and quality. */
  sellerPreferenceStage?: number;
  /** gameConfig.producerShortageAskStage >= 1: sold-out sellers in a short lane ask a step above the clearing. */
  shortageAskStage?: number;
  /** gameConfig.producerShortageAskMaxStep: largest raise in one turn (shortageAskRules default when absent). */
  shortageAskMaxStep?: number;
  /** gameConfig.producerPriceMaxMultiplier: the shortage ask never passes reference x this. */
  priceMaxMultiplier?: number;
  /** gameConfig.producerFundedRestartStage: >= 1 publishes shortage per recipe for AI restarts. */
  fundedRestartStage?: number;
  /** Funded build speedup factor for short plants (gameConfig.producerShortageBuildFactor). */
  shortageBuildFactor?: number;
  /** Units asked over delivered per commodity book, from last turn's settled orders. */
  pressureByBook?: ReadonlyMap<string, number>;
  /** Last funded clearing price per reachable commodity, anchor per unit (from the previous turn's outcomes). */
  lastClearingPriceByCommodity?: ReadonlyMap<string, number>;
  /** gameConfig.producerIdleRetireStage: >= 1 retires capacity that persistently sells nothing. 0 or absent = off. */
  idleRetireStage?: number;
  /** gameConfig.decommissionGrantShare: share of retired book paid from unspent public funding. */
  decommissionGrantShare?: number;
  /** gameConfig.producerLowUseCostStage: >= 1 lets barely used and parked plants cost close to nothing. */
  lowUseCostStage?: number;
  /** gameConfig.wholePlantsStage on: capacity moves in whole plants. */
  wholePlants?: boolean;
  /** gameConfig.retailV2Enabled: true activates Retail V2 stock-holding stores (false = off). */
  retailV2Enabled?: boolean;
  conglomerateScopeStage?: number;
  /** Last settled funded producer turn when missed turns leave it behind the previous turn. */
  producerOpeningTurn?: number;
  producerOpeningTurnsBySector?: ReadonlyMap<string, number>;
  lookups: Pick<
    CorporationLookups,
    | "labourTightnessByState"
    | "labourDemandWageIndexByState"
    | "preset"
    | "hardwareInputReliefStartTurn"
    | "eraUnitScale"
    | "stateResourceCapacityByState"
    | "statePriceRatioByState"
    | "reachablePriceRatioByCountry"
    | "priceRatioByCommodity"
    | "activeDisasterEffectsByState"
    | "recessionCapacityFactorByCountry"
    | "rawWorkforceSkillByState"
    | "politicalBoardByState"
    | "stateMetricsByState"
    | "extractionCapacityUtilBySector"
    | "corporateEmbargoSuppression"
    | "embargoTradeExposureEnabled"
    | "eraYear"
    | "politicalBaseModifiersByState"
    | "regionalConditionMarginByState"
    | "stateOwnershipConcentrationByCountry"
    | "energyTransition"
    | "automationPolicyByCountry"
    | "legacyTechStartingYear"
    | "legacyTechMode"
  > &
    Partial<
      Pick<
        CorporationLookups,
        | "exchangeRatesByCurrency"
        | "econWorkerScaleByCountry"
        | "conglomerateScopeByCorpId"
        | "smallMarketRunningCostDiscountByState"
      >
    >;
};

/** Per-commodity rate scaling for one plant's recipe. */
export function scaledCommodityRates(
  rates: Partial<Record<CommodityType, number>>,
  factors: Record<string, number>,
  multiplier = 1
) {
  if (multiplier === 1 && !Object.keys(rates).some((commodity) => (factors[commodity] ?? 1) !== 1))
    return rates;
  // One pass, no entry array and no second object: this runs twice per plant.
  const scaled: Partial<Record<CommodityType, number>> = {};
  for (const [commodity, rate] of Object.entries(rates))
    scaled[commodity as CommodityType] = rate! * (factors[commodity] ?? 1) * multiplier;
  return scaled;
}

function cachedCommodityEntries(
  rates: Partial<Record<CommodityType, number>>,
  cache?: WeakMap<object, [string, number][]>
): [string, number][] {
  if (!cache) return Object.entries(rates);
  let entries = cache.get(rates);
  if (!entries) {
    entries = Object.entries(rates);
    cache.set(rates, entries);
  }
  return entries;
}

/** Membership test for the catalogue, so a plant's commodity lookup is O(1). */
const COMMODITY_TYPE_SET: ReadonlySet<string> = new Set<string>(COMMODITY_TYPES);

/** The catalogue entry for a plant's recipe key, or a loud failure. */
export function producerCommodity(key: string): CommodityType {
  if (!COMMODITY_TYPE_SET.has(key)) throw new Error("Unrecognized producer commodity");
  return key as CommodityType;
}

/**
 * The commodities a plant's plan touches: both recipe legs plus anything it
 * still holds as sellable stock.
 */
export function producerRecipeCommodities(
  recipe: {
    supply: Partial<Record<CommodityType, number>>;
    demand: Partial<Record<CommodityType, number>>;
  },
  sector: Pick<CorporateSector, "producerInventory">
): Set<string> {
  const commodities = new Set<string>(Object.keys(recipe.supply));
  for (const commodity of Object.keys(recipe.demand)) commodities.add(commodity);
  for (const stock of sector.producerInventory?.outputStock ?? [])
    if (stock.units > 0) commodities.add(stock.commodity);
  return commodities;
}

type CommodityRates = Partial<Record<CommodityType, number>>;
type MarketBase = { book: string; ratio: number; referenceUnitPrice: number; cleared?: number };
type ProducerMarkets = Map<
  CommodityType,
  { book: string; referenceUnitPrice: number; maximumInputUnitPrice: number }
>;
type WalletRecipients = {
  market?: LocationMarket;
  scopes: ProducerWalletScope[];
  labourId: string;
  operatingId: string;
};

type RecipeRates = {
  resourceSupply: CommodityRates;
  byTech: WeakMap<object, RecipeTechVariant>;
  neutralRates?: RecipeTechVariant;
};

type LocationMarket = {
  marketBases: Map<CommodityType, MarketBase>;
  quotes: Map<RecipePolicyVariant, RecipeMarket>;
};

type RecipeTechVariant = {
  supply: CommodityRates;
  inputYieldSupply: CommodityRates;
  outputYield: number;
  byPolicy: Map<number, RecipePolicyVariant>;
};

type RecipeMarket = {
  headroom: number;
  prices: ProducerMarkets;
  physical?: ReturnType<typeof producerPlanInputs>;
  country?: ReturnType<typeof producerPlanInputs>;
};

type RecipePolicyVariant = {
  demand: CommodityRates;
  normalizedRecipe?: ReturnType<typeof producerRecipe>;
};

const EMPTY_OUTPUT_STOCK = Object.freeze([]);
const EMPTY_OUTPUT_HISTORY: Readonly<Record<string, number>> = Object.freeze({});

function resourceSupplySignature(
  supply: CommodityRates,
  resources: Partial<Record<ExtractableResource, number>>
): number {
  // Resource capacity filters the recipe by availability; its amount constrains the run separately.
  let signature = 0;
  for (let i = 0; i < EXTRACTABLE_RESOURCES.length; i++) {
    const resource = EXTRACTABLE_RESOURCES[i];
    if ((supply[resource] ?? 0) > 0 && (resources?.[resource] ?? 0) <= 0) signature |= 1 << i;
  }
  return signature;
}

function prepareStrategyRecipe(
  env: ProducerPhysicalEnv,
  sector: CorporateSector,
  sharedCache: SectorTurnSharedCache | undefined,
  consumerShare: number,
  rebalanceShare: number
) {
  const { lookups, currentTurn } = env;
  const strategyRates =
    sharedCache?.strategyRatesFor(sector, currentTurn, env.advertisingInput === true) ??
    getEffectiveStrategyRates(
      sector.sectorType,
      sector.strategyId ?? "standard",
      sector.transitionFromStrategyId,
      sector.transitionStartTurn,
      currentTurn,
      lookups.preset,
      lookups.hardwareInputReliefStartTurn,
      { advertisingInput: env.advertisingInput === true }
    );
  // A store makes nothing; its capacity is sized against a fixed goods mix.
  const baseRates =
    sector.sectorType === "retail"
      ? { ...strategyRates, supply: { ...STORE_THROUGHPUT_BASIS } }
      : strategyRates;
  const precursorRecipe =
    consumerShare > 0
      ? {
          ...baseRates,
          demand: applyPrecursorRecipePull(sector.sectorType, baseRates.demand, consumerShare),
        }
      : baseRates;
  const recipe =
    rebalanceShare > 0
      ? {
          ...precursorRecipe,
          demand: applyExtractionIntensityRebalance(
            sector.sectorType,
            precursorRecipe.demand,
            rebalanceShare,
            precursorRecipe.supply
          ),
        }
      : precursorRecipe;
  const outputRateValueBasis = Object.values(recipe.supply).reduce<number>(
    (sum, value) => sum + (value ?? 0),
    0
  );
  const recipeInputShare = Object.values(recipe.demand).reduce<number>(
    (sum, v) => sum + (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0),
    0
  );
  const baseRecipe = producerRecipe({ ...recipe, eraUnitScale: lookups.eraUnitScale });
  return {
    recipe,
    outputRateValueBasis,
    recipeInputShare,
    baseRecipe,
    byAvailability: new Map<number, RecipeRates>(),
  };
}

/** Recipe and quote caches use one turn's rules and market inputs. */
export function createProducerPhysicalScratch(
  policyByCountry?: ProducerPhysicalEnv["lookups"]["automationPolicyByCountry"],
  payrollRates?: ReturnType<typeof createSectorPayrollRates>
) {
  return {
    strategyRatesCache: new Map<string, Map<string, ReturnType<typeof prepareStrategyRecipe>>>(),
    stateMarkets: new Map<string, Map<string, LocationMarket>>(),
    payrollRates,
    rateEntriesCache: new WeakMap<object, [string, number][]>(),
    walletRecipients: new Map<
      string,
      Map<string, Map<string, Map<CurrencyCode, WalletRecipients>>>
    >(),
    commodityScratch: new Set<string>(),
    automationFor: policyByCountry ? createSectorAutomationResolver(policyByCountry) : undefined,
    stateMetricMargins: new Map() as Parameters<typeof stateMarginCacheFor>[0],
    consumerShare: undefined as number | undefined,
    rebalanceShare: undefined as number | undefined,
    societyPressures: undefined as boolean | undefined,
  };
}

/**
 * Price choices and last turn's sell-through never determine physical capacity.
 * Demand and affordability constrain the prepared work inside funded settlement.
 */
export function prepareProducerPhysicalSector(input: {
  worldEpoch: string;
  env: ProducerPhysicalEnv;
  corporation: Corporation;
  internalSupplyPolicy?: InternalSupplyPolicy;
  sector: CorporateSector;
  sectorId?: string;
  corpId?: string;
  sharedCache?: SectorTurnSharedCache;
  /** One buyer policy, shared across sectors; supplied by the world host. */
  inputPriceHeadroom: number;
  /** Shared era prices for this preparation call; site price ratios remain local. */
  basePrices?: Readonly<Record<CommodityType, number>>;
  resolvedTechEffects?: ReturnType<typeof getSectorTechEffectsForYear>;
  scratch?: Partial<ReturnType<typeof createProducerPhysicalScratch>>;
  wagesEnabledLabour?: ProducerPhysicalEnv["labour"];
  countryBook?: boolean;
}) {
  const { env, corporation: corp, sector, sharedCache } = input;
  const scratch = input.scratch;
  const sectorId = input.sectorId ?? sectorIdHex(sector._id);
  const { lookups, currentTurn, currentYear } = env;
  // The last settled receipt steers this run, even when missed turns sit between.
  const openingTurn =
    env.producerOpeningTurnsBySector?.get(sectorId) ?? env.producerOpeningTurn ?? currentTurn - 1;
  const countryId = sector.countryId ?? corp.countryId;
  const currency = resolveSectorHostCurrencyCode(sector, corp);
  if (!countryId || !currency) throw new Error("Producer location requires a reconciled currency");
  if (!Number.isFinite(input.inputPriceHeadroom) || input.inputPriceHeadroom <= 0)
    throw new Error("Invalid producer input price headroom");
  const walletWorld =
    scratch?.walletRecipients &&
    turnCacheEntry(scratch.walletRecipients, input.worldEpoch, () => new Map());
  const walletCountry = walletWorld && turnCacheEntry(walletWorld, countryId, () => new Map());
  const walletState =
    walletCountry && turnCacheEntry(walletCountry, sector.stateId, () => new Map());
  let recipients = walletState?.get(currency);
  if (!recipients) {
    const household: ProducerWalletScope = {
      kind: "households",
      countryId,
      stateId: sector.stateId,
      currency,
    };
    const operating = { ...household, kind: "operatingPayee" as const };
    recipients = {
      scopes: [household, operating],
      labourId: producerWalletId(input.worldEpoch, household),
      operatingId: producerWalletId(input.worldEpoch, operating),
    };
    walletState?.set(currency, recipients);
  }
  const labour =
    sharedCache?.labourProductionFor(sector, countryId, sectorId) ??
    resolveSectorLabourProductionEffects(
      env.labour,
      sector,
      lookups.labourTightnessByState.get(sector.stateId),
      lookups.labourDemandWageIndexByState?.get(sector.stateId),
      countryId,
      sectorId
    );
  const operatingType = sector.sectorType;
  const transitionTech =
    input.resolvedTechEffects ??
    withEnergyTransition(
      env.techTreesEnabled && currentYear != null
        ? withSunsetPenalty(
            getSectorTechEffectsForYear(
              corp,
              sector.sectorType,
              currentYear,
              legacyTechContextFromLookups(lookups)
            ),
            operatingType,
            sector.strategyId,
            currentYear
          )
        : NEUTRAL_TECH_EFFECTS,
      lookups.energyTransition,
      sector,
      operatingType,
      currentYear
    );
  // Automation levies are paid to the treasury at settlement, not folded into input rates.
  const tech = transitionTech;
  const cacheableStrategy =
    !sector.transitionFromStrategyId ||
    sector.transitionStartTurn == null ||
    currentTurn - sector.transitionStartTurn >= STRATEGY_TRANSITION_TURNS;
  const strategyId = sector.strategyId ?? "standard";
  let strategyGroup = cacheableStrategy
    ? scratch?.strategyRatesCache?.get(operatingType)
    : undefined;
  if (cacheableStrategy && scratch?.strategyRatesCache && !strategyGroup) {
    strategyGroup = new Map();
    scratch.strategyRatesCache.set(operatingType, strategyGroup);
  }
  // Consumer-driven economy: add genuine precursor pull-through without
  // cannibalizing existing inputs or eroding gross margins. Invariant per turn.
  let consumerShare = scratch?.consumerShare;
  if (consumerShare === undefined) {
    consumerShare =
      (env.consumerEconomyStage ?? 0) >= 1
        ? consumerEconomyShare(env.consumerEconomyStage, env.consumerEconomyStartTurn, currentTurn)
        : 0;
    if (scratch) scratch.consumerShare = consumerShare;
  }
  let rebalanceShare = scratch?.rebalanceShare;
  if (rebalanceShare === undefined) {
    rebalanceShare =
      (env.extractionRebalanceStage ?? 0) >= 1
        ? extractionRebalanceShare(
            env.extractionRebalanceStage,
            env.extractionRebalanceStartTurn,
            currentTurn
          )
        : 0;
    if (scratch) scratch.rebalanceShare = rebalanceShare;
  }
  let strategy = strategyGroup?.get(strategyId);
  if (!strategy) {
    strategy = prepareStrategyRecipe(env, sector, sharedCache, consumerShare, rebalanceShare);
    strategyGroup?.set(strategyId, strategy);
  }
  const { recipe, outputRateValueBasis, recipeInputShare, baseRecipe } = strategy;
  if (sector.transitionFromStrategyId && sector.retoolRescaleApplied !== true)
    throw new Error("Retooling requires a reconciled owned-unit basis");
  const resources =
    operatingType === "extraction"
      ? lookups.stateResourceCapacityByState.get(sector.stateId)
      : undefined;
  if (
    operatingType === "extraction" &&
    resources === undefined &&
    !lookups.stateResourceCapacityByState.has(sector.stateId)
  )
    throw new Error("Extraction requires a reconciled resource opening");
  // Uncapped sites use the original supply object, even when every
  // resource in a capped recipe would also be available.
  const resourceSignature = resources ? resourceSupplySignature(recipe.supply, resources) : -1;
  // The recipe variant already identifies the strategy, resource mix,
  // technology and policy. Share one quote index per local market.
  let rates: RecipeRates | undefined;
  let location: LocationMarket | undefined;
  if (cacheableStrategy && scratch?.stateMarkets && strategyGroup) {
    rates = strategy.byAvailability.get(resourceSignature);
    if (!rates) {
      rates = {
        resourceSupply: resources
          ? applyExtractionResourceCapacityToSupply(operatingType, recipe.supply, resources)
          : recipe.supply,
        byTech: new WeakMap(),
      };
      strategy.byAvailability.set(resourceSignature, rates);
    }
    location = recipients.market;
    if (!location) {
      const countryMarkets = turnCacheEntry(scratch.stateMarkets, countryId, () => new Map());
      location = countryMarkets.get(sector.stateId);
      if (!location) {
        location = { marketBases: new Map(), quotes: new Map() };
        countryMarkets.set(sector.stateId, location);
      }
      recipients.market = location;
    }
  }
  let techVariant = rates?.byTech.get(tech);
  // Plants can have different research and payroll effects while using the
  // same recipe. Only the multipliers on this recipe's commodities feed the
  // rate and quote caches. Keep policy, location and stock checks below.
  const neutralRatesForRecipe =
    !techVariant &&
    rates &&
    !cachedCommodityEntries(recipe.supply, scratch?.rateEntriesCache).some(
      ([key]) => (tech.outputRateMult[key] ?? 1) !== 1
    ) &&
    !cachedCommodityEntries(recipe.demand, scratch?.rateEntriesCache).some(
      ([key]) => (tech.inputRateMult[key] ?? 1) !== 1
    )
      ? rates
      : undefined;
  if (neutralRatesForRecipe?.neutralRates) {
    techVariant = neutralRatesForRecipe.neutralRates;
    neutralRatesForRecipe.byTech.set(tech, techVariant);
  }
  if (!techVariant) {
    const resourceSupply =
      rates?.resourceSupply ??
      (resources
        ? applyExtractionResourceCapacityToSupply(operatingType, recipe.supply, resources)
        : recipe.supply);
    const supply = scaledCommodityRates(resourceSupply, tech.outputRateMult);
    const unitYield = cachedCommodityEntries(supply, scratch?.rateEntriesCache).reduce(
      (sum, [commodity, rate]) => sum + rate / COMMODITY_BASE_PRICES[commodity as CommodityType],
      0
    );
    techVariant = {
      supply,
      // Materials use the full recipe even when local resources constrain output.
      inputYieldSupply:
        resourceSupply === recipe.supply
          ? supply
          : scaledCommodityRates(recipe.supply, tech.outputRateMult),
      outputYield: (unitYield * lookups.eraUnitScale) / outputRateValueBasis,
      byPolicy: new Map(),
    };
    rates?.byTech.set(tech, techVariant);
    if (neutralRatesForRecipe) neutralRatesForRecipe.neutralRates = techVariant;
  }
  const { supply, inputYieldSupply, outputYield } = techVariant;
  const policyLevel = trendProductionPolicy(
    sector.productionPolicyLevel ?? 0,
    sector.productionPolicy ?? 0
  );
  const policyOutput = getOutputMultiplier(policyLevel);
  let variant = techVariant.byPolicy.get(policyLevel);
  if (!variant) {
    variant = {
      demand: scaledCommodityRates(
        recipe.demand,
        tech.inputRateMult,
        getInputMultiplier(policyLevel) / policyOutput
      ),
    };
    techVariant.byPolicy.set(policyLevel, variant);
  }
  const { demand } = variant;
  const outputStock = sector.producerInventory?.outputStock ?? EMPTY_OUTPUT_STOCK;
  let cacheableMarkets = location !== undefined;
  let hasCountryStock = false;
  for (const stock of outputStock) {
    if (stock.book.startsWith("country:")) hasCountryStock = true;
    if (
      !(stock.units <= 0) &&
      !(stock.commodity in recipe.supply || stock.commodity in recipe.demand)
    )
      cacheableMarkets = false;
  }
  const outputRates = outputYield > 0 ? supply : recipe.supply;
  const marketBases = location?.marketBases;
  // Demand uses one headroom throughout a pass. A caller changing the
  // cap must rebuild both the quotes and the plan inputs based on them.
  const quotes = cacheableMarkets ? location?.quotes : undefined;
  let cachedMarket = quotes?.get(variant);
  if (cachedMarket?.headroom !== input.inputPriceHeadroom) cachedMarket = undefined;
  let markets = cachedMarket?.prices;
  if (!markets) {
    const prices = input.basePrices ?? eraScaledBasePrices(lookups.eraUnitScale);
    const marketBaseFor = (commodity: CommodityType): MarketBase => {
      const cached = marketBases?.get(commodity);
      if (cached) return cached;
      const stateRatio = lookups.statePriceRatioByState?.get(sector.stateId)?.get(commodity);
      const ratio =
        (commodityBookScope(commodity) === "state"
          ? stateRatio
          : (lookups.reachablePriceRatioByCountry?.get(countryId)?.get(commodity) ?? stateRatio)) ??
        lookups.priceRatioByCommodity.get(commodity) ??
        1;
      const base = {
        book: isStateScopedCommodity(commodity) ? `state:${sector.stateId}` : "world",
        ratio,
        referenceUnitPrice: prices[commodity] * ratio,
        cleared:
          (env.clearingReferenceStage ?? 0) >= 1
            ? env.lastClearingPriceByCommodity?.get(commodity)
            : undefined,
      };
      marketBases?.set(commodity, base);
      return base;
    };
    let expectedOutputValuePerAnchor = 0;
    for (const [key, rate] of cachedCommodityEntries(outputRates, scratch?.rateEntriesCache)) {
      if (typeof rate === "number" && rate > 0)
        expectedOutputValuePerAnchor += rate * marketBaseFor(producerCommodity(key)).ratio;
    }
    // Scale each rate before summing to preserve the bid cap's rounding.
    const totalDemandRate = cachedCommodityEntries(
      demand,
      scratch?.rateEntriesCache
    ).reduce<number>((sum, [, r]) => sum + (typeof r === "number" && r > 0 ? r : 0), 0);
    const commodities = scratch?.commodityScratch ?? new Set<string>();
    commodities.clear();
    for (const commodity in recipe.supply) commodities.add(commodity);
    for (const commodity in recipe.demand) commodities.add(commodity);
    for (const stock of outputStock) if (stock.units > 0) commodities.add(stock.commodity);
    markets = new Map();
    for (const key of commodities) {
      const commodity = producerCommodity(key);
      const marketBase = marketBaseFor(commodity);
      const inputRate = demand[commodity] ?? 0;
      const economicCapUnitPrice =
        inputRate > 0 && totalDemandRate > 0 && expectedOutputValuePerAnchor > 0
          ? prices[commodity] * ((expectedOutputValuePerAnchor * 0.85) / totalDemandRate)
          : undefined;
      markets.set(commodity, {
        book: marketBase.book,
        referenceUnitPrice: marketBase.referenceUnitPrice,
        maximumInputUnitPrice: producerInputBidLimit({
          referenceUnitPrice: marketBase.referenceUnitPrice,
          headroom: input.inputPriceHeadroom,
          clearingUnitPrice: marketBase.cleared,
          economicCapUnitPrice,
        }),
      });
    }
    if (quotes) {
      cachedMarket = { headroom: input.inputPriceHeadroom, prices: markets };
      quotes.set(variant, cachedMarket);
    }
  }
  const disasterEffects = lookups.activeDisasterEffectsByState.get(sector.stateId);
  const disaster =
    sharedCache?.disasterPenaltyFor(sector) ??
    (disasterEffects?.length
      ? computeDisasterPenaltySplit(
          disasterEffects,
          { sectorType: sector.sectorType, strategyId: sector.strategyId ?? null },
          currentTurn,
          true
        )
      : { marginPenalty: 0, productionPenalty: 0 });
  const normalizedRecipe =
    outputYield > 0 &&
    supply === recipe.supply &&
    demand === recipe.demand &&
    inputYieldSupply === recipe.supply
      ? baseRecipe
      : (variant.normalizedRecipe ??= producerRecipe({
          supply: outputRates,
          demand,
          eraUnitScale: lookups.eraUnitScale,
          outputRateValueBasis,
          ...(outputYield > 0 ? { inputYieldSupply } : {}),
        }));
  const inputRowKey = input.countryBook ? "country" : "physical";
  const planInputs =
    cachedMarket?.[inputRowKey] ??
    producerPlanInputs(
      normalizedRecipe,
      markets,
      input.countryBook ? (book, commodity) => shadowBook(book, commodity, countryId) : undefined
    );
  if (cachedMarket) cachedMarket[inputRowKey] = planInputs;
  const suspended =
    lookups.corporateEmbargoSuppression?.has(`${countryId}|${corp.countryId}`) === true &&
    lookups.embargoTradeExposureEnabled !== true;
  const prepared = prepareProducerSector({
    suspended,
    sectorIdHex: sectorId,
    corpId: input.corpId,
    worldEpoch: input.worldEpoch,
    turn: currentTurn,
    openingTurn,
    sector,
    outputStock: hasCountryStock
      ? remapProducerStockBooks(outputStock, (book) =>
          book.startsWith("country:") ? `state:${sector.stateId}` : book
        )
      : outputStock,
    normalizedRecipe,
    markets,
    planInputs,
    outputMultiplier: 0,
    operatingRecipeRatio:
      (sector.retoolRescaleApplied === true && sector.transitionFromStrategyId
        ? retoolOperatingCapacityRatio({ ...sector, currentTurn })
        : 1) *
      (operatingType === "extraction" && rebalanceShare > 0
        ? effectiveExtractionSupplyScale(
            recipe.supply,
            rebalanceShare,
            env.extractionCapacityRebased === true ||
              sector.extractionRebalanceBasisAppliedTurn != null
          )
        : 1),
    recessionCapacityFactor:
      (lookups.recessionCapacityFactorByCountry?.get(countryId) ?? 1) *
      (1 -
        (idleRetireActive(
          env.idleRetireStage,
          currentTurn,
          env.transitionFirstFundedTurn,
          inTransitionWindow
        )
          ? idleRetireSectorShare(sector, currentTurn, {
              windowEndTurn:
                env.transitionFirstFundedTurn != null
                  ? env.transitionFirstFundedTurn + TRANSITION_WINDOW_TURNS
                  : undefined,
              isNpc: corp.ceoType === "npp",
              captive: (env.captiveDeliveryStage ?? 0) >= 1,
            })
          : 0)),
    labourCost: 0,
    otherOperatingCost: 0,
    labourRecipientAccountId: recipients.labourId,
    operatingRecipientAccountId: recipients.operatingId,
    wholePlants: env.wholePlants === true,
  });
  const { plan } = prepared;
  const pricing = input.internalSupplyPolicy ?? corp.internalSupplyPolicy;
  if (pricing?.transferPricing && pricing.transferPricing !== "free") {
    plan.internalTransferPricing = { mode: pricing.transferPricing, discount: pricing.discount };
  }
  // captiveMarketValue only values opted-in accounts. Everything except Free
  // opts in; explicitly-priced accounts are filtered out at booking and keep
  // their own entries.
  if (pricing?.transferPricing !== "free") plan.ownSiteMarketValue = true;
  if (sector.sellOutsideFirst === true) plan.sellOutsideFirst = true;
  const last = sector.producerSettlement;
  const current = last && last.turn === openingTurn ? last : null;
  const stockCover = (env.stockCoverTurns ?? 0) > 0;
  const shortageAskStage = env.shortageAskStage ?? 0;
  if (stockCover) plan.recentSoldUnits = current?.soldUnits ?? 0;
  const products = current?.products;
  const singleOutput = plan.outputs.length === 1 ? plan.outputs[0] : undefined;
  const singleProduct = products?.length === 1 ? products[0] : undefined;
  const useSingleSales =
    stockCover &&
    singleOutput &&
    singleProduct &&
    singleOutput.commodity === singleProduct.commodity &&
    singleProduct.book === singleOutput.book;
  if (useSingleSales)
    plan.recentSoldUnits = singleProduct.deliveredUnits ?? singleProduct.soldUnits ?? 0;
  const recentSoldByOutput: Record<string, number> | undefined =
    stockCover && products?.length && !useSingleSales ? {} : undefined;
  const recentAskByOutput: Record<string, number> | undefined =
    stockCover && shortageAskStage >= 2 && products?.length ? {} : undefined;
  const askBracketByOutput:
    Record<string, NonNullable<typeof plan.askBracketByOutput>[string]> | undefined = current
    ?.products?.length
    ? {}
    : undefined;
  const advertising =
    stockCover && shortageAskStage >= 1
      ? plan.outputs.find((output) => output.commodity === "advertising")
      : undefined;
  let advertisingOffered = 0;
  let advertisingFound = false;
  for (const product of products ?? EMPTY_OUTPUT_STOCK) {
    if (
      advertising &&
      !advertisingFound &&
      product.commodity === advertising.commodity &&
      product.book === advertising.book
    ) {
      advertisingOffered = product.offeredUnits ?? 0;
      advertisingFound = true;
    }
    const book = input.countryBook
      ? shadowBook(product.book, product.commodity, countryId)
      : product.book;
    // Stock history uses the original market. A bracket can reuse its
    // key unless the shadow market moved that product to a country book.
    const key = `${product.commodity}|${product.book}`;
    const soldUnits = product.deliveredUnits ?? product.soldUnits ?? 0;
    if (recentSoldByOutput) recentSoldByOutput[key] = soldUnits;
    if (typeof product.askingUnitPrice === "number" && product.askingUnitPrice > 0) {
      if (recentAskByOutput) recentAskByOutput[key] = product.askingUnitPrice;
      if (askBracketByOutput)
        askBracketByOutput[book === product.book ? key : `${product.commodity}|${book}`] = {
          ask: product.askingUnitPrice,
          soldUnits,
          offeredUnits: product.offeredUnits ?? 0,
          ...(product.askBracket ? { bracket: product.askBracket } : {}),
        };
    }
  }
  if (stockCover && products && !useSingleSales)
    plan.recentSoldByOutput = recentSoldByOutput ?? EMPTY_OUTPUT_HISTORY;
  if (stockCover && shortageAskStage >= 2 && products)
    plan.recentAskByOutput = recentAskByOutput ?? EMPTY_OUTPUT_HISTORY;
  if (askBracketByOutput) plan.askBracketByOutput = askBracketByOutput;
  if (advertising)
    plan.recentOfferedByOutput = {
      [`${advertising.commodity}|${advertising.book}`]: advertisingOffered,
    };
  // Cost-plus asks price off last run's full operating cost per unit made.
  if (plan.outputs.some((output) => output.policy.kind === "costPlus")) {
    const last = sector.producerSettlement;
    if (last && last.turn === openingTurn) {
      const pnl = sector.plantsPnl;
      const rawHostRate = lookups.exchangeRatesByCurrency?.get(currency) ?? 1;
      const hostRate = Number.isFinite(rawHostRate) && rawHostRate > 0 ? rawHostRate : 1;
      const dailyToAnchorTurn = 1 / (TURNS_PER_DAY * hostRate);
      const extraFixedCost =
        pnl && pnl.source === "funded" && pnl.turn === openingTurn
          ? (Math.max(0, pnl.managementOverhead ?? 0) +
              Math.max(0, pnl.dominanceCost ?? 0) +
              Math.max(0, pnl.compliance ?? 0) +
              Math.max(
                0,
                -(pnl.revenueEffects ?? []).reduce(
                  (sum, line) => sum + (Number.isFinite(line.amount) ? line.amount : 0),
                  0
                )
              )) *
            dailyToAnchorTurn
          : 0;
      const costs = costPlusUnitCosts({
        receipt: last,
        extraFixedCost,
        outputs: plan.outputs,
      });
      if (Object.keys(costs).length) plan.costPlusUnitCostByOutput = costs;
    }
  }
  const nominalDaily = plan.capacityUnits * TURNS_PER_DAY * baseRecipe.nominalAnchorPerCapacityUnit;
  // Output follows price: last turn's own settled receipt sets this turn's run.
  const priorReceipt = sector.producerSettlement;
  const lowUse = (env.lowUseCostStage ?? 0) >= 1;
  const runFloor = lowUse ? LOW_USE_RUN_FLOOR : OUTPUT_RUN_FLOOR;
  const settledLast = priorReceipt && priorReceipt.turn === openingTurn ? priorReceipt : null;
  // Last turn's realized prices and sell-through let this run borrow against its own sales.
  const unitRevenue = expectedUnitRevenue(
    plan.outputs,
    (settledLast as { products?: SalesAdvanceLine[] } | null)?.products
  );
  if (unitRevenue > 0) plan.expectedUnitRevenue = unitRevenue;
  // Failed restart probes in a row, so a plant whose probes keep losing stops.
  const probeFailures = (settledLast as { restartProbeFailures?: number } | null)
    ?.restartProbeFailures;
  if (env.restartProbes && probeFailures != null && probeFailures > 0)
    plan.restartProbeFailures = probeFailures;
  // Leftover stock of lines the recipe no longer makes is still sold, but does not steer the run.
  let liveLast = settledLast;
  if (
    settledLast?.products?.some(
      (product) =>
        !plan.outputs.some((o) => o.unitsPerOutput > 0 && o.commodity === product.commodity)
    )
  ) {
    const liveCommodities = new Set<string>();
    for (const output of plan.outputs)
      if (output.unitsPerOutput > 0) liveCommodities.add(output.commodity);
    liveLast = liveLineReceipt(settledLast, liveCommodities);
  }
  const captiveReceipt =
    liveLast && (env.captiveDeliveryStage ?? 0) >= 1 ? captivePlanningReceipt(liveLast) : null;
  const lastReceipt = captiveReceipt ?? liveLast;
  const runPlan = (env.runPlanStage ?? 0) >= 1;
  const soldOutGrowth = (receipt: typeof lastReceipt) =>
    (env.shortageGrowthStage ?? 0) >= 1
      ? shortageGrowth(
          plantPressure(
            (receipt as { products?: Parameters<typeof plantPressure>[0] } | null)?.products,
            env.pressureByBook
          )
        )
      : undefined;
  const planRun = (receipt: typeof lastReceipt) =>
    runPlan
      ? planRecoveryRunShare(receipt, {
          floor: runFloor,
          soldOutGrowth: soldOutGrowth(receipt),
          demandPlan: (env.demandPlanStage ?? 0) >= 1,
          ...((env.runPlanStage ?? 0) >= 2
            ? { stockCoverTurns: Math.max(1, env.stockCoverTurns ?? 1) }
            : {}),
          ...((env.runPlanStage ?? 0) >= 3 ? { lossCutBelowSales: true } : {}),
          ...(consumerShare > 0 ? { resilientProfitability: true } : {}),
        })
      : (env.demandPlanStage ?? 0) >= 1
        ? demandPlanRunShare(receipt, runFloor, soldOutGrowth(receipt))
        : nextRunShare(receipt, runFloor);
  const summedRunShare = planRun(lastReceipt);
  // A multi-product plant runs at the highest line plan that pays, not at the plan its summed lines read.
  // Stage 2 weighs the run against its marginal cost: idle upkeep is owed at any run.
  const jointMarginal = (env.jointRunStage ?? 0) >= 2;
  // Joint planning only considers line runs above the plant plan, capped at one.
  const unpacedRunShare =
    summedRunShare !== 1 &&
    (env.jointRunStage ?? 0) >= 1 &&
    lastReceipt &&
    (lastReceipt.products?.length ?? 0) > 1 &&
    (lastReceipt.producedUnits ?? 0) > 0
      ? jointRunShare(
          summedRunShare,
          lastReceipt,
          lineSlices(
            lastReceipt,
            (env.captiveDeliveryStage ?? 0) >= 1,
            jointMarginal,
            consumerShare > 0 || (env.jointValueCostStage ?? 0) >= 1
          ),
          (line) => planRun(line.receipt),
          jointMarginal
        )
      : summedRunShare;
  // A plant that supplies its own company plans at least that company's demand for the good,
  // unless it lost money and left output unsold; then its sister sites buy the shortfall.
  const ownDemandFloor =
    captiveReceipt && !lossWithUnsoldOutput(liveLast)
      ? ownDemandRunShare(captiveReceipt, planBaseRunShare(captiveReceipt, runFloor))
      : 0;
  const plannedRunShare = Math.max(unpacedRunShare, ownDemandFloor);
  // A plan that reads a glut sheds at most runPaceDrop of its run a turn; the workforce persists.
  const normalRunShare = pacedRunShare(
    plannedRunShare,
    lastReceipt,
    env.runPaceDrop ?? 0,
    runFloor,
    runPlan
  );
  // A store always plans its full run. Its sell-through reads resale against
  // capacity, so cutting the run on it would shrink the capacity that decides
  // how much household spending reaches the state's stores, cutting resale and
  // the next run in turn. The settlement bills a store only for the share its
  // sales used, so a full plan costs nothing extra.
  const isStore = sector.sectorType === "retail" && plan.store != null;
  const baseRunShare = isStore
    ? 1
    : operatingType === "extraction" &&
        lookups.preset === "2027-default" &&
        (env.runPlanStage ?? 0) >= 3
      ? stockBackedExtractionRunShare({
          runShare: normalRunShare,
          minimumRunShare: Math.max(runFloor, ownDemandFloor),
          prior: settledLast?.worldEpoch === input.worldEpoch ? settledLast : null,
          outputStock: plan.outputStock,
          allowPartialStock: !recipe.isTransitioning,
        })
      : normalRunShare;
  const runShare = applyStockpileRunOverride({
    normalRunShare: baseRunShare,
    runFullToStockpile: sector.runFullToStockpile,
    hasStorableOutput: plan.outputs.some((output) => output.storable),
  });
  if ((env.demandPlanStage ?? 0) >= 1 || runPlan) plan.plannedRunShare = runShare;
  if (runPlan) plan.priorGlutTurns = glutTurnsThrough(lastReceipt);
  // Wages and site running costs follow the line the plant runs: idle lines
  // employ no one (their workers count as unemployed) and idle capacity pays
  // cold upkeep only.
  const runningFraction = plan.activeFraction * runShare;
  const automation = scratch?.automationFor?.(countryId);
  const politicalBoard = lookups.politicalBoardByState?.get(sector.stateId);
  let societyPressures = scratch?.societyPressures;
  if (societyPressures === undefined) {
    societyPressures = presetUsesSocietyPressures(lookups.preset);
    if (scratch) scratch.societyPressures = societyPressures;
  }
  const crewFactor = operatingCrewFactor(sector, currentTurn, societyPressures);
  const headcount = resolveSectorHeadcount({
    revenue: nominalDaily * runningFraction,
    stateId: sector.stateId,
    rawWorkforceSkillByState: lookups.rawWorkforceSkillByState,
    politicalBoard,
    staffingFactor: labour.staffingFactor,
    labourDemandByState: env.labourDemandByState,
    labourDemandWageIndexByState: env.labourDemandWageIndexByState,
    wageLevel: sector.wageLevel,
    labourPerUnitFactor: automation
      ? retainedLabourFactor(crewFactor, automation.crewRetention)
      : lawAdjustedLabourFactor(crewFactor, lookups.automationPolicyByCountry, countryId),
    econWorkerScale: lookups.econWorkerScaleByCountry?.get(countryId),
  });
  const metrics = lookups.stateMetricsByState?.get(sector.stateId);
  const staffedShare =
    headcount.desiredWorkers > 0 ? headcount.workers / headcount.desiredWorkers : 0;
  const payrollBasis = (nominalDaily * runningFraction * staffedShare) / TURNS_PER_DAY;
  const payroll = resolveSectorPayroll({
    payrollRates: sharedCache?.payrollRates ?? scratch?.payrollRates,
    labour:
      input.wagesEnabledLabour ??
      (env.labour.wagesEnabled ? env.labour : { ...env.labour, wagesEnabled: true }),
    sector,
    sectorId,
    sectorCountryId: countryId,
    currentTurn,
    currentYear,
    explicitPlantCostsEnabled: true,
    hourlyRevenue: payrollBasis,
    grossMaintenance: payrollBasis,
    computedWorkers: headcount.workers,
    techLaborCostMultiplier: tech.laborCostMultiplier,
    employerWageCostMultiplier:
      automation?.wageCost ?? lawWageCostMultiplier(lookups.automationPolicyByCountry, countryId),
    wageIndexByState: env.wageIndexByState,
    automationIndexByState: env.automationIndexByState,
  });
  const extraction =
    operatingType === "extraction"
      ? activeCapacityConstraintFactor(
          lookups.extractionCapacityUtilBySector.get(sectorId)?.utilization ?? 0,
          plan.activeFraction
        )
      : 1;
  // Sector fit applies once to sales at settlement.
  const stateOwned = isStateOwned(corp);
  const politicalSoe = politicalBoard ? politicalSoeInputs(politicalBoard) : null;
  const soeMandate = stateOwned ? resolveSectorMandate(corp, sector) : null;
  const metricFacts = () => ({
    sectorType: operatingType,
    strategyId,
    transitionFromStrategyId: sector.transitionFromStrategyId,
    transitionProgress:
      sector.transitionFromStrategyId && sector.transitionStartTurn != null
        ? Math.min(
            1,
            Math.max(0, (currentTurn - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
          )
        : 0,
    stateMetrics: metrics ?? null,
    countryId,
    year: lookups.eraYear ?? null,
    politicalBaseModifiers: lookups.politicalBaseModifiersByState?.get(sector.stateId) ?? null,
  });
  const localMetrics =
    !sharedCache && scratch?.stateMetricMargins && !sector.transitionFromStrategyId
      ? stateMarginCacheFor(scratch.stateMetricMargins, sector.stateId, countryId, operatingType)
      : undefined;
  const regionalMetric = sharedCache
    ? sharedCache.stateMetricTotalsFor(sector, countryId, metricFacts)
    : localMetrics
      ? turnCacheEntry(localMetrics, strategyId, () =>
          computeStateMetricMarginTotals(metricFacts(), true)
        )
      : computeStateMetricMarginTotals(metricFacts(), true);
  const organisational = organisationalOutputFactor({
    regionalPp:
      regionalMetric.cappedTotal +
      (lookups.regionalConditionMarginByState?.get(sector.stateId) ?? 0),
    soeEfficiencyPp: stateOwned
      ? computeSoeEfficiencyPenalty({
          corruptionIndex:
            metrics?.governance?.corruptionIndex?.value ?? politicalSoe?.corruptionIndex ?? null,
          governmentTransparency:
            metrics?.governance?.governmentTransparency?.value ??
            politicalSoe?.governmentTransparency ??
            null,
          priceControlled: soeMandate?.priceControlled === true,
          employmentGuaranteed: soeMandate?.employmentGuaranteed === true,
          concentrationMultiplier: sociMultiplier(
            lookups.stateOwnershipConcentrationByCountry?.get(corp.countryOwnerId ?? "") ?? 0
          ),
        })
      : 0,
  });
  plan.outputMultiplier =
    runShare *
    organisational *
    labour.outputFactor *
    disasterProductionFactor(disaster.productionPenalty) *
    policyOutput *
    (outputYield / baseRecipe.unitsPerNominalAnchor) *
    extraction *
    plantThroughputMultiplier(sector, currentTurn, lookups.preset) *
    (stateOwned
      ? nationalizationProductivityFactor(
          sector.nationalizedAtTurn,
          currentTurn,
          sector.nationalizationTransitionMultiplier ?? 1
        )
      : 1);
  // Wage share stage: wages rise toward a share of last turn's value added (wageShareRules).
  // The labour stage sets that share from the state's unemployment, moving a step a turn.
  plan.labourCost =
    (env.wageShareTarget ?? 0) > 0
      ? wageShareLabourCost({
          baseLabourCost: payroll.sectorLaborCost,
          fullRunUnits: plan.capacityUnits * plan.activeFraction * plan.outputMultiplier,
          last: settledLast as WageShareReceipt | null,
          targetShare: env.labourWage
            ? labourLinkedWageShareTarget({
                unemploymentRate: metrics?.economic?.unemploymentRate?.value,
                last: settledLast as WageShareReceipt | null,
                params: env.labourWage,
                fallback: env.wageShareTarget ?? 0,
              })
            : (env.wageShareTarget ?? 0),
          surplusCap:
            consumerShare > 0
              ? Math.min(
                  env.wageShareSurplusCap ?? WAGE_SHARE_DEFAULT_SURPLUS_CAP,
                  RESILIENT_WAGE_SHARE_SURPLUS_CAP
                )
              : (env.wageShareSurplusCap ?? WAGE_SHARE_DEFAULT_SURPLUS_CAP),
        })
      : payroll.sectorLaborCost;
  const siteBills = standingProducerSiteBills({
    nominalHourlyCapacityValue: nominalDaily / TURNS_PER_DAY,
    activeFraction: runningFraction,
    financialPenaltyPercent: Math.max(0, -disaster.marginPenalty),
    coldUpkeepWaived:
      env.transitionFirstFundedTurn != null &&
      transitionReliefEligible(sector) &&
      inTransitionWindow(currentTurn, env.transitionFirstFundedTurn),
    coldShareOverride: lowUse
      ? sector.mothballed === true
        ? 0
        : LOW_USE_COLD_UPKEEP_FRACTION
      : undefined,
  });
  const scopeMultiplier = !stateOwned
    ? (lookups.conglomerateScopeByCorpId?.get(input.corpId ?? corp._id.toString())
        ?.runningCostMultiplier ?? 1)
    : 1;
  const smallMarketDiscount =
    !stateOwned && runningFraction > 0
      ? (lookups.smallMarketRunningCostDiscountByState?.get(sector.stateId) ?? 0)
      : 0;
  // Apply the regional saving to base running costs. Keep idle upkeep and the
  // separate industry-scope adjustment on their original basis.
  plan.otherOperatingCost =
    siteBills.running * scopeMultiplier -
    Math.max(0, siteBills.running - siteBills.idle) * smallMarketDiscount;
  // Cold upkeep alone: the floor the site bill keeps when short inputs cut the run.
  plan.idleOperatingCost = siteBills.idle;
  if ((corp.operatingReserveBalance ?? 0) > 0) {
    // Only the discounted upkeep is eligible; disaster charges stay outside the reserve.
    plan.reserveEligibleUpkeep = Math.min(
      plan.otherOperatingCost,
      siteBills.upkeep * scopeMultiplier -
        Math.max(0, siteBills.upkeep - siteBills.idle) * smallMarketDiscount
    );
  }
  if (!isStore) {
    const previousWear =
      priorReceipt?.worldEpoch === input.worldEpoch &&
      priorReceipt.turn <= openingTurn &&
      priorReceipt.overproductionMaintenance
        ? Math.max(
            0,
            priorReceipt.overproductionMaintenance.wear - (openingTurn - priorReceipt.turn)
          )
        : 0;
    if (previousWear > 0 || policyOutput > 1) {
      plan.overproductionMaintenance = {
        openingWear: previousWear,
        neutralOutput:
          (plan.capacityUnits * plan.activeFraction * plan.outputMultiplier) / policyOutput,
      };
    }
  }
  // Value active capacity at current market reference prices so nominal
  // circular-flow income stays aligned with current output prices instead of
  // silently eroding when prices move away from Turn-1 base prices.
  const activeRunUnits = plan.capacityUnits * plan.activeFraction;
  const activeOutputMarketValue = plan.outputs.reduce(
    (sum, o) => sum + activeRunUnits * o.unitsPerOutput * o.referenceUnitPrice,
    0
  );
  const activeInputMarketValue = plan.inputs.reduce((sum, inp) => {
    const ref = markets.get(inp.commodity as CommodityType)?.referenceUnitPrice ?? 0;
    return sum + activeRunUnits * inp.unitsPerOutput * ref;
  }, 0);
  const activeValueAddedAnchor =
    activeOutputMarketValue > 0
      ? Math.max(activeOutputMarketValue * 0.25, activeOutputMarketValue - activeInputMarketValue)
      : (nominalDaily / TURNS_PER_DAY) * plan.activeFraction * Math.max(0.25, 1 - recipeInputShare);
  // Payroll at baseline wageLevel 1.0, so voluntary above-base corporate wage
  // raises pass 100% into local household cash rather than being netted out.
  const wageLevelRatio =
    typeof sector.wageLevel === "number" &&
    Number.isFinite(sector.wageLevel) &&
    sector.wageLevel > 1
      ? sector.wageLevel
      : 1;
  const baselineLabourCost = payroll.sectorLaborCost / wageLevelRatio;
  if (input.countryBook) {
    for (const row of plan.outputs) row.book = shadowBook(row.book, row.commodity, countryId);
    plan.outputStock = remapProducerStockBooks(plan.outputStock, (book, commodity) =>
      shadowBook(book, commodity, countryId)
    );
    if (plan.costPlusUnitCostByOutput)
      plan.costPlusUnitCostByOutput = remapShadowLaneRecord(
        plan.costPlusUnitCostByOutput,
        countryId
      );
  }
  return {
    prepared,
    hostCurrency: currency,
    walletScopes: recipients.scopes,
    headcount,
    payroll,
    policyLevel,
    staffingFactor: labour.staffingFactor,
    techLaborCostMultiplier: tech.laborCostMultiplier,
    suspended,
    activeValueAddedAnchor,
    extractionCeilingFactor:
      operatingType === "extraction" && plan.activeFraction > 0 ? extraction : undefined,
    baselineLabourCost,
  };
}

/**
 * Freight and construction services trade on one book per country in the
 * funded market, so stock they carried over is stamped `country:<id>`. Plant
 * preparation knows only state and world books; read carried country-book stock back onto the plant's own
 * state book (the market maps it to the country book again).
 */
export function withStateBooks(sector: CorporateSector): CorporateSector {
  const inv = sector.producerInventory;
  return inv?.outputStock.some((r) => r.book.startsWith("country:"))
    ? remapStockToStateBooks(sector, inv)
    : sector;
}

function remapStockToStateBooks(
  sector: CorporateSector,
  inv: NonNullable<CorporateSector["producerInventory"]>
): CorporateSector {
  return {
    ...sector,
    producerInventory: {
      ...inv,
      outputStock: remapProducerStockBooks(inv.outputStock, (book) =>
        book.startsWith("country:") ? `state:${sector.stateId}` : book
      ),
    },
  };
}
