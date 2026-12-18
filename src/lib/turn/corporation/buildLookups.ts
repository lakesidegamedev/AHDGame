import { smallMarketRunningCostDiscounts } from "@/lib/corporations/plantCosts/smallMarketDiscount";
import { resolveGroupRows } from "@/lib/corporations/groups/groupMembership";
import { supplyGroupSnapshot } from "./groupSupplyTurn";
import { sectorIdHex } from "./sectorTurnSharedCache";
import { buildUniversalTaxRatesByCountry } from "./universalTaxTurn";
import { findMergedRegionMetricsMany } from "@/lib/macroMetrics/merge";
import type { CorporationProductReads } from "./buildLookupsLoad";
import type { Db } from "mongodb";
import { resolveLiveExtractionRebalanceShare } from "@/lib/extraction/rules/extractionRebalance";
import { computeCountryEconScaleMetrics } from "@/lib/extraction/rules/econScale";
import { indexCorporationTurnSectors } from "./buildLookupsSectorIndex";
import { econWorkerDemandScale, laborMarketHeatScore } from "@/lib/labour/rules/slidingLaborScale";
import { employmentStaffingTightness } from "@/lib/labour/rules/employment";
import type {
  FederalBudget,
  CentralBank,
  Bond,
  Corporation,
  GameState,
  State,
  StateMetrics,
} from "@/lib/db/types";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import {
  HONEST_LOANS_STAGE,
  corporateLoanDebtAnchorByCorpId,
  loadCorporateLoanDebtRows,
} from "@/lib/corporations/honestBalanceSheets";
import { corporateLoanServiceAnchorByCorpId } from "@/lib/corporations/rules/corporateLoanService";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { soeSizeCostByCorpId as soeSizeCostByCorpIdRule } from "@/lib/corporations/rules/soeSizeCost";
import { buildGroupDominanceShares } from "@/lib/corporations/groups/groupDominanceShares";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { readFreightBillingSnapshot } from "@/lib/logistics/freightBillingSnapshot";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import { isCorporateIssuerBond } from "@/lib/bonds/corporateCredit";
import { buildPrimeRateByCountry } from "@/lib/centralBank/helpers";
import { isCurtained } from "@/lib/economy/rules/commandEconomy";
import { reconcileSignedTariffBills } from "@/lib/tariffs/reconcileTariffs";
import { reconcileSignedEmbargoBills } from "@/lib/trade/reconcileEmbargoes";
import { buildTradeAffinity } from "@/lib/trade/tradeAffinity";
import {
  buildCountryClearingBooks,
  overlayReachableClearingBooks,
} from "@/lib/market/tradePartition";
import { sectorCountryForClearing } from "./sectorCountry";
import { type MediaProductProject } from "@/lib/products/mediaProduct";
import {
  getUnemploymentMarginModifier,
  getGridReliabilityMarginModifier,
  getCorruptionMarginModifier,
  getWorkforceSkillMarginModifier,
  getCrimeRateMarginModifier,
  getBroadbandMarginModifier,
  getRoadConditionMarginModifier,
  getCarbonEmissionsMarginModifier,
  getCostOfLivingMarginModifier,
  getInflationMarginModifier,
  getDebtToGdpMarginModifier,
  getDeficitToGdpMarginModifier,
  SECTOR_MARGIN_LEVEL_TRIM_PP,
  managementOverheadPp,
} from "@/lib/constants/corporations";
import {
  controlGroupRootByCorpId,
  extractCrossHoldings,
  groupTotalsWithCrossHoldings,
} from "@/lib/corporations/groups/controlGroups";
import {
  conglomerateScopeByCorp,
  isConglomerateScopeEnabled,
} from "@/lib/stores/rules/stock/conglomerateScope";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";
import { NATIONAL_SCOPE } from "@/lib/constants/nationalScope";
import type { EconomicModelState } from "@/lib/constants/economicModels";
import type { CorporationLookups } from "./types";
import { corpCapitalToAnchor } from "@/lib/currency/corporationCapital";
import { buildSovereignDefaultMarginByCorpId } from "@/lib/sovereignDefault/marginPenalty/buildPerCorpMap";
import {
  DEFAULT_MARGIN_DECAY_TURNS,
  DEFAULT_MARGIN_FULL_PENALTY_TURNS,
} from "@/lib/sovereignDefault/constants";
import { STARTING_YEAR } from "@/lib/constants/turnTime";
import { resolveLegacyTechMode } from "@/lib/techTree/rules/legacyTech";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { retoolProductionMeasurements } from "@/lib/corporations/retooling/rules";
import type { SourcingNetworkDoc } from "@/lib/logistics/sourcingLedger";
import { ownRouteKey, recordedGroupRouteMembers } from "@/lib/market/internalSupply/rules";
import { countBlockEmbargoes, tradeEligibilityScope } from "./rules/tradeEligibilityScope";
import { loadBlockadeClosure } from "@/lib/turn/commodity/blockadeClosure";
import {
  corporationExchangeRates,
  loadCorporationFederalBudgets,
  loadCorporationLookupInputs,
  type loadCorporationExchangeRates,
} from "./buildLookupsLoad";
import { buildCommodityBalanceLookups } from "./buildLookupsCommodityBalances";
import { buildExtractionAndPortfolioLookups } from "./buildLookupsExtraction";
import { loadAutomationPolicies } from "@/lib/automationPolicy/policies";
import { presetUsesSocietyPressures } from "@/lib/societyPressures/preset";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";
import { bondAccruesCoupon, perTurnCouponPayment } from "@/lib/constants/bonds";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { isCorporateBond } from "@/lib/bonds/sovereign";
import { bondPoolCurrency } from "@/lib/bonds/marketPool";
import { withNationalBudgetCountry } from "@/lib/db/repositories/federalBudget";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { universalTaxesEnabled } from "@/lib/appropriations/runtimeScope";
import { loadRegionalSupplyBudgets } from "@/lib/appropriations/regionalSpendingInputs";
import { fundedRegionalSpending } from "@/lib/appropriations/rules/regionalSpending";
import { fiscalSupply, suppliedCategories } from "@/lib/appropriations/rules/programFunding";
import { annualFundingOwners } from "@/lib/appropriations/nationalFunding";
import { sumStateWelfareSpending } from "@/lib/market/producerMarket/welfareTransferRules";
import { sumStateTransportSpending } from "@/lib/market/producerMarket/rules/mobilityDemand";
import { substepMarkerWithCpu } from "@/lib/observability/phaseSubsteps";
import type { IncomeShares } from "@/lib/budget/rules/incomeTaxTiers";
import { getMechanicalLawLevelsByCountry } from "@/lib/mechanicalLaws/levels";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import { withAuthoredEraRates } from "@/lib/currency/corporationCapital";
import { rankSbaCompanies } from "@/lib/mechanicalLaws/sbaSize";
import { smallBusinessTaxReductionPctForLevel } from "@/lib/mechanicalLaws/rules";

export function startCorporationTradeReconciliation(db: Db, embargoTurn: Promise<number>) {
  return {
    tariffs: reconcileSignedTariffBills(db),
    embargoes: embargoTurn.then((turn) => reconcileSignedEmbargoBills(db, turn)),
  };
}

export async function buildCorporationLookups(
  db: Db,
  options?: {
    /**
     * Skip the per-sector `buildQueue` (30% of every sector document). Only
     * the corporation turn advances build orders; the share-price recompute
     * reads none of it. Never set this on the corporation turn: sectorTurn
     * rebuilds the queue from what it loaded and writes it back.
     */
    omitBuildQueue?: boolean;
    /**
     * Plants tier (marketSystemMode >= "plants"): compute per-sector market
     * share on the owned-capacity basis instead of revenue. Omitted/false
     * keeps the legacy revenue-based share exactly.
     */
    plantsEnabled?: boolean;
    explicitPlantCostsEnabled?: boolean;
    /** Target turn for production and the blended recipe; stored turn for read-only callers. */
    productionTurn?: number;
    /**
     * Money wiring (interstate-logistics plan step 5, phase A):
     * gameConfig.interstateMoneyWiringEnabled. When true, loads last turn's
     * sourcingNetworkLoad doc and exposes its landedPremiums as
     * `landedPremiumByState`. Omitted/false keeps that map empty.
     */
    moneyWiringEnabled?: boolean;
    /** Read product output maps only while the corporation product gate is on. */
    productLinesV2Enabled?: boolean;
    funded?: boolean;
    /** Read durable media projects and receipts only while the feature gate is on. */
    mediaProductSlatesEnabled?: boolean;
    /**
     * Canonical freight billing v1 (issue #897):
     * gameConfig.canonicalFreightBillingEnabled. When true, loads last turn's
     * sourcingNetworkLoad billing aggregates as `freightChargesByDestState` /
     * `freightHaulRevenueByOriginState`. Omitted/false keeps both maps empty,
     * so the corporation turn computes and writes nothing.
     */
    canonicalFreightBillingEnabled?: boolean;
    /** Project editorial positions and audience lean only while the rule is enabled. */
    mediaEditorialEnabled?: boolean;
    /** Project treasury currency only while political-media settlement is active. */
    politicalMediaMarketEnabled?: boolean;
    gameConfig?: GameConfig | null;
    gameState?: GameState | null;
    embargoTurnRead?: Promise<number>;
    tradeReconciliation?: ReturnType<typeof startCorporationTradeReconciliation>;
    sectorReadReady?: Promise<unknown>;
    onProductInputs?: (reads: CorporationProductReads) => void;
    extractionOutputScaleEnabled?: boolean;
    federalBudgetsRead?: ReturnType<typeof loadCorporationFederalBudgets>;
    exchangeRatesRead?: ReturnType<typeof loadCorporationExchangeRates>;
    onCorporations?: (corporations: Corporation[]) => void;
  }
): Promise<CorporationLookups> {
  const opening = substepMarkerWithCpu();
  const supplyStart = appropriationsStartTurn();
  const gameStateRead =
    options?.gameState !== undefined
      ? Promise.resolve(options.gameState)
      : gameStateCollection(db).findOne(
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
  const embargoTurnRead =
    options?.embargoTurnRead ?? gameStateRead.then((gs) => gs?.currentTurn ?? 0);
  const reconciliation =
    options?.tradeReconciliation ?? startCorporationTradeReconciliation(db, embargoTurnRead);
  const federalBudgetsRead =
    options?.federalBudgetsRead ??
    loadCorporationFederalBudgets(db, options?.politicalMediaMarketEnabled);
  const annualOwnersRead = Promise.all([federalBudgetsRead, gameStateRead]).then(
    ([storedBudgets, state]) => annualFundingOwners(db, storedBudgets, supplyStart, state)
  );
  const mechLevelsRead = federalBudgetsRead.then((storedBudgets) => {
    const countryIds = new Set<CountryId>();
    for (const stored of storedBudgets) {
      const budget = supplyStart === null ? stored : withNationalBudgetCountry(stored);
      if (budget.countryId && typeof budget.taxRates?.domesticCorporateTax === "number") {
        countryIds.add(budget.countryId as CountryId);
      }
    }
    return countryIds.size > 0 ? getMechanicalLawLevelsByCountry(db, [...countryIds]) : new Map();
  });
  const earlyAutomationPoliciesRead = gameStateRead.then((gs) =>
    presetUsesSocietyPressures(resolvePresetIdFromGameState(gs))
      ? loadAutomationPolicies(db)
      : undefined
  );
  const earlyCorporateLoanRowsRead = loadCorporateLoanDebtRows(db);
  const allStateMetricsRead = findMergedRegionMetricsMany(db, {}, { projectFields: true });
  const overheadConfigRead =
    options?.gameConfig !== undefined
      ? Promise.resolve(options.gameConfig)
      : gameConfigCollection<{
          _id: string;
          managementOverheadPpPerDoubling?: number;
          strengthUpkeepStage?: number;
          legacyTechMode?: unknown;
          groupSizeCostsStage?: number;
          soeSizeCostScale?: number;
          dominanceRunningCostScale?: number;
          fundedRevenueEffects?: boolean;
          fundedMonopolyCharge?: boolean;
          fundedDominanceCost?: boolean;
          honestBalanceSheetsStage?: number;
          fundedOverheadStage?: number;
          fundedHeadcountStage?: number;
          fundedValuationStage?: number;
          producerTariffStage?: number;
          labourStaffingSlackStage?: number;
          producerConsumerEconomyStage?: number;
          producerStateBudgetsStage?: number;
          producerIncomeTiersStage?: number;
          producerFloatIncomeStage?: number;
          producerPublicTransitStage?: number;
          producerExtractionRebalanceStage?: number;
          producerExtractionRebalanceStartTurn?: number;
          producerExtractionCapacityRebasedTurn?: number;
          retailV2Enabled?: boolean;
          conglomerateScopeStage?: number;
        }>(db).findOne(
          { _id: "default" },
          {
            projection: {
              managementOverheadPpPerDoubling: 1,
              strengthUpkeepStage: 1,
              legacyTechMode: 1,
              groupSizeCostsStage: 1,
              soeSizeCostScale: 1,
              dominanceRunningCostScale: 1,
              fundedRevenueEffects: 1,
              fundedMonopolyCharge: 1,
              fundedDominanceCost: 1,
              honestBalanceSheetsStage: 1,
              fundedOverheadStage: 1,
              fundedHeadcountStage: 1,
              fundedValuationStage: 1,
              producerTariffStage: 1,
              labourStaffingSlackStage: 1,
              producerConsumerEconomyStage: 1,
              producerStateBudgetsStage: 1,
              producerIncomeTiersStage: 1,
              producerFloatIncomeStage: 1,
              producerPublicTransitStage: 1,
              producerExtractionRebalanceStage: 1,
              producerExtractionRebalanceStartTurn: 1,
              producerExtractionCapacityRebasedTurn: 1,
              retailV2Enabled: 1,
              conglomerateScopeStage: 1,
            },
          }
        );

  const earlyBlockadeClosureRead = overheadConfigRead.then((cfg) =>
    (cfg?.producerTariffStage ?? 0) >= 1 ? loadBlockadeClosure(db) : undefined
  );

  const [
    embargoTurn,
    resolvedGameState,
    {
      ceoChars,
      activeMediaProductProjects,
      productInputs,
      loadedCorporations,
      reservedByTarget,
      states,
      activeBonds,
      exchangeRateDocs,
      worldPreset,
      eraUnitScale,
      registeredCountries,
      centralBanks,
      federalBudgets: storedFederalBudgets,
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
    },
    overheadCfg,
    networkDoc,
    earlyAutomationPolicies,
    earlyBlockadeClosure,
    regionalBudgets,
  ] = await Promise.all([
    embargoTurnRead,
    gameStateRead,
    loadCorporationLookupInputs({
      db,
      options,
      embargoTurn: embargoTurnRead,
      gameState: options?.gameState,
      reconciliation,
      gameConfigRead: overheadConfigRead,
      sectorReadReady: options?.sectorReadReady,
      onProductInputs: options?.onProductInputs,
      allStateMetricsRead,
      federalBudgetsRead,
      exchangeRatesRead: options?.exchangeRatesRead,
    }),
    overheadConfigRead,
    embargoTurnRead.then((embargoTurn) =>
      sourcingNetworkLoadCollection<SourcingNetworkDoc>(db)
        .find(
          { turn: { $lte: embargoTurn } },
          {
            projection: {
              ownRouteDelivered: 1,
              ...(options?.moneyWiringEnabled ? { landedPremiums: 1 } : {}),
              ...(options?.canonicalFreightBillingEnabled
                ? {
                    turn: 1,
                    freightCharges: 1,
                    freightHaulRevenue: 1,
                    freightDemand: 1,
                    freightSupply: 1,
                  }
                : {}),
            },
          }
        )
        .sort({ turn: -1 })
        .limit(1)
        .toArray()
    ),
    earlyAutomationPoliciesRead ?? Promise.resolve(undefined),
    earlyBlockadeClosureRead ?? Promise.resolve(undefined),
    embargoTurnRead.then((turn) =>
      loadRegionalSupplyBudgets(db, options?.productionTurn ?? turn, supplyStart)
    ),
  ]);
  opening.mark("buildLookups.inputs");
  const supplyTurn = options?.productionTurn ?? embargoTurn;
  const annualOwners = await annualOwnersRead;
  const federalBudgets =
    supplyStart === null
      ? storedFederalBudgets
      : storedFederalBudgets.map((stored) => {
          const budget = withNationalBudgetCountry(stored);
          const supply =
            budget.countryId && annualOwners.has(budget.countryId)
              ? undefined
              : fiscalSupply(
                  budget.countryId,
                  budget.legislativeSupply,
                  supplyTurn,
                  supplyStart,
                  "national"
                );
          if (!supply || !budget.spending) return budget;
          return {
            ...budget,
            spending: {
              ...budget.spending,
              byCategory: suppliedCategories(
                budget.spending.byCategory ?? {},
                budget.spending.supplyPrograms,
                supply
              ),
            },
          };
        });

  // Only comprehensive blocks suppress foreign corporations' local production.
  const corporateEmbargoSuppression = new Set<string>();
  for (const embargo of activeEmbargoDocs) {
    if (
      embargo.commodity === "all" &&
      embargo.mode === "block" &&
      (embargo.direction === "both" || embargo.direction === undefined) &&
      embargo.sourceCountry &&
      embargo.targetCountry
    ) {
      corporateEmbargoSuppression.add(`${embargo.sourceCountry}|${embargo.targetCountry}`);
    }
  }

  const {
    corporations,
    allSectors,
    indexSectors,
    manufacturingProductByCorpId,
    mediaProductProjectsByCorpId,
  } = productInputs;
  const mediaProductProjectsBySectorId = new Map<string, MediaProductProject[]>();
  const mediaProductDevelopmentByCorpId = new Map<string, MediaProductProject>();
  for (const project of activeMediaProductProjects) {
    const sectorProjects = mediaProductProjectsBySectorId.get(project.sectorId) ?? [];
    sectorProjects.push(project);
    mediaProductProjectsBySectorId.set(project.sectorId, sectorProjects);
    if (project.activeDevelopmentCorporationId) {
      mediaProductDevelopmentByCorpId.set(project.corporationId, project);
    }
  }

  // Backfill countryId on corporations and sectors missing it (pre-migration data)
  const stateCountryMap = new Map<string, CountryId>();
  const stateSectorSpecializationByState = new Map<
    string,
    {
      primary: NonNullable<State["sectorSpecializations"]>["primary"];
      secondary: NonNullable<State["sectorSpecializations"]>["secondary"];
    }
  >();
  const statePopulationByState = new Map<string, number>();
  const stateById = new Map<string, State>();
  const editorialAudienceLeanByState =
    options?.mediaEditorialEnabled === true
      ? new Map<string, { economic: number; social: number }>()
      : undefined;
  for (const s of states) {
    stateCountryMap.set(s._id, s.countryId);
    stateById.set(s._id, s);
    if (s.sectorSpecializations) {
      stateSectorSpecializationByState.set(s._id, {
        primary: s.sectorSpecializations.primary,
        secondary: s.sectorSpecializations.secondary,
      });
    }
    if (typeof s.population === "number" && Number.isFinite(s.population) && s.population > 0) {
      statePopulationByState.set(String(s._id), s.population);
    }
    if (editorialAudienceLeanByState) {
      editorialAudienceLeanByState.set(s._id, {
        economic: s.cachedEconomicLean ?? 0,
        social: s.cachedSocialLean ?? 0,
      });
    }
  }
  const corpById = new Map<string, Corporation>();
  for (const corp of corporations) {
    if (!corp.countryId) {
      (corp as { countryId: string }).countryId =
        stateCountryMap.get(corp.headquartersState) ?? "US";
    }
    corpById.set(sectorIdHex(corp._id), corp);
  }
  options?.onCorporations?.(corporations);
  const exchangeRatesByCurrency = corporationExchangeRates(exchangeRateDocs, worldPreset);
  const extractionRebalanceShare = resolveLiveExtractionRebalanceShare(
    overheadCfg,
    options?.productionTurn ?? embargoTurn
  );
  const {
    sectorsByCorp,
    marketShareBySectorId,
    nationalDominanceShareBySectorId,
    corporateDailyAnchorByCountry,
    ftaCoverage,
    sectorPresenceKeys,
  } = indexCorporationTurnSectors({
    indexSectors,
    corpById,
    stateCountryMap,
    exchangeRatesByCurrency,
    activeFtaPairs,
    sumActiveRevenue: extractionRebalanceShare > 0,
    prepareSector: (sector) => {
      if (options?.plantsEnabled && sector.transitionFromStrategyId) {
        Object.assign(
          sector,
          // The retool basis reads a dozen fields; spreading the whole sector
          // document copied every telemetry block it carries, per retooling
          // sector, on a 14,000-row world.
          retoolProductionMeasurements({
            sectorType: sector.sectorType,
            strategyId: sector.strategyId,
            transitionFromStrategyId: sector.transitionFromStrategyId,
            transitionStartTurn: sector.transitionStartTurn,
            retoolRescaleApplied: sector.retoolRescaleApplied,
            currentTurn: options.productionTurn ?? embargoTurn,
            operatingCapacityTurn: sector.operatingCapacityTurn,
            operatingCapacityUnits: sector.operatingCapacityUnits,
            capitalStock: sector.capitalStock,
            producedUnits: sector.producedUnits,
            soldUnits: sector.soldUnits,
            contractAchievableUnits: sector.contractAchievableUnits,
          })
        );
      }
      (sector as { countryId: string }).countryId = sectorCountryForClearing(
        sector,
        stateCountryMap
      );
    },
  });

  // Issuer-side map: corporate bonds only. Sovereign issuers are synthetic IDs
  // and don't participate in the corporate credit-rating system that consumes
  // bondsByCorpId downstream.
  const bondsByCorpId = new Map<string, Bond[]>();
  for (const b of activeBonds) {
    if (!isCorporateIssuerBond(b)) continue;
    const cid = b.corporationId.toString();
    const list = bondsByCorpId.get(cid) ?? [];
    list.push(b);
    bondsByCorpId.set(cid, list);
  }

  // Holder-side map: ALL active bonds, including sovereigns. A corp parking cash
  // in US Treasuries holds a real liquidatable asset; the corporation API counts
  // it via heldBondsRaw, the share-price formula must too. Excluding sovereigns
  // here was the root cause of corps appearing artificially "broke" after
  // moving cash into safe sovereign debt (Aurora -38.4% incident, 2026-04-19).
  const bondsHeldByCorpId = new Map<string, { bond: Bond; units: number }[]>();
  for (const b of activeBonds) {
    for (const h of b.holders ?? []) {
      const holderCorpId = h.corporationId?.toString();
      if (!holderCorpId) continue;
      const held = bondsHeldByCorpId.get(holderCorpId) ?? [];
      held.push({ bond: b, units: h.units });
      bondsHeldByCorpId.set(holderCorpId, held);
    }
  }

  // Sum of `totalIssued` for each corp's active (non-defaulted) corporate bonds :
  // subtracted from balance-sheet equity in the share-price formula so issuing a
  // bond is neutral on share price (cash up, debt up, net zero). Natcorps are
  // exempt: their interest is government-subsidized (perTurnBondDragOnNetIncome=0)
  // and their principal is treated as sovereign-backed. Defaulted bonds are
  // excluded : they no longer represent a payable obligation.
  // Issued bond debt per corp, ₳-normalized. Each bond's `totalIssued` is
  // LOCAL in `bond.currencyCode` (Task-18B); for a same-currency issuer this
  // is a single-currency sum, but for corps whose bonds span currencies the
  // raw sum mixes denominations (and the share-price formula reads this map
  // as ₳). Normalize per-bond. (A27)
  const issuedBondDebtByCorpId = new Map<string, number>();
  for (const [corpId, bonds] of bondsByCorpId) {
    const issuer = corpById.get(corpId);
    if (issuer?.countryOwnerId) continue; // natcorp : government backstops principal
    let totalAnchor = 0;
    for (const b of bonds) {
      if (b.defaulted) continue;
      const bondCcy = (b.currencyCode ??
        (b.countryId && b.countryId in COUNTRY_CURRENCY_MAP
          ? COUNTRY_CURRENCY_MAP[b.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
          : undefined)) as CurrencyCode | undefined;
      const bondFxRate = bondCcy ? (exchangeRatesByCurrency.get(bondCcy) ?? 1) : 1;
      totalAnchor += corpCapitalToAnchor(b.totalIssued, bondCcy, bondFxRate);
    }
    if (totalAnchor > 0) issuedBondDebtByCorpId.set(corpId, totalAnchor);
  }

  // Member-aware: the ECB doc carries countryId "DE"; keying by bank.countryId
  // would make IE sectors fall back to the configured default prime rate.
  const primeRateByCountry = buildPrimeRateByCountry(centralBanks);
  // EMA of the prime rate (fomcMeetingTurn advances it each turn). Consumed by
  // the share-price formula ONLY : loans/coupons/growth costs stay on spot.
  const primeRateSmoothedByCountry = buildPrimeRateByCountry(
    centralBanks.map((b) => ({
      ...b,
      primeRate:
        typeof (b as CentralBank).primeRateSmoothed === "number" &&
        Number.isFinite((b as CentralBank).primeRateSmoothed)
          ? ((b as CentralBank).primeRateSmoothed as number)
          : b.primeRate,
    }))
  );

  // Build per-country macroeconomic modifier lookups from federal budgets
  const macroInflationByCountry = new Map<string, number>();
  const macroDebtToGdpByCountry = new Map<string, number>();
  const macroDeficitByCountry = new Map<string, number>();
  // Per-country investor confidence (spec §12.4 feed 1). Absent ⇒ baseline.
  const investorConfidenceByCountry = new Map<string, number>();
  // Per-country State Ownership Concentration Index (SOCI, 0-100). Absent ⇒ 0.
  const stateOwnershipConcentrationByCountry = new Map<string, number>();
  // Domestic rate applies to corps HQ'd in the same country as the sector; foreign rate
  // applies to all other corps. Per-sector selection happens in sectorCalculations.ts.
  const domesticCorpTaxRateByCountry = new Map<string, number>();
  const foreignCorpTaxRateByCountry = new Map<string, number>();
  const personalTopIncomeTaxRateByCountry = new Map<string, number>();
  for (const budget of federalBudgets) {
    const cid = budget.countryId;
    if (!cid) continue;
    const inflationRate = budget.economicFactors?.inflationRate ?? null;
    if (inflationRate != null) {
      macroInflationByCountry.set(cid, getInflationMarginModifier(inflationRate));
    }
    const debtRatio = budget.debtToGdpRatio ?? null;
    if (debtRatio != null) {
      macroDebtToGdpByCountry.set(cid, getDebtToGdpMarginModifier(debtRatio));
    }
    const gdp = budget.gdp || 1;
    const surplusToGdp = (budget.surplus ?? 0) / gdp;
    macroDeficitByCountry.set(cid, getDeficitToGdpMarginModifier(surplusToGdp));
    const domRate = budget.taxRates?.domesticCorporateTax;
    if (typeof domRate === "number") domesticCorpTaxRateByCountry.set(cid, domRate);
    const forRate = budget.taxRates?.foreignCorporateTax;
    if (typeof forRate === "number") foreignCorpTaxRateByCountry.set(cid, forRate);
    const topIncome = budget.taxRates?.incomeTaxHigh ?? budget.taxRates?.incomeTax;
    if (typeof topIncome === "number") personalTopIncomeTaxRateByCountry.set(cid, topIncome);
    investorConfidenceByCountry.set(cid, budget.investorConfidence ?? INVESTOR_CONFIDENCE_BASELINE);
    stateOwnershipConcentrationByCountry.set(cid, budget.stateOwnershipConcentration ?? 0);
  }

  // §6.2 (P7b): per-country LAGGED economic model, from the national-scope metric
  // docs. The corp turn runs BEFORE this turn's classification phase, so the stored
  // value is last turn's (the §7 lag). Used for the corp alignment margin modifier.
  const economicModelByCountry = new Map<string, EconomicModelState>();
  for (const m of allStateMetrics) {
    const cid = NATIONAL_SCOPE[String(m._id)];
    if (cid && m.economicModel) economicModelByCountry.set(cid, m.economicModel);
  }

  // Default effects follow the resolution date, including the taper after fiscal recovery.
  //
  // FX FIX: federalBudget.gdp is denominated in the country's local currency
  // (USD for US, JPY for JP, etc. : see budget.ts comment). Comparing
  // defaultingCountry.gdp / globalGdp without conversion mixes denominations
  // and skews the contagion factor by whichever currency has larger nominal
  // numbers (yen-denominated GDP would dominate a raw sum). Normalize each
  // budget's GDP into anchor units before passing through.
  const gdpToAnchor = (b: Pick<FederalBudget, "countryId" | "gdp">): number => {
    const local = b.gdp ?? 0;
    if (local <= 0) return 0;
    const ccy = b.countryId ? COUNTRY_CURRENCY_MAP[b.countryId as CountryId] : undefined;
    const rate = ccy ? exchangeRatesByCurrency.get(ccy) : undefined;
    return rate && rate > 0 ? local / rate : local;
  };
  const defaultEffectTurn = options?.productionTurn ?? embargoTurn;
  const recoveringBudgets = federalBudgets.filter((b) => {
    if (typeof b.lastDefaultTurn !== "number" || !b.crisisChoice) return false;
    const age = defaultEffectTurn - b.lastDefaultTurn;
    return age >= 0 && age < DEFAULT_MARGIN_FULL_PENALTY_TURNS + DEFAULT_MARGIN_DECAY_TURNS;
  });
  const sovereignDefaultMarginByCorpId =
    recoveringBudgets.length > 0
      ? buildSovereignDefaultMarginByCorpId({
          recoveringBudgets: recoveringBudgets.map((b) => ({ ...b, gdp: gdpToAnchor(b) })),
          corps: corporations.map((c) => ({
            _id: c._id,
            countryId: c.countryId,
            type: c.type,
          })),
          currentTurn: defaultEffectTurn,
          globalGdp: federalBudgets.reduce((acc, b) => acc + gdpToAnchor(b), 0),
        })
      : new Map<string, number>();

  // Build per-state domestic/foreign corporate tax rate maps, state healthcare & welfare budgets, and income tier shares.
  const domesticStateCorpTaxRateByState = new Map<string, number>();
  const foreignStateCorpTaxRateByState = new Map<string, number>();
  const personalTopIncomeTaxRateByState = new Map<string, number>();
  const stateHealthcareSpendingByState = new Map<string, number>();
  const stateWelfareSpendingByState = new Map<string, number>();
  const stateTransportSpendingByState = new Map<string, number>();
  const stateIncomeSharesByState = new Map<string, IncomeShares>();
  for (const sb of stateBudgets) {
    const dom = sb.taxRates?.domesticCorporateTax;
    if (typeof dom === "number") domesticStateCorpTaxRateByState.set(sb._id, dom);
    const fgn = sb.taxRates?.foreignCorporateTax;
    if (typeof fgn === "number") foreignStateCorpTaxRateByState.set(sb._id, fgn);
    const topIncome = sb.taxRates?.incomeTaxHigh ?? sb.taxRates?.incomeTax;
    if (typeof topIncome === "number") personalTopIncomeTaxRateByState.set(sb._id, topIncome);
    const stateKey = sb.stateId ?? sb._id;
    const shares = (sb as { incomeTaxShares?: IncomeShares }).incomeTaxShares;
    if (stateKey && shares) {
      stateIncomeSharesByState.set(stateKey, shares);
    }
  }
  const regionalSpending = fundedRegionalSpending(
    stateBudgets,
    regionalBudgets,
    supplyTurn,
    supplyStart
  );
  for (const [stateKey, byCat] of regionalSpending) {
    const hc =
      typeof byCat?.healthcare === "number"
        ? byCat.healthcare
        : typeof byCat?.health === "number"
          ? byCat.health
          : 0;
    if (stateKey && Number.isFinite(hc) && hc > 0) {
      stateHealthcareSpendingByState.set(
        stateKey,
        (stateHealthcareSpendingByState.get(stateKey) ?? 0) + hc
      );
    }
    const wf = sumStateWelfareSpending(byCat);
    if (stateKey && wf > 0) {
      stateWelfareSpendingByState.set(
        stateKey,
        (stateWelfareSpendingByState.get(stateKey) ?? 0) + wf
      );
    }
    const tr = sumStateTransportSpending(byCat);
    if (stateKey && tr > 0) {
      stateTransportSpendingByState.set(
        stateKey,
        (stateTransportSpendingByState.get(stateKey) ?? 0) + tr
      );
    }
  }
  const scheduledFloatBondCouponsByCurrency = new Map<
    string,
    { corporateLocal: number; sovereignLocal: number }
  >();
  for (const bond of activeBonds) {
    if (!bondAccruesCoupon(bond) || !(bond.publicFloat > 0)) continue;
    const perUnit = perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE);
    const totalLocal = perUnit * bond.publicFloat;
    if (!(totalLocal > 0)) continue;
    const ccy = bondPoolCurrency(bond);
    const entry = scheduledFloatBondCouponsByCurrency.get(ccy) ?? {
      corporateLocal: 0,
      sovereignLocal: 0,
    };
    if (isCorporateBond(bond)) entry.corporateLocal += totalLocal;
    else entry.sovereignLocal += totalLocal;
    scheduledFloatBondCouponsByCurrency.set(ccy, entry);
  }

  // Build global, national, and per-state commodity balance lookups for margin modifiers.
  // Margin modifiers start at 50% global + 25% national + 25% state and shift toward
  // the national bucket as tariff pressure rises. National totals prefer
  // cp.nationalSupply/nationalDemand so federal injections (e.g. govt healthcare)
  // that never land in any state still flow into the modifier math.
  const globalCommodityBalances = new Map<CommodityType, { supply: number; demand: number }>();
  const {
    nationalCommodityBalancesByCountry,
    tradeSnapshotDoc,
    initializedLaggedBooks,
    stateInputAvailabilityByState,
    statePlacementRatioByState,
    stateDeliveryLimitedRatioByState,
    ownerDeliveryLimitedRatioByCorp,
    priceRatioByCommodity,
    reachablePriceRatioByCountry,
    reachableInputPriceRatiosByCountry,
    exportIntensityByCountry,
    rawStateBalances,
    statePriceRatioByState,
  } = buildCommodityBalanceLookups({
    commodityPrices,
    globalCommodityBalances,
    stateCountryMap,
    latestTradeSnapshot,
  });

  // Build per-state margin modifier lookups
  const unemploymentByState = new Map<string, number>();
  const gridReliabilityByState = new Map<string, number>();
  const corruptionByState = new Map<string, number>();
  const workforceSkillByState = new Map<string, number>();
  const rawWorkforceSkillByState = new Map<string, number>();
  // Phase 2 labour rationing: prior-turn labour market tightness, written by
  // the previous corporation turn's telemetry pass. Read LAGGED by one turn on
  // purpose. Rationing needs each state's TOTAL demand before it can allocate,
  // and the sector loop only learns the total after it has finished, so a
  // same-turn figure would mean a second pass over every sector. Lagging is the
  // same trade the smoothed prime rate and the inflation passthrough already
  // make, and labour supply does not move fast enough for one turn to matter.
  const labourTightnessByState = new Map<string, number>();
  const labourDemandWageIndexByState = new Map<string, number>();
  const crimeRateByState = new Map<string, number>();
  const broadbandByState = new Map<string, number>();
  const roadConditionByState = new Map<string, number>();
  const carbonEmissionsByState = new Map<string, number>();
  const costOfLivingByState = new Map<string, number>();
  const stateMetricsByState = new Map<string, StateMetrics>();

  for (const sm of allStateMetrics) {
    const stateId = String(sm._id);
    stateMetricsByState.set(stateId, sm);
    const uRate = sm.economic?.unemploymentRate?.value;
    if (typeof uRate === "number") {
      unemploymentByState.set(stateId, getUnemploymentMarginModifier(uRate));
    }
    const gridVal = sm.infrastructure?.powerGridReliability?.value;
    if (typeof gridVal === "number") {
      gridReliabilityByState.set(stateId, getGridReliabilityMarginModifier(gridVal));
    }
    const corrVal = sm.governance?.corruptionIndex?.value;
    if (typeof corrVal === "number") {
      corruptionByState.set(stateId, getCorruptionMarginModifier(corrVal));
    }
    const staffingSlackOn = (overheadCfg?.labourStaffingSlackStage ?? 0) >= 1;
    const allocatedTightness = employmentStaffingTightness(
      sm.labourEmployment,
      staffingSlackOn ? { countUnemployed: true } : undefined
    );
    const coverageTightness = sm.economic?.labourTightness?.value;
    const tightnessVal =
      allocatedTightness === undefined
        ? coverageTightness
        : staffingSlackOn
          ? allocatedTightness
          : Math.max(
              Number.isFinite(coverageTightness) ? coverageTightness! : 0,
              allocatedTightness
            );
    if (typeof tightnessVal === "number" && Number.isFinite(tightnessVal)) {
      labourTightnessByState.set(stateId, tightnessVal);
    }
    const demandWageIndex = sm.economic?.labourDemandWageIndex?.value;
    if (typeof demandWageIndex === "number" && Number.isFinite(demandWageIndex)) {
      labourDemandWageIndexByState.set(stateId, demandWageIndex);
    }
    const skillVal = sm.education?.workforceSkill?.value;
    if (typeof skillVal === "number") {
      workforceSkillByState.set(stateId, getWorkforceSkillMarginModifier(skillVal));
      rawWorkforceSkillByState.set(stateId, skillVal);
    }
    const crimeVal = sm.publicSafety?.crimeRate?.value;
    if (typeof crimeVal === "number") {
      crimeRateByState.set(stateId, getCrimeRateMarginModifier(crimeVal));
    }
    const bbVal = sm.infrastructure?.broadbandAccess?.value;
    if (typeof bbVal === "number") {
      broadbandByState.set(stateId, getBroadbandMarginModifier(bbVal));
    }
    const roadVal = sm.infrastructure?.roadCondition?.value;
    if (typeof roadVal === "number") {
      roadConditionByState.set(stateId, getRoadConditionMarginModifier(roadVal));
    }
    const carbonVal = sm.environment?.carbonEmissions?.value;
    if (typeof carbonVal === "number") {
      carbonEmissionsByState.set(stateId, getCarbonEmissionsMarginModifier(carbonVal));
    }
    const colVal = sm.economic?.costOfLiving?.value;
    if (typeof colVal === "number") {
      costOfLivingByState.set(stateId, getCostOfLivingMarginModifier(colVal));
    }
  }

  // Management overhead: a margin charge on every sector of a corporation that
  // grows with its total whole-plant count (snowball brake). Off unless the
  // gameConfig knob is set (read once above, before the per-state loop).
  const overheadPpPerDoubling = overheadCfg?.managementOverheadPpPerDoubling ?? 0;
  const fundedTariffsOn = (overheadCfg?.producerTariffStage ?? 0) >= 1;
  const strengthUpkeepStage =
    typeof overheadCfg?.strengthUpkeepStage === "number" ? overheadCfg.strengthUpkeepStage : 0;
  const groupSizeCostsStage =
    typeof overheadCfg?.groupSizeCostsStage === "number" ? overheadCfg.groupSizeCostsStage : 0;
  const honestBalanceSheetsStage =
    typeof overheadCfg?.honestBalanceSheetsStage === "number"
      ? overheadCfg.honestBalanceSheetsStage
      : 0;
  const corporateLoanTurn = options?.productionTurn ?? embargoTurn;
  const corporateLoanLookupsRead = earlyCorporateLoanRowsRead.then((rows) => {
    const debt =
      honestBalanceSheetsStage >= HONEST_LOANS_STAGE
        ? corporateLoanDebtAnchorByCorpId(rows, exchangeRatesByCurrency)
        : new Map<string, number>();
    const service = corporateLoanServiceAnchorByCorpId(
      rows,
      exchangeRatesByCurrency,
      corporateLoanTurn
    );
    return {
      debt,
      interest: service.interestAnchorByCorpId,
      payment: service.paymentAnchorByCorpId,
    };
  });
  const automationPoliciesRead =
    (earlyAutomationPoliciesRead ? Promise.resolve(earlyAutomationPolicies) : undefined) ??
    (presetUsesSocietyPressures(worldPreset)
      ? loadAutomationPolicies(db)
      : Promise.resolve(undefined));
  const blockadeClosureRead =
    (earlyBlockadeClosureRead ? Promise.resolve(earlyBlockadeClosure) : undefined) ??
    (fundedTariffsOn ? loadBlockadeClosure(db) : Promise.resolve(undefined));
  // Control-group roots for size costs (contestability plan): every corp
  // resolved to its ultimate controlling owner. Only built when a group size
  // cost is on.
  const dominanceRunningCostScale =
    typeof overheadCfg?.dominanceRunningCostScale === "number"
      ? Math.max(0, overheadCfg.dominanceRunningCostScale)
      : 0;
  // Revenue effects ship on: only an explicit false turns them off.
  const revenueEffects = {
    enabled: overheadCfg?.fundedRevenueEffects !== false,
    monopolyCharge: overheadCfg?.fundedMonopolyCharge !== false,
    dominanceCost: overheadCfg?.fundedDominanceCost !== false,
  };
  const controlRootByCorpId =
    groupSizeCostsStage >= 1 ||
    dominanceRunningCostScale > 0 ||
    revenueEffects.monopolyCharge ||
    revenueEffects.dominanceCost
      ? controlGroupRootByCorpId(corporations)
      : null;
  const managementOverheadPpByCorpId = new Map<string, number>();
  if (overheadPpPerDoubling > 0) {
    const plantsByCorpId = new Map<string, number>();
    for (const [corpId, sectors] of sectorsByCorp) {
      let plants = 0;
      for (const s of sectors)
        plants += Number.isFinite(s.plantCount) ? (s.plantCount as number) : 0;
      plantsByCorpId.set(corpId, plants);
    }
    // Stage 1: measure overhead on the whole control group plus proportional
    // >=20% corporate cross-holdings, so splitting a business into subsidiaries
    // or 30–40%-owned affiliates does not dodge size costs.
    const basis =
      groupSizeCostsStage >= 1 && controlRootByCorpId
        ? groupTotalsWithCrossHoldings(
            controlRootByCorpId,
            plantsByCorpId,
            extractCrossHoldings(corporations)
          )
        : plantsByCorpId;
    for (const [corpId, plants] of basis) {
      const pp = managementOverheadPp(plants, overheadPpPerDoubling);
      if (pp > 0) managementOverheadPpByCorpId.set(corpId, pp);
    }
  }
  const conglomerateScopeByCorpId = isConglomerateScopeEnabled(overheadCfg)
    ? conglomerateScopeByCorp(sectorsByCorp, overheadCfg?.conglomerateScopeStage)
    : undefined;

  // State-owned corporations: overhead and sprawl on the whole country's
  // holdings (gameConfig.soeSizeCostScale). Empty when off.
  const soeSizeCostScale =
    typeof overheadCfg?.soeSizeCostScale === "number" ? overheadCfg.soeSizeCostScale : 0;
  const soeSizeCostByCorpId =
    soeSizeCostScale > 0
      ? soeSizeCostByCorpIdRule({
          corps: corporations
            .filter((c) => isStateOwned(c))
            .map((c) => {
              const sectors = sectorsByCorp.get(c._id.toString()) ?? [];
              return {
                id: c._id.toString(),
                country: c.countryOwnerId ?? c.countryId,
                sectorCount: sectors.length,
                plantCount: sectors.reduce(
                  (sum, s) => sum + (Number.isFinite(s.plantCount) ? (s.plantCount as number) : 0),
                  0
                ),
              };
            }),
          overheadPpPerDoubling,
          scale: soeSizeCostScale,
        })
      : undefined;

  // Per-sector market share (₳-normalized) drives the dominance growth-cost
  // multiplier in calculateDailyGrowthCost. Built once per turn so every sector
  // pays the same dominance penalty the player-facing routes display.
  const marketSharePreset = worldPreset;
  const smallMarketRunningCostDiscountByState = options?.funded
    ? smallMarketRunningCostDiscounts(states, marketSharePreset)
    : undefined;

  // Market partition (era worlds only): scope each seller's clearing book to
  // the demand its home country can actually reach under the live trade graph
  // (embargoes block, tariffs/geography drag, caps clamp : legislated autarky
  // lands here as embargo/tariff walls). Modern worlds (eraUnitScale === 1)
  // keep the single worldwide book: postwar-integrated trade is the modern
  // baseline, and partitioning it would only re-derive the same world market
  // with extra moving parts. See market/tradePartition.ts for book semantics.
  //
  // Route eligibility is a different question from book partitioning: it says
  // who may buy from whom inside whatever book clears the sale. That is where
  // an embargo belongs, and it is not era-specific, so a modern world with an
  // active block embargo now builds the affinity graph too. A modern world without
  // one still builds nothing, which keeps this a no-op there.
  opening.mark("buildLookups.companiesAndMarkets");
  const tradeScope = tradeEligibilityScope({
    eraUnitScale,
    activeBlockEmbargoCount: countBlockEmbargoes(activeEmbargoDocs),
    fundedTariffs: fundedTariffsOn,
  });
  let countryClearingBooks: ReturnType<typeof buildCountryClearingBooks> | null = null;
  let tradeRoutes: CorporationLookups["tradeRoutes"] = null;
  if (tradeScope.routes) {
    const [countryInputs, blockadeClosure] = await Promise.all([
      tradeScope.countryBooks
        ? Promise.all([
            options?.gameConfig !== undefined
              ? Promise.resolve(options.gameConfig)
              : gameConfigCollection<{ _id: string; commandEconomyEnabled?: boolean }>(db).findOne(
                  { _id: "default" },
                  { projection: { commandEconomyEnabled: 1 } }
                ),
            resolvedGameState,
          ])
        : Promise.resolve(null),
      blockadeClosureRead,
    ]);
    const blocsByCountry = new Map<string, Set<string>>();
    for (const m of orgMembershipDocs) {
      if (!m.countryId || !m.organizationId) continue;
      if (!blocsByCountry.has(m.countryId)) blocsByCountry.set(m.countryId, new Set());
      blocsByCountry.get(m.countryId)!.add(String(m.organizationId));
    }
    let countries: CountryId[] = [];
    let curtainedCountries: ReadonlySet<string> | undefined;
    if (tradeScope.countryBooks) {
      // Iron curtain (mirrors commodityPriceTurn): planned economies trade only
      // among themselves; membership from the engine's MARKETIZATION_SCHEDULE via
      // isCurtained, so the curtain lifts on the historical marketization dates
      // and the Tito-split exemption keeps Yugoslavia trading with the open world.
      const [curtainCfg, curtainState] = countryInputs!;
      const curtainEnabled = curtainCfg?.commandEconomyEnabled === true;
      const curtainYear = curtainState?.currentYear ?? null;
      countries = registeredCountries;
      curtainedCountries = new Set<string>(
        countries.filter((c) => isCurtained(c, curtainYear, curtainEnabled))
      );
    }
    // Funded tariffs also close the routes a full naval blockade shuts, read
    // fresh as the commodity turn does. Off, the graph is built without it.
    const { affinityFor, capUnitsFor, importCostMultiplierFor } = buildTradeAffinity({
      ftaPairs: activeFtaPairs,
      blocsByCountry,
      tariffs: allTariffs,
      embargoes: activeEmbargoDocs,
      ...(curtainedCountries ? { curtainedCountries } : {}),
      ...(blockadeClosure && blockadeClosure.size > 0 ? { blockadeClosure } : {}),
    });
    tradeRoutes = { affinityFor, importCostMultiplierFor };
    if (tradeScope.countryBooks) {
      countryClearingBooks = buildCountryClearingBooks({
        countries,
        nationalBalances: nationalCommodityBalancesByCountry,
        affinityFor,
        capUnitsFor,
        importCostMultiplierFor,
      });
      // The stored national balances are post-trade; the price turn's persisted
      // reachable books are the pre-trade clearing the books are meant to be.
      overlayReachableClearingBooks(countryClearingBooks, tradeSnapshotDoc?.books);
    }
  }
  const unmetForeignDemandByCountry = new Map<string, Map<CommodityType, number>>();
  for (const [countryId, byCommodity] of Object.entries(tradeSnapshotDoc?.books ?? {})) {
    const row = new Map<CommodityType, number>();
    for (const [commodity, entry] of Object.entries(byCommodity ?? {})) {
      const unmet = entry?.unmetForeignDemand;
      if (typeof unmet === "number" && Number.isFinite(unmet) && unmet > 0) {
        row.set(commodity as CommodityType, unmet);
      }
    }
    if (row.size > 0) unmetForeignDemandByCountry.set(countryId, row);
  }
  // Running dominance cost reads the control group's combined shares.
  const dominanceRunningCost =
    (dominanceRunningCostScale > 0 ||
      revenueEffects.monopolyCharge ||
      revenueEffects.dominanceCost) &&
    controlRootByCorpId
      ? (() => {
          const g = buildGroupDominanceShares({
            sectors: allSectors,
            rootByCorpId: controlRootByCorpId,
            localShareBySectorId: marketShareBySectorId,
            nationalShareBySectorId: nationalDominanceShareBySectorId,
            countryOf: (s) => s.countryId ?? stateById.get(s.stateId)?.countryId ?? "",
          });
          return {
            scale: dominanceRunningCostScale,
            localShareBySectorId: g.local,
            nationalShareBySectorId: g.national,
          };
        })()
      : null;

  const econScaleByCountry = new Map<string, number>();
  const econWorkerScaleByCountry = new Map<string, number>();
  if (extractionRebalanceShare > 0) {
    const econMetrics = computeCountryEconScaleMetrics({
      states,
      corporateDailyAnchorByCountry,
      preset: marketSharePreset,
    });
    const laborForceByCountry = new Map<string, number>();
    const weightedHeatByCountry = new Map<string, { sum: number; weight: number }>();
    for (const sm of allStateMetrics) {
      const stateId = String(sm._id);
      const cid = stateCountryMap.get(stateId);
      if (!cid) continue;
      const lf = sm.economic?.laborForce?.value;
      if (typeof lf === "number" && Number.isFinite(lf) && lf > 0) {
        laborForceByCountry.set(cid, (laborForceByCountry.get(cid) ?? 0) + lf);
        const heat = laborMarketHeatScore({
          unemploymentRate: sm.economic?.unemploymentRate?.value,
          structuralRate: sm.labourEmployment?.structuralRate,
          priorTightness: labourTightnessByState.get(stateId),
        });
        const acc = weightedHeatByCountry.get(cid) ?? { sum: 0, weight: 0 };
        acc.sum += heat * lf;
        acc.weight += lf;
        weightedHeatByCountry.set(cid, acc);
      }
    }
    for (const [cid, metrics] of econMetrics) {
      econScaleByCountry.set(cid, metrics.econScale);
      const heatAcc = weightedHeatByCountry.get(cid);
      const nationalHeat = heatAcc && heatAcc.weight > 0 ? heatAcc.sum / heatAcc.weight : 0;
      econWorkerScaleByCountry.set(
        cid,
        econWorkerDemandScale({
          econScale: metrics.econScale,
          halfYearGdpAnchor: metrics.halfYearGdpAnchor,
          countryLaborForce: laborForceByCountry.get(cid) ?? 0,
          rebalanceShare: extractionRebalanceShare,
          laborHeat: nationalHeat,
        })
      );
    }
  }

  // Extraction capacity utilization (sectorId → { utilization, bindingResource }).
  // Computed here, in the corp phase, because commodityPriceTurn (which computes
  // the identical clamp for market supply) runs AFTER sector income is
  // calculated : the capacity revenue haircut needs these while processing
  // sectors. Mirrors the revenueBasedOutput construction in commodityPriceTurn.
  opening.mark("buildLookups.trade");
  const [extractionLookups, corporateLoanLookups, automationPolicyByCountry] = await Promise.all([
    buildExtractionAndPortfolioLookups({
      allSectors,
      options,
      gameState: resolvedGameState,
      preloadedReads: earlyExtractionReads,
      db,
      eraUnitScale,
      corpById,
      exchangeRatesByCurrency,
      stateResourceCapacityDocs,
      globalCommodityBalances,
      corporations,
      bondsHeldByCorpId,
      ftaCoverage,
      states,
      allStateMetrics,
      extractionRebalanceConfig: overheadCfg,
      econScaleByCountry,
      worldPreset: marketSharePreset,
    }),
    corporateLoanLookupsRead,
    automationPoliciesRead,
  ]);
  opening.mark("buildLookups.extractionAndLoans");
  const corporateLoanDebtByCorpId = corporateLoanLookups.debt;
  const corporateLoanInterestAnchorByCorpId = corporateLoanLookups.interest;
  const corporateLoanPaymentAnchorByCorpId = corporateLoanLookups.payment;
  const ceoStatByCharId = new Map<string, number>();
  for (const ch of ceoChars) {
    ceoStatByCharId.set(ch._id.toString(), ch.stats?.businessAcumen ?? NEUTRAL_STAT);
  }
  const ceoBusinessAcumenByCorpId = new Map<string, number>();
  for (const corp of corporations) {
    if (!corp.ceoId || corp.ceoVacant || (corp.ceoType !== "character" && corp.ceoType != null)) {
      continue;
    }
    const stat = ceoStatByCharId.get(corp.ceoId.toString());
    if (stat != null) ceoBusinessAcumenByCorpId.set(sectorIdHex(corp._id), stat);
  }
  const {
    gameState,
    eraYear,
    portfolioAnchorValueByCorpId,
    bondAndImfPortfolioAnchorByCorpId,
    crossCorpStockHoldingsByHolderCorpId,
    politicalBaseModifiersByState,
    politicalBoardByState,
    extractionCapacityUtilBySector,
    activeDisasterEffectsByState,
    climateProfile,
    climateEnergyDemandByState,
    energyTransition,
    regionalConditionMarginByState,
  } = extractionLookups;

  // Money wiring (interstate-logistics plan step 5, phase A): LAST turn's
  // landed-price premiums, loaded only when the flag is on. `embargoTurn`
  // above is this turn's number (getCurrentTurn), so "last turn" is the
  // latest sourcingNetworkLoad doc at or before it - the sourcing pass writes
  // its doc for `turn`, so on a normal cadence that's turn - 1, but reading
  // <= current turn survives a doc gap without going in-turn-mutation-order
  // sensitive.
  //
  // Canonical freight billing (issue #897) shares the same doc and the same
  // lag, so one fetch serves both flags.
  const landedPremiumByState = new Map<string, Map<CommodityType, number>>();
  const freightChargesByDestState = new Map<string, Map<CommodityType, number>>();
  const freightHaulRevenueByOriginState = new Map<string, number>();
  const freightDemandByDestState = new Map<string, Map<CommodityType, number>>();
  const freightUnitPriceByDestState = new Map<string, Map<CommodityType, number>>();
  const freightSupplyByOriginState = new Map<string, number>();
  const ownRouteDeliveredByKey = new Map<string, number>();
  const ownRouteFreightByCorp = new Map<string, Map<string, Map<CommodityType, number>>>();
  let ownRouteGroupMembersByRoot = new Map<string, Set<string>>();
  {
    const doc = networkDoc[0];
    const routes = doc?.ownRouteDelivered ?? [];
    const routeCorpIds: string[] = [];
    for (const r of routes) {
      if (options?.canonicalFreightBillingEnabled) routeCorpIds.push(r.corporationId);
      if (typeof r.units === "number" && r.units > 0) {
        const key = ownRouteKey(r.commodity, r.corporationId, r.originStateId, r.destStateId);
        ownRouteDeliveredByKey.set(key, (ownRouteDeliveredByKey.get(key) ?? 0) + r.units);
      }
      if (options?.canonicalFreightBillingEnabled) {
        const charge = r.freightCharge;
        if (typeof charge === "number" && Number.isFinite(charge) && charge > 0) {
          let byDest = ownRouteFreightByCorp.get(r.corporationId);
          if (!byDest) ownRouteFreightByCorp.set(r.corporationId, (byDest = new Map()));
          let byCommodity = byDest.get(r.destStateId);
          if (!byCommodity) byDest.set(r.destStateId, (byCommodity = new Map()));
          byCommodity.set(r.commodity, (byCommodity.get(r.commodity) ?? 0) + charge);
        }
      }
    }
    if (options?.canonicalFreightBillingEnabled) {
      ownRouteGroupMembersByRoot = recordedGroupRouteMembers(
        corporations.map((corp) => ({
          id: corp._id.toString(),
          totalShares: corp.totalShares,
          holders: (corp.shareholders ?? []).map((holder) => ({
            corporationId: holder.corporationId?.toString(),
            shares: holder.shares,
          })),
          policy: corp.internalSupplyPolicy,
        })),
        routeCorpIds
      );
    }
    if (options?.moneyWiringEnabled && doc?.landedPremiums) {
      for (const [stateId, byCommodity] of Object.entries(doc.landedPremiums)) {
        const m = new Map<CommodityType, number>();
        for (const [commodity, premium] of Object.entries(byCommodity)) {
          if (typeof premium === "number" && premium > 0)
            m.set(commodity as CommodityType, premium);
        }
        if (m.size > 0) landedPremiumByState.set(stateId, m);
      }
    }
    if (options?.canonicalFreightBillingEnabled) {
      const priceBookByCommodity = new Map(commodityPrices.map((cp) => [cp.commodity, cp]));
      for (const [stateId, byCommodity] of Object.entries(doc?.freightCharges ?? {})) {
        const m = new Map<CommodityType, number>();
        for (const [commodity, charge] of Object.entries(byCommodity)) {
          if (typeof charge === "number" && charge > 0) m.set(commodity as CommodityType, charge);
        }
        if (m.size > 0) freightChargesByDestState.set(stateId, m);
        const prices = new Map<CommodityType, number>();
        for (const commodity of m.keys()) {
          const book = priceBookByCommodity.get(commodity);
          const price = book?.statePrices?.[stateId] ?? book?.globalPrice;
          if (typeof price === "number" && price > 0) prices.set(commodity, price);
        }
        if (prices.size > 0) freightUnitPriceByDestState.set(stateId, prices);
      }
      for (const [stateId, revenue] of Object.entries(doc?.freightHaulRevenue ?? {})) {
        if (typeof revenue === "number" && revenue > 0)
          freightHaulRevenueByOriginState.set(stateId, revenue);
      }
      const billingSnapshot = readFreightBillingSnapshot(doc, commodityPrices);
      for (const [stateId, demand] of billingSnapshot.demandByDestState)
        freightDemandByDestState.set(stateId, demand);
      for (const [stateId, supply] of billingSnapshot.supplyByOriginState)
        freightSupplyByOriginState.set(stateId, supply);
    }
  }

  const smallBusinessTaxReductionPctByCountry = new Map<string, number>();
  const mechLevelsByCountry = await mechLevelsRead;
  for (const [countryId, levels] of mechLevelsByCountry) {
    const pct = smallBusinessTaxReductionPctForLevel(levels.smallBusinessTax);
    if (pct > 0) smallBusinessTaxReductionPctByCountry.set(countryId, pct);
  }

  const lookups: CorporationLookups = {
    preset: marketSharePreset,
    hardwareInputReliefStartTurn: gameState?.hardwareInputReliefStartTurn,
    stockHoldingTaxStartTurn: gameState?.stockHoldingTaxStartTurn,
    passThroughOwnerTaxStartTurn: gameState?.passThroughOwnerTaxStartTurn,
    personalTopIncomeTaxRateByCountry,
    personalTopIncomeTaxRateByState,
    nppCeoPayStartTurn: gameState?.nppCeoPayStartTurn,
    eraYear,
    eraUnitScale,
    corporations,
    sectorsByCorp,
    ...(productInputs.operatingLimitsBySite?.size
      ? { operatingLimitsBySite: productInputs.operatingLimitsBySite }
      : {}),
    productLinesV2Enabled: options?.productLinesV2Enabled === true,
    manufacturingProductByCorpId,
    mediaProductSlatesEnabled: options?.mediaProductSlatesEnabled === true,
    mediaProductProjectsByCorpId,
    mediaProductProjectsBySectorId,
    mediaProductDevelopmentByCorpId,
    corpById,
    editorialAudienceLeanByState,
    ceoBusinessAcumenByCorpId,
    bondsByCorpId,
    bondsHeldByCorpId,
    portfolioAnchorValueByCorpId,
    bondAndImfPortfolioAnchorByCorpId,
    issuedBondDebtByCorpId,
    crossCorpStockHoldingsByHolderCorpId,
    primeRateByCountry,
    primeRateSmoothedByCountry,
    macroInflationByCountry,
    investorConfidenceByCountry,
    stateOwnershipConcentrationByCountry,
    economicModelByCountry,
    macroDebtToGdpByCountry,
    macroDeficitByCountry,
    sovereignDefaultMarginByCorpId,
    stateMetricsByState,
    politicalBaseModifiersByState,
    politicalBoardByState,
    unemploymentByState,
    gridReliabilityByState,
    corruptionByState,
    workforceSkillByState,
    rawWorkforceSkillByState,
    labourTightnessByState,
    labourDemandWageIndexByState,
    ...(econScaleByCountry.size > 0 ? { econScaleByCountry } : {}),
    ...(econWorkerScaleByCountry.size > 0 ? { econWorkerScaleByCountry } : {}),
    crimeRateByState,
    broadbandByState,
    roadConditionByState,
    carbonEmissionsByState,
    costOfLivingByState,
    globalCommodityBalances,
    initializedLaggedBooks,
    stateInputAvailabilityByState,
    statePlacementRatioByState,
    stateDeliveryLimitedRatioByState,
    ownerDeliveryLimitedRatioByCorp,
    priceRatioByCommodity,
    marginLevelTrimPp: SECTOR_MARGIN_LEVEL_TRIM_PP,
    managementOverheadPpByCorpId,
    ...(conglomerateScopeByCorpId ? { conglomerateScopeByCorpId } : {}),
    honestBalanceSheetsStage,
    corporateLoanDebtByCorpId,
    corporateLoanInterestAnchorByCorpId,
    corporateLoanPaymentAnchorByCorpId,
    fundedOverheadStage:
      typeof overheadCfg?.fundedOverheadStage === "number" ? overheadCfg.fundedOverheadStage : 1,
    fundedHeadcountStage:
      typeof overheadCfg?.fundedHeadcountStage === "number" ? overheadCfg.fundedHeadcountStage : 0,
    fundedValuationStage:
      typeof overheadCfg?.fundedValuationStage === "number" ? overheadCfg.fundedValuationStage : 0,
    dumpingGuardRootByCorpId: groupSizeCostsStage >= 3 ? controlRootByCorpId : null,
    soeSizeCostByCorpId,
    dominanceRunningCost,
    revenueEffects,
    fundedTariffs: fundedTariffsOn,
    strengthUpkeepStage,
    legacyTechStartingYear: gameState?.startingYear ?? STARTING_YEAR,
    legacyTechMode: resolveLegacyTechMode(overheadCfg?.legacyTechMode),
    reachablePriceRatioByCountry,
    reachableInputPriceRatiosByCountry,
    landedPremiumByState,
    freightChargesByDestState,
    freightDemandByDestState,
    freightUnitPriceByDestState,
    freightSupplyByOriginState,
    ownRouteDeliveredByKey,
    ownRouteFreightByCorp,
    ownRouteGroupMembersByRoot,
    freightHaulRevenueByOriginState,
    nationalCommodityBalancesByCountry,
    countryClearingBooks,
    tradeRoutes,
    unmetForeignDemandByCountry,
    exportIntensityByCountry,
    rawStateBalances,
    statePriceRatioByState,
    sectorPresenceKeys,
    allTariffs,
    activeFtaPairs,
    ftaCoverage,
    activeSubsidies,
    federalBudgets,
    domesticCorpTaxRateByCountry,
    foreignCorpTaxRateByCountry,
    ...(smallBusinessTaxReductionPctByCountry.size > 0
      ? {
          smallBusinessTaxReductionPctByCountry,
          smallBusinessRanks: rankSbaCompanies(
            corporations,
            withAuthoredEraRates(authoritativeCurrencyRates(exchangeRateDocs), worldPreset)
          ),
        }
      : {}),
    ...(universalTaxesEnabled()
      ? { universalTaxRatesByCountry: buildUniversalTaxRatesByCountry(federalBudgets) }
      : {}),
    domesticStateCorpTaxRateByState,
    foreignStateCorpTaxRateByState,
    ...((overheadCfg?.producerConsumerEconomyStage ?? 0) >= 1 ||
    (overheadCfg?.producerStateBudgetsStage ?? 0) >= 1 ||
    (overheadCfg?.producerIncomeTiersStage ?? 0) >= 1 ||
    (overheadCfg?.producerFloatIncomeStage ?? 0) >= 1
      ? {
          stateHealthcareSpendingByState,
          stateWelfareSpendingByState,
          stateIncomeSharesByState,
          statePopulationByState,
          scheduledFloatBondCouponsByCurrency,
        }
      : {}),
    ...((overheadCfg?.producerPublicTransitStage ?? 0) >= 1
      ? {
          stateTransportSpendingByState,
          stateIncomeSharesByState,
          statePopulationByState,
        }
      : {}),
    exchangeRatesByCurrency,
    stateCountryMap,
    ...(smallMarketRunningCostDiscountByState?.size
      ? { smallMarketRunningCostDiscountByState }
      : {}),
    stateResourceCapacityByState: new Map(
      stateResourceCapacityDocs.map((doc) => [doc.stateId, doc.resources])
    ),
    extractionCapacityUtilBySector,
    marketShareBySectorId,
    nationalDominanceShareBySectorId,
    stateSectorSpecializationByState,
    activeDisasterEffectsByState,
    ...(climateProfile.broaderEffects ? { climateEnergyDemandByState, energyTransition } : {}),
    regionalConditionMarginByState,
    corporateEmbargoSuppression,
    // Legacy full-mothball embargo model DISABLED (ticket 984): always use the
    // trade-exposure model, which strips only the cross-border (export-exposed)
    // share of an embargoed sector's revenue and leaves domestic host-country
    // sales operating normally. The old model zeroed a foreign corp's entire
    // domestic production (realizedRevenue -> 0) even when its export exposure
    // was 0, wrongly bankrupting purely-domestic sectors under an import embargo.
    embargoTradeExposureEnabled: true,
    // 2027 world: enacted automation laws, one read for all countries.
    ...(automationPolicyByCountry ? { automationPolicyByCountry } : {}),
  };
  Object.defineProperties(lookups, {
    supplyGroupMembership: {
      value:
        options?.plantsEnabled && options.gameConfig?.groupSupplyCoordinationEnabled === true
          ? supplyGroupSnapshot(loadedCorporations, reservedByTarget)
          : undefined,
      enumerable: false,
      configurable: true,
    },
    formalizedGroupMembership: {
      value: resolveGroupRows(loadedCorporations),
      enumerable: false,
      configurable: true,
    },
    observedExchangeRatesByCurrency: {
      value: new Map(exchangeRateDocs.map(({ currencyCode, rate }) => [currencyCode, rate])),
      enumerable: false,
      configurable: true,
    },
  });
  cachedStatesByLookups.set(lookups, states);
  opening.mark("buildLookups.finish");
  return lookups;
}

type CachedLookupState = Pick<
  State,
  "_id" | "countryId" | "gdp" | "population" | "workingAgePopulation"
>;
const cachedStatesByLookups = new WeakMap<CorporationLookups, readonly CachedLookupState[]>();

export function getCachedLookupStates(
  lookups: CorporationLookups
): readonly CachedLookupState[] | undefined {
  return cachedStatesByLookups.get(lookups);
}
