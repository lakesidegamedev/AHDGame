import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PARTY_LOGOS } from "@/lib/constants";
import { getCountryConfig } from "@/lib/constants/countries";
import { MILITARY_BRANCHES_BY_COUNTRY } from "@/lib/constants/military";
import { IT_GEOGRAPHY } from "@/lib/countries/it/geography";
import { TR_GEOGRAPHY } from "@/lib/countries/tr/geography";
import { ruStateMetrics2027 } from "@/lib/countries/ru/data/ruStateMetrics2027";
import { ukrStateMetrics2027 } from "@/lib/countries/ukr/data/ukrStateMetrics2027";
import { IT_NATIONAL_BUDGET_2027 } from "@/lib/countries/it/data/nationalBudget2027";
import { TR_NATIONAL_BUDGET_2027 } from "@/lib/countries/tr/data/nationalBudget2027";
import { RU_NATIONAL_BUDGET_2027 } from "@/lib/countries/ru/data/nationalBudget2027";
import { UKR_NATIONAL_BUDGET_2027 } from "@/lib/countries/ukr/data/nationalBudget2027";
import { itLegislation2027 } from "@/lib/countries/it/data/itLegislation2027";
import { trLegislation2027 } from "@/lib/countries/tr/data/trLegislation2027";
import { ukrLegislation2027 } from "@/lib/countries/ukr/data/ukrLegislation2027";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { getCountrySectorWeights2027 } from "@/lib/seeds/reference/sectorSeedWeights2027";
import { getRegionMetricPresets } from "@/lib/seeds/metricPresets";
import { resolveOrderOfBattle } from "@/lib/seeds/reference/ordersOfBattle";
import { getCatalog } from "@/lib/politicalLegislation/catalog";

describe("Wave 4 2027 depth: TR, IT, RU, UKR", () => {
  it("replaces Italy's 1979 First Republic metrics on 2027-default without altering 1979/1991", () => {
    const it2027 = IT_GEOGRAPHY.metricPresets["2027-default"]!;
    const nw = it2027.IT_NW!;
    const sic = it2027.IT_SIC!;

    // Modern EUR incomes, low real growth, modern life expectancy, North-South gap
    expect(nw["economic.medianIncome"]).toBe(42_500);
    expect(sic["economic.medianIncome"]).toBe(22_500);
    expect(nw["economic.unemploymentRate"]).toBeLessThan(sic["economic.unemploymentRate"]!);
    expect(nw["healthcare.lifeExpectancy"]).toBeGreaterThan(83);
    expect(nw["governance.debtToGdp"]).toBe(137.6);
    expect(nw["infrastructure.broadbandAccess"]).toBeGreaterThan(90);

    // 1979 and 1991 must remain untouched (no 2027 overlay)
    expect(getRegionMetricPresets("IT", "IT_NW", "1979-default")).toBeNull();
    expect(getRegionMetricPresets("IT", "IT_NW", "1991-default")).toBeNull();

    const cfg = getCountryConfig("IT", "2027-default");
    expect(cfg.exchangeName).toBe("Borsa Italiana");
    expect(cfg.currencyCode).toBe("EUR");
  });

  it("gives all 4 countries distinct regional metrics in 2027", () => {
    const tr2027 = TR_GEOGRAPHY.metricPresets["2027-default"]!;
    const trIncomes = new Set(Object.values(tr2027).map((r) => r["economic.medianIncome"]));
    expect(trIncomes.size).toBe(8);
    expect(tr2027.TR_IST!["economic.medianIncome"]).toBeGreaterThan(
      tr2027.TR_SEA!["economic.medianIncome"]!
    );

    const ruGrowths = new Set(ruStateMetrics2027.map((m) => m.economic.gdpGrowth.value));
    expect(ruGrowths.size).toBeGreaterThanOrEqual(7);
    expect(new Set(ruStateMetrics2027.map((m) => m.economic.unemploymentRate.value)).size).toBe(10);

    const ukrBroadband = new Set(
      ukrStateMetrics2027.map((m) => m.infrastructure.broadbandAccess.value)
    );
    expect(ukrBroadband.size).toBe(6);
    expect(new Set(ukrStateMetrics2027.map((m) => m.economic.rdIntensity?.value)).size).toBe(6);
  });

  it("authors itemized 2027 budgets in native currencies with modern tax and spending profiles", () => {
    expect(TR_NATIONAL_BUDGET_2027.currencyCode).toBe("TRY");
    expect(IT_NATIONAL_BUDGET_2027.currencyCode).toBe("EUR");
    expect(RU_NATIONAL_BUDGET_2027.currencyCode).toBe("RUB");
    expect(UKR_NATIONAL_BUDGET_2027.currencyCode).toBe("UAH");

    // RU post-2025 corporate tax hike (25%) and wartime defense share (7.5% GDP)
    expect(RU_NATIONAL_BUDGET_2027.seedTaxRatesOverride?.domesticCorporateTax).toBe(25);
    expect(RU_NATIONAL_BUDGET_2027.seedTaxRatesOverride?.incomeTax).toBe(15);
    expect(
      RU_NATIONAL_BUDGET_2027.baselineSpendingByCategory.defense / RU_NATIONAL_BUDGET_2027.gdp
    ).toBeCloseTo(0.075, 3);

    // Non-flat sector weights for UKR 2027
    const ukrWeights = getCountrySectorWeights2027("UKR");
    expect(ukrWeights.agriculture).toBeGreaterThan(ukrWeights.media);
    expect(ukrWeights.defense).toBeGreaterThan(ukrWeights.chemical_industries);
  });

  it("provides 7-8 real 2027 parties with existing local PNG logos for all 4 countries", () => {
    const expectedCounts = { TR: 8, IT: 8, RU: 7, UKR: 7 } as const;
    for (const [countryId, minCount] of Object.entries(expectedCounts)) {
      const roster = partySeedsForPreset(countryId as keyof typeof expectedCounts, "2027-default");
      expect(roster.length, `${countryId} party count`).toBeGreaterThanOrEqual(minCount);
      for (const party of roster) {
        const key = `${party.countryId}:${party.abbreviation}`;
        const logo = PARTY_LOGOS[key];
        expect(logo, `${key} logo`).toBeDefined();
        expect(logo!.startsWith("/party-logos/"), `${key} local path`).toBe(true);
        expect(existsSync(path.join("public", logo!)), `${key} file exists`).toBe(true);
      }
    }
  });

  it("provides 8+ country-specific 2027 laws and modern military branches for all 4 countries", () => {
    expect(trLegislation2027.length).toBeGreaterThanOrEqual(8);
    expect(itLegislation2027.length).toBeGreaterThanOrEqual(8);
    expect(ukrLegislation2027.length).toBeGreaterThanOrEqual(8);
    const ru2027Laws = getCatalog("RU", 2027).filter((law) => law.window?.from === 2027);
    expect(ru2027Laws.length).toBeGreaterThanOrEqual(8);

    expect(MILITARY_BRANCHES_BY_COUNTRY.RU.some((b) => b.abbr === "VDV")).toBe(true);
    expect(MILITARY_BRANCHES_BY_COUNTRY.UKR.some((b) => b.abbr === "DShV")).toBe(true);
    expect(resolveOrderOfBattle("RU", "2027")?.some((u) => u.branchId === "airborne")).toBe(true);
    expect(resolveOrderOfBattle("UKR", "2027")?.some((u) => u.branchId === "airassault")).toBe(
      true
    );
  });
});
