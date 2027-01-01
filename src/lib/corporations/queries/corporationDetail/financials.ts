import {
  historyBondSettlementUnavailable,
  historySettlementUnavailable,
} from "@/lib/corporations/rules/historyFinancials";
import {
  realizedNetIncomePerTurn,
  historyIncomeBase,
} from "@/lib/corporations/rules/historyFinancials";
import { buildCountryStatements } from "./countryStatements";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { MAX_DIVIDEND_RATE, TURNS_PER_DAY } from "@/lib/constants/corporations";
import { buildDividendPerShare } from "@/lib/corporations/rules/dividendPerShare";
import { dividendShareBasis } from "@/lib/corporations/rules/dividendShares";
import { getLegalStructureForCorp } from "@/lib/corporations/legalStructure";
import type { IncomeStatementResult } from "./incomeStatement";
import type { SectorFinancialTotals } from "./sectorRows";
import type { PortfolioHoldings } from "./portfolioHoldings";

export interface DividendMirror {
  corpDividendRateClamped: number;
  legalMinDividendPct: number;
  effectiveDividendRate: number;
  /** The payout rate that applies once income is positive; not zeroed by a forecast loss. */
  policyDividendRate: number;
  dividendDistribution: number;
}

/**
 * Turn-loop dividend payout mirror (sectorCalculations.ts dividend block).
 *
 * Effective rate is max(corp.dividendRate clamped, legalStructure floor x 100,
 * active parent dividend floor), and the pool is capped by income.
 */
export function computeDividendDistribution(
  corporation: Corporation,
  corpLegalStructure: ReturnType<typeof getLegalStructureForCorp>,
  activeFloorPct: number,
  income: number
): DividendMirror {
  const corpDividendRateClamped = Math.min(corporation.dividendRate ?? 0, MAX_DIVIDEND_RATE);
  const legalMinDividendPct = (corpLegalStructure.minimumDividendRate ?? 0) * 100;
  const policyDividendRate = Math.max(corpDividendRateClamped, legalMinDividendPct, activeFloorPct);
  const effectiveDividendRate = income > 0 ? policyDividendRate : 0;
  const dividendDistribution =
    effectiveDividendRate > 0 && income > 0
      ? Math.min(income * (effectiveDividendRate / 100), income)
      : 0;
  return {
    corpDividendRateClamped,
    legalMinDividendPct,
    effectiveDividendRate,
    policyDividendRate,
    dividendDistribution,
  };
}

export interface FinancialsInputs {
  corporation: Corporation;
  sectors: CorporateSector[];
  income: IncomeStatementResult;
  totals: SectorFinancialTotals;
  portfolio: Pick<
    PortfolioHoldings,
    | "latestCorpIncomeRow"
    | "historicalIncomeUnavailable"
    | "dividendIncomeReceivedDaily"
    | "supplyAgreementSettlementDaily"
    | "supplyAgreementUnpaidAnchor"
  >;
  activeFloorPct: number;
  realizedGrowthRate: number | null;
}

/**
 * Financials statement assembly for the corporation detail view.
 *
 * Maintenance is shown net of labour (the wage slice is broken out as
 * `laborCosts`). Under plants the residual CAN be negative: derived operating
 * cost already includes labour, and a negative other-opex residual is a real
 * credit that Gross Profit must keep.
 */
export function buildFinancials(inputs: FinancialsInputs) {
  const {
    corporation,
    sectors,
    income: inc,
    totals,
    portfolio,
    activeFloorPct,
    realizedGrowthRate,
  } = inputs;
  const { latestCorpIncomeRow } = portfolio;
  const dividend = computeDividendDistribution(
    corporation,
    inc.corpLegalStructure,
    activeFloorPct,
    inc.income
  );
  const dividendDistribution = Math.round(dividend.dividendDistribution);
  const realizedDividendPaid = Math.round(
    Math.max(0, latestCorpIncomeRow?.dividendPaidPerTurn ?? 0) * TURNS_PER_DAY
  );
  // The turn's own entitlement denominator, so the per-share figure matches the payout.
  const { denominator: dividendDenominator } = dividendShareBasis(
    corporation,
    (corporation.shareholders ?? []).map((holder) => holder.shares),
    inc.totalShares
  );

  return {
    historicalIncomeUnavailable:
      portfolio.historicalIncomeUnavailable ||
      (latestCorpIncomeRow != null && historySettlementUnavailable(latestCorpIncomeRow)),
    historicalBondFeesUnavailable:
      latestCorpIncomeRow != null && historyBondSettlementUnavailable(latestCorpIncomeRow),
    totalRevenue: Math.round(totals.totalRevenue),
    // Maintenance shown net of labour; the wage slice is broken out as `laborCosts`.
    // Under plants this residual CAN be negative: derived operating cost already
    // includes labour, and a negative other-opex residual is a real credit Gross
    // Profit must keep (clamping it double-counts wages). The Cost of Revenue
    // renderer formats a credit without wrapping a minus inside parentheses.
    maintenanceCosts: Math.round(totals.totalMaintenanceCosts - totals.totalLaborCosts),
    laborCosts: Math.round(totals.totalLaborCosts),
    freightCosts: Math.round(totals.totalFreightCosts ?? 0),
    // Stores: what they paid producers for the goods inside totalRevenue.
    storeGoodsCost: Math.round(totals.totalStoreGoodsCost ?? 0),
    freightIncome: Math.round(totals.totalFreightIncome ?? 0),
    growthCosts: Math.round(totals.totalGrowthCosts),
    regulatoryBurden: Math.round(totals.totalRegulatoryBurden),
    marketingCosts: corporation.marketingBudget,
    logisticsCosts: inc.logisticsBudget,
    rdCosts: inc.rdBudget,
    ceoSalaryCost: inc.ceoSalary,
    pensionContributionCost: Math.round(inc.pensionContributionCost),
    pensionTopUpCost: Math.round(inc.pensionTopUpCost),
    pensionSchemesInDeficit: inc.pensionSchemesInDeficit,
    operatingCosts: Math.round(inc.operatingCosts),
    operatingIncome: Math.round(inc.operatingIncome),
    federalTax: inc.displayFederalTax,
    stateTax: inc.displayStateTax,
    passThroughOwnerTax: inc.passThroughOwnerTaxLocal,
    bondCouponFederalTax: inc.bondCouponFederalTaxLocal,
    taxLossCarryforward: inc.taxLossCarryforwardLocal,
    federalTaxByCountry: inc.federalTaxByCountry,
    /** One statement per country the corporation has sectors in, largest first. */
    byCountry: buildCountryStatements(totals.byCountry, inc.sectorTaxByCountry),
    bondInterestCost: Math.round(inc.dailyInterestLocal),
    bankLoanInterestCost: Math.round(inc.dailyBankLoanInterestLocal ?? 0),
    bankLoanPrincipalCost: Math.round(inc.dailyBankLoanPrincipalLocal ?? 0),
    bondCouponIncome: Math.round(inc.dailyCouponIncomeLocal),
    dividendIncomeReceived: portfolio.dividendIncomeReceivedDaily,
    governmentBondSubsidy: Math.round(inc.governmentBondSubsidyLocal),
    imfFacilityInterestPaidDaily: Math.round(inc.imfFacilityInterestPaidDailyLocal),
    imfFacilityInterestReceivedDaily: Math.round(inc.imfFacilityInterestReceivedDailyLocal),
    supplyAgreementSettlementDaily: portfolio.supplyAgreementSettlementDaily,
    supplyAgreementUnpaidAnchor: portfolio.supplyAgreementUnpaidAnchor,
    totalCosts: Math.round(inc.totalCostsLocal),
    income: Math.round(inc.income),
    // A bank's cash is ring-fenced, so its realized earnings are reported as
    // a separate subsidiary line rather than silently mixed into the holding
    // company's spendable cash income.
    bankingIncome: Math.round(inc.bankIncomeLocalPerDay),
    ...(inc.bankingIncomeTurn != null ? { bankingIncomeTurn: inc.bankingIncomeTurn } : {}),
    economicIncomeIncludingBank: Math.round(inc.income + inc.bankIncomeLocalPerDay),
    // Ground-truth realized net income from the engine's last snapshot,
    // converted from per-turn to daily display units. Reflects embargo, tariff
    // and clearing haircuts the projection above cannot fully reproduce.
    ...(typeof latestCorpIncomeRow?.income === "number" &&
    !historySettlementUnavailable(latestCorpIncomeRow)
      ? {
          // Matches the Financials headline (operating + bond coupons −
          // bond interest + dividends received): history.income is
          // operating-only, so a bond/holding-portfolio corp's masthead went
          // deeply negative while the income statement was positive.
          ...(typeof latestCorpIncomeRow.revenue === "number"
            ? {
                realizedRevenueBase:
                  historyIncomeBase({
                    ...latestCorpIncomeRow,
                    revenue: latestCorpIncomeRow.revenue,
                  }) * TURNS_PER_DAY,
              }
            : {}),
          realizedIncome: Math.round(
            realizedNetIncomePerTurn({
              ...latestCorpIncomeRow,
              income: latestCorpIncomeRow.income,
            }) * TURNS_PER_DAY
          ),
          realizedBondCouponIncome: Math.round(
            Math.max(0, latestCorpIncomeRow.settledBondCouponIncome ?? 0) * TURNS_PER_DAY
          ),
          realizedBondCouponExpected: Math.round(
            Math.max(0, latestCorpIncomeRow.perTurnBondCouponIncome ?? 0) * TURNS_PER_DAY
          ),
          // Dividends the engine ACTUALLY paid out of that same turn's income,
          // in the same daily display units. `realizedIncome` above is already
          // net of this, so surfaces must NOT subtract `dividendDistribution`
          // from it again. Exposing the realized payout lets them reconstruct
          // the pre-dividend headline instead.
          realizedDividendPaid,
          ...(typeof latestCorpIncomeRow.turn === "number"
            ? { realizedIncomeTurn: latestCorpIncomeRow.turn }
            : {}),
        }
      : {}),
    dividendRate: corporation.dividendRate ?? 0,
    effectiveDividendRate: dividend.effectiveDividendRate,
    dividendPolicyRate: dividend.policyDividendRate,
    dividendDistribution,
    // Same pool and day unit as `dividendDistribution`; the UI rescales it.
    dividendPerShare: buildDividendPerShare({
      payoutPoolPerDay: dividendDistribution,
      paidLastTurnPerDay: realizedDividendPaid,
      denominator: dividendDenominator,
    }),
    // Realized revenue growth under plants; below plants (or with too little
    // history to annualize honestly) the legacy sector average still applies.
    currentGrowthRate:
      realizedGrowthRate ??
      (sectors.length > 0
        ? sectors.reduce((sum, s) => sum + (s.currentGrowthRate ?? s.growthRate ?? 0), 0) /
          sectors.length
        : 0),
    /** True when `currentGrowthRate` is measured realized revenue, not the legacy field. */
    growthRateIsRealized: realizedGrowthRate !== null,
    subsidyBenefit: Math.round(totals.totalSubsidyBenefit),
    subsidyReceived: Math.round(totals.totalSubsidyReceived ?? 0),
    rivalPayout: Math.round(totals.totalRivalPayout ?? 0),
    revenueEffects: (totals.revenueEffects ?? []).map((e) => ({
      key: e.key,
      label: e.label,
      amount: Math.round(e.amount),
    })),
    dominanceCost: Math.round(totals.totalDominanceCost ?? 0),
    ...((totals.totalGroupSupplyRebatePaid ?? 0) > 0
      ? { groupSupplyRebatePaid: Math.round(totals.totalGroupSupplyRebatePaid ?? 0) }
      : {}),
    ...((totals.totalGroupSupplyRebateReceived ?? 0) > 0
      ? { groupSupplyRebateReceived: Math.round(totals.totalGroupSupplyRebateReceived ?? 0) }
      : {}),
  };
}
