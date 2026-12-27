import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadOmnibusFiscalContext } from "./omnibusContext";
import { OMNIBUS_TAX_TYPES, projectOmnibusRevenue } from "./rules/fiscalPackage";
import { enactOmnibusReconciliationPackage } from "./enactOmnibusPackage";
import { loadAnnualSubsidyCostMaps } from "@/lib/subsidies/subsidyBudgetCosts";
import { annualSubsidyCostFromDailyRevenue } from "@/lib/subsidies/rules/subsidyCost";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { resetCorpFxRateCacheForTests } from "@/lib/currency/corporationCapital";

describe("universal country omnibus fiscal context and reconciliation", () => {
  it("synthesizes all 19 universal tax levers for non-catalog countries (Ireland) and reconciles displayed rows to total revenue", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 10,
        currentYear: 2027,
        preset: "2027-default",
        universalTaxesEnabled: true,
      },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "IE",
        countryId: "IE",
        currencyCode: "EUR",
        gdp: 500_000_000_000,
        taxRates: {
          incomeTax: 22,
          incomeTaxLow: 12,
          incomeTaxMiddle: 20,
          incomeTaxHigh: 34,
          capitalGainsTaxLow: 15,
          capitalGainsTaxMiddle: 20,
          capitalGainsTaxHigh: 33,
          domesticCorporateTax: 12.5,
          foreignCorporateTax: 12.5,
          payrollTax: 11,
          salesTax: 23,
          tariffs: 2,
        },
        incomeTaxShares: { low: 0.2, middle: 0.4, high: 0.4 },
        taxBases: {
          taxableIncome: 180_000_000_000,
          domesticCorporateProfits: 40_000_000_000,
          foreignCorporateProfits: 80_000_000_000,
          wagesAndSalaries: 150_000_000_000,
          importValue: 120_000_000_000,
          taxableSales: 200_000_000_000,
        },
        revenue: {
          lawRevenue: 5_000_000_000,
          healthcareIncome: 2_000_000_000,
          other: 3_000_000_000,
          total: 125_000_000_000,
        },
      },
    ]);

    const ctx = await loadOmnibusFiscalContext(db, "IE", new Set());
    expect(ctx).not.toBeNull();
    expect(ctx!.revenue.currencyCode).toBe("EUR");
    expect(ctx!.revenue.levers).toHaveLength(OMNIBUS_TAX_TYPES.length);

    // Reconciliation check: visible tax lever rows + lawRevenue + nonTaxTotal - capReduction === baselineTotal.
    const projected = projectOmnibusRevenue(ctx!.revenue, []);
    const visibleLeverSum = projected.levers
      .filter((l) => l.affectsBudgetReceipts)
      .reduce((sum, l) => sum + l.currentRevenue, 0);
    expect(visibleLeverSum + ctx!.revenue.nonTaxReceipts.lawRevenue).toBeCloseTo(
      projected.baselineTaxLike,
      2
    );
    expect(
      projected.baselineTaxLike - projected.baselineCapReduction + projected.nonTaxTotal
    ).toBeCloseTo(projected.baselineTotal, 2);

    // Cutting domestic corporate tax in IE lowers proposedTotal by the exact delta.
    const lowered = projectOmnibusRevenue(ctx!.revenue, [
      { taxType: "domesticCorporateTax", rate: 10 },
    ]);
    expect(
      lowered.levers.find((l) => l.taxType === "domesticCorporateTax")?.revenueDelta
    ).toBeCloseTo(-1_000_000_000, 0);
  });

  it("writes national statePolicies under each country's national doc id and isolates enactedLaws by country", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const billId = new ObjectId();
    const now = new Date();
    memory.seed("gameState", [{ _id: "current", currentTurn: 10, currentYear: 2027 }]);
    memory.seed("federalBudget", [
      {
        _id: "UK",
        countryId: "UK",
        currencyCode: "GBP",
        gdp: 3_000_000_000_000,
        spending: { byCategory: { defense: 100 }, stateGrants: 0, debtInterest: 0, total: 100 },
        revenue: { total: 100 },
      },
    ]);
    memory.seed("enactedLaws", [
      {
        _id: new ObjectId(),
        billId: new ObjectId(),
        countryId: "UK",
        scope: "national",
        legislationTypeId: "shared_program",
        title: "UK Program",
        enactedAt: now,
      },
      {
        _id: new ObjectId(),
        billId: new ObjectId(),
        countryId: "US",
        scope: "national",
        legislationTypeId: "shared_program",
        title: "US Program",
        enactedAt: now,
      },
    ]);

    await enactOmnibusReconciliationPackage(
      db,
      "UK",
      { _id: billId, title: "UK Finance Bill", countryId: "UK" },
      {
        kind: "omnibus",
        durationYears: 5,
        periodStart: 40,
        lines: [],
        cancelledPrograms: ["shared_program"],
      },
      10
    );

    const ukPolicy = await db.collection("statePolicies").findOne({
      stateId: "uk_national",
      legislationTypeId: "shared_program",
    });
    expect(ukPolicy).toMatchObject({ countryId: "UK", policyOptionIndex: 0 });
    expect(
      await db.collection("statePolicies").findOne({
        stateId: "federal",
        legislationTypeId: "shared_program",
      })
    ).toBeNull();

    // Only UK's enactedLaw was repealed; US's remains untouched.
    const ukLaw = await db.collection("enactedLaws").findOne({ countryId: "UK" });
    const usLaw = await db.collection("enactedLaws").findOne({ countryId: "US" });
    expect(ukLaw?.repealedAt).toBeInstanceOf(Date);
    expect(usLaw?.repealedAt).toBeUndefined();
  });

  it("reconciles omnibus subsidy cost previews with loadAnnualSubsidyCostMaps including foreign-owned sites", async () => {
    resetCorpFxRateCacheForTests();
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const usCorpId = new ObjectId();
    const jpCorpId = new ObjectId();
    memory.seed("gameState", [
      { _id: "current", currentTurn: 10, currentYear: 2027, preset: "2027-default" },
    ]);
    memory.seed("gameConfig", [{ _id: "default", marketSystemMode: "plants" }]);
    memory.seed("exchangeRates", [
      { _id: "USD", currencyCode: "USD", rate: 1.1 },
      { _id: "JPY", currencyCode: "JPY", rate: 150 },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        currencyCode: "USD",
        gdp: 30_000_000_000_000,
        revenue: { total: 5_000_000_000_000 },
        spending: { byCategory: {}, stateGrants: 0, debtInterest: 0, total: 5_000_000_000_000 },
      },
    ]);
    memory.seed("corporations", [
      { _id: usCorpId, countryId: "US", headquartersState: "CA", liquidCurrencyCode: "USD" },
      { _id: jpCorpId, countryId: "JP", headquartersState: "TYO", liquidCurrencyCode: "JPY" },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: usCorpId,
        countryId: "US",
        stateId: "CA",
        sectorType: "technology",
        revenue: 100_000_000,
        realizedRevenue: 200_000_000,
      },
      {
        _id: new ObjectId(),
        corporationId: jpCorpId,
        countryId: "US",
        stateId: "NY",
        sectorType: "manufacturing",
        revenue: 50_000_000,
        realizedRevenue: 100_000_000,
      },
    ]);
    memory.seed("subsidies", [
      {
        _id: new ObjectId(),
        countryId: "US",
        scope: "national",
        scopeType: "economy_wide",
        domesticOnly: false,
        intensityPercent: 100,
        active: true,
      },
    ]);

    const [ctx, costMaps] = await Promise.all([
      loadOmnibusFiscalContext(db, "US", new Set()),
      loadAnnualSubsidyCostMaps(db),
    ]);
    const billed = costMaps.nationalCostByBudgetId.get(getNationalBudgetId("US")) ?? 0;

    expect(ctx?.subsidies.economyWide.annualCostAt100All).toBeCloseTo(billed, 6);
    expect(ctx?.subsidies.economyWide.annualCostAt100All).toBeCloseTo(
      annualSubsidyCostFromDailyRevenue(300_000_000),
      6
    );
    expect(ctx?.subsidies.economyWide.annualCostAt100Domestic).toBeCloseTo(
      annualSubsidyCostFromDailyRevenue(200_000_000),
      6
    );
  });

  it("uses EUR instead of legacy ITL for IT in 2027-default across omnibusContext and subsidyBudgetCosts", async () => {
    resetCorpFxRateCacheForTests();
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const itCorpId = new ObjectId();
    memory.seed("gameState", [
      {
        _id: "current",
        currentTurn: 1,
        currentYear: 2027,
        preset: "2027-default",
        universalTaxesEnabled: true,
      },
    ]);
    memory.seed("exchangeRates", [{ _id: "DE", currencyCode: "EUR", rate: 0.92 }]);
    memory.seed("federalBudget", [
      {
        _id: "IT",
        countryId: "IT",
        currencyCode: "EUR",
        gdp: 2_390_000_000_000,
        revenue: { total: 100_000_000_000 },
        spending: { byCategory: {}, stateGrants: 0, debtInterest: 0, total: 100_000_000_000 },
      },
    ]);
    memory.seed("corporations", [
      { _id: itCorpId, countryId: "IT", headquartersState: "IT_ALL", liquidCurrencyCode: "EUR" },
    ]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: itCorpId,
        countryId: "IT",
        stateId: "IT_ALL",
        sectorType: "technology",
        revenue: 10_000_000,
      },
    ]);
    memory.seed("subsidies", [
      {
        _id: new ObjectId(),
        countryId: "IT",
        scope: "national",
        scopeType: "economy_wide",
        domesticOnly: false,
        intensityPercent: 100,
        active: true,
      },
    ]);

    const [ctx, costMaps] = await Promise.all([
      loadOmnibusFiscalContext(db, "IT", new Set()),
      loadAnnualSubsidyCostMaps(db),
    ]);
    expect(ctx?.revenue.currencyCode).toBe("EUR");
    const expected = annualSubsidyCostFromDailyRevenue(10_000_000);
    expect(ctx?.subsidies.economyWide.annualCostAt100All).toBeCloseTo(expected, 2);
    expect(costMaps.nationalCostByBudgetId.get(getNationalBudgetId("IT"))).toBeCloseTo(
      expected,
      2
    );
  });
});
