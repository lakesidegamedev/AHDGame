import { MongoClient, ObjectId, type Db } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { enactOmnibusReconciliationPackage } from "./enactOmnibusPackage";
import type { SupplyPlan } from "./rules";

const testPort = process.env.AHD_SUPPLY_TEST_MONGO_PORT;
const describeMongo = testPort ? describe : describe.skip;

describeMongo("enactOmnibusReconciliationPackage (MongoDB integration)", () => {
  let client: MongoClient;
  let db: Db;
  const dbName = `test_omnibus_pkg_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

  beforeAll(async () => {
    client = new MongoClient(`mongodb://127.0.0.1:${testPort}`);
    await client.connect();
    db = client.db(dbName);
  });

  afterAll(async () => {
    if (client) {
      await db.dropDatabase().catch(() => {});
      await client.close();
    }
  });

  it("applies tax changes, repeals cancelled programs, enacts new programs, and upserts domestic-only / intensity subsidies", async () => {
    const billId = new ObjectId();
    const now = new Date();

    await db.collection("gameState").insertOne({
      _id: "current" as unknown as ObjectId,
      currentTurn: 10,
      currentYear: 2027,
      eraYear: 2027,
    });

    const budgetId = getNationalBudgetId("US");
    await db.collection("federalBudget").insertOne({
      _id: budgetId as unknown as ObjectId,
      countryId: "US",
      currencyCode: "USD",
      gdp: 30_000_000_000_000,
      taxRates: {
        incomeTax: 20,
        incomeTaxLow: 10,
        incomeTaxMiddle: 20,
        incomeTaxHigh: 30,
        capitalGainsTaxLow: 0,
        capitalGainsTaxMiddle: 15,
        capitalGainsTaxHigh: 20,
        domesticCorporateTax: 20,
        foreignCorporateTax: 20,
        payrollTax: 15,
        salesTax: 0,
        tariffs: 0,
      },
      incomeTaxShares: { low: 0.1, middle: 0.4, high: 0.5 },
      taxBases: {
        taxableIncome: 10_000_000_000_000,
        domesticCorporateProfits: 2_000_000_000_000,
        foreignCorporateProfits: 500_000_000_000,
        wagesAndSalaries: 10_000_000_000_000,
        importValue: 4_000_000_000_000,
        taxableSales: 10_000_000_000_000,
      },
      revenue: {
        incomeTax: 2_400_000_000_000,
        domesticCorporateTax: 400_000_000_000,
        foreignCorporateTax: 100_000_000_000,
        payrollTax: 1_500_000_000_000,
        salesTax: 0,
        tariffs: 0,
        lawRevenue: 0,
        healthcareIncome: 0,
        other: 100_000_000_000,
        total: 4_500_000_000_000,
      },
      spending: {
        byCategory: {
          sectorSubsidies: 0,
          economy: 500_000_000_000,
        },
        stateGrants: 0,
        debtInterest: 0,
        total: 500_000_000_000,
      },
      surplus: 4_000_000_000_000,
      debt: { principal: 0, interestRate: 0.04 },
    });

    // Seed one active enacted program to cancel.
    await db.collection("enactedLaws").insertOne({
      _id: new ObjectId(),
      billId: new ObjectId(),
      legislationTypeId: "us.sec.agriculturalParity",
      title: "Agricultural Price Parity",
      scope: "national",
      countryId: "US",
      budgetCost: 100_000_000_000,
      budgetCategory: "economy",
      enactedAt: now,
      enactedYear: 2025,
    });
    await db.collection("statePolicies").insertOne({
      stateId: "federal",
      countryId: "US",
      scope: "national",
      legislationTypeId: "us.sec.agriculturalParity",
      policyOptionIndex: 2,
      policyOptionId: "l2",
    });

    // Pick a real non-tax US federal program from the catalog to start.
    const startLaw = getCatalog("US").find(
      (law) => law.kind !== "tax" && law.allowedScope !== "regional" && law.levels?.[2]
    )!;
    const startProgramId = startLaw.id;
    await db.collection("legislationTypes").insertOne({
      _id: startProgramId as unknown as ObjectId,
      name: startLaw.title,
      countryScope: "us",
      budgetCategory: "environment",
      policyDomain: "environment",
      budgetCost: 50_000_000_000,
      policyOptions: [
        { id: "l0", name: "None", effectDirection: 0 },
        { id: "l1", name: "Level 1", effectDirection: 1, gdpCostFraction: 0.002 },
        { id: "l2", name: "Level 2", effectDirection: 2, gdpCostFraction: 0.005 },
      ],
    });

    const plan: SupplyPlan = {
      kind: "omnibus",
      periodStart: 1,
      durationYears: 4,
      lines: [],
      cancelledPrograms: ["us.sec.agriculturalParity"],
      startedPrograms: [{ programId: startProgramId, level: 2, percent: 100 }],
      taxChanges: [
        { taxType: "incomeTaxHigh", rate: 40 },
        { taxType: "domesticCorporateTax", rate: 25 },
      ],
      subsidyChanges: [
        { scopeType: "economy_wide", domesticOnly: true, percent: 150 },
        {
          scopeType: "sector",
          targetSectorType: "manufacturing",
          domesticOnly: false,
          percent: 80,
        },
      ],
    };

    await enactOmnibusReconciliationPackage(
      db,
      "US",
      { _id: billId, title: "FY 2027 Omnibus", countryId: "US" },
      plan,
      10
    );

    // 1. Cancelled program repealed in enactedLaws and reset to L0 in statePolicies.
    const repealed = await db.collection("enactedLaws").findOne({
      legislationTypeId: "us.sec.agriculturalParity",
    });
    expect(repealed?.repealedAt).toBeInstanceOf(Date);
    const cancelledPolicy = await db.collection("statePolicies").findOne({
      stateId: "federal",
      legislationTypeId: "us.sec.agriculturalParity",
    });
    expect(cancelledPolicy?.policyOptionIndex).toBe(0);

    // 2. Newly started program enacted in enactedLaws + statePolicies at L2.
    const startedLawDoc = await db.collection("enactedLaws").findOne({
      legislationTypeId: startProgramId,
      repealedAt: { $exists: false },
    });
    expect(startedLawDoc).toBeTruthy();
    expect(startedLawDoc?.policyOptionIndex).toBe(2);
    const startedPolicy = await db.collection("statePolicies").findOne({
      stateId: "federal",
      legislationTypeId: startProgramId,
    });
    expect(startedPolicy?.policyOptionIndex).toBe(2);

    // 3. Subsidies created with domesticOnly + intensityPercent.
    const econSub = await db.collection("subsidies").findOne({
      countryId: "US",
      scope: "national",
      scopeType: "economy_wide",
    });
    expect(econSub?.active).toBe(true);
    expect(econSub?.domesticOnly).toBe(true);
    expect(econSub?.intensityPercent).toBe(150);

    const mfgSub = await db.collection("subsidies").findOne({
      countryId: "US",
      scope: "national",
      scopeType: "sector",
      targetSectorType: "manufacturing",
    });
    expect(mfgSub?.active).toBe(true);
    expect(mfgSub?.domesticOnly).toBe(false);
    expect(mfgSub?.intensityPercent).toBe(80);

    // 4. Tax rates updated and revenue recalculated immediately.
    const budget = await db.collection("federalBudget").findOne({
      _id: budgetId as unknown as ObjectId,
    });
    expect(budget?.taxRates?.incomeTaxHigh).toBe(40);
    expect(budget?.taxRates?.domesticCorporateTax).toBe(25);
    // High income +10pp on $5T = +$500B; Domestic Corp +5pp on $2T = +$100B -> +$600B above $4.5T = $5.1T.
    expect(budget?.revenue?.total).toBeCloseTo(5_100_000_000_000, -6);
  });
});
