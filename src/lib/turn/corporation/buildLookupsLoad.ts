/** The batched reads behind the corporation turn lookups. */
import type { Db } from "mongodb";
import type { CommodityPrice, CentralBank, ExchangeRate } from "@/lib/db/types";
import { SETTLEMENT_HISTORY_EXCLUDED } from "@/lib/banking/settlementHistory";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import { getActiveSubsidies } from "@/lib/subsidies/subsidyEffects";
import { loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import type { GameState } from "@/lib/db/types";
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
import { manufacturingProductProjectsV2Collection } from "@/lib/db/repositories/manufacturingProductProjectsV2";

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
  corporateTaxAssessment: 1,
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
  displayName: 1,
  dominanceMarginPenaltyPp: 1,
  effectiveMarginModelled: 1,
  effectivePosture: 1,
  effectiveProfitMargin: 1,
  embargoExportExposure: 1,
  embargoSuspended: 1,
  extractionRebalanceBasisAppliedTurn: 1,
  foldedCapitalStock: 1,
  forSale: 1,
  formerCapitalStock: 1,
  formerCorporationId: 1,
  formerCountryId: 1,
  formerRevenue: 1,
  freightBillingCharge: 1,
  freightBillingCredit: 1,
  freightBillingTurn: 1,
  fundedLowSaleTurns: 1,
  growthRate: 1,
  idleCapacityRetiredUnits: 1,
  inventoryDrainedUnits: 1,
  inventorySpoiledUnits: 1,
  inventoryUnits: 1,
  inventoryValueAnchor: 1,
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
  producedUnits: 1,
  producerCapacity: 1,
  producerInventory: 1,
  producerQuotes: 1,
  "producerSettlement.worldEpoch": 1,
  "producerSettlement.turn": 1,
  "producerSettlement.activeUnits": 1,
  "producerSettlement.capacityUnits": 1,
  "producerSettlement.plannedRunShare": 1,
  "producerSettlement.plannedUnits": 1,
  "producerSettlement.billedRunShare": 1,
  "producerSettlement.runCutBy": 1,
  "producerSettlement.bindingInput": 1,
  "producerSettlement.priorGlutTurns": 1,
  "producerSettlement.restartProbeFailures": 1,
  "producerSettlement.producedUnits": 1,
  "producerSettlement.offeredUnits": 1,
  "producerSettlement.soldUnits": 1,
  "producerSettlement.deliveredUnits": 1,
  "producerSettlement.revenue": 1,
  "producerSettlement.profit": 1,
  "producerSettlement.inputsConsumed": 1,
  "producerSettlement.minorInputPremium": 1,
  "producerSettlement.labourPaid": 1,
  "producerSettlement.labourArrears": 1,
  "producerSettlement.otherOperatingPaid": 1,
  "producerSettlement.otherOperatingArrears": 1,
  "producerSettlement.idleOperatingCost": 1,
  "producerSettlement.internalSupplyIncome": 1,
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
  producerZeroSalesTurns: 1,
  productLineOutputTurn: 1,
  productLineOutputUnitsByCommodity: 1,
  productLineProjectId: 1,
  productLineSoldUnitsByCommodity: 1,
  productionPolicy: 1,
  productionPolicyLevel: 1,
  profitMargin: 1,
  realizedRevenue: 1,
  representingUnionId: 1,
  retoolRescaleApplied: 1,
  revenue: 1,
  sectorNationalizationCarveFraction: 1,
  sectorNationalizationScope: 1,
  sectorType: 1,
  securedSaleFold: 1,
  sellOutsideFirst: 1,
  smooth: 1,
  soeMandate: 1,
  soldByCommodity: 1,
  soldByCommodityTurn: 1,
  soldFraction: 1,
  soldUnits: 1,
  soldUnitsByCommodity: 1,
  soldUnitsByCommodityTurn: 1,
  sprawlMarginPp: 1,
  startTurn: 1,
  stateId: 1,
  stockpileUnsold: 1,
  strategyId: 1,
  strikeCooldownUntilTurn: 1,
  strikeStartedAtTurn: 1,
  takenAtTurn: 1,
  targetGrowthRate: 1,
  throughputBindingInput: 1,
  throughputFactor: 1,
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

function batched<T extends { batchSize?: (size: number) => unknown }>(cursor: T, size: number): T {
  if (typeof cursor.batchSize === "function") cursor.batchSize(size);
  return cursor;
}

/** Issues the parallel reads the lookups are built from. */
export async function loadCorporationLookupInputs({
  db,
  options,
  embargoTurn,
  gameState,
  reconciliation,
}: {
  db: Db;
  gameState?: GameState | null;
  options:
    | {
        omitBuildQueue?: boolean;
        plantsEnabled?: boolean;
        explicitPlantCostsEnabled?: boolean;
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
  embargoTurn: number;
  reconciliation?: Promise<void>;
}) {
  const orgMembershipDocsPromise = organizationMembershipsCollection(db)
    .find({}, { projection: { countryId: 1, organizationId: 1 } })
    .toArray();
  const [
    loadedCorporations,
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
    worldPreset,
    activeManufacturingProjects,
    activeMediaProductProjects,
  ] = await Promise.all([
    batched(
      corporationsCollection(db).find(
        {},
        {
          projection: {
            // Money-move settlement history: most of each document's bytes,
            // read only by the settlement protocol under its own projection.
            ...SETTLEMENT_HISTORY_EXCLUDED,
            // Per-order political advertising receipts: written by the money
            // move that pays the seller, then never read back (the guard is
            // the move key). Two kilobytes of pure write-only history on every
            // corporation, decoded by every turn read.
            politicalMediaReceipts: 0,
            groupSupplyBasis: 0,
            priceHistory: 0,
            revenueHistory: 0,
            dividendHistory: 0,
            auditLog: 0,
            lastTurnBreakdown: 0,
            bankUnderwritingReceipts: 0,
            bankTreasuryEscrows: 0,
            bankSovereignEscrows: 0,
            bankPropForexVolume: 0,
            ceoHistory: 0,
            autopilotProposals: 0,
            autopilotAdvisories: 0,
            description: 0,
            logoUrl: 0,
            headerImageUrl: 0,
            ...(options?.mediaEditorialEnabled === true ? {} : { editorialStance: 0 }),
            ...(options?.productLinesV2Enabled === true
              ? {}
              : {
                  manufacturingProductAdvertisingObligationsV2: 0,
                  manufacturingProductAdvertisingReceiptV2: 0,
                  manufacturingProductDevelopmentReceiptV2: 0,
                  manufacturingProductDevelopmentPaidTurnV2: 0,
                }),
            ...(options?.mediaProductSlatesEnabled === true
              ? {}
              : {
                  mediaProductDevelopmentReceiptV1: 0,
                  mediaProductAdvertisingReceiptV1: 0,
                  mediaProductAdvertisingObligationsV1: 0,
                }),
          },
        }
      ),
      5000
    ).toArray(),
    // Explicit schema fields keep unknown payload out of the hot turn read.
    // The construction and PnL documents are written by their own owners.
    batched(
      corporateSectorsCollection(db).find(
        {},
        {
          projection: {
            ...SECTOR_TURN_BASE_PROJECTION,
            ...(options?.funded
              ? {}
              : {
                  foldedGrowthCost: 1,
                  foldedRevenue: 1,
                  foldedWorkers: 1,
                  internalSupplyReceipt: 1,
                  legacyGrowthRateShadow: 1,
                  legacyRevenueShadow: 1,
                  legacyTargetGrowthRateShadow: 1,
                  nationalizationProvenance: 1,
                  nppPickupReceipts: 1,
                  productLineQualityByCommodity: 1,
                  revenueShareByCommodity: 1,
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
      ),
      10000
    ).toArray(),
    // Legacy-shaped view so the headline maps, condition modifiers, and the
    // margin engine's stored-value reads keep their single-doc shape.
    findMergedRegionMetricsMany(db, {}, { projectFields: true }),
    // Projected to the fields actually read by this file (and the
    // buildNationalCommodityBalances helper it feeds). commodityPrices
    // documents carry per-state supply/demand maps which can be large; the
    // unread fields (history, metadata, etc.) compound per turn.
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
            statePlacedSupply: 1,
            stateDeliveryLimitedSupply: 1,
            stateOwnerDeliveryLimited: 1,
            nationalSupply: 1,
            nationalDemand: 1,
            reachablePrices: 1,
          },
        }
      )
      .toArray() as Promise<CommodityPrice[]>,
    // Only countryId + primeRate read here; the doc is NOT returned from
    // buildCorporationLookups so downstream consumers are unaffected.
    centralBanksCollection(db)
      .find({}, { projection: { countryId: 1, primeRate: 1, primeRateSmoothed: 1 } })
      .toArray() as Promise<CentralBank[]>,
    // All active bonds : sovereigns included. Issuer-side filtering (corporate-only)
    // happens in the bondsByCorpId loop below; holder-side keeps everything so
    // sovereign bonds held by corps contribute to portfolio anchor / share price.
    batched(
      bondsCollection(db).find(
        { matured: false },
        {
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
      5000
    ).toArray(),
    federalBudgetCollection(db)
      .find(
        {},
        {
          projection: {
            countryId: 1,
            "economicFactors.inflationRate": 1,
            // Annual real growth sizes new household income (newHouseholdIncomeRules).
            "economicFactors.gdpGrowth": 1,
            debtToGdpRatio: 1,
            surplus: 1,
            gdp: 1,
            "taxRates.domesticCorporateTax": 1,
            "taxRates.foreignCorporateTax": 1,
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
            // Wider-economy buyer: deflates state GDP to real GDP.
            priceIndex: 1,
            unionLawBias: 1,
            unionsBanned: 1,
            // Producer market shadow: public buyers are funded from the budget
            // outlay by category, converted from the budget's own currency.
            currencyCode: 1,
            "spending.byCategory": 1,
            ...(options?.politicalMediaMarketEnabled === true
              ? {
                  treasuryCashLocal: 1,
                  treasuryBalance: 1,
                }
              : {}),
          },
        }
      )
      .toArray(),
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
            "taxRates.domesticCorporateTax": 1,
            "taxRates.foreignCorporateTax": 1,
            "taxRates.incomeTaxHigh": 1,
            "taxRates.incomeTax": 1,
          },
        }
      ),
      1000
    ).toArray(),
    (reconciliation ?? Promise.resolve()).then(() =>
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
    getActiveSubsidies(db),
    batched(
      statesCollection(db).find(
        {},
        {
          projection: {
            _id: 1,
            countryId: 1,
            population: 1,
            gdp: 1,
            sectorSpecializations: 1,
            ...(options?.mediaEditorialEnabled === true
              ? { cachedEconomicLean: 1, cachedSocialLean: 1 }
              : {}),
          },
        }
      ),
      1000
    ).toArray(),
    // Only currencyCode + rate read; consumed only as exchangeRatesByCurrency map.
    exchangeRatesCollection(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray() as Promise<ExchangeRate[]>,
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
      .toArray(),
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
    (reconciliation ?? Promise.resolve()).then(() =>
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
    gameState !== undefined
      ? Promise.resolve(resolvePresetIdFromGameState(gameState))
      : loadWorldPreset(db),
    options?.productLinesV2Enabled === true
      ? manufacturingProductProjectsV2Collection<ManufacturingProductProject>(db)
          .find(
            { activeCorporationId: { $exists: true } },
            { projection: activeManufacturingProductProjectProjection() }
          )
          .toArray()
      : Promise.resolve([] as ManufacturingProductProject[]),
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
      : Promise.resolve([] as MediaProductProject[]),
  ]);
  return {
    loadedCorporations,
    loadedSectors,
    activeManufacturingProjects,
    activeMediaProductProjects,
    states,
    activeBonds,
    exchangeRateDocs,
    worldPreset,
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
  };
}
