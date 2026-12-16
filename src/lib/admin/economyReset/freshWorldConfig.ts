/**
 * Game configuration a rebuilt economy starts from.
 *
 * The economy-only reset keeps the political world but rebuilds every company
 * and plant from the era seed. Those plants must meet the same configuration a
 * fresh bootstrap gives them: the fresh-world gameplay flags, and none of the
 * knobs that were staged onto the old economy to steer it. Every stage, glide,
 * governor bound and funded-market lever below describes the economy the reset
 * deletes, so it is unset here. Market mechanics that are not tied to one
 * economy's history are listed in FRESH_PLANTS_CONFIG_KEPT with the reason,
 * and freshWorldConfig.test.ts fails when a new staged knob is in neither list.
 */
import type { UpdateFilter } from "mongodb";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import {
  STALE_MARKET_MODE_STAMP_UNSET,
  STALE_PER_WORLD_GAME_CONFIG_UNSET,
} from "@/lib/admin/seed/coreGameConfigUpdate";
import { FRESH_WORLD_GAME_CONFIG_FLAGS } from "@/lib/seeds/reference/featureFlagDefaults";

/** Staged knobs that only ever steered the economy the reset deletes. */
export const FRESH_PLANTS_CONFIG_UNSET: Readonly<Record<string, "">> = Object.freeze({
  // Legacy market recovery ladder (price memory damping, margin trim relief,
  // service labour relief): patches for the old formula market.
  marketRecoveryStage: "",
  // Live rollback override for the plant build price scale; a fresh world uses
  // the code default.
  plantBuildPriceScale: "",
  // Launch-safety governor on the plants tier: cap, ramp and every glide field.
  // A rebuilt plants economy starts clean, with no deviation cap to glide off.
  marketGovernorCap: "",
  marketGovernorGlideTurns: "",
  marketGovernorGlideStartTurn: "",
  marketGovernorGlideMode: "",
  marketGovernorGlideFloor: "",
  // Launch guard references measured on the old market's valuation.
  marketGuardReferenceMcap: "",
  marketGuardReferenceFundamentalMcap: "",
  marketGuardReferenceTurn: "",
  marketGuardTrippedAt: "",
  // Funded producer market levers. They are set again, deliberately, by the
  // opening that moves the rebuilt economy onto the funded path.
  producerMarketLiveFromTurn: "",
  producerDemandPlanStage: "",
  // Demand curve stage, switched on deliberately.
  producerDemandCurveStage: "",
  // Staffing tightness counts jobseekers, switched on deliberately.
  labourStaffingSlackStage: "",
  producerSpilloverStage: "",
  producerOwnSitesFirstStage: "",
  // Own shipments first on owned freight, switched on deliberately.
  ownFreightFirstStage: "",
  producerSpilloverShare: "",
  producerPublicCarryStage: "",
  producerPublicCarryShare: "",
  // Soft price ceiling stage, switched on deliberately.
  producerSoftPriceCeilingStage: "",
  // Carry release stage, switched on deliberately.
  producerPublicCarryReleaseStage: "",
  producerRunPaceDrop: "",
  producerConversionPaceShare: "",
  producerHouseholdIncomeFloor: "",
  // Consumer-driven economy modular switches; all opt-in (default 0).
  producerConsumerEconomyStage: "",
  producerConsumerEconomyStartTurn: "",
  producerExtractionRebalanceStage: "",
  producerExtractionRebalanceStartTurn: "",
  producerExtractionCapacityRebasedTurn: "",
  capexLiveBomStage: "",
  capexLiveBomStartTurn: "",
  materialCapexStage: "",
  materialCapexStartTurn: "",
  producerJointValueCostStage: "",
  producerStateBudgetsStage: "",
  producerHouseholdBankDepositsStage: "",
  producerIncomeTiersStage: "",
  producerFloatIncomeStage: "",
  producerExternalConsumerStage: "",
  producerWholeUnitOrdersStage: "",
  producerPublicTransitStage: "",
  producerDemandScaleRampStage: "",
  producerDemandScaleRampPaused: "",
  producerDemandScaleRampMax: "",
  producerDemandScaleRampHoldTurns: "",
  producerDemandScaleRampPlateaus: "",
  producerDemandScaleRampConserveM2: "",
  producerDemandScaleRampMaxRise: "",
  producerDemandScaleRampMaxLead: "",
  producerDemandScaleRampGlideShare: "",
  producerStockCover: "",
  producerCreditRunTurns: "",
  producerCreditStuckTurns: "",
  producerClearingReferenceStage: "",
  producerFundedBookStage: "",
  producerNationalPublicDemandStage: "",
  producerPublicHomeFirstStage: "",
  producerPublicFairShareStage: "",
  producerProcurementSpillStage: "",
  producerProcurementSpillShare: "",
  producerWageShareStage: "",
  producerWageShareTarget: "",
  producerWageShareSurplusCap: "",
  producerLabourWageStage: "",
  producerLabourWageNaturalRate: "",
  producerLabourWageSlackRate: "",
  producerLabourWageMaxShare: "",
  producerLabourWageFloorShare: "",
  producerLabourWageStep: "",
  minimumWageLawStage: "",
  producerShortageGrowthStage: "",
  producerCaptiveDeliveryStage: "",
  producerJointRunStage: "",
  producerRunPlanStage: "",
  producerSalesAdvancePriceStage: "",
  producerZombieRestartStage: "",
  producerHouseholdIncomeSpendStage: "",
  producerHouseholdSavingsDrawShare: "",
  producerShortageAskStage: "",
  producerShortageAskMaxStep: "",
  producerSalesAdvanceRevenueShare: "",
  nppInsolvencyGraceTurns: "",
  producerAskBuyerTieStage: "",
  // Seller preference stage, switched on deliberately.
  producerSellerPreferenceStage: "",
  producerFundedRestartStage: "",
  nppShortageGrowthFinanceStage: "",
  nppGrowthPerProductFillStage: "",
  nppDividendAfterTaxStage: "",
  nppShortageGrowthFinanceCandidateLimit: "",
  nppShortageGrowthFinanceMaxPaybackTurns: "",
  nppShortageGrowthFinanceMaxExposureProfitTurns: "",
  producerIdleRetireStage: "",
  decommissionGrantShare: "",
  producerLowUseCostStage: "",
  fundedOverheadStage: "",
  fundedHeadcountStage: "",
  equityCashoutLimitsStage: "",
  fundedValuationStage: "",
  fundedValuationOwnSiteCreditStage: "",
  marketAdjustmentStage: "",
  wideEconomyStage: "",
  wideEconomyPricingStage: "",
  wideEconomySurplusStage: "",
  newHouseholdIncomeStage: "",
  householdSpendingPowerStage: "",
  householdSpendingPowerShare: "",
  householdSpendingPowerRampTurns: "",
  householdSpendingPowerStartTurn: "",
  // Retired store changeover schedule; a reset clears any value left from it.
  storeTransition: "",
});

/**
 * Staged knobs the reset keeps, and why. Each is a market mechanic that is
 * true of every plants economy, not a steer applied to the old one.
 */
export const FRESH_PLANTS_CONFIG_KEPT: Readonly<Record<string, string>> = Object.freeze({
  turnResilienceStage:
    "operator switch for how the turn runner recovers from failures, not an economy rule",
  commodityFixStage:
    "acts on the legacy warm-up turns only: it closes the formula-demand treadmill there; funded turns price by the funded rule (updateScarcityMultiplierFunded) regardless of the stage",
  strengthUpkeepStage: "plant strength upkeep is a standing cost rule",
  fiscalScaleStage:
    "the fiscal scale ties realistic government books to the funded economy of every plants world; the reset clears each budget's stored scale so it restarts from the rebuilt economy",
  groupSizeCostsStage: "management overhead and concentration rules on groups",
  soeSizeCostScale: "state-owned size cost rule",
  dominanceRunningCostScale: "running dominance cost rule",
  fundedRevenueEffects: "standing rule: fit, policy and event legs move sold revenue",
  fundedMonopolyCharge: "standing rule: monopoly charge cuts sold revenue",
  fundedDominanceCost: "standing rule: state dominance raises operating costs",
  honestBalanceSheetsStage: "debt counted in credit and share price",
  wholePlantsStage:
    "plants are whole units of capacity; a rebuilt economy keeps counting, building and wearing whole plants",
  managementOverheadPpPerDoubling: "management overhead rule",
  ceoSalaryVoteNetIncomeShare: "governance rule on CEO pay",
  commandEconomySecondEconomyTolerance: "era regime setting, rewritten per preset",
  producerTariffStage:
    "fresh-world flag (FRESH_WORLD_GAME_CONFIG_FLAGS): import tariffs are a standing trade rule of every plants economy",
  producerDemandFloorStage:
    "fresh-world flag (FRESH_WORLD_GAME_CONFIG_FLAGS): a rebuilt economy starts with almost no plants, so it needs the demand floor to have anything to build into",
  defenceBoardStage:
    "fresh-world flag (FRESH_WORLD_GAME_CONFIG_FLAGS): the defence requirements board is a standing procurement rule of every new world, not a steer on the old economy",
  producerShortageBuildFactor: "fresh-world setting written by the reset (FRESH_PLANTS_SETTINGS)",
  producerPriceMaxMove: "fresh-world setting written by the reset (FRESH_PLANTS_SETTINGS)",
  producerScarcityMaxMove: "fresh-world setting written by the reset (FRESH_PLANTS_SETTINGS)",
  producerPriceMaxMultiplier: "fresh-world setting written by the reset (FRESH_PLANTS_SETTINGS)",
  marketGovernorRampTurns:
    "fresh-world setting written by the reset (FRESH_PLANTS_SETTINGS): the legacy-to-plants ramp is complete",
  producerTransitionPackageEnabled:
    "switched off explicitly by FRESH_PLANTS_INTERVENTIONS_OFF: a rebuilt economy gets no transition package",
  producerMarketShadowEnabled:
    "telemetry switch; the shadow must keep running so the rebuilt economy can be classified for its opening",
  storeMarkup:
    "operator setting for the markup stores add on household purchases; a standing market rule of every economy",
  economyPauseUntilTurn:
    "scheduled economy-only pause window: it describes the rebuilt world, not the economy being deleted, so the fresh-world update must not clear it",
});

/**
 * Automatic market interventions switched off for a rebuilt economy. Each one
 * was added to steer the old market from outside: the launch guard steps the
 * market tier down on a valuation drop (the governor family), and the four
 * Markets Watch programmes have index funds quote equities and absorb unheld
 * sovereign paper and have NPPs founded into thin markets by rule. A fresh
 * plants economy runs on its own rules; an operator may switch any of these on
 * later as a deliberate decision.
 */
const FRESH_PLANTS_INTERVENTIONS_OFF = Object.freeze({
  marketGuardEnabled: false,
  equityLiquidityFacilityEnabled: false,
  indexFundBondLiquidityEnabled: false,
  nppMarketCoverageEnabled: false,
  nppFragileMarketSupplyEnabled: false,
  // No transition package: a rebuilt economy has no over-built class to land.
  producerTransitionPackageEnabled: false,
} as const satisfies Partial<GameConfig>);

/**
 * Funded-market settings a rebuilt economy starts with. A seeded world
 * starts far short of real demand: short plants build in a quarter of the
 * time, published prices move at most 4% a turn up to 3x while scarcity memory
 * moves at most 2.5% a turn, and the governor ramp finishes in one turn.
 * Unsetting the ramp falls back to a 240-turn default.
 */
const FRESH_PLANTS_SETTINGS = Object.freeze({
  producerShortageBuildFactor: 0.25,
  producerPriceMaxMove: 0.04,
  producerScarcityMaxMove: 0.025,
  producerPriceMaxMultiplier: 3,
  marketGovernorRampTurns: 1,
} as const satisfies Partial<GameConfig>);

/**
 * gameState turn anchors a fresh world sets to its first turn. On the kept
 * clock they restart at the reset turn so the phase-ins run from the rebuilt
 * economy's first turn, not from the old world's.
 */
export const FRESH_PLANTS_GAME_STATE_TURN_ANCHORS = Object.freeze([
  "hardwareInputReliefStartTurn",
  "stockHoldingTaxStartTurn",
] as const);

/** Central bank series written by the old economy's turns; chair, board and reserves stay. */
export const CENTRAL_BANK_HISTORY_RESET: Readonly<Record<string, unknown>> = Object.freeze({
  rateHistory: [],
  interestRateHistory: [],
  inflationHistory: [],
  expectedInflationHistory: [],
  gdpGrowthHistory: [],
  savingsFlowHistory: [],
  forexRevenue: 0,
  tradeGrowth: 0,
  // Savings accounts are wiped, so the bank owes households nothing on them.
  householdSavingsLiability: 0,
  // Clear prior-economy ON RRP sterilization stock and lifetime facility interest tallies.
  overnightRepoBalance: 0,
  overnightRepoTargetDrain: 0,
  overnightRepoInterestPaidLifetime: 0,
  iorbInterestPaidLifetime: 0,
});

/**
 * The gameConfig write for a rebuilt economy: fresh-world gameplay flags on,
 * outside interventions off, the pricing phase-in restarted, and every
 * per-world stamp and staged knob gone. Ops keys (maintenance, webhooks,
 * registration) are untouched.
 */
export function freshPlantsGameConfigUpdate(): UpdateFilter<GameConfig> {
  return {
    $set: {
      ...FRESH_WORLD_GAME_CONFIG_FLAGS,
      ...FRESH_PLANTS_INTERVENTIONS_OFF,
      ...FRESH_PLANTS_SETTINGS,
      centralBankPricingPhaseIn: {},
    },
    $unset: {
      ...STALE_PER_WORLD_GAME_CONFIG_UNSET,
      ...STALE_MARKET_MODE_STAMP_UNSET,
      ...FRESH_PLANTS_CONFIG_UNSET,
    },
  };
}
