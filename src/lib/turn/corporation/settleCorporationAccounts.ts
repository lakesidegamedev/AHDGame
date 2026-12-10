import { sectorIdHex } from "./sectorTurnSharedCache";
import { processCorporationAccount } from "./processCorporationAccount";

import { holdingMaturationWrites } from "@/lib/turn/corporation/holdingMaturationWrites";

import { formalizedSubsidiaryCountByParentId } from "@/lib/corporations/subsidiaries/helpers";
import type { AnyBulkWriteOperation } from "mongodb";
import type { Corporation } from "@/lib/db/types";

import {
  computeCorporateCreditAtTurn,
  corporateCashArrearsAnchor,
} from "@/lib/bonds/corporateCredit";
import { TURNS_PER_DAY, getSectorRiskPremium } from "@/lib/constants/corporations";

import { valuationCashAnchor } from "@/lib/corporations/honestBalanceSheets";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { resolveWageIndex, resolveAutomationIndex } from "@/lib/labour/laborCost";

import { computeTechAssetValueAnchor } from "@/lib/corporations/techAssetValue";
import { bankEquity } from "@/lib/banking/balanceSheet";
import { bankNpvFromPerTurnIncome } from "@/lib/banking/valuation";
import { bankIncomeIncludingUnbookedSovereignAssets } from "@/lib/banking/rules/sovereignClaims";

import { getCountryConfig } from "@/lib/constants/countries";
import type { SectorCalculationsResult } from "@/lib/turn/corporation/types";
import { imfFacilityPaymentAnchorPerTurn } from "@/lib/imf/imfFacilityFinancials";
import {
  buildAutoQuarterlyReport,
  isQuarterlyReportDue,
  MAX_QUARTERLY_REPORTS,
  quarterlyReportSeriesWithDraft,
  type AutoQuarterlyReportDraft,
} from "@/lib/turn/corporation/autoQuarterlyReport";
import {
  computeSharePrices,
  quarterlyReportFactor,
  type SharePriceInput,
} from "@/lib/corporations/sharePriceFormula";

import { normalizedEarningsFromHistory } from "@/lib/turn/corporation/earningsRollingAverage";
import { applyEquityMethodEarnings } from "@/lib/turn/corporation/equityMethodEarnings";
import {
  fundedSectorOpsAll,
  SETTLEMENT_OWNED_SECTOR_FIELDS,
} from "@/lib/market/producerMarket/fundedSectorRules";
import { isStampedFundedUpdate } from "./settleSectorAccounts";

import type { SettleCorpInfo } from "@/lib/turn/corporation/settleSupplyAgreements";

import type { ProcessSectorsStageContext } from "@/lib/turn/corporation/sectorCalculations";

export function allocateAdvertisingSellerAnchors(
  spendAnchor: number,
  sellers: readonly (readonly [string, number])[],
  deliveredAnchor: number
): Map<string, number> {
  const allocations = new Map<string, number>();
  if (!(spendAnchor > 0 && deliveredAnchor > 0)) return allocations;
  let allocatedAnchor = 0;
  for (let i = 0; i < sellers.length; i++) {
    const [sellerId, valueAnchor] = sellers[i];
    const amountAnchor =
      i === sellers.length - 1
        ? spendAnchor - allocatedAnchor
        : spendAnchor * (valueAnchor / deliveredAnchor);
    allocatedAnchor += amountAnchor;
    allocations.set(sellerId, (allocations.get(sellerId) ?? 0) + amountAnchor);
  }
  return allocations;
}

export function settleCorporationAccounts(
  context: ProcessSectorsStageContext
): SectorCalculationsResult {
  const funded = context.funded;

  const corpMetadata = context.lookups.corporations.map((corp) =>
    processCorporationAccount(context, corp)
  );

  const legacySectorOps: typeof context.sectorOps = [];
  const fundedSectorOps: typeof context.sectorOps = [];
  const unstampedFundedOps: typeof context.sectorOps = [];
  const stampedIds = new Set<string>();
  for (const op of context.sectorOps) {
    const sectorId = sectorIdHex(op.updateOne.filter._id);
    const assessment = context.sectorTaxAssessmentsById.get(sectorId);
    if (assessment) op.updateOne.update.$set.corporateTaxAssessment = assessment;
    if (context.fundedDaily.has(sectorId)) {
      fundedSectorOps.push(op);
      if (isStampedFundedUpdate(op.updateOne.update)) stampedIds.add(sectorId);
      else unstampedFundedOps.push(op);
    } else {
      legacySectorOps.push(op);
    }
  }

  // Route only funded advertising. Buyer shares are already capped above, so
  // unfilled budget remains in treasury. Keep the pooled transfers unrounded
  // until each corporation's cash legs have been netted.
  const politicalSellerPayouts = politicalSellerCashNetting(
    context.market.politicalAdSellerPayoutLocalByCorpId,
    context.market.politicalAdSellerPayoutLocalBySectorId,
    context.fundedResults
  );
  if (
    (context.marketingSpendAnchorByBuyerId.size > 0 &&
      context.totalAdvertisingDeliveredValueAnchor > 0) ||
    politicalSellerPayouts.size > 0
  ) {
    const marketingDeltasLocal = new Map<string, number>();
    const corpInfo = (corpId: string): SettleCorpInfo | undefined => {
      const corp = context.lookups.corpById.get(corpId);
      if (!corp) return undefined;
      return {
        _id: corp._id,
        name: corp.name,
        ccy: resolveCorpLiquidCurrencyCode(corp),
        fxRate: fxRateForCorpFromMap(corp, context.lookups.exchangeRatesByCurrency),
      };
    };
    if (context.totalAdvertisingDeliveredValueAnchor > 0) {
      let totalOrdinarySpendAnchor = 0;
      for (const [buyerId, spendAnchor] of context.marketingSpendAnchorByBuyerId) {
        const buyer = corpInfo(buyerId);
        if (!buyer) continue;
        const deferredTitleAnchor = Math.min(
          spendAnchor,
          context.productAdvertisingAnchorByBuyerId.get(buyerId) ?? 0
        );
        const ordinarySpendAnchor = Math.max(0, spendAnchor - deferredTitleAnchor);
        if (ordinarySpendAnchor <= 0) continue;
        const buyerLocal = anchorToCorpCapital(ordinarySpendAnchor, buyer.ccy, buyer.fxRate);
        if (!Number.isFinite(buyerLocal)) continue;
        marketingDeltasLocal.set(buyerId, (marketingDeltasLocal.get(buyerId) ?? 0) - buyerLocal);
        totalOrdinarySpendAnchor += ordinarySpendAnchor;
      }
      const sellers = context.advertisingSellerDeliveredValues.filter(([sellerId]) =>
        context.lookups.corpById.has(sellerId)
      );
      for (const [sellerId, amountAnchor] of allocateAdvertisingSellerAnchors(
        totalOrdinarySpendAnchor,
        sellers,
        context.totalAdvertisingDeliveredValueAnchor
      )) {
        const seller = corpInfo(sellerId);
        if (!seller) continue;
        if (amountAnchor <= 0) continue;
        const sellerLocal = anchorToCorpCapital(amountAnchor, seller.ccy, seller.fxRate);
        if (!Number.isFinite(sellerLocal)) continue;
        marketingDeltasLocal.set(sellerId, (marketingDeltasLocal.get(sellerId) ?? 0) + sellerLocal);
      }
    }
    // Net the settled advertising out of each seller's CASH leg. The seller
    // already booked this advertising as ordinary sector revenue, so income and
    // tax keep it; crediting the transfer receipt ON TOP double-pays it in cash
    // (once through revenue → liquidCapital, once through this settlement). This
    // mirrors the buyer's cost add-back above, which defers the marketing DEBIT
    // to this same transfer so the cost lands exactly once: here we defer the
    // seller's advertising CREDIT the same way, removing its delivered value
    // from cash so the transfer receipt is its only ad cash. When budgets fund
    // the delivered book the receipt equals the delivered value and the two
    // cancel (money conserved); a funding shortfall (delivered > funded) leaves
    // the unpaid remainder as bad debt on the seller, never minted cash.
    if (context.totalAdvertisingDeliveredValueAnchor > 0) {
      for (const [sellerId, deliveredValueAnchor] of context.advertisingSellerDeliveredValues) {
        const seller = corpInfo(sellerId);
        if (!seller) continue;
        const deliveredLocal = anchorToCorpCapital(deliveredValueAnchor, seller.ccy, seller.fxRate);
        if (!Number.isFinite(deliveredLocal)) continue;
        marketingDeltasLocal.set(
          sellerId,
          (marketingDeltasLocal.get(sellerId) ?? 0) - deliveredLocal
        );
      }
    }
    for (const [sellerId, deliveredLocal] of politicalSellerPayouts) {
      if (!Number.isFinite(deliveredLocal) || deliveredLocal <= 0) continue;
      marketingDeltasLocal.set(
        sellerId,
        (marketingDeltasLocal.get(sellerId) ?? 0) - deliveredLocal
      );
    }
    for (let i = 0; i < context.lookups.corporations.length; i++) {
      const corp = context.lookups.corporations[i];
      const corpId = corp._id.toString();
      const delta = marketingDeltasLocal.get(corpId) ?? 0;
      if (delta === 0) continue;
      const update = context.corpOps[i].updateOne.update;
      update.$inc.liquidCapital = (update.$inc.liquidCapital ?? 0) + delta;

      // Snapshots must include the cash adjustment already queued in the bulk write.
      const snapshot = context.corpSnapshots[i];
      snapshot.operatingCashAdjustmentLocal = (snapshot.operatingCashAdjustmentLocal ?? 0) + delta;
      const { resolvedHomeCurrency: code, localFxRate: rate } = corpMetadata[i];
      snapshot.liquidCapital += delta;
      snapshot.liquidCapitalAnchorAfterIncome += corpCapitalToAnchor(delta, code, rate);
    }
  }

  for (let i = 0; i < context.lookups.corporations.length; i++) {
    const corp = context.lookups.corporations[i];
    const corpId = corp._id.toString();
    const snapshot = context.corpSnapshots[i];
    const metadata = corpMetadata[i];
    const creditPack = computeCorporateCreditAtTurn({
      liquidCapitalAnchor: snapshot.liquidCapitalAnchorAfterIncome,
      incomePerTurn: snapshot.income,
      sectorNpv: snapshot.sectorNPV,
      bonds: context.lookups.bondsByCorpId.get(corpId) ?? [],
      corporationId: corp._id,
      currentTurn: context.currentTurn,
      bondDefaultCreditPenaltyUntilTurn: corp.bondDefaultCreditPenaltyUntilTurn,
      previousCompositeScore: corp.creditCompositeSnapshot ?? undefined,
      fxByCurrency: context.lookups.exchangeRatesByCurrency,
      ceoOwnershipFraction: metadata.ceoOwnershipFraction,
      indexFundOwnershipFraction: metadata.indexFundOwnershipFraction,
      isPrivate: corp.isPrivate ?? false,
      constructionInProgressAnchor: metadata.constructionInProgressAnchor,
      otherLiabilitiesAnchor:
        corporateCashArrearsAnchor({
          producerPayables: corp.producerPayables?.claims,
          operatingByCurrency: corp.operatingCashArrearsByCurrency,
          federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
          fxByCurrency: context.lookups.exchangeRatesByCurrency,
        }) + (context.lookups.corporateLoanDebtByCorpId?.get(corpId) ?? 0),
    });
    snapshot.creditComposite = creditPack.creditRating.compositeScore;
    snapshot.creditRating = creditPack.creditRating.rating;
    const update = context.corpOps[i].updateOne.update;
    update.$set.creditRatingSnapshot = creditPack.creditRating.rating;
    update.$set.creditCompositeSnapshot = creditPack.creditRating.compositeScore;
    update.$set.creditRatingComponents = creditPack.creditRating.components;
  }

  const lenderReceiptsAnchorByCorpId = new Map<string, number>();
  for (let i = 0; i < context.lookups.corporations.length; i++) {
    const corp = context.lookups.corporations[i];
    const snap = context.corpSnapshots[i];
    if (!corp.imfBailoutActive || !corp.imfBailoutImfCorporationId) continue;
    const pay = imfFacilityPaymentAnchorPerTurn(corp, snap.income);
    if (pay <= 1e-9) continue;
    const lid = corp.imfBailoutImfCorporationId.toString();
    lenderReceiptsAnchorByCorpId.set(lid, (lenderReceiptsAnchorByCorpId.get(lid) ?? 0) + pay);
  }

  // Build equity-adjusted earnings map via a single forward pass (no circular iteration).
  // Cross-corp holdings contribute proportional BASE earnings; the adjusted values are
  // only used for the share-price formula, not re-fed into each other.
  const baseEarningsMap = new Map<string, number>();
  for (const [cId, history] of context.updatedEarningsHistoryByCorpId) {
    baseEarningsMap.set(cId, normalizedEarningsFromHistory(history));
  }
  // Banking income is earned after the corporation pass and lives in the
  // ring-fenced charter, so it is not part of the corporation's rolling
  // earningsHistory. Add the realized annual bank result explicitly rather
  // than leaving a profitable bank invisible to the earnings component.
  for (const corp of context.lookups.corporations) {
    const charter = corp.bankCharter?.status === "active" ? corp.bankCharter : null;
    if (!charter) continue;
    const bankFxRate = context.lookups.exchangeRatesByCurrency.get(charter.currency) ?? 1;
    const bankIncomeAnchor = bankIncomeIncludingUnbookedSovereignAssets(charter) / bankFxRate;
    const id = corp._id.toString();
    baseEarningsMap.set(id, (baseEarningsMap.get(id) ?? 0) + bankIncomeAnchor * TURNS_PER_YEAR);
  }
  const totalSharesById = new Map<string, number>(
    context.lookups.corporations.map((c) => [c._id.toString(), c.totalShares ?? 10_000_000])
  );
  const adjustedEarningsMap = applyEquityMethodEarnings(
    baseEarningsMap,
    context.lookups.crossCorpStockHoldingsByHolderCorpId,
    totalSharesById
  );

  // Build per-corp inputs for the three-component fundamental formula.
  // Currency note: the formula operates ENTIRELY in ₳ - previousSharePrice is
  // normalized to ₳ on the way in, and finalPrices comes back in ₳;
  // re-denominate to home currency only at the persistence boundary below.
  // Automatic quarterly reports (see ./autoQuarterlyReport.ts).
  const autoReportDraftByCorpId = new Map<string, AutoQuarterlyReportDraft | null>();
  for (let i = 0; i < context.lookups.corporations.length; i++) {
    const corp = context.lookups.corporations[i];
    const id = corp._id.toString();
    const existing = (corp as { quarterlyReports?: { publishedTurn?: number }[] }).quarterlyReports;
    if (!isQuarterlyReportDue(context.currentTurn, existing)) {
      autoReportDraftByCorpId.set(id, null);
      continue;
    }
    const s = context.corpSnapshots[i];
    const metadata = corpMetadata[i];
    const earningsHistory =
      context.updatedEarningsHistoryByCorpId.get(id) ?? corp.earningsHistory ?? [];
    const lastEarnings =
      Array.isArray(earningsHistory) && earningsHistory.length
        ? earningsHistory[earningsHistory.length - 1]
        : 0;
    autoReportDraftByCorpId.set(
      id,
      buildAutoQuarterlyReport({
        currentTurn: context.currentTurn,
        corp,
        homeCurrencyCode: metadata.resolvedHomeCurrency,
        homeFxRate: metadata.localFxRate,
        exchangeRates: context.lookups.exchangeRatesByCurrency,
        sectors: context.lookups.sectorsByCorp.get(id) ?? [],
        lastEarningsAnnualAnchor: lastEarnings,
        liquidCapitalLocal: s.liquidCapital,
        sectorNpvAnchor: s.sectorNPV,
        // Bond and loan balances are assembled for this pass.
        liabilitiesAnchor:
          (context.lookups.issuedBondDebtByCorpId.get(id) ?? 0) +
          (context.lookups.corporateLoanDebtByCorpId?.get(id) ?? 0),
        dividendRate: corp.dividendRate ?? 0,
        totalShares: s.totalShares ?? corp.totalShares ?? 0,
        previousLiquidCapital: (
          existing as
            { quarterlyReports?: { publishedTurn?: number; liquidCapital?: number }[] } | undefined
        )?.quarterlyReports
          ?.slice()
          .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0]?.liquidCapital,
        previousSectorNpvAnchor: (
          existing as
            { quarterlyReports?: { publishedTurn?: number; sectorNpv?: number }[] } | undefined
        )?.quarterlyReports
          ?.slice()
          .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0]?.sectorNpv,
        previousTotalLiabilities: (
          existing as
            | { quarterlyReports?: { publishedTurn?: number; totalLiabilities?: number }[] }
            | undefined
        )?.quarterlyReports
          ?.slice()
          .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0]?.totalLiabilities,
        previousEquity: (
          existing as
            { quarterlyReports?: { publishedTurn?: number; equity?: number }[] } | undefined
        )?.quarterlyReports
          ?.slice()
          .sort((a, b) => (b.publishedTurn ?? 0) - (a.publishedTurn ?? 0))[0]?.equity,
        dividendsPaid: anchorToCorpCapital(
          context.corpDividendPaymentsAnchorByCorpId?.get(id) ?? 0,
          metadata.resolvedHomeCurrency,
          metadata.localFxRate
        ),
        contingentLiabilitiesAnchor: corporateCashArrearsAnchor({
          producerPayables: corp.producerPayables?.claims,
          operatingByCurrency: corp.operatingCashArrearsByCurrency,
          federalTaxByCountryAnchor: corp.federalTaxArrearsAnchorByCountry,
          fxByCurrency: context.lookups.exchangeRatesByCurrency,
        }),
      })
    );
  }

  const subsidiaryCountByParentId = formalizedSubsidiaryCountByParentId(
    context.lookups.corporations
  );
  const sharePriceInputs: SharePriceInput[] = context.lookups.corporations.map((corp, i) => {
    const s = context.corpSnapshots[i];
    const id = corp._id.toString();
    const metadata = corpMetadata[i];
    const { resolvedHomeCurrency: code, localFxRate: rate } = metadata;
    const corpPrimeRate =
      (context.lookups.primeRateByCountry.get(corp.countryId) ??
        getCountryConfig(corp.countryId).centralBank.defaultPrimeRate) / 100;
    const riskPremium = getSectorRiskPremium(corp.type);
    const growthNumer = context.corpGrowthNumerByCorpId.get(id) ?? 0;
    const growthDenom = context.corpGrowthDenomByCorpId.get(id) ?? 0;
    const activeBankCharter = corp.bankCharter?.status === "active" ? corp.bankCharter : null;
    const bankFxRate = activeBankCharter
      ? (context.lookups.exchangeRatesByCurrency.get(activeBankCharter.currency) ?? 1)
      : 1;
    const bankEquityAnchor = activeBankCharter
      ? corpCapitalToAnchor(bankEquity(activeBankCharter), activeBankCharter.currency, bankFxRate)
      : 0;
    const bankNpvAnchor = activeBankCharter
      ? bankNpvFromPerTurnIncome(
          bankIncomeIncludingUnbookedSovereignAssets(activeBankCharter) / bankFxRate
        )
      : 0;
    return {
      corpId: id,
      // Issuance already scales the per-share price when new shares are created.
      // Cash that subsequently arrives is a real retained asset and belongs in
      // tangible book; subtracting it again double-counts dilution.
      liquidCapitalAnchor: valuationCashAnchor(
        s.liquidCapitalAnchorAfterIncome,
        context.lookups.honestBalanceSheetsStage ?? 0
      ),
      bankEquityAnchor,
      sectorNPVAnchor: s.sectorNPV + bankNpvAnchor,
      issuedBondDebt:
        (context.lookups.issuedBondDebtByCorpId.get(id) ?? 0) +
        (context.lookups.corporateLoanDebtByCorpId?.get(id) ?? 0),
      bondHoldingsAnchor: context.lookups.bondAndImfPortfolioAnchorByCorpId.get(id) ?? 0,
      normalizedEarningsAnchor: adjustedEarningsMap.get(id) ?? 0,
      // Annualised bond-coupon income (snapshot value is per-turn ₳).
      bondCouponEarningsAnchor: Math.max(0, s.perTurnBondCouponIncome) * TURNS_PER_YEAR,
      // Annualised issuer-side interest, same per-turn ₳ source: nets against
      // coupons so leveraged operators are not priced as bond funds.
      bondInterestExpenseAnchor: Math.max(0, s.perTurnBondDragOnNetIncome) * TURNS_PER_YEAR,
      sectorGrowthRate: growthDenom > 0 ? growthNumer / growthDenom : 0,
      costOfCapital: corpPrimeRate + riskPremium,
      totalShares: s.totalShares,
      previousSharePrice: readCorpEconomicAnchor(corp.sharePrice ?? 0.1, code, rate),
      imfBailoutActive: corp.imfBailoutActive === true,
      lastShareStructureTurn: corp.lastShareStructureTurn ?? null,
      ceoOwnershipFraction: metadata.ceoOwnershipFraction,
      // Suggestion #62: index-fund ownership earns a bounded price premium.
      indexFundOwnershipFraction: metadata.indexFundOwnershipFraction,
      isPrivate: corp.isPrivate ?? false,
      subsidiaryCount: subsidiaryCountByParentId.get(id) ?? 0,
      techAssetValueAnchor: computeTechAssetValueAnchor(corp, context.currentYear),
      quarterlyReportFactor: quarterlyReportFactor(
        quarterlyReportSeriesWithDraft(
          (
            corp as {
              quarterlyReports?: {
                publishedTurn?: number;
                revenue?: number;
                netIncome?: number;
              }[];
            }
          ).quarterlyReports,
          autoReportDraftByCorpId.get(id)
        )
      ),
    };
  });

  const finalPrices = computeSharePrices(sharePriceInputs, context.currentTurn);

  for (let i = 0; i < context.lookups.corporations.length; i++) {
    const corp = context.lookups.corporations[i];
    const s = context.corpSnapshots[i];
    const id = corp._id.toString();
    // finalPrices is anchor-denominated; convert to the corp's home currency
    // for DB persistence and the CorpSnapshot mirror that downstream snapshot
    // writers (marketCapSnapshot.ts) consume.
    const { resolvedHomeCurrency: code, localFxRate: rate } = corpMetadata[i];
    const priceAnchor =
      finalPrices.get(id) ?? readCorpEconomicAnchor(corp.sharePrice ?? 0.1, code, rate);
    const priceLocal = writeCorpEconomicLocal(priceAnchor, code, rate);
    s.actualSharePrice = priceLocal;
    const op = context.corpOps[i] as {
      updateOne: { update: { $set?: Record<string, unknown>; $push?: Record<string, unknown> } };
    };
    if (op.updateOne.update.$set) {
      op.updateOne.update.$set.sharePrice = priceLocal;
      op.updateOne.update.$set.fundamentalSharePrice = priceLocal;
    }
    // Persist this turn's auto report ($slice keeps the array bounded).
    const autoDraft = autoReportDraftByCorpId.get(id) ?? null;
    if (autoDraft) {
      const sharesForCap = s.totalShares ?? corp.totalShares ?? 0;
      const report = {
        id: `${corp._id.toString()}-${context.currentTurn}`,
        ...autoDraft,
        publishedAt: context.now,
        publishedBy: "System",
        title: `${corp.name} quarterly report`,
        summary: "",
        sharePrice: priceLocal,
        marketCap: sharesForCap * priceLocal,
        highlights: [],
        risks: [],
        outlook: "",
        auditorStatus: "unaudited",
        unusualItems: [],
        subsequentEvents: [],
        businessCombinations: [],
      };
      const existingPush = (op.updateOne.update.$push ?? {}) as Record<string, unknown>;
      existingPush.quarterlyReports = {
        $each: [report],
        $slice: -MAX_QUARTERLY_REPORTS,
      };
      op.updateOne.update.$push = existingPush;
    }
  }

  if (funded && context.fundedDaily.size > 0) {
    const owned = new Set(SETTLEMENT_OWNED_SECTOR_FIELDS);
    let needsFiltering = false;
    for (const op of unstampedFundedOps) {
      const update = op.updateOne.update;
      let hasFields = false;
      for (const fields of Object.values(update)) {
        if (!fields) continue;
        for (const field of Object.keys(fields)) {
          hasFields = true;
          const dot = field.indexOf(".");
          if (!owned.has(dot < 0 ? field : field.slice(0, dot))) continue;
          needsFiltering = true;
          break;
        }
        if (needsFiltering) break;
      }
      if (needsFiltering || !hasFields) {
        needsFiltering = true;
        break;
      }
    }
    if (needsFiltering || stampedIds.size !== context.fundedDaily.size) {
      const kept = fundedSectorOpsAll(
        fundedSectorOps as Parameters<typeof fundedSectorOpsAll>[0],
        new Map(
          [...context.fundedDaily].map(([sectorId, daily]) => [
            sectorId,
            {
              receipt: funded.receiptsBySectorId.get(sectorId)!,
              result: context.fundedResults.get(sectorId)!,
              daily,
              valuationProfitHistory: context.fundedProfitHistory.get(sectorId),
            },
          ])
        ),
        TURNS_PER_DAY
      );
      context.sectorOps.splice(
        0,
        context.sectorOps.length,
        ...legacySectorOps,
        ...(kept as typeof context.sectorOps)
      );
    }
  }

  return {
    sectorTurnEnv: context.sectorTurnEnv,
    sectorOps: context.sectorOps,
    corpOps: [
      ...(context.corpOps as AnyBulkWriteOperation<Corporation>[]),
      ...context.lookups.corporations.flatMap((corp) =>
        holdingMaturationWrites(corp, context.currentTurn)
      ),
    ],
    manufacturingDevelopmentCashOps: context.manufacturingDevelopmentCashOps,
    corpSnapshots: context.corpSnapshots,
    ceoSalaryPayments: context.ceoSalaryPayments,
    dividendPayments: context.dividendPayments,
    capitalDividendPayments: context.capitalDividendPayments,
    passThroughTaxedDividendPayments: context.passThroughTaxedDividendPayments,
    corpDividendTaxedAtSourceAnchorByCorpId: context.corpDividendTaxedAtSourceAnchorByCorpId,
    corpDividendPaymentsAnchorByCorpId: context.corpDividendPaymentsAnchorByCorpId,
    corpDividendPaymentsAnchorByCorpCurrency: context.corpDividendPaymentsAnchorByCorpCurrency,
    sectorFxSpreadFees: context.sectorFxSpreadFees,
    fundDividendAccruals: context.fundDividendAccruals,
    equityPoolDividendAccruals: context.equityPoolDividendAccruals,
    domesticIncomeByCountry: context.domesticIncomeByCountry,
    foreignIncomeByCountry: context.foreignIncomeByCountry,
    domesticIncomeByOperatingState: context.domesticIncomeByOperatingState,
    foreignIncomeByOperatingState: context.foreignIncomeByOperatingState,
    growthInvestmentByOperatingState: context.growthInvestmentByOperatingState,
    totalRevenueGenerated: context.totalRevenueGenerated,
    totalIncomeGenerated: context.totalIncomeGenerated,
    sectorsProcessed: context.sectorsProcessed,
    profitMarginByCorpId: context.profitMarginByCorpId,
    labourWageIndexByState: new Map(
      Array.from(context.wageIndexByState, ([stateId, acc]) => [stateId, resolveWageIndex(acc)])
    ),
    automationIndexByState: new Map(
      Array.from(context.automationIndexByState, ([stateId, acc]) => [
        stateId,
        resolveAutomationIndex(acc),
      ])
    ),
    labourDemandByState: context.labourDemandByState,
    labourDemandWageIndexByState: new Map(
      Array.from(context.labourDemandWageIndexByState, ([stateId, acc]) => [
        stateId,
        resolveWageIndex(acc),
      ])
    ),
    ...(context.automationDisplacedByState
      ? { automationDisplacedByState: context.automationDisplacedByState }
      : {}),
    strikeEvents: context.pendingStrikeEvents,
    capacityBindingEvents: context.pendingCapacityBindingEvents,
    settledMarketingSpendAnchorByBuyerId: new Map(context.marketingSpendAnchorByBuyerId),
    advertisingDeliveredAnchorBySellerId: new Map(context.advertisingSellerDeliveredValues),
  };
}

/**
 * Political ad receipts to remove from each seller's cash leg.
 *
 * A legacy sector books its political fill as ordinary revenue (the clearing
 * factor carries it), and the settlement move also pays the receipt, so the
 * receipt is netted out of cash once. A sector the funded producer market
 * settled earns only its producer-market sales as revenue; netting there
 * cancelled the seller's only political payment and sank the campaign's money.
 */
export function politicalSellerCashNetting(
  byCorpId: ReadonlyMap<string, number> | undefined,
  bySectorId: ReadonlyMap<string, { corporationId: string; local: number }> | undefined,
  fundedSectorIds: { has(sectorId: string): boolean }
): Map<string, number> {
  if (!bySectorId) return new Map(byCorpId ?? []);
  const netting = new Map<string, number>();
  for (const [sectorId, payout] of bySectorId) {
    if (fundedSectorIds.has(sectorId)) continue;
    netting.set(payout.corporationId, (netting.get(payout.corporationId) ?? 0) + payout.local);
  }
  return netting;
}
