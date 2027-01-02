import {
  decodeBondSnapshots,
  decodeCorporationSnapshots,
  readSectorSnapshots,
} from "@/lib/db/sectorSnapshot";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { startExtractionIndependentReads } from "./buildLookupsExtraction";
import { excludePendingFederationFirms } from "@/lib/world/succession/rules/pendingFirmActivity";
import type { CorporateSector } from "@/lib/db/types";
import { sectorIdHex } from "./sectorTurnSharedCache";
import {
  applyCorporateOperatingLimits,
  loadCorporateOperatingLimits,
} from "@/lib/corporations/foreignOperations/operatingLimits";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { registerGroupCeoTenureKey } from "@/lib/corporations/groups/operator";
import { registerReservedCorporatePositions } from "@/lib/corporations/corporateOwnership";
import { loadReservedCorporatePositionsByTarget } from "@/lib/corporations/reservedCorporateHoldings";
import type { CountryId } from "@/lib/constants/countries";
import { withNationalBudgetCountry } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getMechanicalLawLevelsByCountry } from "@/lib/mechanicalLaws/levels";
/** The batched reads behind the corporation turn lookups. */
import type { Db } from "mongodb";
import type { CommodityPrice, CentralBank, ExchangeRate } from "@/lib/db/types";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { subsidiesCollection } from "@/lib/db/repositories/subsidies";
import { loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { withAuthoredEraRates } from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation, GameState } from "@/lib/db/types";
import { type ManufacturingProductProject } from "@/lib/products/manufacturingProject";
import { activeManufacturingProductProjectProjection } from "@/lib/products/manufacturingProjectPersistence";
import { type MediaProductProject } from "@/lib/products/mediaProduct";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { tariffsCollection } from "@/lib/db/repositories/tariffs";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { mediaProductProjectsV1Collection } from "@/lib/db/repositories/mediaProductProjectsV1";
import { recordPhaseSubstep } from "@/lib/observability/phaseSubsteps";
import { manufacturingProductProjectsV2Collection } from "@/lib/db/repositories/manufacturingProductProjectsV2";

function timeInputRead<T>(name: string, promise: Promise<T>): Promise<T> {
  const started = performance.now();
  return promise.finally(() =>
    recordPhaseSubstep(`buildLookups.inputs.${name}`, performance.now() - started)
  );
}

type CorporationTurnOmittedField =
  | "groupSupplyBasis"
  | "sprawlSlots"
  | "researchClimateFactor"
  | "description"
  | "bankUnderwritingReceipts"
  | "editorialStance"
  | "mediaWriterIds"
  | "bankTreasuryEscrows"
  | "bankSovereignEscrows"
  | "bankPropForexVolume"
  | "logoUrl"
  | "headerImageUrl"
  | "ceoHistory"
  | "operatingReserveFundedTurn"
  | "corporateOfficers"
  | "corporateOfficerRevision"
  | "sbaNotifiedCeoIds"
  | "bankLoanInterestCurrencyByTurn"
  | "bankLoanInterestPaidByTurn"
  | "manufacturingProductDevelopmentReceiptV2"
  | "manufacturingProductAdvertisingObligationsV2"
  | "manufacturingProductAdvertisingReceiptV2"
  | "manufacturingProductDevelopmentPaidTurnV2"
  | "mediaProductDevelopmentReceiptV1"
  | "mediaProductAdvertisingReceiptV1"
  | "mediaProductAdvertisingObligationsV1"
  | "resolutions"
  | "quarterlyReports"
  | "settledMergeCashTransitionId"
  | "settledMergeTransitionIds"
  | "groupFundedSupplySummary";

const CORPORATION_NON_FUNDED_PROJECTION = {
  bankPropBookRevision: 1,
  booksExposedUntilTurn: 1,
  brandColor: 1,
  creditRatingComponents: 1,
  lastAutoAttackTurn: 1,
  lastAutoAttackedTurn: 1,
  lastEscrowWithdrawalTurn: 1,
  lastRenameTurn: 1,
  lastShareholderAddressAt: 1,
  logoSetByParent: 1,
  poolSellAbsorbedLocal: 1,
  poolSellAbsorbedTurn: 1,
  primaryUnderwritingMandateRevision: 1,
  shareMarketRevision: 1,
  tradePolicyRevision: 1,
  typeSwitchCooldownUntilTurn: 1,
} as const;

const CORPORATION_TURN_BASE_PROJECTION = {
  _id: 1,
  boardAgenda: 1,
  boardChairSeat: 1,
  boardChairTermStartTurn: 1,
  boardChairTermEndTurn: 1,
  boardChairVotes: 1,
  boardChairVoteOpenedTurn: 1,
  boardDecisionsApproved: 1,
  boardDecisionsRejected: 1,
  boardDiversityScore: 1,
  boardElectionCandidates: 1,
  boardElectionVotes: 1,
  boardElectionVoteOpenedTurn: 1,
  boardElectionOpposeVotes: 1,
  boardEvaluationScore: 1,
  boardIndependenceScore: 1,
  boardMeetingMinutes: 1,
  boardMeetingsHeld: 1,
  boardMeetingsThisYear: 1,
  boardObservers: 1,
  // CEO governance counts seats and their occupants. Keep empty seats in the array.
  "boardOfDirectors.directorCharacterId": 1,
  boardRecallVotes: 1,
  boardRecallVoteSeat: 1,
  boardRecallVoteOpenedTurn: 1,
  boardRecallVoteOpenedByName: 1,
  boardRecallVoteOpenedBySeat: 1,
  boardRecallVoteDirectorId: 1,
  boardRecallVoteDirectorName: 1,
  boardRecallCooldownUntilTurn: 1,
  boardNppVoteStats: 1,
  boardReputation: 1,
  boardScandals: 1,
  lastBoardScandalTurn: 1,
  boardMode: 1,
  boardSeatCount: 1,
  ceoCompensation: 1,
  doInsuranceCoverage: 1,
  goldenParachuteEnabled: 1,
  governanceRating: 1,
  poisonPillActive: 1,
  sayOnPayApproval: 1,
  shareholderApprovalPct: 1,
  shareholderProposals: 1,
  acquisitionSettlementId: 1,
  advertisingMarketSettledTurnV1: 1,
  antitrustCase: 1,
  antitrustCaseDismissal: 1,
  antitrustDivestiture: 1,
  assignedSectorTypes: 1,
  autopilot: 1,
  autopilotAssistant: 1,
  averageQuality: 1,
  bankCharter: 1,
  bankCharterTransfer: 1,
  bankConstructionFunding: 1,
  bankPrimaryFunding: 1,
  bankPropForexFee: 1,
  bankUnderwritingFunding: 1,
  bankUnderwritingIncomeByCurrency: 1,
  blockedTradeCorporationIds: 1,
  bondDefaultCreditPenaltyUntilTurn: 1,
  bondDefaultRefinanceCount: 1,
  bondSettlementInProgressAt: 1,
  brandLoyalty: 1,
  brandPostureNorm: 1,
  budgetRevenueKey: 1,
  budgetRevenueMultiplier: 1,
  capitalInjectionIntent: 1,
  caretakerCeo: 1,
  caretakerCooldownUntilTurn: 1,
  ceoDeclinedCandidateId: 1,
  ceoId: 1,
  ceoPay: 1,
  ceoSalary: 1,
  ceoType: 1,
  ceoVacant: 1,
  ceoVacantSinceTurn: 1,
  ceoVoteOpenedTurn: 1,
  ceoInterim: 1,
  ceoOusterCooldowns: 1,
  ceoOusterPricePenalty: 1,
  countryId: 1,
  countryOwnerId: 1,
  createdAt: 1,
  creditCompositeSnapshot: 1,
  creditRatingSnapshot: 1,
  creditSnapshotTurn: 1,
  dissolutionInProgressAt: 1,
  dividendRate: 1,
  earningsHistory: 1,
  escrowFundingPerTurn: 1,
  operatingReserveBalance: 1,
  operatingReserveFundingPerTurn: 1,
  federalTaxArrearsAnchorByCountry: 1,
  federalTaxArrearsLastTurnByCountry: 1,
  federationPendingHeadquartersId: 1,
  financialDistressSinceTurn: 1,
  foundedAtTurn: 1,
  foundingIpoUnderwritingPending: 1,
  frontierMethods: 1,
  frontierProgrammes: 1,
  frontierResearchSpent: 1,
  fundamentalSharePrice: 1,
  goldenSharePercent: 1,
  groupAdvisorySchedules: 1,
  groupDirection: 1,
  groupManagement: 1,
  groupReceiving: 1,
  groupRestructuringPenalty: 1,
  headquartersRelocationBondFunding: 1,
  headquartersState: 1,
  hiddenFromExchange: 1,
  imfBailoutActive: 1,
  imfBailoutImfCorporationId: 1,
  imfBailoutStartedAt: 1,
  imfBailoutTargetOwnershipPercent: 1,
  imfFacilityAmortizationTurnsRemaining: 1,
  imfFacilityAnnualRate: 1,
  imfFacilityIncomeCaptureFraction: 1,
  imfFacilityPrincipalOutstanding: 1,
  imfInstitution: 1,
  inFlightTradePolicy: 1,
  internalSupplyPolicy: 1,
  isNationalized: 1,
  isPrimaryNationalCorporation: 1,
  isPrivate: 1,
  isSpinOff: 1,
  lastCapitalInjectionTurn: 1,
  lastGroupMergeTurn: 1,
  lastGroupTransferTurn: 1,
  lastIpoTurn: 1,
  lastPrivatizationTurn: 1,
  lastShareIssuance: 1,
  lastShareStructureTurn: 1,
  lastSpinOffTurn: 1,
  lastSubsidiarySectorTransferId: 1,
  legalStructure: 1,
  legalStructureChangeCooldownUntilTurn: 1,
  lastDividendChange: 1,
  liquidCapital: 1,
  liquidCurrencyCode: 1,
  listingParentApproval: 1,
  logisticsBudget: 1,
  logisticsStrength: 1,
  managementOverheadPp: 1,
  marketingBudget: 1,
  marketingStrength: 1,
  mediaProductDevelopmentPaidTurnV1: 1,
  name: 1,
  nationalizedAtTurn: 1,
  nppFoundingCashWitnessKey: 1,
  nppInsolventSinceTurn: 1,
  nppLastDecision: 1,
  nppReinvestmentCashWitnessKey: 1,
  nppStrategy: 1,
  operatingCashArrearsByCurrency: 1,
  operatingCashArrearsLastTurnByCurrency: 1,
  operatorPolicy: 1,
  orderFlowMultiplier: 1,
  orderFlowWindowBuyValue: 1,
  orderFlowWindowSellValue: 1,
  ownershipState: 1,
  parentAutoFund: 1,
  parentDividendFloorPct: 1,
  parentDividendFloorSetByCorpId: 1,
  pendingCeoCharacterId: 1,
  pendingCompensationRecoveries: 1,
  pendingDivestiture: 1,
  pendingFundedNationalization: 1,
  pendingGroupTransitions: 1,
  pendingOperatingCash: 1,
  pendingShareIssuance: 1,
  priceMultiplierRevision: 1,
  primaryPoolPlacements: 1,
  primaryUnderwritingIncomingFunding: 1,
  primaryUnderwritingMandate: 1,
  privatizationCooldownUntilTurn: 1,
  privatizedAtTurn: 1,
  producerPayables: 1,
  productVentureDebitsV1: 1,
  profitRetentionPercent: 1,
  publicFloat: 1,
  qualityPillars: 1,
  rdBudget: 1,
  rdBudgetPerTurn: 1,
  rdScore: 1,
  secondaryType: 1,
  sequentialId: 1,
  shareBuybackMode: 1,
  shareEscrowBalance: 1,
  shareIssuanceProceeds: 1,
  sharePrice: 1,
  shareholders: 1,
  soe: 1,
  soeMandate: 1,
  splitEscalation: 1,
  spunOffAtTurn: 1,
  spunOffFromCorpId: 1,
  stockHoldingRolloutAnchorPrice: 1,
  stockHoldingRolloutTurn: 1,
  subsidiaryFormalizedAtTurn: 1,
  subsidiarySectorTransfer: 1,
  superShareMultiplier: 1,
  superSharesAdoptedAtTurn: 1,
  votingStructureConsent: 1,
  suspended: 1,
  suspendedUntilTurn: 1,
  taxLossCarryforward: 1,
  techDecadeChosenTurn: 1,
  techDecadeLane: 1,
  tickerSymbol: 1,
  totalShares: 1,
  treasuryDrawCap: 1,
  treasuryDrawTurn: 1,
  treasuryDrawnThisTurn: 1,
  type: 1,
  typeSwitchTurn: 1,
  unlockedTechNodeIds: 1,
  updatedAt: 1,
  userId: 1,
} as const satisfies Record<
  | "boardOfDirectors.directorCharacterId"
  | Exclude<
      keyof Corporation,
      | "boardOfDirectors"
      | CorporationTurnOmittedField
      | keyof typeof CORPORATION_NON_FUNDED_PROJECTION
    >,
  1
>;

const SECTOR_NON_FUNDED_PROJECTION = {
  displayName: 1,
  dominanceMarginPenaltyPp: 1,
  effectiveMarginModelled: 1,
  freightBillingTurn: 1,
  productLineOutputTurn: 1,
  productLineSoldUnitsByCommodity: 1,
  sprawlMarginPp: 1,
} as const;

const FUNDED_SECTOR_SETTLEMENT_PROJECTION = {
  "producerSettlement.worldEpoch": 1,
  "producerSettlement.turn": 1,
  "producerSettlement.activeUnits": 1,
  "producerSettlement.capacityUnits": 1,
  "producerSettlement.plannedRunShare": 1,
  "producerSettlement.plannedUnits": 1,
  "producerSettlement.runCutBy": 1,
  "producerSettlement.priorGlutTurns": 1,
  "producerSettlement.restartProbeFailures": 1,
  "producerSettlement.producedUnits": 1,
  "producerSettlement.offeredUnits": 1,
  "producerSettlement.soldUnits": 1,
  "producerSettlement.revenue": 1,
  "producerSettlement.profit": 1,
  "producerSettlement.inputsConsumed": 1,
  "producerSettlement.minorInputPremium": 1,
  "producerSettlement.labourPaid": 1,
  "producerSettlement.labourArrears": 1,
  "producerSettlement.otherOperatingPaid": 1,
  "producerSettlement.otherOperatingArrears": 1,
  "producerSettlement.idleOperatingCost": 1,
  "producerSettlement.products.commodity": 1,
  "producerSettlement.products.book": 1,
  "producerSettlement.products.producedUnits": 1,
  "producerSettlement.products.offeredUnits": 1,
  "producerSettlement.products.soldUnits": 1,
  "producerSettlement.products.deliveredUnits": 1,
  "producerSettlement.products.internalDeliveredUnits": 1,
  "producerSettlement.products.revenue": 1,
  "producerSettlement.products.askingUnitPrice": 1,
  "producerSettlement.products.askBracket": 1,
  "producerSettlement.products.captiveUnitValue": 1,
  "producerSettlement.products.ownSiteDemandUnits": 1,
} as const;

const FUNDED_SECTOR_PNL_PROJECTION = {
  "plantsPnl.turn": 1,
  "plantsPnl.source": 1,
  "plantsPnl.managementOverhead": 1,
  "plantsPnl.dominanceCost": 1,
  "plantsPnl.compliance": 1,
  "plantsPnl.revenueEffects.amount": 1,
} as const;

const LEGACY_SECTOR_SETTLEMENT_PROJECTION = {
  "producerSettlement.billedRunShare": 1,
  "producerSettlement.bindingInput": 1,
  "producerSettlement.deliveredUnits": 1,
  "producerSettlement.internalSupplyIncome": 1,
} as const;

const SECTOR_TURN_BASE_PROJECTION = {
  _id: 1,
  absorbedAtTurn: 1,
  accelerated: 1,
  activeCapacityPercent: 1,
  autoStrategyAdoptedAtTurn: 1,
  buildDeliverySettledTurn: 1,
  bustingCooldownUntilTurn: 1,
  capacityBindingResource: 1,
  capacityBookAnchor: 1,
  capacityHaircutStartTurn: 1,
  capacityUtilization: 1,
  capacityVintageYear: 1,
  capitalBookAnchor: 1,
  capitalStock: 1,
  capitalUtilization: 1,
  clearingFactor: 1,
  clearingStartTurn: 1,
  compensationAnchor: 1,
  compensationCountryId: 1,
  constructionClaimId: 1,
  constructionInProgressAnchor: 1,
  constructionLoanId: 1,
  contractAchievableUnits: 1,
  contractMutationKey: 1,
  contractMutationOwner: 1,
  contractMutationRevision: 1,
  contractMutationSequence: 1,
  corporationId: 1,
  costPaidAnchor: 1,
  countryId: 1,
  createdAt: 1,
  currentGrowthCost: 1,
  currentGrowthRate: 1,
  cutoverConvertedAtTurn: 1,
  cutoverStruggling: 1,
  cutoverTransition: 1,
  deliveryBaseFraction: 1,
  deliveryLimitedFraction: 1,
  deliveryLimitedFreightClass: 1,
  demandIdleTurns: 1,
  demandThrottleFactor: 1,
  effectivePosture: 1,
  effectiveProfitMargin: 1,
  embargoExportExposure: 1,
  embargoSuspended: 1,
  extractionRebalanceBasisAppliedTurn: 1,
  forSale: 1,
  freightBillingCharge: 1,
  freightBillingCredit: 1,
  fundedLowSaleTurns: 1,
  growthRate: 1,
  idleCapacityRetiredUnits: 1,
  inventoryUnits: 1,
  isReversing: 1,
  laborCost: 1,
  labourStaffingFactor: 1,
  lastDecommission: 1,
  lossRunShare: 1,
  lossRunStreak: 1,
  lowFillTurns: 1,
  manualReactivatedTurn: 1,
  mergedIntoExisting: 1,
  militaryDivertedFraction: 1,
  militaryDivertedTurn: 1,
  mothballed: 1,
  nationalizationSiteKey: 1,
  nationalizationTransitionMultiplier: 1,
  nationalizedAtTurn: 1,
  negativeProductionSustainedTurns: 1,
  nppFoundedTurn: 1,
  nppPickup: 1,
  onlineTurn: 1,
  operatingCapacityTurn: 1,
  operatingCapacityUnits: 1,
  otherOpexAnchorMarginBasis: 1,
  otherOpexPerUnitAnchor: 1,
  ownershipTransferKey: 1,
  parentDirectedStrategy: 1,
  parentDirectedPricing: 1,
  pendingFundedNationalization: 1,
  plantCount: 1,
  plantCrewShare: 1,
  plantUnitRemainder: 1,
  plantUnits: 1,
  plantWearUnits: 1,
  plantsGovernorExempt: 1,
  plantsStartTurn: 1,
  plantsUpkeepMarginBasisAnchor: 1,
  pnlLossTurns: 1,
  priceRealization: 1,
  pricingPosture: 1,
  autoPricingStance: 1,
  producedUnits: 1,
  producerCapacity: 1,
  producerInventory: 1,
  producerQuotes: 1,
  producerZeroSalesTurns: 1,
  productionPolicy: 1,
  productionPolicyLevel: 1,
  profitMargin: 1,
  realizedRevenue: 1,
  representingUnionId: 1,
  retoolRescaleApplied: 1,
  revenue: 1,
  runFullToStockpile: 1,
  sectorNationalizationCarveFraction: 1,
  sectorNationalizationScope: 1,
  sectorType: 1,
  securedSaleFold: 1,
  sellOutsideFirst: 1,
  smooth: 1,
  soeMandate: 1,
  soldByCommodity: 1,
  soldFraction: 1,
  soldUnits: 1,
  startTurn: 1,
  stateId: 1,
  // A resumed funded turn can settle legacy inventory for a sector without a receipt.
  stockpileUnsold: 1,
  strategyId: 1,
  strikeCooldownUntilTurn: 1,
  strikeStartedAtTurn: 1,
  takenAtTurn: 1,
  targetGrowthRate: 1,
  throughputBindingInput: 1,
  throughputFactor: 1,
  trialReopenedTurn: 1,
  throughputStartTurn: 1,
  transitionCooldownUntilTurn: 1,
  transitionFromStrategyId: 1,
  transitionStartTurn: 1,
  unionization: 1,
  unitsOrdered: 1,
  updatedAt: 1,
  valuationProfitHistory: 1,
  wageLevel: 1,
  wagePerWorker: 1,
  workerExpectationIndex: 1,
  workers: 1,
  workersDesired: 1,
} as const;

/** Site fields a funded turn loads. A rule that reads a field missing here sees nothing live. */
export const FUNDED_TURN_SECTOR_PROJECTION = {
  ...SECTOR_TURN_BASE_PROJECTION,
  ...FUNDED_SECTOR_SETTLEMENT_PROJECTION,
  ...FUNDED_SECTOR_PNL_PROJECTION,
};

function batched<T extends { batchSize?: (size: number) => unknown }>(cursor: T, size: number): T {
  if (typeof cursor.batchSize === "function") cursor.batchSize(size);
  return cursor;
}

export function loadCorporationFederalBudgets(db: Db, politicalMediaMarketEnabled?: boolean) {
  return federalBudgetCollection(db)
    .find(
      {},
      {
        projection: {
          countryId: 1,
          "economicFactors.inflationRate": 1,
          "economicFactors.expectedInflation": 1,
          "economicFactors.offTargetInflationStreak": 1,
          // Annual real growth sizes new household income (newHouseholdIncomeRules).
          "economicFactors.gdpGrowth": 1,
          debtToGdpRatio: 1,
          surplus: 1,
          gdp: 1,
          lastDefaultTurn: 1,
          crisisChoice: 1,
          "taxRates.domesticCorporateTax": 1,
          "taxRates.foreignCorporateTax": 1,
          "taxRates.exciseDuty": 1,
          "taxRates.carbonTax": 1,
          "taxRates.resourceWindfallTax": 1,
          "taxRates.digitalServicesTax": 1,
          "taxRates.stampDuty": 1,
          "taxRates.bankLevy": 1,
          // Pass-through owners are taxed at the top personal rate.
          "taxRates.incomeTaxHigh": 1,
          "taxRates.incomeTax": 1,
          // Per-country authored GDP-share targets: updateCorporateTaxBases reads
          // taxBaseGdpShareBaseline.{domestic,foreign}CorporateProfits as the
          // per-country floor share instead of the universal
          // GDP_DOMESTIC/FOREIGN_CORPORATE_FACTOR constants. Must be
          // projected here or it silently reads undefined for every budget.
          taxBaseGdpShareBaseline: 1,
          // Labour system (v1 minimum wage, v3 Phase 7b union-law bias) :
          // both read via lookups.federalBudgets in turn/corporation/index.ts
          // (buildMinWageRatioByCountry / buildUnionLawBiasByCountry). Must
          // be projected here or those builders silently see every budget
          // as absent/neutral.
          minimumWageKaitzRatio: 1,
          // National laws on competition and wages (lawLevers.ts).
          lawLevers: 1,
          // Wider-economy buyer: deflates state GDP to real GDP.
          priceIndex: 1,
          unionLawBias: 1,
          unionsBanned: 1,
          // Producer market shadow: public buyers are funded from the budget
          // outlay by category, converted from the budget's own currency.
          currencyCode: 1,
          "spending.byCategory": 1,
          ...(appropriationsStartTurn() !== null
            ? { legislativeSupply: 1, "spending.supplyPrograms": 1 }
            : {}),
          ...(politicalMediaMarketEnabled === true
            ? {
                treasuryCashLocal: 1,
                treasuryBalance: 1,
              }
            : {}),
        },
      }
    )
    .toArray();
}

/** Issues the parallel reads the lookups are built from. */
export interface CorporationProductInputs {
  corporations: Corporation[];
  allSectors: CorporateSector[];
  operatingLimitsBySite?: ReturnType<typeof applyCorporateOperatingLimits>;
  indexSectors: (
    visit?: (sector: CorporateSector, corpId: string) => void
  ) => Map<string, CorporateSector[]>;
  manufacturingProductByCorpId: Map<string, ManufacturingProductProject>;
  mediaProductProjectsByCorpId: Map<string, MediaProductProject[]>;
}

export interface CorporationProductReads {
  sites: Promise<{
    corporations: Corporation[];
    sectorsByCorp: Map<string, CorporateSector[]>;
    allSectors?: CorporateSector[];
  }>;
  manufacturing: Promise<CorporationProductInputs["manufacturingProductByCorpId"] | undefined>;
  media: Promise<CorporationProductInputs["mediaProductProjectsByCorpId"] | undefined>;
}

export function loadCorporationExchangeRates(db: Db): Promise<ExchangeRate[]> {
  return exchangeRatesCollection(db)
    .find({}, { projection: { currencyCode: 1, rate: 1 } })
    .toArray();
}

export function corporationExchangeRates(rows: ExchangeRate[], preset: string) {
  const rates = new Map<CurrencyCode, number>(
    rows.map((row) => [row.currencyCode as CurrencyCode, row.rate])
  );
  return withAuthoredEraRates(rates, preset);
}

export function loadLookupsGameState(
  db: Db,
  preloadedGameState: GameState | null | undefined
): Promise<GameState | null> {
  if (preloadedGameState !== undefined) return Promise.resolve(preloadedGameState);
  return gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        preset: 1,
        hardwareInputReliefStartTurn: 1,
        stockHoldingTaxStartTurn: 1,
        passThroughOwnerTaxStartTurn: 1,
        nppCeoPayStartTurn: 1,
        currentYear: 1,
        currentTurn: 1,
        startingYear: 1,
        resetWorldId: 1,
        resetVersionSeeds: 1,
        metricsSystemVersion: 1,
        cabinetSystemVersion: 1,
        isProcessing: 1,
        processingKind: 1,
        processingTargetTurn: 1,
      },
    }
  );
}

export function loadMechanicalLawLevelsForBudgets(
  db: Db,
  federalBudgetsRead: ReturnType<typeof loadCorporationFederalBudgets>,
  supplyStart: number | null
) {
  return federalBudgetsRead.then((storedBudgets) => {
    const countryIds = new Set<CountryId>();
    for (const stored of storedBudgets) {
      const budget = supplyStart === null ? stored : withNationalBudgetCountry(stored);
      if (budget.countryId && typeof budget.taxRates?.domesticCorporateTax === "number") {
        countryIds.add(budget.countryId as CountryId);
      }
    }
    return countryIds.size > 0 ? getMechanicalLawLevelsByCountry(db, [...countryIds]) : new Map();
  });
}

export async function loadCorporationLookupInputs({
  db,
  options,
  embargoTurn,
  gameState,
  reconciliation,
  sectorReadReady,
  federalBudgetsRead,
  gameConfigRead,
  onProductInputs,
  allStateMetricsRead,
  exchangeRatesRead,
}: {
  db: Db;
  gameState?: GameState | null;
  options:
    | {
        omitBuildQueue?: boolean;
        plantsEnabled?: boolean;
        explicitPlantCostsEnabled?: boolean;
        extractionOutputScaleEnabled?: boolean;
        productionTurn?: number;
        moneyWiringEnabled?: boolean;
        productLinesV2Enabled?: boolean;
        funded?: boolean;
        mediaProductSlatesEnabled?: boolean;
        canonicalFreightBillingEnabled?: boolean;
        mediaEditorialEnabled?: boolean;
        politicalMediaMarketEnabled?: boolean;
      }
    | undefined;
  embargoTurn: Promise<number>;
  reconciliation: { tariffs: Promise<unknown>; embargoes: Promise<unknown> };
  sectorReadReady?: Promise<unknown>;
  federalBudgetsRead?: ReturnType<typeof loadCorporationFederalBudgets>;
  gameConfigRead: Promise<{
    producerTariffStage?: number;
    producerExtractionCapacityRebasedTurn?: number;
  } | null>;
  exchangeRatesRead?: ReturnType<typeof loadCorporationExchangeRates>;
  onProductInputs?: (reads: CorporationProductReads) => void;
  allStateMetricsRead?: ReturnType<typeof findMergedRegionMetricsMany>;
}) {
  const metricsRead = timeInputRead(
    "allStateMetrics",
    allStateMetricsRead ?? findMergedRegionMetricsMany(db, {}, { projectFields: true })
  );
  const statesRead = batched(
    statesCollection(db).find(
      {},
      {
        projection: {
          _id: 1,
          countryId: 1,
          population: 1,
          workingAgePopulation: 1,
          gdp: 1,
          sectorSpecializations: 1,
          ...(options?.mediaEditorialEnabled === true
            ? { cachedEconomicLean: 1, cachedSocialLean: 1 }
            : {}),
        },
      }
    ),
    1000
  ).toArray();
  const resetScopeRead: Promise<readonly { _id: unknown; countryId?: string }[]> = statesRead.then(
    async (rows) => (rows.length > 0 ? rows : metricsRead)
  );
  const earlyExtractionReads = gameState
    ? startExtractionIndependentReads(
        db,
        gameState,
        options?.productionTurn,
        options?.productionTurn ?? gameState.currentTurn,
        options?.extractionOutputScaleEnabled,
        resetScopeRead
      )
    : undefined;
  if (earlyExtractionReads) void Promise.allSettled(Object.values(earlyExtractionReads));
  const orgMembershipDocsPromise = organizationMembershipsCollection(db)
    .find({}, { projection: { countryId: 1, organizationId: 1 } })
    .toArray();
  const eraRead = (
    gameState !== undefined
      ? Promise.resolve(resolvePresetIdFromGameState(gameState))
      : loadWorldPreset(db)
  ).then((worldPreset) => ({ worldPreset, eraUnitScale: getEraUnitScale(worldPreset) }));
  const registeredCountriesRead = eraRead.then(async ({ eraUnitScale }) =>
    eraUnitScale !== 1 || ((await gameConfigRead)?.producerTariffStage ?? 0) >= 1
      ? getRegisteredCountryIds(db)
      : []
  );
  const reservedPositionsRead = loadReservedCorporatePositionsByTarget(db);
  // Start compact CEO tenure key lookup in parallel with the full corps read;
  // `$exists: true, $ne: null` matches JS `!= null` on MongoDB and JS mocks.
  const groupTenureRead = corporationsCollection(db)
    .aggregate<{
      _id: Corporation["_id"];
      count: number;
      last?: { startTurn?: number | null; endTurn?: number | null } | null;
    }>([
      {
        $match: {
          $or: [
            { groupDirection: { $exists: true, $ne: null } },
            { groupReceiving: { $exists: true, $ne: null } },
          ],
        },
      },
      {
        $project: {
          count: { $size: { $ifNull: ["$ceoHistory", []] } },
          last: { $arrayElemAt: [{ $ifNull: ["$ceoHistory", []] }, -1] },
        },
      },
    ])
    .toArray();
  void Promise.allSettled([groupTenureRead]);
  const corporationsRead = timeInputRead(
    "corporationsRead",
    batched(
      corporationsCollection(db).find<Buffer>(
        {},
        {
          raw: true,
          projection: {
            ...CORPORATION_TURN_BASE_PROJECTION,
            ...(options?.funded ? {} : CORPORATION_NON_FUNDED_PROJECTION),
            ...(options?.mediaEditorialEnabled ? { editorialStance: 1 } : {}),
            ...(options?.productLinesV2Enabled
              ? {
                  manufacturingProductAdvertisingObligationsV2: 1,
                  manufacturingProductAdvertisingReceiptV2: 1,
                  manufacturingProductDevelopmentReceiptV2: 1,
                  manufacturingProductDevelopmentPaidTurnV2: 1,
                }
              : {}),
            ...(options?.mediaProductSlatesEnabled
              ? {
                  mediaProductDevelopmentReceiptV1: 1,
                  mediaProductAdvertisingReceiptV1: 1,
                  mediaProductAdvertisingObligationsV1: 1,
                }
              : {}),
          },
        }
      ),
      5000
    )
      .toArray()
      .then(decodeCorporationSnapshots)
      .then(async (corporations) => {
        const [tenureRows, reservedByTarget] = await Promise.all([
          groupTenureRead,
          reservedPositionsRead,
        ]);
        const tenureById = new Map(
          tenureRows.map((row) => [
            row._id.toString(),
            JSON.stringify([
              row.count ?? 0,
              row.last?.startTurn ?? null,
              row.last?.endTurn ?? null,
            ]),
          ])
        );
        for (const corp of corporations) {
          const idStr = corp._id.toString();
          if (corp.groupDirection != null || corp.groupReceiving != null) {
            const tenureKey = tenureById.get(idStr);
            if (tenureKey) registerGroupCeoTenureKey(corp, tenureKey);
          }
          const reserved = reservedByTarget.get(idStr);
          if (reserved?.length) registerReservedCorporatePositions(corp, reserved);
        }
        return corporations;
      })
  );
  // Business Acumen: a character CEO grows sectors more cheaply and is less
  // exposed to high interest rates. Vacant, NPP and imperial seats use neutral.
  const ceoCharsRead = corporationsRead.then((corporations) => {
    const ids = new Map<string, NonNullable<(typeof corporations)[number]["ceoId"]>>();
    for (const corp of corporations) {
      if (
        !corp.federationPendingHeadquartersId &&
        corp.ceoId &&
        !corp.ceoVacant &&
        (corp.ceoType === "character" || corp.ceoType == null)
      )
        ids.set(corp.ceoId.toString(), corp.ceoId);
    }
    return ids.size
      ? charactersCollection(db)
          .find({ _id: { $in: [...ids.values()] } }, { projection: { "stats.businessAcumen": 1 } })
          .toArray()
      : [];
  });
  const sectorsRead = timeInputRead(
    "sectorsRead",
    // Rebase writes to sectors must finish before this snapshot.
    // Explicit schema fields keep unknown payload out of the hot turn read.
    // The construction and PnL documents are written by their own owners.
    (sectorReadReady
      ? gameConfigRead.then((config) =>
          Number.isSafeInteger(config?.producerExtractionCapacityRebasedTurn)
            ? undefined
            : sectorReadReady
        )
      : Promise.resolve()
    ).then(() =>
      readSectorSnapshots(
        corporateSectorsCollection(db).find<Buffer>(
          {},
          {
            raw: true,
            batchSize: 10000,
            projection: {
              ...(options?.funded
                ? FUNDED_TURN_SECTOR_PROJECTION
                : {
                    ...SECTOR_TURN_BASE_PROJECTION,
                    ...FUNDED_SECTOR_SETTLEMENT_PROJECTION,
                    ...SECTOR_NON_FUNDED_PROJECTION,
                    ...LEGACY_SECTOR_SETTLEMENT_PROJECTION,
                    productLineOutputUnitsByCommodity: 1,
                    productLineProjectId: 1,
                    foldedCapitalStock: 1,
                    foldedGrowthCost: 1,
                    foldedRevenue: 1,
                    foldedWorkers: 1,
                    formerCapitalStock: 1,
                    formerCorporationId: 1,
                    formerCountryId: 1,
                    formerRevenue: 1,
                    internalSupplyReceipt: 1,
                    inventoryDrainedUnits: 1,
                    inventorySpoiledUnits: 1,
                    inventoryValueAnchor: 1,
                    legacyGrowthRateShadow: 1,
                    legacyRevenueShadow: 1,
                    legacyTargetGrowthRateShadow: 1,
                    nationalizationProvenance: 1,
                    nppPickupReceipts: 1,
                    productLineQualityByCommodity: 1,
                    revenueShareByCommodity: 1,
                    soldByCommodityTurn: 1,
                    soldUnitsByCommodity: 1,
                    soldUnitsByCommodityTurn: 1,
                  }),
              ...(options?.explicitPlantCostsEnabled === true
                ? { pricingMode: 1, costPlusCostBasis: 1 }
                : {}),
              ...(options?.omitBuildQueue ? {} : { buildQueue: 1 }),
              ...(options?.productLinesV2Enabled
                ? {
                    outputUnitsByCommodity: 1,
                    outputAnchorByCommodity: 1,
                    productQualityByCommodity: 1,
                    productOutputCapacityUnits: 1,
                  }
                : {}),
            },
          }
        )
      )
    )
  );
  const manufacturingRead =
    options?.productLinesV2Enabled === true
      ? manufacturingProductProjectsV2Collection<ManufacturingProductProject>(db)
          .find(
            { activeCorporationId: { $exists: true } },
            { projection: activeManufacturingProductProjectProjection() }
          )
          .toArray()
      : Promise.resolve([] as ManufacturingProductProject[]);
  const mediaRead =
    options?.mediaProductSlatesEnabled === true
      ? mediaProductProjectsV1Collection<MediaProductProject>(db)
          .find({ stage: { $in: ["development", "launch", "growth", "mature", "decline"] } })
          .project<MediaProductProject>({
            _id: 1,
            corporationId: 1,
            activeDevelopmentCorporationId: 1,
            sectorId: 1,
            kindId: 1,
            title: 1,
            allocationShare: 1,
            stage: 1,
            startedTurn: 1,
            stageStartedTurn: 1,
            lastProcessedTurn: 1,
            developmentPaidAnchor: 1,
            paidThresholdAnchor: 1,
            elapsedDevelopmentTurns: 1,
            elapsedThresholdTurns: 1,
            developmentAdvertisingAnchor: 1,
            developmentAdvertisingTurns: 1,
            launchQuality: 1,
            qualityBonus: 1,
            productBrand: 1,
          })
          .toArray()
      : Promise.resolve([] as MediaProductProject[]);
  const productionTurn = options?.plantsEnabled ? options.productionTurn : undefined;
  const operatingLimitsRead =
    productionTurn != null ? loadCorporateOperatingLimits(db, productionTurn) : Promise.resolve([]);
  const sites = Promise.all([corporationsRead, sectorsRead, operatingLimitsRead]).then(
    async ([corporations, sectors, operatingLimits]) => {
      const { firms, facilities } = excludePendingFederationFirms(corporations, sectors);
      let operatingLimitsBySite: ReturnType<typeof applyCorporateOperatingLimits>;
      if (productionTurn != null && operatingLimits.length > 0) {
        const stateRows = await statesRead;
        const hostByRegion = new Map<string, string>();
        for (const state of stateRows) {
          if (state.countryId) hostByRegion.set(String(state._id), state.countryId);
        }
        operatingLimitsBySite = applyCorporateOperatingLimits(
          facilities,
          firms,
          hostByRegion,
          operatingLimits,
          productionTurn
        );
      }
      let groups: Map<string, CorporateSector[]> | undefined;
      const indexSectors: CorporationProductInputs["indexSectors"] = (visit) => {
        if (groups && !visit) return groups;
        const result = groups ?? new Map<string, CorporateSector[]>();
        for (const sector of facilities) {
          const corpId = sectorIdHex(sector.corporationId);
          if (!groups) {
            const list = result.get(corpId);
            if (list) list.push(sector);
            else result.set(corpId, [sector]);
          }
          visit?.(sector, corpId);
        }
        return (groups = result);
      };
      return { corporations: firms, allSectors: facilities, indexSectors, operatingLimitsBySite };
    }
  );
  const manufacturing = manufacturingRead.then(
    (projects) => new Map(projects.map((project) => [project.corporationId, project]))
  );
  const media = mediaRead.then((projects) => {
    const byCorpId = new Map<string, MediaProductProject[]>();
    for (const project of projects) {
      const list = byCorpId.get(project.corporationId);
      if (list) list.push(project);
      else byCorpId.set(project.corporationId, [project]);
    }
    return byCorpId;
  });
  const productInputsRead = Promise.all([sites, manufacturing, media]).then(
    ([
      cohort,
      manufacturingProductByCorpId,
      mediaProductProjectsByCorpId,
    ]): CorporationProductInputs => ({
      ...cohort,
      manufacturingProductByCorpId,
      mediaProductProjectsByCorpId,
    })
  );
  if (onProductInputs)
    onProductInputs({
      sites: sites.then(({ corporations, allSectors, indexSectors }) => ({
        allSectors,
        corporations,
        get sectorsByCorp() {
          return indexSectors();
        },
      })),
      manufacturing,
      media,
    });
  const [
    loadedCorporations,
    ceoChars,
    loadedSectors,
    allStateMetrics,
    commodityPrices,
    centralBanks,
    activeBonds,
    federalBudgets,
    stateBudgets,
    allTariffs,
    activeSubsidies,
    states,
    exchangeRateDocs,
    stateResourceCapacityDocs,
    activeFtaPairs,
    latestTradeSnapshot,
    orgMembershipDocs,
    activeEmbargoDocs,
    { worldPreset, eraUnitScale },
    registeredCountries,
    activeManufacturingProjects,
    activeMediaProductProjects,
    productInputs,
  ] = await Promise.all([
    corporationsRead,
    ceoCharsRead,
    sectorsRead,
    // Legacy-shaped view so the headline maps, condition modifiers, and the
    // margin engine's stored-value reads keep their single-doc shape.
    metricsRead,
    // Projected to the fields actually read by this file (and the
    // buildNationalCommodityBalances helper it feeds). commodityPrices
    // documents carry per-state supply/demand maps which can be large; the
    // unread fields (history, metadata, etc.) compound per turn.
    timeInputRead(
      "commodityPrices",
      commodityPricesCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              commodity: 1,
              turn: 1,
              globalSupply: 1,
              globalDemand: 1,
              globalPrice: 1,
              basePrice: 1,
              statePrices: 1,
              stateSupply: 1,
              stateDemand: 1,
              stateInputAvailability: 1,
              ...(options?.funded
                ? {}
                : {
                    statePlacedSupply: 1,
                    stateDeliveryLimitedSupply: 1,
                    stateOwnerDeliveryLimited: 1,
                  }),
              nationalSupply: 1,
              nationalDemand: 1,
              reachablePrices: 1,
            },
          }
        )
        .toArray() as Promise<CommodityPrice[]>
    ),
    // Only countryId + primeRate read here; the doc is NOT returned from
    // buildCorporationLookups so downstream consumers are unaffected.
    centralBanksCollection(db)
      .find({}, { projection: { countryId: 1, primeRate: 1, primeRateSmoothed: 1 } })
      .toArray() as Promise<CentralBank[]>,
    // All active bonds : sovereigns included. Issuer-side filtering (corporate-only)
    // happens in the bondsByCorpId loop below; holder-side keeps everything so
    // sovereign bonds held by corps contribute to portfolio anchor / share price.
    timeInputRead(
      "activeBonds",
      batched(
        bondsCollection(db).find<Buffer>(
          { matured: false },
          {
            raw: true,
            projection: {
              _id: 1,
              issuerType: 1,
              corporationId: 1,
              countryId: 1,
              faceValue: 1,
              couponRate: 1,
              maturityTurns: 1,
              issuedAtTurn: 1,
              maturityTurn: 1,
              marketPrice: 1,
              totalIssued: 1,
              publicFloat: 1,
              holders: 1,
              defaulted: 1,
              matured: 1,
              currencyCode: 1,
              defaultedAtTurn: 1,
              primaryUnderwriting: 1,
            },
          }
        ),
        8_000
      )
        .toArray()
        .then(decodeBondSnapshots)
    ),
    federalBudgetsRead ?? loadCorporationFederalBudgets(db, options?.politicalMediaMarketEnabled),
    timeInputRead(
      "stateBudgets",
      batched(
        stateBudgetsCollection(db).find(
          {},
          {
            projection: {
              _id: 1,
              stateId: 1,
              countryId: 1,
              incomeTaxShares: 1,
              "spending.byCategory": 1,
              ...(appropriationsStartTurn() !== null
                ? {
                    legislativeSupply: 1,
                    "authorizedSpending.byCategory": 1,
                    regionalProgramSettlements: 1,
                  }
                : {}),
              "taxRates.domesticCorporateTax": 1,
              "taxRates.foreignCorporateTax": 1,
              "taxRates.incomeTaxHigh": 1,
              "taxRates.incomeTax": 1,
              lawLevers: 1,
              unionLawBias: 1,
              minimumWageKaitzRatio: 1,
            },
          }
        ),
        1000
      ).toArray()
    ),
    reconciliation.tariffs.then(() =>
      tariffsCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              countryId: 1,
              scopeType: 1,
              targetSectorType: 1,
              targetOriginCountryId: 1,
              targetCorporationId: 1,
              rate: 1,
              sourceBillId: 1,
            },
          }
        )
        .toArray()
    ),
    subsidiesCollection(db)
      .find(
        { active: true },
        {
          projection: {
            _id: 1,
            countryId: 1,
            scope: 1,
            stateId: 1,
            scopeType: 1,
            targetSectorType: 1,
            targetStrategyId: 1,
            domesticOnly: 1,
            intensityPercent: 1,
            active: 1,
          },
        }
      )
      .toArray(),
    statesRead,
    exchangeRatesRead ?? loadCorporationExchangeRates(db),
    timeInputRead(
      "stateResourceCapacity",
      stateResourceCapacityCollection(db)
        .find(
          {},
          {
            projection: {
              stateId: 1,
              resources: 1,
              extractedUnits: 1,
              extractionDepletionTurn: 1,
              extractionOpeningUnits: 1,
            },
          }
        )
        .toArray()
    ),
    orgMembershipDocsPromise.then((members) => loadActiveFtaPairs(db, members)),
    // Latest trade-flow snapshot (prev turn) → per-country export intensity for
    // the export-reward margin premium. One small doc.
    tradeFlowSnapshotsCollection(db)
      .find(
        {},
        {
          sort: { turn: -1 },
          limit: 1,
          projection: {
            _id: 1,
            turn: 1,
            commodities: 1,
            books: 1,
          },
        }
      )
      .toArray(),
    // Trade-graph inputs for the market partition (era worlds): shared org
    // blocs and ALL active embargoes (the suppression query above keeps only
    // comprehensive ones; the affinity graph needs every block/cap lane).
    orgMembershipDocsPromise,
    Promise.all([reconciliation.embargoes, embargoTurn]).then(([, embargoTurn]) =>
      tradeEmbargoesCollection(db)
        .find(
          {
            $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: embargoTurn } }],
          },
          {
            projection: {
              _id: 1,
              sourceCountry: 1,
              targetCountry: 1,
              commodity: 1,
              direction: 1,
              mode: 1,
              cap: 1,
              origin: 1,
              expiresTurn: 1,
            },
          }
        )
        .toArray()
    ),
    eraRead,
    registeredCountriesRead,
    manufacturingRead,
    mediaRead,
    productInputsRead,
  ]);
  return {
    reservedByTarget: await reservedPositionsRead,
    loadedCorporations,
    ceoChars,
    loadedSectors,
    activeManufacturingProjects,
    activeMediaProductProjects,
    productInputs,
    states,
    activeBonds,
    exchangeRateDocs,
    worldPreset,
    eraUnitScale,
    registeredCountries,
    centralBanks,
    federalBudgets,
    allStateMetrics,
    stateBudgets,
    commodityPrices,
    latestTradeSnapshot,
    activeEmbargoDocs,
    orgMembershipDocs,
    activeFtaPairs,
    allTariffs,
    stateResourceCapacityDocs,
    activeSubsidies,
    earlyExtractionReads,
  };
}
