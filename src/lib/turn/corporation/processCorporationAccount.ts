import { addMonopolyCharge } from "@/lib/corporations/rules/monopolyChargeReceipts";
import { addMarketPower } from "@/lib/corporations/rules/marketPowerApproval";
import { primaryOutputCommodity } from "@/lib/corporations/rules/primaryOutput";
import { sectorIdHex } from "./sectorTurnSharedCache";
import { operatingMethodId } from "@/lib/corporations/rules/methodAdoption";
import type { OperatingSectorType } from "@/lib/constants/corporationsTables";
import {
  assessSectorUniversalTaxes,
  type SectorUniversalTaxAssessment,
} from "@/lib/budget/rules/corporateUniversalTaxes";
import { accumulateSectorUniversalTaxes } from "./universalTaxTurn";
import {
  consolidatedTaxScale,
  type SectorTaxAssessment,
} from "@/lib/corporations/rules/sectorTaxes";
import { closeCorporationAccount } from "@/lib/turn/corporation/closeCorporationAccount";
import { bondCouponFederalTax } from "@/lib/corporations/rules/bondCouponTax";

import {
  hasCorporateCashPayables,
  corporatePayoutCash,
} from "@/lib/turn/corporation/rules/corporateTaxPriority";

import {
  applyLossCarryforward,
  openingCarryforward,
} from "@/lib/corporations/rules/lossCarryforward";

import { ceoOwnershipFraction } from "@/lib/corporations/ceoOwnership";
import { indexFundOwnershipFraction } from "@/lib/corporations/indexOwnership";
import { sectorConstructionInProgressAnchor } from "@/lib/corporations/sectorProfitBasis";
import { getLegalStructureForCorp } from "@/lib/corporations/legalStructure";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { isSmallBusinessQualifier } from "@/lib/mechanicalLaws/rules";
import { activeParentDividendFloorPct } from "@/lib/corporations/subsidiaries/helpers";

import {
  TURNS_PER_DAY,
  MAX_DIVIDEND_RATE,
  CEO_SALARY_MAX_REVENUE_MULTIPLE,
  CORP_OVERHEAD_MAX_REVENUE_MULTIPLE,
} from "@/lib/constants/corporations";

import {
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
  fxRateForCurrencyFromMap,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";

import { isStateOwned } from "@/lib/nationalization/nationalCorporation";

import { fundedSectorResult } from "@/lib/market/producerMarket/fundedSectorRules";
import { processFundedSector, processSector } from "@/lib/turn/corporation/sectorTurn";
import type { SectorTurnResult } from "@/lib/turn/corporation/sectorTurnTypes";
import { fundedSectorValuation } from "@/lib/turn/corporation/fundedSectorValuation";
import {
  computeSectorPortfolioBookMultiplier,
  type PortfolioSectorBookInput,
} from "@/lib/corporations/rules/sectorDiversificationRebalance";
import {
  perTurnIssuerBondInterestExpense,
  perTurnBondCouponIncomeAsHolder,
} from "@/lib/bonds/corpBondCashflows";

import { settledMediaAdvertisingAnchor } from "@/lib/products/rules/mediaProductRules";
import { allocateProductDevelopmentBudget } from "@/lib/products/rules/productBudgets";
import {
  addSiteCostParts,
  buildCostBreakdown,
  emptySiteCostParts,
} from "@/lib/corporations/rules/costBreakdown";

import {
  blendedOwnerRate,
  corporateTaxMultiplierFor,
  passThroughOwnerTax,
  netPassThroughProfit,
  passThroughTaxMode,
} from "@/lib/corporations/rules/passThroughTax";
import type { ProcessSectorsStageContext } from "@/lib/turn/corporation/sectorCalculations";
function prepareProcessCorporationAccount(
  context: ProcessSectorsStageContext,
  corp: ProcessSectorsStageContext["lookups"]["corporations"][number]
) {
  // Resolve corp's home currency and FX rate once per corp. Every stored
  // corp-economic field (sector revenue, corp budgets, CEO salary, liquidCapital)
  // is in this currency post-v0.2.6; turn math runs in ₳ so we normalize each
  // read at the top of the loop and re-denominate on write.
  const resolvedHomeCurrency = resolveCorpLiquidCurrencyCode(corp);
  const localFxRate = fxRateForCorpFromMap(corp, context.lookups.exchangeRatesByCurrency);

  const corpId = sectorIdHex(corp._id);
  // Sector tech-tree bonuses (decade-gated R&D unlocks) — derived once per corp
  // from its unlocked node set. Inert (neutral 0pp / ×1) when the feature gate
  // is off. See lib/constants/techTree.
  const sectors = context.lookups.sectorsByCorp.get(corpId) ?? [];
  let constructionInProgressAnchor = 0;
  let corpRevenue = 0;
  let corpGrowthNumer = 0;
  let corpGrowthDenom = 0;
  let corpCosts = 0;
  let reserveEligibleLegacyCost = 0;
  // Government subsidy credited on funded turns. Not sales revenue: it carries
  // no tax base and sits beside revenue in income.
  let corpSubsidyReceived = 0;
  /** Share of the monopoly charge paid to this company as a smaller rival. */
  let corpRivalPayout = 0;
  const siteCostParts = emptySiteCostParts();
  let corpHeadcount = 0;
  // Worker-morale accumulators (#84): revenue-weighted average sector wageLevel
  // drives an R&D-efficiency multiplier below. Neutral (avg 1) when labour off.
  let corpWageWeighted = 0;
  let corpWageWeight = 0;
  let corpSectorNPV = 0; // Sum of sector NPVs for balance sheet price
  const portfolioBookInputs: PortfolioSectorBookInput[] = [];
  // Funded valuation: units sold at base prices, for the real growth premium.
  let corpRealOutput = 0;
  // Stores' goods resold (anchor per turn): reported revenue and cost of goods, outside every economic base.
  let corpStoreGoods = 0;
  // Diagnostic accumulators (revenue-weighted)
  let diagWeightedMargin = 0;
  let diagWeightedCommodityInput = 0;
  let diagWeightedCommoditySurplus = 0;
  let diagWeightedExportPremium = 0;
  let diagWeightedMacro = 0;
  let diagWeightedStateMetrics = 0;
  let diagWeightedLegacyStateMetrics = 0;
  let diagTotalGrowthCost = 0;
  // Per-sector records for territorial tax apportionment (fed rate by sector country,
  // state rate by sector state) and for tax-base blending (Tasks 3 and 4).
  let sectorMaintenanceTotal = 0;
  let nextSectorOp = context.sectorOps.length;
  const sectorResults: Array<{
    opsEnd: number;
    sectorId: string;
    sectorType: OperatingSectorType;
    operatingMethod: string | null | undefined;
    hourlyRevenue: number;
    effectiveMargin: number;
    stateId: string;
    countryId: string;
  }> = [];

  const envIsFunded = context.sectorTurnEnv.isFunded === true;
  const envPlantsEnabled = context.sectorTurnEnv.market.plantsEnabled;
  const fundedValuationEnabled = (context.lookups.fundedValuationStage ?? 0) >= 1;
  const fundedReceiptsBySectorId = context.funded?.receiptsBySectorId;
  const exchangeRatesByCurrency = context.lookups.exchangeRatesByCurrency;
  const politicalAdPayouts = context.market.politicalAdSellerPayoutLocalBySectorId;
  const fundedValuationBySectorId = context.sectorTurnEnv.fundedValuationBySectorId;
  const corpSectorCount = sectors.length;

  for (const sector of sectors) {
    if (sector.buildQueue?.length && sectorIdHex(sector.corporationId) === corpId)
      constructionInProgressAnchor += sectorConstructionInProgressAnchor(
        sector,
        context.currentTurn
      );
    // Sector economic fields are stored in the sector's HOST-state functional
    // currency (the market it operates in), not the parent corp's home
    // currency — a foreign-owned sector's real (₳) value must track its host,
    // not its owner. Domestic sectors share the corp's resolved home currency.
    const isDomesticSector = sector.countryId == null || sector.countryId === corp.countryId;
    const sectorCurrencyCode = isDomesticSector
      ? resolvedHomeCurrency
      : resolveSectorHostCurrencyCode(sector, corp);
    const sectorFxRate = isDomesticSector
      ? localFxRate
      : fxRateForCurrencyFromMap(sectorCurrencyCode, exchangeRatesByCurrency);
    const sectorIdStr = sectorIdHex(sector._id);
    const fundedReceipt = fundedReceiptsBySectorId?.get(sectorIdStr);
    const inlineFunded =
      fundedReceipt != null && envIsFunded && envPlantsEnabled && fundedValuationEnabled;
    const legacyResult =
      context.internalSupplyResults?.get(sectorIdStr) ??
      (inlineFunded
        ? processFundedSector(
            context.sectorTurnEnv,
            corp,
            sector,
            corpSectorCount,
            sectorCurrencyCode,
            sectorFxRate,
            fundedReceipt!,
            sectorIdStr,
            corpId
          )
        : processSector(
            context.sectorTurnEnv,
            corp,
            sector,
            corpSectorCount,
            sectorCurrencyCode,
            sectorFxRate,
            envIsFunded && fundedReceipt != null,
            false,
            undefined,
            sectorIdStr,
            corpId
          ));
    const fundedResult = fundedReceipt
      ? inlineFunded
        ? (legacyResult as ReturnType<typeof fundedSectorResult<SectorTurnResult>>)
        : fundedSectorResult<SectorTurnResult>(legacyResult, fundedReceipt)
      : null;
    const r: SectorTurnResult = fundedResult ?? legacyResult;
    if (fundedResult) {
      // Inline results are already stamped. Only political advertising
      // and the later settlement pass still need to look them up.
      if (!inlineFunded || politicalAdPayouts?.has(sectorIdStr))
        context.fundedResults.set(sectorIdStr, fundedResult);
      if (!inlineFunded)
        context.fundedDaily.set(sectorIdStr, (anchorPerTurn: number) =>
          writeCorpEconomicLocal(anchorPerTurn * TURNS_PER_DAY, sectorCurrencyCode, sectorFxRate)
        );
    }
    corpGrowthNumer += (r.newCurrentGrowthRate / 100) * r.hourlyRevenue;
    corpGrowthDenom += r.hourlyRevenue;
    // Funded valuation values the sector on what the settlement says it
    // earned, not on the legacy nameplate P&L run beside it.
    const fundedValue =
      fundedReceipt && fundedValuationEnabled
        ? ((inlineFunded ? fundedValuationBySectorId?.get(sectorIdStr) : undefined) ??
          fundedSectorValuation({
            sector,
            receipt: fundedReceipt,
            result: r,
            currentTurn: context.currentTurn,
            currentYear: context.currentYear,
            eraUnitScale: context.lookups.eraUnitScale,
          }))
        : null;
    if (fundedValue) {
      if (!inlineFunded) {
        context.fundedProfitHistory.set(sectorIdStr, fundedValue.profitHistory);
      }
    }
    const sectorValueAnchor = fundedValue ? fundedValue.valueAnchor : r.npvContribution;
    const nationalSharePct =
      context.lookups.dominanceRunningCost?.nationalShareBySectorId.get(sectorIdStr) ?? 0;
    portfolioBookInputs.push({
      sectorType: sector.sectorType,
      value: sectorValueAnchor,
      nationalSharePct,
    });
    corpSectorNPV += sectorValueAnchor;
    corpRealOutput += fundedValue?.realOutputAnchor ?? 0;

    // O1c: paid growth cost → the operating state's capital investment.
    if (r.growthInvestmentAnchor > 0) {
      context.growthInvestmentByOperatingState.set(
        r.stateId,
        (context.growthInvestmentByOperatingState.get(r.stateId) ?? 0) + r.growthInvestmentAnchor
      );
    }

    corpRevenue += r.hourlyRevenue;
    corpStoreGoods += r.storeGoodsResold ?? 0;
    corpSubsidyReceived += r.fundedSubsidyReceived ?? 0;
    // Only what the site's saved results show is paid, so the screen adds up.
    corpRivalPayout += fundedResult?.fundedRivalPayout ?? 0;
    if (!isStateOwned(corp))
      addMarketPower(context.monopolyChargeByCountry, {
        countryId: r.countryId,
        sales: r.hourlyRevenue,
        marketSharePercent: context.lookups.marketShareBySectorId?.get(sectorIdStr),
        priceMarkup: sector.pricingPosture ?? undefined,
        commodity: primaryOutputCommodity(sector),
      });
    if (fundedResult)
      addMonopolyCharge(context.monopolyChargeByCountry, {
        countryId: r.countryId,
        effects: fundedResult.fundedRevenueEffects,
        dominanceCost: fundedResult.costParts.dominanceCost,
        rivalPayout: fundedResult.fundedRivalPayout,
      });
    // Weight worker morale (wageLevel) by sector revenue for the R&D factor.
    corpWageWeighted += r.hourlyRevenue * (sector.wageLevel ?? 1);
    corpWageWeight += r.hourlyRevenue;
    // Include regulatoryBurden so it flows to corpLevelCosts (apportioned by
    // revenue share for tax) AND to incomePreDividends → earningsHistory →
    // the share-price formula's earningsPower component. Without this, the
    // burden would only hit sectorNPV and would be silently absorbed by
    // corp-level income.
    // Suspended (embargoed foreign) sectors are mothballed: no operating cost
    // either, so the corp neither earns nor bleeds while dormant.
    corpCosts += r.costs;
    if (!fundedResult) reserveEligibleLegacyCost += r.reserveEligibleLegacyCost ?? 0;
    if (r.costParts) addSiteCostParts(siteCostParts, r.costParts);
    const crew = r.workers ?? sector.workers;
    corpHeadcount += typeof crew === "number" && Number.isFinite(crew) ? Math.max(0, crew) : 0;
    context.sectorsProcessed++;

    // Accumulate revenue-weighted diagnostic data for margin breakdown
    diagWeightedMargin += r.effectiveMargin * r.hourlyRevenue;
    diagWeightedCommodityInput += r.commodityMod * r.hourlyRevenue;
    diagWeightedCommoditySurplus += r.surplusMod * r.hourlyRevenue;
    diagWeightedExportPremium += r.exportPremiumMod * r.hourlyRevenue;
    diagWeightedMacro += r.macroMod * r.hourlyRevenue;
    diagWeightedStateMetrics += r.stateMetricsCappedTotal * r.hourlyRevenue;
    diagWeightedLegacyStateMetrics += r.stateMetricsLegacyTotal * r.hourlyRevenue;
    diagTotalGrowthCost += r.hourlyGrowthCost;

    // Record per-sector metrics for tax apportionment and base blending (Tasks 3/4).
    sectorMaintenanceTotal += r.hourlyRevenue * (1 - r.effectiveMargin / 100);
    sectorResults.push({
      opsEnd: context.sectorOps.length,
      sectorId: sectorIdStr,
      sectorType: sector.sectorType,
      operatingMethod: operatingMethodId(sector, context.currentTurn),
      hourlyRevenue: r.hourlyRevenue,
      effectiveMargin: r.effectiveMargin,
      stateId: r.stateId,
      countryId: r.countryId,
    });
  }

  if (portfolioBookInputs.length > 0 && corpSectorNPV > 0) {
    const portfolioBookAdj = computeSectorPortfolioBookMultiplier(portfolioBookInputs);
    corpSectorNPV = Math.round(
      corpSectorNPV *
        portfolioBookAdj.netMultiplier *
        (context.lookups.sectorRedistribution?.bookCenter ?? 1)
    );
  }

  // Corporation-level costs (daily rates divided by TURNS_PER_DAY).
  // Corp-economic fields store in local currency post-v0.2.6 — normalize to ₳
  // for the per-turn arithmetic. The anchor variants also feed the marketing/
  // logistics strength helpers below (their thresholds are ₳-calibrated).
  const imfBailoutActive = corp.imfBailoutActive === true;
  const cashPayables = hasCorporateCashPayables(corp);

  const marketingBudgetAnchor = readCorpEconomicAnchor(
    corp.marketingBudget,
    resolvedHomeCurrency,
    localFxRate
  );
  const logisticsBudgetAnchor = readCorpEconomicAnchor(
    corp.logisticsBudget ?? 0,
    resolvedHomeCurrency,
    localFxRate
  );
  const rdBudgetAnchor = readCorpEconomicAnchor(
    corp.rdBudget ?? 0,
    resolvedHomeCurrency,
    localFxRate
  );
  const ceoSalaryAnchor = readCorpEconomicAnchor(
    corp.ceoSalary ?? 0,
    resolvedHomeCurrency,
    localFxRate
  );

  const requestedHourlyMarketing = cashPayables ? 0 : marketingBudgetAnchor / TURNS_PER_DAY;
  const requestedHourlyLogistics = cashPayables ? 0 : logisticsBudgetAnchor / TURNS_PER_DAY;
  // R&D spend lives in the same daily-budget cadence as marketing/logistics
  // and counts against the 150% overhead cap. Feeds rdScore growth below.
  const requestedHourlyRd = cashPayables ? 0 : rdBudgetAnchor / TURNS_PER_DAY;
  const requestedCeoSalary = imfBailoutActive || cashPayables ? 0 : ceoSalaryAnchor / TURNS_PER_DAY;

  // Pay-time ceiling on the 150% combined-overhead rule. The set-time check
  // only binds when budgets are saved, so a corp whose revenue collapses keeps
  // charging stored budgets. Marketing and CEO salary are already clamped
  // elsewhere; logistics and R&D had no pay-time ceiling, so the overage lands
  // on them. Marketing and CEO salary are subtracted at requested size to mirror
  // the set-time check. Same per-turn gross-revenue basis as the salary cap, so
  // this ceiling is never tighter than the set-time one. Zero revenue pays $0.
  const overheadCeiling = CORP_OVERHEAD_MAX_REVENUE_MULTIPLE * Math.max(0, corpRevenue);
  const opsOverheadCeiling = Math.max(
    0,
    overheadCeiling - Math.max(0, requestedHourlyMarketing) - Math.max(0, requestedCeoSalary)
  );
  const requestedOpsOverhead = requestedHourlyLogistics + requestedHourlyRd;
  const opsOverheadScale =
    requestedOpsOverhead > opsOverheadCeiling && requestedOpsOverhead > 0
      ? opsOverheadCeiling / requestedOpsOverhead
      : 1;
  const hourlyLogistics = requestedHourlyLogistics * opsOverheadScale;
  const hourlyRd = requestedHourlyRd * opsOverheadScale;

  const activeManufacturingProject = context.lookups.productLinesV2Enabled
    ? context.lookups.manufacturingProductByCorpId?.get(corpId)
    : undefined;
  const activeMediaProductProject = context.lookups.mediaProductSlatesEnabled
    ? context.lookups.mediaProductDevelopmentByCorpId?.get(corpId)
    : undefined;
  const developmentProjects: {
    id: string;
    stage: string;
    paidAnchor: number;
    thresholdAnchor: number;
  }[] = [];
  if (activeManufacturingProject) {
    developmentProjects.push({
      id: activeManufacturingProject._id,
      stage: activeManufacturingProject.stage,
      paidAnchor: activeManufacturingProject.developmentPaidAnchor,
      thresholdAnchor: activeManufacturingProject.paidThresholdAnchor,
    });
  }
  if (activeMediaProductProject) {
    developmentProjects.push({
      id: activeMediaProductProject._id,
      stage: activeMediaProductProject.stage,
      paidAnchor: activeMediaProductProject.developmentPaidAnchor,
      thresholdAnchor: activeMediaProductProject.paidThresholdAnchor,
    });
  }
  const proposedResearchAllocation = allocateProductDevelopmentBudget({
    budgetAnchor: hourlyRd,
    projects: developmentProjects,
  });
  const genericResearchSpend = proposedResearchAllocation.genericResearchAnchor;

  // liquidCapital normalized to ₳ using the per-corp FX resolved at loop entry.
  // Every downstream comparison against liquidCapital must normalize to a common
  // denomination — the field is in home currency post-forex, every computed
  // cash flow is in ₳.
  // Guard against NaN/non-finite values (BSON Double NaN survives ?? because NaN is not null).
  const liquidCapitalAnchor = corpCapitalToAnchor(
    Number.isFinite(corp.liquidCapital) ? corp.liquidCapital : 0,
    resolvedHomeCurrency,
    localFxRate
  );

  // Under clearing, marketing is a purchase only to the extent advertising
  // was delivered. Each funded buyer receives its pro-rata share of the
  // delivered book's clearing value, capped again by its budget and cash.
  // When the world has no advertising seller, retain the cost but create no
  // settlement: marketing does not become globally free at zero supply.
  const marketingSettlementEnabled = context.market.clearingEnabled;
  const marketingCashAvailable = Math.max(
    0,
    liquidCapitalAnchor + corpRevenue - corpCosts - hourlyLogistics - hourlyRd
  );
  const deliveredValueShare =
    context.totalMarketingOrderWeight > 0
      ? context.totalAdvertisingDeliveredValueAnchor *
        ((context.marketingOrderWeightByBuyerId.get(corpId) ?? 0) /
          context.totalMarketingOrderWeight)
      : 0;
  const hourlyMarketing = marketingSettlementEnabled
    ? context.totalAdvertisingDeliveredValueAnchor > 0
      ? settledMediaAdvertisingAnchor({
          requestedAnchor: requestedHourlyMarketing,
          availableCashAnchor: marketingCashAvailable,
          deliveredValueAnchor: deliveredValueShare,
        })
      : Math.min(Math.max(0, requestedHourlyMarketing), marketingCashAvailable)
    : requestedHourlyMarketing;
  if (
    marketingSettlementEnabled &&
    context.totalAdvertisingDeliveredValueAnchor > 0 &&
    hourlyMarketing > 0
  ) {
    context.marketingSpendAnchorByBuyerId.set(corpId, hourlyMarketing);
  }

  const heldBonds = context.lookups.bondsHeldByCorpId.get(corpId) ?? [];
  const perTurnBondCouponIncome = perTurnBondCouponIncomeAsHolder(
    heldBonds,
    context.lookups.exchangeRatesByCurrency
  );
  const corpLegalStructure = getLegalStructureForCorp(corp);
  const corpTaxMultiplier = corporateTaxMultiplierFor(
    corpLegalStructure,
    context.passThroughPhase,
    corp
  );
  const corpCountryFedRate = context.lookups.domesticCorpTaxRateByCountry.get(corp.countryId) ?? 0;
  const receivedBondCouponIncome =
    context.lookups.settledBondCouponIncomeAnchorByCorpId?.get(corpId) ?? 0;
  const bondCouponFedTax = bondCouponFederalTax({
    treasuryCashLedgerEnabled: context.treasuryCashLedgerEnabled,
    accruedCouponIncome: perTurnBondCouponIncome,
    receivedCouponIncome: receivedBondCouponIncome,
    taxMultiplier: corpTaxMultiplier,
    federalRatePct: corpCountryFedRate,
  });

  // Compute income before CEO salary to determine what the corp can afford
  const costsBeforeCeo =
    corpCosts +
    hourlyMarketing +
    hourlyLogistics +
    (context.lookups.productLinesV2Enabled || context.lookups.mediaProductSlatesEnabled
      ? genericResearchSpend
      : hourlyRd);
  const incomeBeforeCeo = corpRevenue + corpSubsidyReceived + corpRivalPayout - costsBeforeCeo;
  const corpCountryId = corp.countryId;

  // Cap CEO salary: only pay what the corp can cover without going below zero.
  // projectedLiquid is what liquidCapital would be after all costs except CEO salary.
  // Both sides in ₳: liquidCapital is normalized; incomeBeforeCeo is already ₳.
  const projectedLiquid = context.treasuryCashLedgerEnabled
    ? corporatePayoutCash({
        cash: liquidCapitalAnchor,
        income: incomeBeforeCeo,
        alreadySettled: context.funded?.settledProfitByCorp.get(corpId) ?? 0,
        reservedTax: corp.countryOwnerId ? 0 : bondCouponFedTax,
      })
    : liquidCapitalAnchor + incomeBeforeCeo;
  // Cap this turn's CEO salary to what the corp can cover without going below zero.
  // Stored ceoSalary stays intact so legitimate corps resume paying once cash recovers.
  let actualCeoSalary: number;
  if (requestedCeoSalary <= 0 || projectedLiquid <= 0) {
    actualCeoSalary = 0;
  } else if (requestedCeoSalary > projectedLiquid) {
    actualCeoSalary = projectedLiquid;
  } else {
    actualCeoSalary = requestedCeoSalary;
  }

  // CEO salary may not exceed 1.25x gross (sector) revenue. corpRevenue excludes bond proceeds and coupon income, so issuing bonds cannot raise this ceiling. Zero revenue means $0. Stored ceoSalary is kept intact so a legitimate corp resumes paying when revenue returns. Both sides per-turn ₳.
  const salaryRevenueCap = CEO_SALARY_MAX_REVENUE_MULTIPLE * Math.max(0, corpRevenue);
  if (actualCeoSalary > salaryRevenueCap) {
    actualCeoSalary = salaryRevenueCap;
  }

  const totalCorpCosts = costsBeforeCeo + actualCeoSalary;
  const costBreakdown = buildCostBreakdown(
    siteCostParts,
    totalCorpCosts - corpCosts,
    totalCorpCosts
  );
  const incomePreDividends = corpRevenue + corpSubsidyReceived + corpRivalPayout - totalCorpCosts;

  // Corporate tax (territorial, per-sector): each sector pays its country's federal rate and its state's rate on its revenue-weighted apportioned share of corp income. Corp-level overhead is allocated across sectors by revenue share. Losing sectors pay 0; profitable sectors pay even if corp total is negative (nexus-based). Loss-making corps with all-negative sectors pay 0 in both tiers.
  const corpLevelCosts = totalCorpCosts - sectorMaintenanceTotal;

  // Per-turn bond cash flows (matches consolidated `income` on corporation API financials).
  // Issuer interest is waived for national enterprises (government bond subsidy).
  // Bond amounts denominate in bond.currencyCode (Task 18B); both helpers
  // normalize to ₳ via lookups.exchangeRatesByCurrency so the corp's
  // income math stays anchor-consistent across cross-currency holdings.
  const issuerBonds = context.lookups.bondsByCorpId.get(corpId);
  const perTurnBondInterestExpense = perTurnIssuerBondInterestExpense(
    issuerBonds,
    context.lookups.exchangeRatesByCurrency
  );
  const isNationalEnterprise = !!corp.countryOwnerId;
  const perTurnBondDragOnNetIncome = isNationalEnterprise ? 0 : perTurnBondInterestExpense;
  const perTurnBankLoanInterestAnchor =
    context.lookups.corporateLoanInterestAnchorByCorpId?.get(corpId) ?? 0;
  const perTurnBankLoanPaymentAnchor =
    context.lookups.corporateLoanPaymentAnchorByCorpId?.get(corpId) ?? 0;
  // Interest a corporation pays on its own bonds and bank loans is deductible:
  // it is a corp-level cost, apportioned across sectors by revenue share like
  // other overhead. Coupon income earned as a holder stays taxable below.
  // National enterprises have issuer bond interest waived, but still pay and
  // deduct bank-loan interest when borrowing from private banks.
  const corpLevelTaxCosts =
    corpLevelCosts + perTurnBondDragOnNetIncome + perTurnBankLoanInterestAnchor;

  let totalFederalTax = 0;
  let totalStateTax = 0;
  // Per-jurisdiction breakdown so each turn's history snapshot can record which countries/
  // states received tax from this corp. Empty maps for single-jurisdiction corps — the
  // persist layer omits empty maps so we don't carry noisy `{}` keys on every doc.
  const taxPaidByCountry = new Map<string, number>();
  const taxPaidByState = new Map<string, number>();
  // Split breakdown for the corporationHistory diagnostic. Same total as the combined
  // maps above; splits by whether the corp is HQ'd in the sector's country (domestic)
  // or elsewhere (foreign). Populated only when non-zero, persisted only when non-empty.
  const taxPaidByCountryDomestic = new Map<string, number>();
  const taxPaidByCountryForeign = new Map<string, number>();
  const taxPaidByStateDomestic = new Map<string, number>();
  const taxPaidByStateForeign = new Map<string, number>();
  // Legal structure: preferential -> taxMultiplier x rate; standard -> 1x. A
  // pass-through pays no company tax (its owners are taxed below), except a
  // structure taxed as a company in reality, which phases in to 1x.

  // Consolidated loss offset. Taxing each sector's positive income in
  // isolation (`max(0, sectorNetIncome)`) meant a diversified corp's losses
  // offset NOTHING: live t176, Lockheed Chemicals owed 944k/turn of tax on
  // 122k/turn of consolidated revenue — its chemical plants taxed gross
  // while its farming losses were invisible to the base, ~80% of all US
  // corporate tax from one structurally loss-making company. Standard
  // consolidated filing nets losses against profits within the group, so:
  // scale every sector's taxable income by consolidated ÷ gross-positive.
  // Per-sector state/country ATTRIBUTION is preserved proportionally; a
  // corp with no losing sectors has scale = 1 and is byte-identical.
  let consolidatedNet = 0;
  const taxableIncomeBySector: number[] = [];
  for (const s of sectorResults) {
    const revenueShare = corpRevenue > 0 ? s.hourlyRevenue / corpRevenue : 0;
    const sectorNetIncome =
      s.hourlyRevenue * (s.effectiveMargin / 100) - corpLevelTaxCosts * revenueShare;
    consolidatedNet += sectorNetIncome;
    taxableIncomeBySector.push(sectorNetIncome);
  }
  const lossOffsetScale = consolidatedTaxScale(taxableIncomeBySector);
  const sectorTaxAssessments: SectorTaxAssessment[] = [];
  const sectorUniversalAssessments: (SectorUniversalTaxAssessment | undefined)[] = [];
  const corpIsStateOwned = isStateOwned(corp);
  const controllingParent = getControllingCorporateParent(corp);
  const hasControllingParent = controllingParent != null;
  const qualifiesForSmallBusinessTaxRelief = isSmallBusinessQualifier({
    isStateOwned: corpIsStateOwned,
    hasControllingParent,
    size: context.lookups.smallBusinessRanks?.get(corpId),
  });

  for (let index = 0; index < sectorResults.length; index++) {
    const s = sectorResults[index]!;
    const revenueShare = corpRevenue > 0 ? s.hourlyRevenue / corpRevenue : 0;
    const sectorNetIncome = taxableIncomeBySector[index]!;
    const sectorTaxable = Math.max(0, sectorNetIncome) * lossOffsetScale;

    // Domestic = corp HQ'd in the same country as this sector.
    // Foreign = corp HQ'd elsewhere; pays the host country's foreign rate.
    const isDomestic = corp.countryId === s.countryId;
    const baseFederalRate =
      corpTaxMultiplier *
      (isDomestic
        ? (context.lookups.domesticCorpTaxRateByCountry.get(s.countryId) ?? 0)
        : (context.lookups.foreignCorpTaxRateByCountry.get(s.countryId) ?? 0));
    const sbTaxReductionPct =
      isDomestic && qualifiesForSmallBusinessTaxRelief
        ? (context.lookups.smallBusinessTaxReductionPctByCountry?.get(s.countryId) ?? 0)
        : 0;
    const federalRate =
      sbTaxReductionPct > 0 ? baseFederalRate * (1 - sbTaxReductionPct / 100) : baseFederalRate;
    const stateRate =
      corpTaxMultiplier *
      (isDomestic
        ? (context.lookups.domesticStateCorpTaxRateByState.get(s.stateId) ?? 0)
        : (context.lookups.foreignStateCorpTaxRateByState.get(s.stateId) ?? 0));
    const universalRates = context.lookups.universalTaxRatesByCountry?.get(s.countryId);
    const universal = universalRates
      ? assessSectorUniversalTaxes({
          countryId: s.countryId,
          sectorType: s.sectorType,
          methodId: s.operatingMethod,
          hourlyRevenueAnchor: s.hourlyRevenue,
          sectorTaxableProfitAnchor: sectorTaxable,
          isStateOwned: corpIsStateOwned,
          rates: universalRates,
        })
      : null;
    if (universal && universal.items.length > 0) {
      sectorUniversalAssessments[index] = universal;
    }
    sectorTaxAssessments.push({
      turn: context.currentTurn,
      national: (sectorTaxable * federalRate) / 100,
      regional: (sectorTaxable * stateRate) / 100,
      taxableProfit: sectorTaxable,
      overheadShare: corpLevelTaxCosts * revenueShare,
      nationalRate: federalRate,
      regionalRate: stateRate,
    });
    const fedTax =
      sectorTaxable * (federalRate / 100) + (universal?.resourceWindfallTaxAnchor ?? 0);
    const stTax = sectorTaxable * (stateRate / 100);
    totalFederalTax += fedTax;
    totalStateTax += stTax;
    const targetCountryMap = isDomestic ? taxPaidByCountryDomestic : taxPaidByCountryForeign;
    const targetStateMap = isDomestic ? taxPaidByStateDomestic : taxPaidByStateForeign;
    if (fedTax > 0) {
      taxPaidByCountry.set(s.countryId, (taxPaidByCountry.get(s.countryId) ?? 0) + fedTax);
      targetCountryMap.set(s.countryId, (targetCountryMap.get(s.countryId) ?? 0) + fedTax);
    }
    if (stTax > 0) {
      taxPaidByState.set(s.stateId, (taxPaidByState.get(s.stateId) ?? 0) + stTax);
      targetStateMap.set(s.stateId, (targetStateMap.get(s.stateId) ?? 0) + stTax);
    }
  }

  // Bond coupon income is taxed at the corp's home-country federal rate only
  // (state/regional never taxes bond interest — standard municipal-bond
  // convention extended to corporate holdings here). Added to totalFederalTax
  // so the deduction lands in `afterTaxOperating` alongside operating tax,
  // and recorded in `taxPaidByCountry` under the corp's home country so the
  // history breakdown attributes the revenue correctly.
  // Corp's home country — bond income is always domestic from the corp's perspective.
  // pass_through structures pay no corporate tax including on bond income (corpTaxMultiplier = 0).
  if (bondCouponFedTax > 0) {
    totalFederalTax += bondCouponFedTax;
    taxPaidByCountry.set(
      corp.countryId,
      (taxPaidByCountry.get(corp.countryId) ?? 0) + bondCouponFedTax
    );
    taxPaidByCountryDomestic.set(
      corp.countryId,
      (taxPaidByCountryDomestic.get(corp.countryId) ?? 0) + bondCouponFedTax
    );
  }

  // Pass-through owner tax: the owners owe tax on their full share of the
  // profit whether or not it is distributed, collected at source at the
  // owners' rates and credited to the home country and headquarters state.
  if (
    passThroughTaxMode(corpLegalStructure, corp) === "ownerFlowThrough" &&
    context.passThroughPhase > 0
  ) {
    const hqState = corp.headquartersState;
    const ownerRates = blendedOwnerRate(
      (corp.shareholders ?? []).map((sh) => ({
        personal: !!sh.characterId || !!sh.imperialCharacterId,
        shares: sh.shares,
      })),
      corp.totalShares ?? 0,
      {
        personalNationalPct:
          context.lookups.personalTopIncomeTaxRateByCountry?.get(corp.countryId) ?? 0,
        personalStatePct: hqState
          ? (context.lookups.personalTopIncomeTaxRateByState?.get(hqState) ?? 0)
          : 0,
        corporateNationalPct: context.lookups.domesticCorpTaxRateByCountry.get(corp.countryId) ?? 0,
        corporateStatePct: hqState
          ? (context.lookups.domesticStateCorpTaxRateByState.get(hqState) ?? 0)
          : 0,
      }
    );
    const ownerTax = passThroughOwnerTax({
      taxableProfit: netPassThroughProfit(consolidatedNet, perTurnBondCouponIncome),
      phase: context.passThroughPhase,
      rates: ownerRates,
    });
    if (ownerTax.national > 0) {
      totalFederalTax += ownerTax.national;
      taxPaidByCountry.set(
        corp.countryId,
        (taxPaidByCountry.get(corp.countryId) ?? 0) + ownerTax.national
      );
      taxPaidByCountryDomestic.set(
        corp.countryId,
        (taxPaidByCountryDomestic.get(corp.countryId) ?? 0) + ownerTax.national
      );
    }
    if (ownerTax.state > 0 && hqState) {
      totalStateTax += ownerTax.state;
      taxPaidByState.set(hqState, (taxPaidByState.get(hqState) ?? 0) + ownerTax.state);
      taxPaidByStateDomestic.set(
        hqState,
        (taxPaidByStateDomestic.get(hqState) ?? 0) + ownerTax.state
      );
    }
  }

  // State-owned enterprises pay no corporate income tax: the state already
  // receives their profit via the per-turn remittance, so taxing on top
  // charges one profit twice. Zero the accumulators AND the per-country maps
  // so neither the cash debit nor the tax-revenue credit records a charge.
  if (corpIsStateOwned) {
    totalFederalTax = 0;
    totalStateTax = 0;
    taxPaidByCountry.clear();
    taxPaidByCountryDomestic.clear();
    taxPaidByCountryForeign.clear();
  }

  // Tax loss carryforward: bank this turn's loss, or offset part of this
  // turn's profit with banked losses (scaling every tax line alike).
  let finalCarryScale = corpIsStateOwned ? 0 : 1;
  if (!corpIsStateOwned) {
    const opening = openingCarryforward(corp.taxLossCarryforward, context.currentTurn);
    const carry = applyLossCarryforward(
      consolidatedNet + Math.max(0, perTurnBondCouponIncome),
      opening
    );
    finalCarryScale = carry.taxScale;
    if (carry.taxScale < 1) {
      totalFederalTax *= carry.taxScale;
      totalStateTax *= carry.taxScale;
      for (const [k, v] of taxPaidByCountry) taxPaidByCountry.set(k, v * carry.taxScale);
      for (const [k, v] of taxPaidByState) taxPaidByState.set(k, v * carry.taxScale);
      for (const [k, v] of taxPaidByCountryDomestic)
        taxPaidByCountryDomestic.set(k, v * carry.taxScale);
      for (const [k, v] of taxPaidByCountryForeign)
        taxPaidByCountryForeign.set(k, v * carry.taxScale);
      for (const [k, v] of taxPaidByStateDomestic)
        taxPaidByStateDomestic.set(k, v * carry.taxScale);
      for (const [k, v] of taxPaidByStateForeign) taxPaidByStateForeign.set(k, v * carry.taxScale);
    }
    if (carry.closing !== opening || corp.taxLossCarryforward?.turn === context.currentTurn) {
      context.lossCarryforwardByCorpId.set(corpId, {
        anchor: carry.closing,
        turn: context.currentTurn,
        before: opening,
      });
    }
  }

  for (let index = 0; index < sectorResults.length; index++) {
    const s = sectorResults[index]!;
    const assessment = sectorTaxAssessments[index]!;
    const universal = sectorUniversalAssessments[index];
    let indirectUniversalTax = 0;
    if (universal && !corpIsStateOwned) {
      accumulateSectorUniversalTaxes(
        context.universalTaxByCountry,
        s.countryId,
        universal,
        finalCarryScale
      );
      indirectUniversalTax =
        universal.exciseTaxAnchor +
        universal.carbonTaxAnchor +
        universal.digitalServicesTaxAnchor +
        universal.stampDutyTaxAnchor +
        universal.bankLevyTaxAnchor;
      if (indirectUniversalTax > 0) {
        totalFederalTax += indirectUniversalTax;
        taxPaidByCountry.set(
          s.countryId,
          (taxPaidByCountry.get(s.countryId) ?? 0) + indirectUniversalTax
        );
        const targetCountryMap =
          corp.countryId === s.countryId ? taxPaidByCountryDomestic : taxPaidByCountryForeign;
        targetCountryMap.set(
          s.countryId,
          (targetCountryMap.get(s.countryId) ?? 0) + indirectUniversalTax
        );
      }
    }
    const windfallScaled = (universal?.resourceWindfallTaxAnchor ?? 0) * finalCarryScale;
    const universalTotal = indirectUniversalTax + windfallScaled;
    assessment.national = assessment.national * finalCarryScale + universalTotal;
    assessment.regional *= finalCarryScale;
    assessment.taxableProfit *= finalCarryScale;
    if (universal && (universalTotal > 0 || universal.items.length > 0)) {
      assessment.universalTaxes = {
        total: universalTotal,
        excise: universal.exciseTaxAnchor,
        carbon: universal.carbonTaxAnchor,
        resourceWindfall: windfallScaled,
        digitalServices: universal.digitalServicesTaxAnchor,
        stampDuty: universal.stampDutyTaxAnchor,
        bankLevy: universal.bankLevyTaxAnchor,
        carbonFactor: universal.carbonIntensity.factor,
        carbonTier: universal.carbonIntensity.tier,
      };
    }
    // Inline sectors append all their writes together, including guarded
    // capacity updates. Only the internal supply pass wrote its ops earlier.
    if (nextSectorOp === s.opsEnd) {
      context.sectorTaxAssessmentsById.set(s.sectorId, assessment);
    } else {
      while (nextSectorOp < s.opsEnd) {
        const op = context.sectorOps[nextSectorOp++];
        op.updateOne.update.$set.corporateTaxAssessment = assessment;
      }
    }
  }

  const corporateTaxOwed = totalFederalTax + totalStateTax;
  const afterTaxOperating = incomePreDividends - corporateTaxOwed;
  const netIncomeBeforeDividends =
    afterTaxOperating +
    perTurnBondCouponIncome -
    perTurnBondDragOnNetIncome -
    perTurnBankLoanInterestAnchor;

  // Capture realized margin for Business-Acumen growth tiering (CEO success).
  context.profitMarginByCorpId.set(
    corpId,
    corpRevenue > 0 ? netIncomeBeforeDividends / corpRevenue : 0
  );

  // Dividend payouts: % of net income (after tax and bond interest / coupon / subsidy),
  // capped by that same net income so a corp distributes no more than it actually
  // earned this turn. The cap uses netIncomeBeforeDividends (which INCLUDES bond
  // coupon income), NOT operating-only afterTaxOperating: capping at operating
  // profit silently zeroed the payout for a corp whose profit comes from bond
  // holdings — it would pass the eligibility gate below (net income > 0) yet pay
  // nothing, breaking pass-through structures' "profits must be distributed"
  // contract. Bond coupon/interest settle in the bond phase (see `income` note
  // below), so distributing against net income never pays out borrowed/financing
  // cash — only realized earnings.
  // Hard-clamp to MAX_DIVIDEND_RATE so legacy corps set above the new cap are contained at turn time.
  const dividendRate = Math.min(corp.dividendRate ?? 0, MAX_DIVIDEND_RATE);

  const shouldClearDividends =
    (dividendRate > 0 && netIncomeBeforeDividends < 0) || imfBailoutActive;
  const effectiveDividendRate = shouldClearDividends ? 0 : dividendRate;
  // For pass-through structures: enforce minimum payout without overwriting the stored dividendRate.
  const minDividendPct = (corpLegalStructure.minimumDividendRate ?? 0) * 100;
  // Honor a parent-set dividend floor only while the setter still controls
  // >50% voting power of this corp.
  const parentDividendFloorPct = activeParentDividendFloorPct({
    parentDividendFloorPct: corp.parentDividendFloorPct,
    parentDividendFloorSetByCorpId: corp.parentDividendFloorSetByCorpId,
    controllingParent,
    maxRate: MAX_DIVIDEND_RATE,
  });
  const payoutDividendRate = shouldClearDividends
    ? 0
    : Math.max(effectiveDividendRate, minDividendPct, parentDividendFloorPct);
  return {
    kind: "context" as const,
    constructionInProgressAnchor,
    context: {
      activeManufacturingProject,
      activeMediaProductProject,
      actualCeoSalary,
      afterTaxOperating,
      cashPayables,
      context,
      corp,
      corpCountryId,
      corpGrowthDenom,
      corpGrowthNumer,
      corpId,
      corpLegalStructure,
      corpRealOutput,
      corpStoreGoods,
      corpRevenue,
      corpSectorNPV,
      corpWageWeight,
      corpWageWeighted,
      developmentProjects,
      diagTotalGrowthCost,
      diagWeightedCommodityInput,
      diagWeightedCommoditySurplus,
      diagWeightedExportPremium,
      diagWeightedLegacyStateMetrics,
      diagWeightedMacro,
      diagWeightedMargin,
      diagWeightedStateMetrics,
      genericResearchSpend,
      hourlyDividendPayout: 0,
      hourlyLogistics,
      hourlyMarketing,
      imfBailoutActive,
      liquidCapitalAnchor,
      localFxRate,
      marketingBudgetAnchor,
      marketingSettlementEnabled,
      netIncomeBeforeDividends,
      payoutDividendRate,
      proposedResearchAllocation,
      resolvedHomeCurrency,
      reserveEligibleLegacyCost,
      sectorResults,
      sectors,
      taxPaidByCountry,
      totalCorpCosts,
      costBreakdown,
      corpHeadcount,
      totalFederalTax,
      totalStateTax,
      incomePreDividends,
      perTurnBondCouponIncome,
      perTurnBondInterestExpense,
      perTurnBondDragOnNetIncome,
      perTurnBankLoanInterestAnchor,
      perTurnBankLoanPaymentAnchor,
      taxPaidByState,
      taxPaidByCountryDomestic,
      taxPaidByCountryForeign,
      taxPaidByStateDomestic,
      taxPaidByStateForeign,
    },
  };
}
export type ProcessCorporationAccountStageContext = Extract<
  ReturnType<typeof prepareProcessCorporationAccount>,
  { kind: "context" }
>["context"];

export function processCorporationAccount(
  ...args: Parameters<typeof prepareProcessCorporationAccount>
) {
  const prepared = prepareProcessCorporationAccount(...args);
  closeCorporationAccount(prepared.context);
  const { corp, corpId, resolvedHomeCurrency, localFxRate } = prepared.context;
  return {
    corpId,
    resolvedHomeCurrency,
    localFxRate,
    ceoOwnershipFraction: ceoOwnershipFraction(corp),
    indexFundOwnershipFraction: indexFundOwnershipFraction(corp),
    constructionInProgressAnchor: prepared.constructionInProgressAnchor,
  };
}
