/*
 * Automatic quarterly reports.
 *
 * Every reported figure is in the corporation's HOME currency and is PER TURN.
 * The share-price factor reads netIncome / revenue as a margin, so both legs
 * must share a currency AND a period or the number is meaningless. Keep the
 * invariant when editing:
 *
 *   - revenue: `shareRevenueOf` (earned revenue, sector host currency) ->
 *     anchor -> home currency.
 *   - netIncome: `earningsHistory` entries are ANNUALISED anchor
 *     (closeCorporationAccount pushes `netIncomeBeforeDividends * TURNS_PER_YEAR`),
 *     so they are de-annualised before conversion.
 *
 * `autoQuarterlyReport.test.ts` fails loudly if the two legs drift apart.
 */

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
  totalAssets: number;
  totalLiabilities: number;
  equity: number;
  dividendRate: number;
  dividendsPaid: number;
  headcount: number;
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
  /** Bond + loan debt in anchor. 0 in the API path, which has no turn snapshot. */
  liabilitiesAnchor?: number;
  dividendRate?: number;
}

export function buildAutoQuarterlyReport(
  input: AutoQuarterlyReportInput
): AutoQuarterlyReportDraft {
  const { homeCurrencyCode, homeFxRate } = input;
  const revenueAnchorPerTurn = input.sectors.reduce(
    (sum, sec) => sum + sectorRevenueAnchorPerTurn(sec, input.corp, input.exchangeRates),
    0
  );
  const netIncomeAnchorPerTurn =
    (Number(input.lastEarningsAnnualAnchor) || 0) / TURNS_PER_YEAR;
  const revenue = anchorToCorpCapital(revenueAnchorPerTurn, homeCurrencyCode, homeFxRate);
  const netIncome = anchorToCorpCapital(netIncomeAnchorPerTurn, homeCurrencyCode, homeFxRate);
  const totalLiabilities = anchorToCorpCapital(
    input.liabilitiesAnchor ?? 0,
    homeCurrencyCode,
    homeFxRate
  );
  const totalAssets =
    input.liquidCapitalLocal +
    anchorToCorpCapital(input.sectorNpvAnchor ?? 0, homeCurrencyCode, homeFxRate);
  const headcount = input.sectors.reduce(
    (sum, sec) => sum + (Number(sec.workers) || 0),
    0
  );
  return {
    period: `T${input.currentTurn}`,
    publishedTurn: input.currentTurn,
    revenue,
    netIncome,
    // Both legs are home-currency per-turn by construction, so the difference
    // is real operating cost rather than a currency artefact.
    totalCosts: Math.max(0, revenue - netIncome),
    liquidCapital: input.liquidCapitalLocal,
    totalAssets,
    totalLiabilities,
    equity: totalAssets - totalLiabilities,
    dividendRate: input.dividendRate ?? 0,
    dividendsPaid: 0,
    headcount,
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
