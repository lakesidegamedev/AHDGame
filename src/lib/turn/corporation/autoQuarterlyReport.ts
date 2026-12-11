/* Automatic quarterly reports. Figures are home currency per turn. */

import type { CurrencyCode } from "@/lib/constants/currencies";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  anchorToCorpCapital,
  fxRateForSectorHostFromMap,
  type CorpCapitalCurrencyInfo,
} from "@/lib/currency/corporationCapital";
import { shareRevenueOf } from "@/lib/corporations/rules/marketShareBasis";

/** Turns between automatic reports. */
export const QUARTERLY_REPORT_PERIOD_TURNS = 12;

/** Reports retained per corporation. Older entries are dropped on write. */
export const MAX_QUARTERLY_REPORTS = 24;

export interface SectorRevenueFacts {
  revenue?: number;
  realizedRevenue?: number;
  capitalStock?: number;
  plantCount?: number;
  countryId?: string | null;
  workers?: number;
}

export interface ExistingQuarterlyReport {
  publishedTurn?: number;
}

export interface AutoQuarterlyReportDraft {
  period: string;
  publishedTurn: number;
  revenue: number;
  netIncome: number;
  totalCosts: number;
  liquidCapital: number;
  sectorNpv: number;
  totalAssets: number;
  totalLiabilities: number;
  equity: number;
  dividendRate: number;
  dividendsPaid: number;
  headcount: number;
  operatingCashFlow: number;
  investingCashFlow: number;
  financingCashFlow: number;
  netCashChange: number;
  basicEps: number;
  dilutedEps: number;
  openingEquity: number;
  closingEquity: number;
  contingentLiabilities: number;
  auditorStatus: string;
  accountingPoliciesNote: string;
  resultsOfOperations: string;
  liquidityAndCapitalResources: string;
  materialChangesInFinancialCondition: string;
  highlights: string[];
  risks: string[];
  outlook: string;
}

/**
 * True when a report is due: on the fixed cadence and not already published
 * for this turn. The published-turn check is what makes a retried turn
 * idempotent.
 */
export function isQuarterlyReportDue(
  currentTurn: number,
  existing: readonly ExistingQuarterlyReport[] | undefined
): boolean {
  if (!(currentTurn > 0)) return false;
  if (currentTurn % QUARTERLY_REPORT_PERIOD_TURNS !== 0) return false;
  return !(existing ?? []).some((r) => r.publishedTurn === currentTurn);
}

/** First turn after `currentTurn` on which an automatic report will be due. */
export function nextQuarterlyReportTurn(
  currentTurn: number,
  existing: readonly ExistingQuarterlyReport[] | undefined
): number {
  const published = new Set((existing ?? []).map((r) => r.publishedTurn));
  let turn = Math.max(1, currentTurn);
  do {
    turn += 1;
  } while (turn % QUARTERLY_REPORT_PERIOD_TURNS !== 0 || published.has(turn));
  return turn;
}

/**
 * Earned revenue for one sector, in anchor, per turn.
 *
 * `shareRevenueOf` is the same measure the market-share and antitrust maths
 * use, so a report cannot disagree with the dominance screen. It returns the
 * sector's HOST currency; dividing by the host rate gives anchor.
 */
export function sectorRevenueAnchorPerTurn(
  sector: SectorRevenueFacts,
  corp: CorpCapitalCurrencyInfo,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>
): number {
  const hostLocal = shareRevenueOf(sector);
  if (!(hostLocal > 0)) return 0;
  const hostRate = fxRateForSectorHostFromMap(sector, corp, fxByCurrency);
  if (!(hostRate > 0)) return 0;
  return hostLocal / hostRate;
}

export interface AutoQuarterlyReportInput {
  currentTurn: number;
  corp: CorpCapitalCurrencyInfo;
  homeCurrencyCode: string | null | undefined;
  homeFxRate: number;
  exchangeRates: ReadonlyMap<CurrencyCode, number>;
  sectors: readonly SectorRevenueFacts[];
  /** Last `earningsHistory` entry: annualised anchor. */
  lastEarningsAnnualAnchor: number;
  liquidCapitalLocal: number;
  /** Snapshot sector NPV in anchor. 0 in the API path, which has no turn snapshot. */
  sectorNpvAnchor?: number;
  /** Previous report's sector NPV in home currency, for investing cash flow. */
  previousSectorNpvAnchor?: number;
  /** Bond + loan debt in anchor. 0 in the API path, which has no turn snapshot. */
  liabilitiesAnchor?: number;
  /** Contingent liabilities (tax/producer arrears) in anchor. */
  contingentLiabilitiesAnchor?: number;
  dividendRate?: number;
  /** Optional: previous report's liquid capital, for cash-flow change. */
  previousLiquidCapital?: number;
  /** Optional: previous report's total liabilities, for financing cash flow. */
  previousTotalLiabilities?: number;
  /** Optional: previous report's equity, for equity-change statement. */
  previousEquity?: number;
  /** Optional: total shares, for EPS. */
  totalShares?: number;
  /** Optional: dividends paid this period, for financing cash flow. */
  dividendsPaid?: number;
}

export function buildAutoQuarterlyReport(
  input: AutoQuarterlyReportInput
): AutoQuarterlyReportDraft {
  const { homeCurrencyCode, homeFxRate } = input;
  const revenueAnchorPerTurn = input.sectors.reduce(
    (sum, sec) => sum + sectorRevenueAnchorPerTurn(sec, input.corp, input.exchangeRates),
    0
  );
  const netIncomeAnchorPerTurn = (Number(input.lastEarningsAnnualAnchor) || 0) / TURNS_PER_YEAR;
  const revenue = anchorToCorpCapital(revenueAnchorPerTurn, homeCurrencyCode, homeFxRate);
  const netIncome = anchorToCorpCapital(netIncomeAnchorPerTurn, homeCurrencyCode, homeFxRate);
  const sectorNpvHome = anchorToCorpCapital(
    input.sectorNpvAnchor ?? 0,
    homeCurrencyCode,
    homeFxRate
  );
  const totalLiabilities = anchorToCorpCapital(
    input.liabilitiesAnchor ?? 0,
    homeCurrencyCode,
    homeFxRate
  );
  const totalAssets = input.liquidCapitalLocal + sectorNpvHome;
  const headcount = input.sectors.reduce((sum, sec) => sum + (Number(sec.workers) || 0), 0);
  const equity = totalAssets - totalLiabilities;
  const totalShares = Number(input.totalShares ?? 0);
  const basicEps = totalShares > 0 ? netIncome / totalShares : 0;
  const previousLiquid = Number(input.previousLiquidCapital ?? input.liquidCapitalLocal);
  const netCashChange = input.liquidCapitalLocal - previousLiquid;
  const previousSectorNpvHome = Number(input.previousSectorNpvAnchor ?? sectorNpvHome);
  // Investing: increase in operating assets is cash out.
  const investingCashFlow = -(sectorNpvHome - previousSectorNpvHome);
  // Financing: increase in debt is cash in; dividends paid are cash out.
  const previousTotalLiabilities = Number(input.previousTotalLiabilities ?? totalLiabilities);
  const debtDelta = totalLiabilities - previousTotalLiabilities;
  const dividendsPaid = Number(input.dividendsPaid ?? 0);
  const financingCashFlow = debtDelta - dividendsPaid;
  const contingentLiabilities = anchorToCorpCapital(
    input.contingentLiabilitiesAnchor ?? 0,
    homeCurrencyCode,
    homeFxRate
  );
  // Operating absorbs the remainder (net income plus working capital and
  // non-cash items such as depreciation, which are not tracked separately).
  const operatingCashFlow = netCashChange - investingCashFlow - financingCashFlow;
  const openingEquity = Number(input.previousEquity ?? equity);
  return {
    period: `T${input.currentTurn}`,
    publishedTurn: input.currentTurn,
    revenue,
    netIncome,
    // Both legs are home-currency per-turn by construction, so the difference
    // is real operating cost rather than a currency artefact.
    totalCosts: Math.max(0, revenue - netIncome),
    liquidCapital: input.liquidCapitalLocal,
    sectorNpv: sectorNpvHome,
    totalAssets,
    totalLiabilities,
    equity,
    dividendRate: input.dividendRate ?? 0,
    dividendsPaid,
    headcount,
    operatingCashFlow,
    investingCashFlow,
    financingCashFlow,
    netCashChange,
    basicEps,
    dilutedEps: basicEps,
    openingEquity,
    closingEquity: equity,
    contingentLiabilities,
    auditorStatus: "unaudited",
    accountingPoliciesNote: "All figures are in home currency per turn.",
    resultsOfOperations: `Revenue ${revenue.toFixed(2)}, net income ${netIncome.toFixed(2)}.`,
    liquidityAndCapitalResources: `Liquid capital ${input.liquidCapitalLocal.toFixed(2)}.`,
    materialChangesInFinancialCondition:
      netCashChange !== 0 ? `Net cash change ${netCashChange.toFixed(2)}.` : "",
    highlights: revenue > 0 ? [`Revenue of ${revenue.toFixed(2)}`] : [],
    risks: netIncome < 0 ? ["Net income is negative."] : [],
    outlook: "",
  };
}

/**
 * The report series the share-price factor should read, including a report
 * being published on this turn. Without this the price would only react one
 * turn after publication.
 */
export function quarterlyReportSeriesWithDraft<T extends ExistingQuarterlyReport>(
  base: readonly T[] | undefined,
  draft: AutoQuarterlyReportDraft | null | undefined
): (T | AutoQuarterlyReportDraft)[] {
  const reports: (T | AutoQuarterlyReportDraft)[] = [...(base ?? [])];
  if (draft) reports.push(draft);
  return reports;
}
