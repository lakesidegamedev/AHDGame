import { describe, expect, it } from "vitest";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  buildAutoQuarterlyReport,
  isQuarterlyReportDue,
  MAX_QUARTERLY_REPORTS,
  nextQuarterlyReportTurn,
  QUARTERLY_REPORT_PERIOD_TURNS,
  quarterlyReportSeriesWithDraft,
  sectorRevenueAnchorPerTurn,
} from "./autoQuarterlyReport";

const FX = new Map<CurrencyCode, number>([
  ["USD", 1],
  ["CNY", 7.3],
]);
const US_CORP = { countryId: "US", liquidCurrencyCode: "USD" };

function draft(overrides: Partial<Parameters<typeof buildAutoQuarterlyReport>[0]> = {}) {
  return buildAutoQuarterlyReport({
    currentTurn: 24,
    corp: US_CORP,
    homeCurrencyCode: "USD",
    homeFxRate: 1,
    exchangeRates: FX,
    sectors: [],
    lastEarningsAnnualAnchor: 0,
    liquidCapitalLocal: 0,
    ...overrides,
  });
}

describe("isQuarterlyReportDue", () => {
  it("is due only on the cadence", () => {
    expect(QUARTERLY_REPORT_PERIOD_TURNS).toBe(12);
    expect(isQuarterlyReportDue(24, [])).toBe(true);
    expect(isQuarterlyReportDue(25, [])).toBe(false);
    expect(isQuarterlyReportDue(0, [])).toBe(false);
  });

  it("is not due twice on the same turn (retry idempotency)", () => {
    expect(isQuarterlyReportDue(24, [{ publishedTurn: 24 }])).toBe(false);
    expect(isQuarterlyReportDue(24, [{ publishedTurn: 12 }])).toBe(true);
  });
});

describe("nextQuarterlyReportTurn", () => {
  it("points at the next cadence turn that has no report", () => {
    expect(nextQuarterlyReportTurn(25, [])).toBe(36);
    expect(nextQuarterlyReportTurn(24, [{ publishedTurn: 24 }])).toBe(36);
    expect(nextQuarterlyReportTurn(25, [{ publishedTurn: 36 }])).toBe(48);
  });
});

describe("sectorRevenueAnchorPerTurn", () => {
  it("converts earned revenue out of the sector's host currency", () => {
    const anchor = sectorRevenueAnchorPerTurn(
      { countryId: "CN", realizedRevenue: 730 },
      US_CORP,
      FX
    );
    expect(anchor).toBeCloseTo(100, 9);
  });

  it("prefers realizedRevenue over nameplate revenue", () => {
    const anchor = sectorRevenueAnchorPerTurn(
      { countryId: "CN", revenue: 7300, realizedRevenue: 730 },
      US_CORP,
      FX
    );
    expect(anchor).toBeCloseTo(100, 9);
  });

  it("gives a dormant sector no revenue", () => {
    expect(
      sectorRevenueAnchorPerTurn(
        { countryId: "CN", capitalStock: 0, plantCount: 0, realizedRevenue: 730 },
        US_CORP,
        FX
      )
    ).toBe(0);
  });
});

describe("buildAutoQuarterlyReport", () => {
  it("reports both legs in home currency per turn", () => {
    const annualEarnings = 1800;
    const report = draft({
      sectors: [
        { countryId: "CN", realizedRevenue: 730, workers: 10 },
        { countryId: "CN", revenue: 365, workers: 5 },
      ],
      lastEarningsAnnualAnchor: annualEarnings,
      liquidCapitalLocal: 500,
      sectorNpvAnchor: 1000,
      liabilitiesAnchor: 200,
      dividendRate: 4,
    });

    expect(report.revenue).toBeCloseTo(150, 9);
    expect(report.netIncome).toBeCloseTo(annualEarnings / TURNS_PER_YEAR, 9);
    // The margin the share-price factor reads is the per-turn margin. Reading
    // the annualised history straight against turnover would give >1 here.
    expect(report.netIncome / report.revenue).toBeCloseTo(annualEarnings / TURNS_PER_YEAR / 150, 9);
    expect(annualEarnings / 150).toBeGreaterThan(1);
    expect(report.totalCosts).toBeCloseTo(150 - annualEarnings / TURNS_PER_YEAR, 9);
    expect(report.totalAssets).toBeCloseTo(1500, 9);
    expect(report.totalLiabilities).toBeCloseTo(200, 9);
    expect(report.equity).toBeCloseTo(1300, 9);
    expect(report.headcount).toBe(15);
    expect(report.dividendRate).toBe(4);
    expect(report.dividendsPaid).toBe(0);
    expect(report.period).toBe("T24");
    expect(report.publishedTurn).toBe(24);
  });

  it("never reports negative costs", () => {
    const report = draft({
      sectors: [{ countryId: "CN", realizedRevenue: 730 }],
      lastEarningsAnnualAnchor: 100_000,
    });
    expect(report.totalCosts).toBe(0);
  });

  it("reports zero revenue when every sector is dormant", () => {
    const report = draft({
      sectors: [{ countryId: "CN", capitalStock: 0, plantCount: 0, realizedRevenue: 730 }],
    });
    expect(report.revenue).toBe(0);
    expect(report.totalCosts).toBe(0);
  });
});

describe("quarterlyReportSeriesWithDraft", () => {
  it("appends the draft so this turn's report moves this turn's price", () => {
    const d = draft({ sectors: [{ countryId: "CN", realizedRevenue: 730 }] });
    expect(quarterlyReportSeriesWithDraft(undefined, null)).toHaveLength(0);
    expect(quarterlyReportSeriesWithDraft([], d)).toHaveLength(1);
    const base = [{ publishedTurn: 12, revenue: 100, netIncome: 10 }];
    const series = quarterlyReportSeriesWithDraft(base, d);
    expect(series).toHaveLength(2);
    expect(series[1]).toBe(d);
    expect(base).toHaveLength(1);
  });
});

describe("report retention", () => {
  it("keeps the cap bounded", () => {
    expect(MAX_QUARTERLY_REPORTS).toBe(24);
  });
});

describe("settled income statement", () => {
  it("uses the settled per-turn figures when the turn supplies them", () => {
    const report = draft({
      sectors: [{ countryId: "US", realizedRevenue: 500_000 }],
      lastEarningsAnnualAnchor: 4_000_000,
      realizedLocal: { revenue: 177_624, totalCosts: 93_290, netIncome: 105_657 },
    });
    expect(report.revenue).toBe(177_624);
    expect(report.totalCosts).toBe(93_290);
    expect(report.netIncome).toBe(105_657);
  });

  it("falls back to the sector and earnings derivation without a settled row", () => {
    const report = draft({
      sectors: [{ countryId: "US", realizedRevenue: 500_000 }],
      lastEarningsAnnualAnchor: 480_000,
    });
    expect(report.netIncome).toBeCloseTo(10_000, 6);
    expect(report.totalCosts).toBeGreaterThan(0);
  });
});
