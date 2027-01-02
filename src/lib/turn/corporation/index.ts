import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";
import { fundedSupplySettlementSummary } from "./rules/contractFundedDeliveries";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CorporationProductReads } from "./buildLookupsLoad";
import { logger } from "@/lib/observability/logger";
import { configureGroupSupply } from "./groupSupplyTurn";
import { claimProducerPath, loadProducerPath } from "@/lib/market/producerMarket/liveMode";
import { producerStageEnv, runFundedProducerTurn } from "./fundedProducerTurn";
import { registerFundedContractPairs } from "./settleFundedProducerTurn";
import { deferredTurnWorkMark } from "@/lib/turn/deferredTurnWork";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import { makeLabourDemandByState } from "@/lib/labour/labourMarket";
import { resolvePhaseLookups } from "./phaseLookups";
/**
 * Corporation turns settle operating results and distribute shareholder income.
 * processCorporationTurn shares monetary quotes across automatic dividend conversions.
 */
import { CORPORATION_TURN_GAME_CONFIG_PROJECTION } from "./gameConfigProjection";

import { getDb } from "@/lib/mongodb";
import { buildCorporationLookups, startCorporationTradeReconciliation } from "./buildLookups";
import {
  corporationExchangeRates,
  loadCorporationExchangeRates,
  loadCorporationFederalBudgets,
} from "./buildLookupsLoad";
import {
  fundedProducerReadBasis,
  startFundedProducerReads,
  type FundedEntrantSites,
} from "./fundedProducerReads";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { createSectorTurnSharedCache } from "./sectorTurnSharedCache";
import { reconcileExtractionRebalanceCapacity } from "./reconcileExtractionRebalanceCapacity";
import { buildFreightBillingBySector } from "./freightBillingTurn";
import {
  runJournaledStep,
  runJournaledStepWithOutput,
  type JournalContext,
} from "./resume/journal";
import { resilienceStageOf } from "./resume/rules";
import { shedVacantCeoSectors } from "./vacantCeoSectorShed";
import { shedInactiveCeoSectors } from "./inactiveCeoSectorShed";
import {
  installCaretakersForVacantCorps,
  isEligibleForAutoCaretaker,
  isStrandedCaretaker,
} from "./autoCaretakerVacantCorps";
import { loadEngineSixCountries } from "./engineSixCountries";
import { runNppCeoCareerPasses } from "./nppCeoPay";
import { processSectors } from "./sectorCalculations";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { buildMarketContext } from "@/lib/market/marketContext";
import { normalizeCommodityFixStage } from "@/lib/market/commodityFixStages";
import { normalizeMarketRecoveryStage } from "@/lib/market/marketRecoveryStages";
import { isFairnessDoctrineInEffect } from "@/lib/mediaRegulation/rules";
import { runClearingPrePass } from "./clearingPrePass";
import { computeQualityUpdates } from "./brandQualityTurn";
import { consumeManufacturingDevelopmentReceiptsV2 } from "@/lib/products/manufacturingProjectPersistence";
import { loadAdvertisingEfficacyByCorp } from "@/lib/advertising/persistence";
import type { CorporationTurnOptions } from "./corporationTurnOptions";
import { transitionAnchorTurn } from "@/lib/market/producerMarket/transitionRules";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { resumePendingSupplyProjections } from "./settleSupplyAgreements";
import type { CommodityType } from "@/lib/constants/commodities";
import { loadSettleableSupplyAgreements } from "./loadSettleableSupplyAgreements";
import { resolveMinWageRatioByCountry } from "@/lib/labour/minimumWageLaws";
import {
  buildUnionLawBiasByCountry,
  buildUnionsBannedByCountry,
  type LabourContext,
} from "@/lib/labour/laborCost";
import { withAutomationUnionBias } from "@/lib/automationPolicy/policies";
import { buildUnionEffectsById } from "@/lib/unions/unionLookups";
import { loadUndergroundStrengthByCountrySector } from "@/lib/unions/undergroundEffects";
import { loadCollectiveAgreementEffects } from "@/lib/unions/collectiveAgreementEffects";
import { loadIndustrialActionOutputFactors } from "@/lib/unions/industrialActionEffects";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { loadTxThresholds } from "@/lib/financialTxLog/emit";
import { getGameState } from "@/lib/gameState";
import type { ActionAuditInput } from "@/lib/db/types/actionAuditLog";
import { createCorporationTurnTimer, type CorporationTurnResult } from "./corporationTurnRuntime";
import { processEquityMarketPoolTurn } from "@/lib/equities/marketPoolTurn";
import { placePendingShareIssuances } from "@/lib/equities/primaryMarket";
import {
  loadPoliticalMediaOrdersForClearing,
  savePoliticalMediaSettlementPlans,
} from "@/lib/politicalMedia/journal";
import { applyMediaEditorialEffects } from "@/lib/mediaEditorial/applyEffects";
import { loadReleasedVentureBoosts, loadVentureBoostBySectorId } from "@/lib/products/venture/turn";
import { ventureDomainsEnabled } from "@/lib/products/venture/access";
import { resumeFoundingUnderwritingPlans } from "@/lib/banking/underwritingSettlement";
import {
  processMediaProductProjectsV1,
  startNppMediaProductsV1,
} from "@/lib/products/mediaProductPersistence";
import { getMediaProductKind } from "@/lib/products/mediaProductCatalog";
import { aggregateMediaProductSectorEffects } from "@/lib/products/rules/mediaProductRules";
import { runCorporationTurnSideEffects } from "./corporationTurnSideEffects";
import { settleCorporationTurnPayouts } from "./corporationTurnPayouts";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import type { Document } from "mongodb";
import { commodityQualityCollection } from "@/lib/db/repositories/commodityQuality";

export type { CorporationTurnResult } from "./corporationTurnRuntime";

export { CORP_TURN_RNG_SALT } from "./corporationTurnPayouts";

/**
 * Run the corporation economy, settlement, ownership, and reporting phases for one turn.
 */

export async function processCorporationTurn(
  turn?: number,
  _options: CorporationTurnOptions = {}
): Promise<CorporationTurnResult> {
  const pending: Promise<unknown>[] = [];
  return processCorporationTurnWithProducts(turn, _options, pending).finally(() =>
    Promise.all(pending)
  );
}

async function processCorporationTurnWithProducts(
  turn: number | undefined,
  _options: CorporationTurnOptions,
  pending: Promise<unknown>[]
): Promise<CorporationTurnResult> {
  const db = await getDb();
  const now = new Date();
  const phaseStartedAt = Date.now();
  const priorDeferredWorkMark = deferredTurnWorkMark();

  const timer = createCorporationTurnTimer();
  const mark = timer.mark;

  // Preamble reads are independent, so they run as one parallel round-trip
  // instead of ~7 serial ones. marketGovernorConfig must be read here, before
  // the lookup build: the market-share basis below needs the mode and the mode
  // lives in this same document, so we resolve it exactly once per turn.
  const [forexEnabled, thresholds, marketGovernorConfig, gameState] = await Promise.all([
    isForexEnabled(),
    loadTxThresholds(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          ...CORPORATION_TURN_GAME_CONFIG_PROJECTION,
          extractionOutputScaleEnabled: 1,
          ledgerShadow: 1,
        },
      }
    ),
    getGameState(db),
  ]);
  mark("preamble");
  const producerTurn = turn ?? gameState?.currentTurn ?? 0;
  const liveFromTurn = marketGovernorConfig?.producerMarketLiveFromTurn;
  const fundedForLookups =
    typeof liveFromTurn === "number" &&
    Number.isSafeInteger(liveFromTurn) &&
    producerTurn >= liveFromTurn;
  const worldEpoch = gameState?.worldEpochId;
  const fundedEnv = producerStageEnv(marketGovernorConfig);
  const fundedBasis =
    fundedForLookups && worldEpoch
      ? Promise.withResolvers<ReturnType<typeof fundedProducerReadBasis>>()
      : undefined;
  const fundedCashReady = fundedBasis ? Promise.withResolvers<void>() : undefined;
  const fundedEntrantSites = fundedBasis
    ? Promise.withResolvers<FundedEntrantSites | undefined>()
    : undefined;
  const earlyReads =
    fundedBasis && fundedCashReady && worldEpoch
      ? startFundedProducerReads(
          db,
          {
            worldEpoch,
            turn: producerTurn,
            env: fundedEnv,
            preset: resolvePresetIdFromGameState(gameState),
            entrantSites: fundedEntrantSites?.promise,
          },
          fundedBasis.promise,
          fundedCashReady.promise
        )
      : undefined;
  // Stage 2 journals each whole-call write step so an interrupted turn skips what
  // finished and stops on what it cannot prove safe to repeat.
  const journal: JournalContext = {
    db,
    stage: resilienceStageOf(marketGovernorConfig),
    turn: turn ?? gameState?.currentTurn ?? 0,
    worldEpoch: gameState?.worldEpochId,
  };
  const currentTurnOrZero = turn ?? gameState?.currentTurn ?? 0;
  const politicalMediaMarketEnabled = marketGovernorConfig?.politicalMediaMarketEnabled === true;
  const mediaEditorialEnabled = marketGovernorConfig?.mediaEditorialEnabled === true;
  const mediaOperatingModelsEnabled = marketGovernorConfig?.mediaOperatingModelsEnabled === true;
  const sectorQualityEnabled = marketGovernorConfig?.sectorQualityEnabled === true;
  const marketSystemModePromise = getMarketSystemMode(marketGovernorConfig);
  const ventureDomainsRead = ventureDomainsEnabled(db);
  const advertisingEfficacyRead = mediaOperatingModelsEnabled
    ? loadAdvertisingEfficacyByCorp(db, currentTurnOrZero - 1)
    : new Map<string, { turn: number; factor: number }>();
  const politicalMediaOrdersRead = politicalMediaMarketEnabled
    ? loadPoliticalMediaOrdersForClearing(db, turn ?? 0)
    : [];
  const releasedVentures = loadReleasedVentureBoosts(db, turn ?? 1);
  const unionsByIdRead = buildUnionEffectsById(db, currentTurnOrZero);
  const collectiveAgreementEffectsRead = loadCollectiveAgreementEffects(db, currentTurnOrZero);
  const industrialActionOutputFactorRead = loadIndustrialActionOutputFactors(db);
  const producerPathRead = loadProducerPath(db, { turn: producerTurn, worldEpoch, liveFromTurn });
  const mediaRegulationPolicyRead = marketSystemModePromise.then((mode) =>
    marketAtLeast(mode, "clearing") && marketGovernorConfig?.mediaRegulationEnabled === true
      ? statePoliciesCollection(db).findOne(
          { legislationTypeId: "us_media_communications", stateId: "federal" },
          { projection: { policyOptionIndex: 1 } }
        )
      : null
  );
  const commodityQualityRead = marketSystemModePromise.then((mode) => {
    const plantsOn = marketAtLeast(mode, "plants");
    const productLinesOn = plantsOn && marketGovernorConfig?.productLinesV2Enabled === true;
    const mediaSlatesOn =
      marketAtLeast(mode, "clearing") &&
      mediaOperatingModelsEnabled &&
      marketGovernorConfig?.mediaProductSlatesEnabled === true &&
      marketGovernorConfig?.brandLoyaltyEnabled === true &&
      marketGovernorConfig?.brandLoyaltySliceEnabled === true &&
      marketGovernorConfig?.qualityPremiumPricingEnabled === true;
    if (!sectorQualityEnabled && !productLinesOn && !mediaSlatesOn) return [];
    return commodityQualityCollection<Document>(db)
      .find<{ commodity: CommodityType; quality: number }>(
        {},
        { projection: { commodity: 1, quality: 1 } }
      )
      .batchSize(500)
      .toArray();
  });
  pending.push(
    Promise.allSettled([
      marketSystemModePromise,
      ventureDomainsRead,
      advertisingEfficacyRead,
      politicalMediaOrdersRead,
      releasedVentures,
      unionsByIdRead,
      collectiveAgreementEffectsRead,
      industrialActionOutputFactorRead,
      producerPathRead,
      mediaRegulationPolicyRead,
      commodityQualityRead,
    ])
  );
  let supplyProjectionsResumed = false;
  try {
    await resumePendingSupplyProjections(db, thresholds, now);
    supplyProjectionsResumed = true;
  } catch (error) {
    logger.error("corporationTurn", "Frozen supply receipt tail remains pending", error);
  }
  try {
    if (marketGovernorConfig?.privateBankingEnabled === true) {
      await runJournaledStep(journal, "foundingUnderwriting", "refuse", () =>
        resumeFoundingUnderwritingPlans(db, now)
      );
    }
  } catch (error) {
    fundedEntrantSites?.reject(error);
    fundedBasis?.reject(error);
    fundedCashReady?.reject(error);
    throw error;
  }
  const embargoTurnRead = Promise.resolve(gameState?.currentTurn ?? getCurrentTurn(db));
  const tradeReconciliation = startCorporationTradeReconciliation(db, embargoTurnRead);
  const tradeWrites = Promise.allSettled(Object.values(tradeReconciliation));
  const equityPoolRead = (async () => {
    try {
      const pool = await runJournaledStepWithOutput(journal, "equityPoolTurn", "refuse", () =>
        processEquityMarketPoolTurn(db, turn ?? gameState?.currentTurn ?? 0, now)
      );
      await runJournaledStep(journal, "pendingShareIssuances", "refuse", () =>
        placePendingShareIssuances(db, turn ?? gameState?.currentTurn ?? 0, now)
      );
      return pool;
    } catch (error) {
      await tradeWrites;
      throw error;
    }
  })();
  const exchangeRatesRead = fundedBasis ? loadCorporationExchangeRates(db) : undefined;
  const federalBudgetsRead = equityPoolRead.then(() =>
    loadCorporationFederalBudgets(db, politicalMediaMarketEnabled)
  );
  if (fundedBasis && exchangeRatesRead) {
    fundedBasis.resolve(
      Promise.all([exchangeRatesRead, federalBudgetsRead]).then(([rows, federalBudgets]) =>
        fundedProducerReadBasis({
          federalBudgets,
          exchangeRatesByCurrency: corporationExchangeRates(
            rows,
            resolvePresetIdFromGameState(gameState)
          ),
        })
      )
    );
  }
  fundedCashReady?.resolve(equityPoolRead.then(() => undefined));
  void federalBudgetsRead.catch(() => {});
  const equityPoolTurn = await equityPoolRead;
  mark("equityMarketPool");
  // SINGLE SOURCE OF TRUTH for this turn's market mode, both the market-share
  // basis just below and `buildMarketContext` further down consume it. Do not
  // re-resolve it; a second `getMarketSystemMode()` call is how the two drifted.
  const marketSystemMode = await marketSystemModePromise;

  // Phase 1: Build all lookup maps from DB (one parallel fetch)
  // Market share (which drives the dominance growth-cost multiplier) switches
  // to the owned-capacity basis under the plants tier.
  const plantsEnabledForMarketShare = marketAtLeast(marketSystemMode, "plants");
  const sectorReadReady =
    plantsEnabledForMarketShare &&
    !Number.isSafeInteger(marketGovernorConfig?.producerExtractionCapacityRebasedTurn)
      ? reconcileExtractionRebalanceCapacity(db, {
          plantsEnabled: true,
          turn: turn ?? gameState?.currentTurn ?? 0,
          now,
          config: marketGovernorConfig,
        })
      : undefined;
  const interstateMoneyWiringEnabled =
    (marketGovernorConfig as { interstateMoneyWiringEnabled?: boolean } | null)
      ?.interstateMoneyWiringEnabled === true;
  // Canonical freight billing (default OFF): when on, last turn's per-state
  // shipping money is loaded from sourcingNetworkLoad and apportioned across
  // sectors below. Off leaves lookup maps empty and billing inert.
  const canonicalFreightBillingEnabled =
    (marketGovernorConfig as { canonicalFreightBillingEnabled?: boolean } | null)
      ?.canonicalFreightBillingEnabled === true;
  const postLookupInputs = Promise.all([
    ventureDomainsRead,
    politicalMediaOrdersRead,
    advertisingEfficacyRead,
  ]);
  const mediaProductSlatesEnabled =
    marketAtLeast(marketSystemMode, "clearing") &&
    mediaOperatingModelsEnabled &&
    marketGovernorConfig?.mediaProductSlatesEnabled === true &&
    marketGovernorConfig?.brandLoyaltyEnabled === true &&
    marketGovernorConfig?.brandLoyaltySliceEnabled === true &&
    marketGovernorConfig?.qualityPremiumPricingEnabled === true;
  const mediaRegulationEnabled =
    marketAtLeast(marketSystemMode, "clearing") &&
    marketGovernorConfig?.mediaRegulationEnabled === true;
  const phaseLookups: Parameters<typeof resolvePhaseLookups>[3] = {};
  const labourLawsRead = federalBudgetsRead.then(async (budgets) => {
    const bannedUnionCountryIds = buildUnionsBannedByCountry(budgets);
    const [undergroundStrengthByCountrySector, minWageRatioByCountry] = await Promise.all([
      loadUndergroundStrengthByCountrySector(db, bannedUnionCountryIds),
      resolveMinWageRatioByCountry(db, budgets, marketGovernorConfig?.minimumWageLawStage),
    ]);
    return { bannedUnionCountryIds, undergroundStrengthByCountrySector, minWageRatioByCountry };
  });
  const supplyAgreementsEnabled = marketGovernorConfig?.supplyAgreementsEnabled === true;
  const supplyAgreementsRead = supplyAgreementsEnabled
    ? loadSettleableSupplyAgreements({ db, turn: turn ?? 0, now })
    : Promise.resolve(undefined);
  const productLinesV2Enabled =
    plantsEnabledForMarketShare && marketGovernorConfig?.productLinesV2Enabled === true;
  let earlyProducts: ReturnType<typeof processProducts> | undefined;
  pending.push(Promise.allSettled([supplyAgreementsRead]));
  const engineSix = Promise.withResolvers<Set<string>>();
  const lookupsRead = buildCorporationLookups(db, {
    plantsEnabled: plantsEnabledForMarketShare,
    funded: fundedForLookups,
    explicitPlantCostsEnabled:
      plantsEnabledForMarketShare && marketGovernorConfig?.explicitPlantCostsEnabled === true,
    productionTurn: turn,
    moneyWiringEnabled: interstateMoneyWiringEnabled,
    canonicalFreightBillingEnabled,
    mediaEditorialEnabled:
      mediaEditorialEnabled ||
      (mediaRegulationEnabled &&
        typeof gameState?.currentYear === "number" &&
        gameState.currentYear <= 1986),
    mediaProductSlatesEnabled,
    politicalMediaMarketEnabled: marketGovernorConfig?.politicalMediaMarketEnabled === true,
    productLinesV2Enabled,
    onProductInputs: (reads) => {
      fundedEntrantSites?.resolve(
        reads.sites.then(({ corporations, allSectors }) =>
          allSectors ? { corporations, allSectors } : undefined
        )
      );
      earlyProducts = processProducts(reads);
    },
    gameConfig: marketGovernorConfig,
    extractionOutputScaleEnabled: marketGovernorConfig?.extractionOutputScaleEnabled === true,
    gameState,
    embargoTurnRead,
    tradeReconciliation,
    sectorReadReady,
    exchangeRatesRead,
    onCorporations: (corporations) => {
      const candidates = new Map<CountryId, { countryId: CountryId; ceoType: "npp" }>();
      for (const corp of corporations) {
        if (
          !candidates.has(corp.countryId) &&
          (corp.ceoType === "npp" || isEligibleForAutoCaretaker(corp) || isStrandedCaretaker(corp))
        )
          candidates.set(corp.countryId, { countryId: corp.countryId, ceoType: "npp" });
      }
      engineSix.resolve(loadEngineSixCountries(db, [...candidates.values()]));
    },
    federalBudgetsRead,
  });
  function processProducts(reads: CorporationProductReads) {
    const currentYear = gameState?.currentYear;
    const work = [
      mediaProductSlatesEnabled && typeof currentYear === "number"
        ? Promise.all([reads.sites, reads.media]).then(
            ([{ corporations, sectorsByCorp }, projects]) =>
              projects
                ? runJournaledStepWithOutput(journal, "nppMediaProducts", "refuse", () =>
                    startNppMediaProductsV1({
                      db,
                      corporations,
                      sectorsByCorp,
                      projectsByCorporationId: projects,
                      currentYear,
                      currentTurn: turn ?? 1,
                    })
                  )
                : []
          )
        : [],
      ventureDomainsRead.then(async (enabled) => {
        if (!enabled.media && !enabled.manufacturing) return undefined;
        const [sites, released] = await Promise.all([reads.sites, releasedVentures]);
        return loadVentureBoostBySectorId(db, {
          turn: turn ?? 1,
          sectorsByCorp: sites.sectorsByCorp,
          enabled,
          released,
        });
      }),
      productLinesV2Enabled
        ? Promise.all([reads.sites, reads.manufacturing, advertisingEfficacyRead]).then(
            ([{ corporations }, projects, advertisingEfficacyByCorpId]) =>
              projects
                ? runJournaledStep(journal, "manufacturingReceipts", "refuse", () =>
                    consumeManufacturingDevelopmentReceiptsV2({
                      db,
                      corporations,
                      projectsByCorporationId: projects,
                      completedTurn: (turn ?? gameState?.currentTurn ?? 0) - 1,
                      advertisingEfficacyByCorporationId: advertisingEfficacyByCorpId,
                    })
                  )
                : undefined
          )
        : undefined,
    ] as const;
    const mediaReady = Promise.allSettled([work[0]]);
    const settled = Promise.allSettled(work);
    pending.push(settled);
    return { mediaReady, settled };
  }
  const productsRead =
    earlyProducts ??
    processProducts({
      sites: lookupsRead,
      manufacturing: lookupsRead.then(
        (lookups) => lookups.manufacturingProductByCorpId,
        () => undefined
      ),
      media: lookupsRead.then(
        (lookups) => lookups.mediaProductProjectsByCorpId,
        () => undefined
      ),
    });
  void lookupsRead.then(
    () => fundedEntrantSites?.resolve(undefined),
    (error: unknown) => {
      fundedEntrantSites?.reject(error);
      engineSix.reject(error);
    }
  );
  const lookupWork = [
    lookupsRead,
    mediaRegulationPolicyRead,
    postLookupInputs,
    unionsByIdRead,
    collectiveAgreementEffectsRead,
    industrialActionOutputFactorRead,
    labourLawsRead,
    engineSix.promise,
    // The opening marker and path latch depend only on the world and turn.
    // Read after recovery with the other inputs. Claim the path only below.
    producerPathRead,
    resolvePhaseLookups(db, marketGovernorConfig, currentTurnOrZero, phaseLookups),
  ] as const;
  const [
    lookups,
    mediaRegulationPolicy,
    [productVentureDomainsEnabled, politicalMediaOrders, advertisingEfficacyByCorpId],
    unionsById,
    collectiveAgreementEffects,
    industrialActionOutputFactorBySectorId,
    { bannedUnionCountryIds, undergroundStrengthByCountrySector, minWageRatioByCountry },
    engineSixCountries,
    producerPath,
  ] = await Promise.all(lookupWork).catch(async (error: unknown) => {
    // Every in-flight write must finish before recovery can retry the phase.
    await Promise.allSettled([...lookupWork, sectorReadReady, tradeWrites]);
    throw error;
  });
  Object.assign(lookups, phaseLookups);
  // Where an unstamped sector's build deliveries catch up from (#5169).
  lookups.worldBuildsSettledTurn = gameState?.buildDeliverySettledTurn;
  const applyStartedMediaProjects = (
    startedNppProjects: Awaited<ReturnType<typeof startNppMediaProductsV1>>
  ) => {
    if (
      mediaProductSlatesEnabled &&
      lookups.mediaProductProjectsByCorpId &&
      typeof gameState?.currentYear === "number"
    ) {
      for (const project of startedNppProjects) {
        const development = lookups.mediaProductDevelopmentByCorpId ?? new Map();
        development.set(project.corporationId, project);
        lookups.mediaProductDevelopmentByCorpId = development;
        const bySector = lookups.mediaProductProjectsBySectorId ?? new Map();
        const sectorProjects = bySector.get(project.sectorId) ?? [];
        sectorProjects.push(project);
        bySector.set(project.sectorId, sectorProjects);
        lookups.mediaProductProjectsBySectorId = bySector;
      }
    }
  };
  const applyProductLookups = async () => {
    const [media, boosts, manufacturing] = await productsRead.settled;
    if (media.status === "rejected") throw media.reason;
    if (boosts.status === "rejected") throw boosts.reason;
    if (manufacturing.status === "rejected") throw manufacturing.reason;
    if (producerPath !== "funded") applyStartedMediaProjects(media.value);
    if (boosts.value) lookups.productVentureBoostBySectorId = boosts.value;
  };
  const currentYear = gameState?.currentYear;
  // Soft-budget gate for the turn path (see sectorTurn's affordability brake and
  // nppInsolvencyDissolution, which already exempts planned economies). Read off
  // the preamble's gameConfig projection, same document, no second round-trip.
  const commandEconomyEnabled =
    (marketGovernorConfig as { commandEconomyEnabled?: boolean } | null)?.commandEconomyEnabled ===
    true;
  const privateBankingEnabled =
    (marketGovernorConfig as { privateBankingEnabled?: boolean } | null)?.privateBankingEnabled ===
    true;
  const treasuryCashLedgerEnabled = marketGovernorConfig?.treasuryCashLedgerEnabled === true;
  lookups.consumerInflationExpectationsEnabled =
    marketGovernorConfig?.consumerInflationExpectationsEnabled === true;
  mark("buildLookups+gameState");

  // Sector profit carves an explicit, per-sector/per-era labor cost out of
  // maintenance (resolved per sector inside processSectors from sectorType +
  // currentYear).
  const labour: LabourContext = {
    wagesEnabled: true,
    // minimumWageLawStage: the national minimum wage law in force sets the floor.
    minWageRatioByCountry,
    minWageRatioByState: lookups.minWageRatioByState,
    unionsEnabled: true,
    fullEnabled: true,
    unionLawBiasByCountry: withAutomationUnionBias(
      buildUnionLawBiasByCountry(lookups.federalBudgets),
      lookups.automationPolicyByCountry
    ),
    unionLawBiasByState: lookups.unionLawBiasByState,
    unionsBannedByCountry: bannedUnionCountryIds,
    undergroundStrengthByCountrySector,
    // Resolved per-sector via `CorporateSector.representingUnionId`, not by
    // (countryId, sectorType), see `sectorLabour.ts`.
    unionsById,
    collectiveAgreementWageFloorBySectorId: collectiveAgreementEffects?.wageFloorBySectorId,
    collectiveAgreementPackageLaborCostMultiplierBySectorId:
      collectiveAgreementEffects?.packageLaborCostMultiplierBySectorId,
    collectiveAgreementPackageProductivityMultiplierBySectorId:
      collectiveAgreementEffects?.packageProductivityMultiplierBySectorId,
    collectiveAgreementPackageMoraleDeltaBySectorId:
      collectiveAgreementEffects?.packageMoraleDeltaBySectorId,
    noStrikeProtectedSectorIds: collectiveAgreementEffects?.noStrikeProtectedSectorIds,
    industrialActionOutputFactorBySectorId,
    lawLeversByCountry: lookups.lawLeversByCountry,
    lawLeversByState: lookups.lawLeversByState,
  };
  mark("labourContext");

  const brandLoyaltyEnabled = marketGovernorConfig?.brandLoyaltyEnabled === true;
  // Quality → premium coupling only bites when quality is actually computed AND
  // the Package-B gate is on (default off ⇒ clearing revenue unchanged).
  const qualityPremiumPricingEnabled =
    sectorQualityEnabled && marketGovernorConfig?.qualityPremiumPricingEnabled === true;

  // Private supply agreements: contracted output per supplier corp per commodity.
  // A supply agreement reserves the contracted volume for the buyer (additive);
  // the supplier's surplus above it still clears on the open market.
  // Every per-corp contract map below is keyed by `supplyAgreementScopeKey`:
  // the commodity alone, because every agreement is corporation-wide.
  const loadedSupplyAgreements = await supplyAgreementsRead;
  let contractedByCorpCommodity = loadedSupplyAgreements
    ? new Map<string, Map<string, number>>()
    : undefined;
  const settleableAgreements = loadedSupplyAgreements?.agreements;
  // Populated during clearing: supplier corpId → scope key → contracted units
  // that actually cleared this turn. Drives the post-clearing premium settlement.
  const contractSettlementByCorp = new Map<string, Map<string, number>>();
  // Plants tier: supplier corpId → scope key → units actually produced this
  // turn (the offered book under plants IS real production). Drives the
  // supply-agreement shortfall penalty, a contract is a promise about goods,
  // so under-PRODUCING against it is the breach, not under-selling it.
  const producedByCorpCommodity = new Map<string, Map<string, number>>();
  // Ticket #1147: the involuntary-constraint ceiling, accumulated on exactly
  // the same corp/commodity keys as `producedByCorpCommodity` so the damages
  // leg can compare like with like. A supplier whose plants were starved of
  // inputs, throttled by a glutted market or struck is billed against what it
  // could have made, not against a nameplate it could never reach.
  const achievableByCorpCommodity = new Map<string, Map<string, number | null>>();
  // The slice (A2b) only bites when BOTH the master flag and the slice gate are
  // on, accrual can run shadow (A1/A2) with the slice still off.
  const brandLoyaltySliceEnabled =
    brandLoyaltyEnabled && marketGovernorConfig?.brandLoyaltySliceEnabled === true;
  const market = buildMarketContext(marketSystemMode, {
    cap: marketGovernorConfig?.marketGovernorCap,
    rampTurns: marketGovernorConfig?.marketGovernorRampTurns,
    currentTurn: turn ?? gameState?.currentTurn ?? 0,
    glideStartTurn: marketGovernorConfig?.marketGovernorGlideStartTurn,
    glideTurns: marketGovernorConfig?.marketGovernorGlideTurns,
    glideMode: marketGovernorConfig?.marketGovernorGlideMode,
    glideFloor: marketGovernorConfig?.marketGovernorGlideFloor,
  });
  market.explicitPlantCostsEnabled = marketGovernorConfig?.explicitPlantCostsEnabled === true;
  market.commodityFixStage = normalizeCommodityFixStage(marketGovernorConfig?.commodityFixStage);
  market.marketRecoveryStage = normalizeMarketRecoveryStage(
    marketGovernorConfig?.marketRecoveryStage
  );
  market.mediaRegulationEnabled = mediaRegulationEnabled;
  market.mediaEditorialEnabled = mediaEditorialEnabled;
  if (mediaRegulationEnabled) {
    market.mediaRegulationPolicyOptionIndex =
      typeof mediaRegulationPolicy?.policyOptionIndex === "number"
        ? Math.max(0, Math.min(6, Math.trunc(mediaRegulationPolicy.policyOptionIndex)))
        : 3;
    market.mediaFairnessDoctrineEnabled = isFairnessDoctrineInEffect(
      gameState?.currentYear,
      market.mediaRegulationPolicyOptionIndex
    );
  }
  const sharedCache =
    producerPath === "funded"
      ? createSectorTurnSharedCache({
          lookups,
          currentTurn: producerTurn,
          currentYear,
          techTreesEnabled: true,
          labour,
          plantsEnabled: market.plantsEnabled,
        })
      : undefined;
  // Canonical freight billing: apportion last turn's state-scoped shipping money onto sectors once, before the per-corp loop, and thread it through the market context. Flag-gated: with the flag off, lookup maps are empty and no billing is computed or persisted.
  if (canonicalFreightBillingEnabled) {
    const billing = buildFreightBillingBySector({
      lookups,
      sharedCache,
      currentTurn: turn ?? gameState?.currentTurn ?? 0,
      plantsEnabled: market.plantsEnabled,
      currentYear,
      commandEconomyEnabled,
    });
    market.freightBillingChargeBySectorId = billing.chargeBySectorId;
    market.freightBillingCreditBySectorId = billing.creditBySectorId;
  }
  const groupMembership = await configureGroupSupply(
    db,
    market,
    marketGovernorConfig?.groupSupplyCoordinationEnabled === true,
    lookups.supplyGroupMembership
  );
  const fundedHistory =
    producerPath === "funded"
      ? producerEconomyTurnsCollection<Document>(db).findOne(
          { worldEpoch, turn: { $lt: producerTurn } },
          { projection: { _id: 1 } }
        )
      : undefined;
  if (fundedHistory) pending.push(Promise.allSettled([fundedHistory]));
  if (producerPath === "legacy") await applyProductLookups();
  else if (mediaProductSlatesEnabled) {
    const [media] = await productsRead.mediaReady;
    if (media.status === "rejected") throw media.reason;
    applyStartedMediaProjects(media.value);
  }
  // The producer path is read here, before the clearing pre-pass, so a funded
  // turn can skip legacy-only clearing work. It is claimed below, before any
  // producer money moves.
  const {
    clearingInvariantBreaches,
    brandLoyaltyUpdates,
    contractedByCorpCommodity: clearingContractedByCorpCommodity,
    buyerDemandByCorpCommodity,
    politicalMediaSettlementPlans: legacyAdPlans,
    settleFundedAds,
  } = runClearingPrePass({
    sharedCache,
    resetTargets:
      treasuryCashLedgerEnabled && politicalMediaOrders?.length
        ? await loadResetTreasuryCashTargetsFromGameState(db, gameState)
        : undefined,
    groupMembership,
    lookups,
    market,
    turn,
    currentYear,
    commandEconomyEnabled,
    supplyAgreementsEnabled,
    settleableAgreements,
    contractedByCorpCommodity,
    contractSettlementByCorp,
    producedByCorpCommodity,
    achievableByCorpCommodity,
    brandLoyaltyEnabled,
    brandLoyaltySliceEnabled,
    qualityPremiumPricingEnabled,
    politicalMediaOrders,
    treasuryCashLedgerEnabled,
    fundedProducerTurn: producerPath === "funded",
    fundedWorldEpoch:
      producerPath === "funded" ? (gameState?.worldEpochId ?? undefined) : undefined,
  });
  contractedByCorpCommodity = clearingContractedByCorpCommodity;
  mark("marketContext");
  let mediaEditorialTask: Promise<PromiseSettledResult<void>[]> = Promise.resolve([]);
  if (mediaEditorialEnabled && !mediaOperatingModelsEnabled && market.editorialOutletsByState) {
    const outletsByState = market.editorialOutletsByState;
    mediaEditorialTask = Promise.allSettled([
      runJournaledStep(journal, "mediaEditorial", "refuse", () =>
        applyMediaEditorialEffects({
          db,
          turn: turn ?? gameState?.currentTurn ?? 0,
          outletsByState,
          lawLeversByCountry: lookups.lawLeversByCountry,
        })
      ),
    ]);
  }

  // Output quality (four pillars): compute per-sector quality → corp
  // averageQuality + per-commodity quality (propagates to next turn's inputs).
  // Independent of clearing; flag-gated. Display/telemetry only in this phase.
  let qualityCorpUpdates = new Map<string, number>();
  let newCommodityQuality: Map<CommodityType, number> | null = null;
  if (sectorQualityEnabled || lookups.productLinesV2Enabled || mediaProductSlatesEnabled) {
    const laggedQ = new Map<CommodityType, number>();
    for (const d of await commodityQualityRead) {
      if (typeof d.quality === "number") laggedQ.set(d.commodity, d.quality);
    }
    const qTurn = turn ?? 0;
    const qRatesCache = new Map<string, { outputs: CommodityType[]; inputs: CommodityType[] }>();
    const qCorps: import("./brandQualityTurn").QualityCorpInput[] = [];
    for (const [corpId, sectors] of lookups.sectorsByCorp) {
      const corp = lookups.corpById.get(corpId);
      const qSectors: Array<import("./brandQualityTurn").QualityCorpInput["sectors"][number]> =
        new Array(sectors.length);
      for (let i = 0; i < sectors.length; i++) {
        const sector = sectors[i];
        const transitioning =
          sector.transitionFromStrategyId != null && sector.transitionStartTurn != null;
        const rateKey = transitioning
          ? null
          : `${sector.sectorType}|${sector.strategyId ?? "standard"}`;
        let cached = rateKey ? qRatesCache.get(rateKey) : undefined;
        if (!cached) {
          const rates = getEffectiveStrategyRates(
            sector.sectorType,
            sector.strategyId ?? "standard",
            sector.transitionFromStrategyId,
            sector.transitionStartTurn,
            qTurn
          );
          const outputs: CommodityType[] = [];
          if (rates.supply) {
            for (const c in rates.supply) {
              if ((rates.supply[c as CommodityType] ?? 0) > 0) outputs.push(c as CommodityType);
            }
          }
          const inputs: CommodityType[] = [];
          if (rates.demand) {
            for (const c in rates.demand) {
              if ((rates.demand[c as CommodityType] ?? 0) > 0) inputs.push(c as CommodityType);
            }
          }
          cached = { outputs, inputs };
          if (rateKey) qRatesCache.set(rateKey, cached);
        }
        qSectors[i] = {
          sectorId: sector._id.toString(),
          revenueWeight: Math.max(0, sector.revenue),
          wageLevel: typeof sector.wageLevel === "number" ? sector.wageLevel : 1,
          outputs: cached.outputs,
          inputs: cached.inputs,
        };
      }
      qCorps.push({
        corpId,
        techScore: corp?.rdScore ?? 0,
        operationsStrength: corp?.logisticsStrength ?? 0,
        sectors: qSectors,
      });
    }
    const { corpQuality, corpPillars, commodityQuality, sectorQualityBySectorId } =
      computeQualityUpdates(qCorps, laggedQ);
    lookups.productSectorQualityById = sectorQualityBySectorId;
    if (sectorQualityEnabled) {
      qualityCorpUpdates = corpQuality;
      newCommodityQuality = commodityQuality;
    }
    // Keep in-memory corp docs current so the history snapshot charts this turn.
    for (const [corpId, q] of corpQuality) {
      const corp = lookups.corpById.get(corpId);
      if (corp) {
        corp.averageQuality = q;
        const pillars = corpPillars.get(corpId);
        if (pillars) corp.qualityPillars = pillars;
      }
    }
  }
  const [mediaEditorialResult] = await mediaEditorialTask;
  if (mediaEditorialResult?.status === "rejected") throw mediaEditorialResult.reason;

  if (mediaProductSlatesEnabled && lookups.mediaProductProjectsByCorpId) {
    const mediaProjects = lookups.mediaProductProjectsByCorpId;
    await runJournaledStep(journal, "mediaProductProjects", "refuse", () =>
      processMediaProductProjectsV1({
        db,
        corporations: lookups.corporations,
        projectsByCorporationId: mediaProjects,
        currentTurn: turn ?? 1,
        sectorQualityBySectorId: lookups.productSectorQualityById ?? new Map(),
        advertisingEfficacyByCorporationId: advertisingEfficacyByCorpId,
      })
    );
    const projectsBySectorId = new Map<
      string,
      import("@/lib/products/mediaProduct").MediaProductProject[]
    >();
    const developmentByCorpId = new Map<
      string,
      import("@/lib/products/mediaProduct").MediaProductProject
    >();
    for (const [corporationId, projects] of lookups.mediaProductProjectsByCorpId) {
      for (const project of projects) {
        const sectorProjects = projectsBySectorId.get(project.sectorId) ?? [];
        sectorProjects.push(project);
        projectsBySectorId.set(project.sectorId, sectorProjects);
        if (project.activeDevelopmentCorporationId) {
          developmentByCorpId.set(corporationId, project);
        }
      }
    }
    lookups.mediaProductProjectsBySectorId = projectsBySectorId;
    lookups.mediaProductDevelopmentByCorpId = developmentByCorpId;
    const mediaProductQualityBySectorId = new Map<string, number>();
    const mediaProductLoyaltyBonusBySectorId = new Map<string, number>();
    for (const sectors of lookups.sectorsByCorp.values()) {
      for (const sector of sectors) {
        const sectorId = sector._id.toString();
        const rawProjects = projectsBySectorId.get(sectorId);
        if (!rawProjects || rawProjects.length === 0) continue;
        const projects: {
          project: (typeof rawProjects)[number] & { id: (typeof rawProjects)[number]["_id"] };
          kind: NonNullable<ReturnType<typeof getMediaProductKind>>;
        }[] = [];
        for (let i = 0; i < rawProjects.length; i++) {
          const project = rawProjects[i];
          const kind = getMediaProductKind(project.kindId);
          if (kind && sector.strategyId === kind.modelId) {
            projects.push({ project: { ...project, id: project._id }, kind });
          }
        }
        if (projects.length === 0) continue;
        const effect = aggregateMediaProductSectorEffects({
          projects,
          baseQuality: lookups.productSectorQualityById?.get(sectorId) ?? null,
        });
        if (effect.quality !== null) mediaProductQualityBySectorId.set(sectorId, effect.quality);
        if (effect.loyaltyBonus > 0) {
          mediaProductLoyaltyBonusBySectorId.set(sectorId, effect.loyaltyBonus);
        }
      }
    }
    lookups.mediaProductQualityBySectorId = mediaProductQualityBySectorId;
    lookups.mediaProductLoyaltyBonusBySectorId = mediaProductLoyaltyBonusBySectorId;
  }

  // Phase 1a2: auto-install NPP caretakers on corps left CEO-less by a hard
  // departure (retire/relocate/resign/residency/deletion/ban set ceoVacant), so
  // they run via the clamped NPP brain instead of shedding to unowned. Mutates
  // the in-memory corp docs, so it must precede the vacant/inactive sheds below.
  // Inactivity never sets ceoVacant, so idle-but-seated CEOs are not covered.
  const { installed: caretakersInstalled } = await runJournaledStepWithOutput(
    journal,
    "autoCaretakers",
    "refuse",
    () => installCaretakersForVacantCorps(db, lookups, { turn: turn ?? 0, now })
  );
  if (caretakersInstalled > 0) {
    console.log(
      `[corporationTurn] auto-installed ${caretakersInstalled} NPP caretaker(s) on vacant corp(s)`
    );
  }
  mark("autoCaretaker");

  // NPP engine 6: NPP-run plants right-size structural overcapacity.
  // NPP engine 6 bookkeeping: once a game day, fold each NPP CEO's margin
  // against sector peers into its CEO track record. Reads last turn's sector
  // results from the snapshot, before the sheds below mutate it. No decision
  // reads it below v6, so a failure only loses one sample.
  await runJournaledStep(journal, "nppCeoCareer", "refuse", () =>
    runNppCeoCareerPasses(db, lookups, turn ?? 0)
  );
  const seatedNppCountries = new Set<string>();
  for (const corp of lookups.corporations) {
    if (corp.ceoType === "npp") seatedNppCountries.add(corp.countryId);
  }
  const filteredEngineSix = new Set<string>();
  for (const countryId of engineSixCountries) {
    if (seatedNppCountries.has(countryId)) filteredEngineSix.add(countryId);
  }
  lookups.engineSixCountries = filteredEngineSix;
  mark("nppCeoTrackRecord");

  // Forensics/alt-detection audit spine: aggregate, not-per-corp entries for
  // this turn's silent auto-mutations (vacant/inactive-CEO shedding, NPP
  // caretaker installs, subsidiary cleanup). Batched into one `recordAuditBulk`
  // at the end to avoid N+1 writes on the corp-turn hotspot.
  const corpAuditEntries: ActionAuditInput[] = [];
  if (caretakersInstalled > 0) {
    corpAuditEntries.push({
      source: "turn",
      category: "corp",
      action: "corp.auto_caretaker_install",
      phase: "corporationTurn",
      subject: { type: "corpBatch", name: "vacant-ceo corps" },
      outcome: "ok",
      meta: { count: caretakersInstalled },
    });
  }

  // Phase 1b: CEO-less player corps lose market footprint to unowned pools (same turn as step 2)
  // MUTATES lookups.sectorsByCorp, adjusts revenue/workers so processSectors sees reduced values.
  // Order matters: vacant shed runs first, then inactive-CEO shed (which excludes vacant corps).
  const vacantShedResult = await runJournaledStepWithOutput(journal, "vacantCeoShed", "rerun", () =>
    shedVacantCeoSectors(db, lookups, now, market.plantsEnabled, turn ?? 0)
  );
  const inactiveShedResult = await runJournaledStepWithOutput(
    journal,
    "inactiveCeoShed",
    "rerun",
    () => shedInactiveCeoSectors(db, lookups, now, market.plantsEnabled, turn ?? 0)
  );
  if (vacantShedResult.corporateSectorsUpdated > 0) {
    corpAuditEntries.push({
      source: "turn",
      category: "corp",
      action: "corp.auto_sector_shed",
      phase: "corporationTurn",
      subject: { type: "corpBatch", name: "vacant-ceo sector shed" },
      outcome: "ok",
      meta: {
        reason: "vacant_ceo",
        sectorsUpdated: vacantShedResult.corporateSectorsUpdated,
        revenueShed: Math.round(vacantShedResult.totalRevenueShed),
      },
    });
  }
  if (inactiveShedResult.corporateSectorsUpdated > 0) {
    corpAuditEntries.push({
      source: "turn",
      category: "corp",
      action: "corp.auto_sector_shed",
      phase: "corporationTurn",
      subject: { type: "corpBatch", name: "inactive-ceo sector shed" },
      outcome: "ok",
      meta: {
        reason: "inactive_ceo",
        sectorsUpdated: inactiveShedResult.corporateSectorsUpdated,
        revenueShed: Math.round(inactiveShedResult.totalRevenueShed),
      },
    });
  }
  mark("shedSectors");

  // Phase 2: Process all corporations and sectors (pure computation, no DB calls)
  // Funded-market cutover: one producer path per turn, claimed before any
  // producer money moves. On a funded turn the market settles first and the
  // legacy pass takes revenue and margin from its receipts.
  if (gameState?.worldEpochId)
    await claimProducerPath(db, {
      worldEpoch: gameState.worldEpochId,
      turn: producerTurn,
      path: producerPath,
      phase: "corporation",
    });
  let funded: Awaited<ReturnType<typeof runFundedProducerTurn>> | undefined;
  if (producerPath === "funded") {
    if (settleableAgreements?.length) registerFundedContractPairs(lookups, settleableAgreements);
    if (market.marketRecoveryStage)
      throw new Error("marketRecoveryStage must be 0 on a funded producer turn");
    const worldEpoch = gameState!.worldEpochId!;
    const transitionAnchor = transitionAnchorTurn(
      gameState?.producerOpening?.worldEpoch === worldEpoch
        ? gameState.producerOpening.turn + 1
        : undefined,
      marketGovernorConfig?.producerTransitionPackageEnabled
    );
    funded = await runFundedProducerTurn(db, {
      withholdCorporateTax: treasuryCashLedgerEnabled,
      turn: producerTurn,
      worldEpoch,
      lookups,
      // Fresh collectors: the legacy pass below records labour telemetry once.
      env: {
        lookups,
        currentTurn: producerTurn,
        currentYear,
        techTreesEnabled: true,
        labour,
        wageIndexByState: new Map(),
        automationIndexByState: new Map(),
        pendingStrikeEvents: [],
        labourDemandByState: makeLabourDemandByState(),
        labourDemandWageIndexByState: new Map(),
        advertisingInput: true,
        ...fundedEnv,
        transitionFirstFundedTurn: transitionAnchor,
      } satisfies ProducerPhysicalEnv,
      seedHouseholds: (await fundedHistory) == null,
      earlyReads,
      advanceReferences: exchangeRatesRead
        ? { gameConfig: marketGovernorConfig, exchangeRates: exchangeRatesRead }
        : undefined,
      firstFundedTurn: transitionAnchor,
    }).catch((error: unknown) => {
      throw new TurnMustStopError("corporationTurn", error);
    });
    mark("fundedProducerMarket");
  }
  const fundedSupplySummary =
    producerPath === "funded" && settleableAgreements?.length
      ? fundedSupplySettlementSummary(
          funded?.tradeReceipt ?? {
            turn: producerTurn,
            offers: [],
            orders: [],
            fills: [],
            tradeCount: 0,
          },
          settleableAgreements
        )
      : undefined;
  if (funded) delete funded.tradeReceipt;
  if (producerPath === "funded") await applyProductLookups();
  const politicalMediaSettlementPlans =
    funded && settleFundedAds ? settleFundedAds(funded.advertisingProducts) : legacyAdPlans;
  if (politicalMediaSettlementPlans.length > 0) {
    await runJournaledStep(journal, "politicalMediaPlans", "refuse", () =>
      savePoliticalMediaSettlementPlans(db, politicalMediaSettlementPlans)
    );
  }
  mark("politicalMediaPlans");
  const plannedPoliticalMediaOrders = new Map<
    string,
    (typeof politicalMediaSettlementPlans)[number]["plan"]
  >();
  for (const { orderId, plan } of politicalMediaSettlementPlans) {
    plannedPoliticalMediaOrders.set(orderId, plan);
  }
  const {
    sectorOps,
    corpOps,
    manufacturingDevelopmentCashOps,
    corpSnapshots,
    ceoSalaryPayments,
    dividendPayments,
    capitalDividendPayments,
    passThroughTaxedDividendPayments,
    corpDividendPaymentsAnchorByCorpId,
    corpDividendTaxedAtSourceAnchorByCorpId,
    corpDividendTaxableInclusionAnchorByCorpId,
    corpDividendPaymentsAnchorByCorpCurrency,
    sectorFxSpreadFees,
    fundDividendAccruals,
    equityPoolDividendAccruals,
    domesticIncomeByCountry,
    foreignIncomeByCountry,
    domesticIncomeByOperatingState,
    foreignIncomeByOperatingState,
    growthInvestmentByOperatingState,
    totalRevenueGenerated,
    totalIncomeGenerated,
    sectorsProcessed,
    profitMarginByCorpId,
    labourWageIndexByState,
    automationIndexByState,
    labourDemandByState,
    labourDemandWageIndexByState,
    automationDisplacedByState,
    strikeEvents,
    capacityBindingEvents,
    settledMarketingSpendAnchorByBuyerId,
    advertisingDeliveredAnchorBySellerId,
    sectorTurnEnv,
    universalTaxByCountry,
  } = processSectors(
    lookups,
    turn,
    now,
    true,
    currentYear,
    labour,
    market,
    commandEconomyEnabled,
    privateBankingEnabled,
    new Set(equityPoolTurn.activeCurrencies),
    treasuryCashLedgerEnabled,
    funded
  );
  mark("processSectors(CPU)");
  // The previous turn's deferred shadow must land before this one reads it, but
  // work this turn deferred (the trade receipt archive) must stay deferred.
  const { nppNewSectors } = await runCorporationTurnSideEffects({
    db,
    funded,
    marketGovernorConfig,
    phaseStartedAt,
    priorDeferredWorkMark,
    turn,
    gameState,
    lookups,
    sectorTurnEnv,
    sectorOps,
    now,
    techTreesEnabled: true,
    groupMembership,
    corpSnapshots,
    treasuryCashLedgerEnabled,
    mark,
    corpOps,
    market,
    brandLoyaltyUpdates,
    qualityCorpUpdates,
    labour,
    labourWageIndexByState,
    automationIndexByState,
    labourDemandByState,
    labourDemandWageIndexByState,
    automationDisplacedByState,
    manufacturingDevelopmentCashOps,
    mediaProductSlatesEnabled,
    productVentureDomainsEnabled,
    plantsEnabledForMarketShare,
    corpAuditEntries,
    equityPoolDividendAccruals,
    mediaOperatingModelsEnabled,
    currentYear,
    advertisingDeliveredAnchorBySellerId,
    settledMarketingSpendAnchorByBuyerId,
    politicalMediaMarketEnabled,
    politicalMediaOrders,
    plannedPoliticalMediaOrders,
    mediaEditorialEnabled,
    newCommodityQuality,
    thresholds,
    sectorFxSpreadFees,
    strikeEvents,
  });

  // Notify player-owned extraction sectors that newly hit a capacity ceiling
  // this turn, their realized resource revenue is now being throttled by the
  // capacity haircut, so the CEO should acquire capacity, adopt a focused
  // extraction strategy, or expand elsewhere. Skips NPP/natcorp-run sectors.
  const { currencyIncomeInternalByCharacterId, currencyIncomeFaceByCharacterId } =
    await settleCorporationTurnPayouts({
      capacityBindingEvents,
      lookups,
      turn,
      nppNewSectors,
      db,
      profitMarginByCorpId,
      mark,
      now,
      gameState,
      currentYear,
      corpSnapshots,
      corpAuditEntries,
      market,
      fundDividendAccruals,
      corpDividendPaymentsAnchorByCorpId,
      corpDividendPaymentsAnchorByCorpCurrency,
      corpDividendTaxedAtSourceAnchorByCorpId,
      corpDividendTaxableInclusionAnchorByCorpId,
      thresholds,
      supplyAgreementsEnabled,
      supplyProjectionsResumed,
      settleableAgreements,
      contractSettlementByCorp,
      buyerDemandByCorpCommodity,
      producedByCorpCommodity,
      achievableByCorpCommodity,
      fundedSupplySummary,
      groupMembership: lookups.formalizedGroupMembership,
      domesticIncomeByCountry,
      foreignIncomeByCountry,
      domesticIncomeByOperatingState,
      foreignIncomeByOperatingState,
      growthInvestmentByOperatingState,
      universalTaxByCountry,
      ceoSalaryPayments,
      dividendPayments,
      capitalDividendPayments,
      passThroughTaxedDividendPayments,
      forexEnabled,
      resilienceStage: journal.stage,
    });

  timer.finish(turn);

  const turnWarnings = [...clearingInvariantBreaches];
  if (funded?.turnWarnings) {
    for (let i = 0; i < funded.turnWarnings.length; i++) {
      turnWarnings.push(funded.turnWarnings[i]);
    }
  }
  return {
    corporationsProcessed: lookups.corporations.length,
    sectorsProcessed,
    totalRevenueGenerated: Math.round(totalRevenueGenerated),
    totalIncomeGenerated: Math.round(totalIncomeGenerated),
    currencyIncomeInternalByCharacterId,
    currencyIncomeFaceByCharacterId,
    // Market planning/ownership diagnostics join clearing invariant warnings.
    turnWarnings,
    lawLeversByCountry: lookups.lawLeversByCountry,
    lawLeversByState: lookups.lawLeversByState,
  };
}
