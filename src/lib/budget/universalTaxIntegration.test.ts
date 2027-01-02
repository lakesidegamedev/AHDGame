import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { displayRevenueEntries } from "@/components/budget/treasury/displayRevenue";
import {
  OMNIBUS_TAX_TYPES,
  projectOmnibusRevenue,
  type OmnibusRevenueContext,
  type OmnibusTaxLever,
  type OmnibusTaxType,
} from "@/lib/appropriations/rules/fiscalPackage";
import {
  UNIVERSAL_TAX_SPECS,
  isUniversalTaxKey,
  splitPersonalTaxBases,
  universalTaxDisplayLabel,
  universalTaxProxyBase,
} from "./rules/universalTaxes";
import { applyEraRevenueCap, eraRevenueCapKneePercent } from "./rules/revenueCap";
import { sweepCharteredBankLevy } from "@/lib/turn/bankingLevySweep";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("./publicEnterpriseRevenue", () => ({
  calculateCountryOwnedBudgetRevenue: vi.fn().mockResolvedValue({ healthcareIncome: 0, other: 0 }),
  loadPlantsBudgetContext: vi
    .fn()
    .mockResolvedValue({ plantsEnabled: false, currentTurn: null, rampTurns: 24 }),
}));

describe("universal taxes end-to-end integration & multi-country reconciliation", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function seedBudget(doc: Record<string, unknown>) {
    db.collectionMocks.federalBudget = {
      ...db.collectionMocks.federalBudget,
      findOne: vi.fn().mockResolvedValue(doc),
    } as typeof db.collectionMocks.federalBudget;
  }

  it("nets real corporate carbon receipts (fossil vs solar) and bank levy charter receipts in calculateFederalRevenue", async () => {
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "true");
    const gdp = 20_000_000_000_000; // $20T
    // Carbon proxy = 6% of GDP = $1.2T. Real energy corps cover $200B/yr of GDP,
    // half fossil ($100B taxable -> $10B receipts at 10%) and half solar ($0 taxable -> $0 receipts).
    const carbonCoveredPerTurn = 200_000_000_000 / TURNS_PER_YEAR;
    const carbonReceiptsPerTurn = 10_000_000_000 / TURNS_PER_YEAR;

    // Bank levy proxy = 35% of GDP = $7T. Financial sectors cover $500B/yr and
    // chartered private banks cover $1.5T/yr -> $2T/yr total real covered base.
    const corpBankCoveredPerTurn = 500_000_000_000 / TURNS_PER_YEAR;
    const corpBankReceiptsPerTurn = (500_000_000_000 * 0.01) / TURNS_PER_YEAR;
    const charterCoveredPerTurn = 1_500_000_000_000 / TURNS_PER_YEAR;
    const charterReceiptsPerTurn = (1_500_000_000_000 * 0.01) / TURNS_PER_YEAR;

    seedBudget({
      _id: "federal",
      countryId: "US",
      gdp,
      incomeTaxShares: { low: 0.15, middle: 0.45, high: 0.4 },
      taxBases: {
        taxableIncome: 7_000_000_000_000,
        domesticCorporateProfits: 1_200_000_000_000,
        foreignCorporateProfits: 400_000_000_000,
        wagesAndSalaries: 6_200_000_000_000,
        importValue: 3_600_000_000_000,
        taxableSales: 11_000_000_000_000,
      },
      universalTaxReceiptsLocal: {
        carbonTax: {
          receiptsLocal: carbonReceiptsPerTurn,
          coveredBaseLocal: carbonCoveredPerTurn,
          taxableBaseLocal: carbonCoveredPerTurn / 2,
          payerCount: 1,
        },
        bankLevy: {
          receiptsLocal: corpBankReceiptsPerTurn,
          coveredBaseLocal: corpBankCoveredPerTurn,
          taxableBaseLocal: corpBankCoveredPerTurn,
          payerCount: 2,
        },
      },
      bankLevyCharterReceiptsLocal: {
        receiptsLocal: charterReceiptsPerTurn,
        coveredBaseLocal: charterCoveredPerTurn,
        taxableBaseLocal: charterCoveredPerTurn,
        payerCount: 3,
      },
      revenue: { healthcareIncome: 0, other: 100_000_000_000 },
    });

    const { calculateFederalRevenue } = await import("./revenue");
    const rev = await calculateFederalRevenue(
      db as unknown as Db,
      {
        incomeTax: 22,
        incomeTaxLow: 10,
        incomeTaxMiddle: 20,
        incomeTaxHigh: 35,
        capitalGainsTaxLow: 0,
        capitalGainsTaxMiddle: 15,
        capitalGainsTaxHigh: 20,
        domesticCorporateTax: 21,
        foreignCorporateTax: 21,
        payrollTax: 15,
        tariffs: 5,
        salesTax: 0,
        exciseDuty: 8,
        carbonTax: 10,
        resourceWindfallTax: 15,
        digitalServicesTax: 3,
        stampDuty: 0.5,
        bankLevy: 1,
        estateTax: 25,
        wealthTax: 1,
      },
      "federal"
    );

    // Carbon Tax: background ($1.2T - $200B) * 10% = $100B + real $10B = $110B (NOT $120B because solar is exempt!)
    expect(rev.carbonTax).toBeCloseTo(110_000_000_000, -2);
    // Bank Levy: background ($7T - $2T) * 1% = $50B + real ($5B + $15B) = $70B (exact zero double-counting!)
    expect(rev.bankLevy).toBeCloseTo(70_000_000_000, -2);
    // Capital Gains Tax is LIVE and non-zero!
    expect(rev.capitalGainsTax).toBeGreaterThan(100_000_000_000);
    // Excise, Resource Windfall, Digital, Stamp, Estate, Wealth all active
    expect(rev.exciseDuty).toBeCloseTo(gdp * 0.08 * 0.08, -2);
    expect(rev.resourceWindfallTax).toBeCloseTo(gdp * 0.025 * 0.15, -2);
    expect(rev.digitalServicesTax).toBeCloseTo(gdp * 0.045 * 0.03, -2);
    expect(rev.stampDuty).toBeCloseTo(gdp * 0.12 * 0.005, -2);
    expect(rev.estateTax).toBeCloseTo(gdp * 0.018 * 0.25, -2);
    expect(rev.wealthTax).toBeCloseTo(gdp * 1.6 * 0.01, -2);

    // Reconciliation invariant: visible displayRevenueEntries sum identically to revenue.total!
    const displayedSum = displayRevenueEntries(rev).reduce((sum, [, val]) => sum + val, 0);
    expect(displayedSum).toBeCloseTo(rev.total, 2);
  });

  it("leaves universal taxes and calibrated IE/CN bases untouched when appropriations is on but universal taxes is off", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "false");
    const gdp = 20_000_000_000_000;
    seedBudget({
      _id: "federal",
      countryId: "US",
      gdp,
      taxBases: {
        taxableIncome: 7_000_000_000_000,
        domesticCorporateProfits: 1_200_000_000_000,
        foreignCorporateProfits: 400_000_000_000,
        wagesAndSalaries: 6_200_000_000_000,
        importValue: 3_600_000_000_000,
        taxableSales: 11_000_000_000_000,
      },
      revenue: { healthcareIncome: 0, other: 0 },
    });

    const { calculateFederalRevenue } = await import("./revenue");
    const rev = await calculateFederalRevenue(
      db as unknown as Db,
      {
        incomeTax: 22,
        incomeTaxLow: 10,
        incomeTaxMiddle: 20,
        incomeTaxHigh: 35,
        capitalGainsTaxLow: 0,
        capitalGainsTaxMiddle: 15,
        capitalGainsTaxHigh: 20,
        domesticCorporateTax: 21,
        foreignCorporateTax: 21,
        payrollTax: 15,
        tariffs: 5,
        salesTax: 0,
        exciseDuty: 10,
        stampDuty: 0.5,
        carbonTax: 10,
        resourceWindfallTax: 15,
        digitalServicesTax: 3,
        bankLevy: 1,
        estateTax: 25,
        wealthTax: 1,
      },
      "federal"
    );
    expect(rev.carbonTax).toBeUndefined();
    expect(rev.resourceWindfallTax).toBeUndefined();
    expect(rev.digitalServicesTax).toBeUndefined();
    expect(rev.bankLevy).toBeUndefined();
    expect(rev.estateTax).toBeUndefined();
    expect(rev.wealthTax).toBeUndefined();
    expect(rev.capitalGainsTax).toBe(0);
    // Legacy calibrated bases stay intact (1.5% GDP for excise, 2% GDP for stamp duty).
    expect(rev.exciseDuty).toBeCloseTo(gdp * 0.015 * 0.1, -2);
    expect(rev.stampDuty).toBeCloseTo(gdp * 0.02 * 0.005, -2);
  });

  it("sweeps chartered bank levy cleanly and rebuilds settled receipts on retry without double-charging", async () => {
    const bankId = new ObjectId();
    const memory = createInMemoryDb();
    memory.seed("gameState", [{ _id: "current", universalTaxesEnabled: true }]);
    memory.seed("federalBudget", [
      {
        _id: "UK",
        countryId: "UK",
        taxRates: { bankLevy: 1.0 },
        treasuryBalance: 0,
        treasuryCashLocal: 0,
      },
    ]);
    memory.seed("corporations", [
      {
        _id: bankId,
        countryId: "UK",
        bankCharter: {
          status: "active",
          bankCash: 10_000_000_000,
          totalDeposits: 40_000_000_000,
          interbankBorrowings: 8_000_000_000,
        },
      },
    ]);

    const first = await sweepCharteredBankLevy(memory as unknown as Db, 42);
    expect(first.banksAssessed).toBe(1);
    expect(first.countriesAssessed).toBe(1);
    // 48B * 1% / 48 turns = 10M per turn
    expect(first.totalCollectedByCountryLocal.UK).toBeCloseTo(10_000_000, 2);

    const bankAfterFirst = await memory.collection("corporations").findOne({ _id: bankId });
    expect((bankAfterFirst?.bankCharter as Record<string, unknown>)?.bankCash).toBeCloseTo(
      9_990_000_000,
      2
    );
    expect((bankAfterFirst?.bankCharter as Record<string, unknown>)?.lastBankLevyTurn).toBe(42);
    expect((bankAfterFirst?.bankCharter as Record<string, unknown>)?.lastBankLevyPaid).toBeCloseTo(
      10_000_000,
      2
    );
    expect(
      (bankAfterFirst?.bankCharter as Record<string, unknown>)?.lastBankLevyCoveredBase
    ).toBeCloseTo(1_000_000_000, 2);

    // Simulate a crash before budget receipt persistence by wiping the budget field,
    // then retry the sweep on the same turn. Banks must NOT be charged twice AND
    // receipts must be rebuilt from the persisted settled bank records (not zeroed).
    await memory
      .collection("federalBudget")
      .updateOne({ _id: "UK" }, { $unset: { bankLevyCharterReceiptsLocal: "" } });

    const retry = await sweepCharteredBankLevy(memory as unknown as Db, 42);
    expect(retry.banksAssessed).toBe(0);
    expect(retry.countriesAssessed).toBe(1);
    expect(retry.totalCollectedByCountryLocal.UK).toBeCloseTo(10_000_000, 2);

    const bankAfterRetry = await memory.collection("corporations").findOne({ _id: bankId });
    expect((bankAfterRetry?.bankCharter as Record<string, unknown>)?.bankCash).toBeCloseTo(
      9_990_000_000,
      2
    );
    const budgetAfterRetry = await memory.collection("federalBudget").findOne({ _id: "UK" });
    expect(budgetAfterRetry?.bankLevyCharterReceiptsLocal).toMatchObject({
      receiptsLocal: 10_000_000,
      coveredBaseLocal: 1_000_000_000,
      taxableBaseLocal: 1_000_000_000,
      payerCount: 1,
    });
    // Sweep records receipts onto federalBudget without crediting treasury cash directly
    // (treasury cash is credited once via revenue.bankLevy -> revenue.total).
    expect(budgetAfterRetry?.treasuryCashLocal).toBe(0);
    expect(budgetAfterRetry?.treasuryBalance).toBe(0);
  });

  it("reconciles projectOmnibusRevenue rows to proposedTotal across US, UK, DE, JP, CN, and DD", () => {
    const scenarios = [
      { countryId: "US", currencyCode: "USD", gdp: 27_000_000_000_000, eraYear: 2027, extra: 0 },
      { countryId: "UK", currencyCode: "GBP", gdp: 2_800_000_000_000, eraYear: 2027, extra: 0 },
      {
        countryId: "DE",
        currencyCode: "EUR",
        gdp: 4_300_000_000_000,
        eraYear: 2027,
        extra: 18_000_000_000, // Soli
      },
      { countryId: "JP", currencyCode: "JPY", gdp: 600_000_000_000_000, eraYear: 2027, extra: 0 },
      {
        countryId: "CN",
        currencyCode: "CNY",
        gdp: 130_000_000_000_000,
        eraYear: 2027,
        extra: 600_000_000_000, // LVAT + UMCT
      },
      { countryId: "DD", currencyCode: "DDM", gdp: 120_000_000_000, eraYear: 1953, extra: 0 },
    ];

    for (const s of scenarios) {
      const shares = { low: 0.15, middle: 0.45, high: 0.4 };
      const taxBases = {
        taxableIncome: s.gdp * 0.35,
        domesticCorporateProfits: s.gdp * 0.06,
        foreignCorporateProfits: s.gdp * 0.02,
        wagesAndSalaries: s.gdp * 0.31,
        importValue: s.gdp * 0.18,
        taxableSales: s.gdp * 0.55,
      };
      const currentRates: Record<OmnibusTaxType, number> = {
        incomeTaxLow: 12,
        incomeTaxMiddle: 22,
        incomeTaxHigh: 35,
        capitalGainsTaxLow: 10,
        capitalGainsTaxMiddle: 18,
        capitalGainsTaxHigh: 25,
        domesticCorporateTax: 21,
        foreignCorporateTax: 21,
        payrollTax: 15,
        salesTax: 10,
        tariffs: 5,
        exciseDuty: 0,
        carbonTax: 0,
        resourceWindfallTax: 0,
        digitalServicesTax: 0,
        stampDuty: s.countryId === "CN" ? 0.05 : 0,
        bankLevy: 0,
        estateTax: 0,
        wealthTax: 0,
      };
      const split = splitPersonalTaxBases(taxBases.taxableIncome, shares);
      const levers: OmnibusTaxLever[] = OMNIBUS_TAX_TYPES.map((taxType) => ({
        taxType,
        label: isUniversalTaxKey(taxType)
          ? universalTaxDisplayLabel(s.countryId, taxType)
          : taxType,
        group: "Personal Income & Capital",
        currentRate: currentRates[taxType],
        minRate: 0,
        maxRate: isUniversalTaxKey(taxType) ? UNIVERSAL_TAX_SPECS[taxType].maxRate : 70,
        step: isUniversalTaxKey(taxType) ? UNIVERSAL_TAX_SPECS[taxType].step : 1,
        baseAmount:
          taxType === "capitalGainsTaxHigh"
            ? split.capitalGainsHigh
            : isUniversalTaxKey(taxType)
              ? universalTaxProxyBase(taxType, s.gdp, s.countryId)
              : s.gdp * 0.1,
        currentRevenue: 0,
        affectsBudgetReceipts: true,
      }));

      const ctx: OmnibusRevenueContext = {
        gdp: s.gdp,
        eraYear: s.eraYear,
        countryId: s.countryId,
        currencyCode: s.currencyCode,
        incomeTaxShares: shares,
        taxBases,
        universalRealSlices: {
          carbonTax: {
            coveredBaseAnnual: s.gdp * 0.01,
            taxableBaseAnnual: s.gdp * 0.005, // 50% green energy fleet
            currentReceiptsAnnual: 0,
            payerCount: 4,
            exemptEntityCount: 4,
          },
        },
        currentRates,
        levers,
        nonTaxReceipts: {
          lawRevenue: s.gdp * 0.005,
          countrySpecificTaxes: s.extra,
          healthcareIncome: 0,
          other: s.gdp * 0.02,
        },
        currentTotalRevenue: 0,
      };

      const projected = projectOmnibusRevenue(ctx, [
        { taxType: "capitalGainsTaxHigh", rate: 35 },
        { taxType: "carbonTax", rate: 15 },
        { taxType: "exciseDuty", rate: 10 },
        { taxType: "estateTax", rate: 30 },
        { taxType: "wealthTax", rate: 1.5 },
        { taxType: "bankLevy", rate: 0.5 },
      ]);

      const leverSum = projected.levers.reduce((acc, l) => acc + l.proposedRevenue, 0);
      const expectedTaxLike =
        leverSum + ctx.nonTaxReceipts.lawRevenue + (ctx.nonTaxReceipts.countrySpecificTaxes ?? 0);
      expect(projected.proposedTaxLike).toBeCloseTo(expectedTaxLike, 2);
      expect(
        projected.proposedTaxLike - projected.proposedCapReduction + projected.nonTaxTotal
      ).toBeCloseTo(projected.proposedTotal, 2);
      expect(projected.delta).toBeGreaterThan(0);

      // Verify carbon tax preview reflects the 50% green energy fleet reduction
      const carbonLever = projected.levers.find((l) => l.taxType === "carbonTax")!;
      // Background (6% - 1% = 5%) + Real taxable (0.5%) = 5.5% of GDP * 15%
      expect(carbonLever.proposedRevenue).toBeCloseTo(s.gdp * 0.055 * 0.15, -2);
    }
  });

  it("shares a single Laffer cap helper across revenue.ts, fiscalPackage.ts, and OmnibusRevenuePanel", async () => {
    const { applyEraRevenueCap: revenueReExport } = await import("./revenue");
    expect(revenueReExport).toBe(applyEraRevenueCap);

    // US knee = 40% of GDP; DD (1953 command economy) knee = 55% of GDP.
    expect(eraRevenueCapKneePercent("US")).toBe(40);
    expect(eraRevenueCapKneePercent("DD")).toBe(55);

    const gdp = 10_000_000_000_000;
    const rawTaxLike = gdp * 0.65; // 65% of GDP (above both 40% and 55% knees)

    for (const countryId of ["US", "DD"] as const) {
      const eraYear = countryId === "DD" ? 1953 : 2027;
      const expectedCapped = applyEraRevenueCap(rawTaxLike, gdp, eraYear, countryId);
      const expectedReduction = rawTaxLike - expectedCapped;
      expect(expectedReduction).toBeGreaterThan(0);

      const ctx: OmnibusRevenueContext = {
        gdp,
        eraYear,
        countryId,
        currencyCode: countryId === "US" ? "USD" : "DDM",
        incomeTaxShares: { low: 0.2, middle: 0.4, high: 0.4 },
        taxBases: {
          taxableIncome: gdp * 0.65,
          domesticCorporateProfits: 0,
          foreignCorporateProfits: 0,
          wagesAndSalaries: 0,
          importValue: 0,
          taxableSales: 0,
        },
        currentRates: {
          incomeTaxLow: 100,
          incomeTaxMiddle: 100,
          incomeTaxHigh: 100,
          capitalGainsTaxLow: 100,
          capitalGainsTaxMiddle: 100,
          capitalGainsTaxHigh: 100,
          domesticCorporateTax: 0,
          foreignCorporateTax: 0,
          payrollTax: 0,
          salesTax: 0,
          tariffs: 0,
          exciseDuty: 0,
          carbonTax: 0,
          resourceWindfallTax: 0,
          digitalServicesTax: 0,
          stampDuty: 0,
          bankLevy: 0,
          estateTax: 0,
          wealthTax: 0,
        },
        levers: [],
        nonTaxReceipts: {
          lawRevenue: 0,
          healthcareIncome: 0,
          other: 0,
        },
        currentTotalRevenue: expectedCapped,
        universalTaxesEnabled: false,
      };
      const projected = projectOmnibusRevenue(ctx, []);
      expect(projected.proposedTaxLike).toBeCloseTo(rawTaxLike, 0);
      expect(projected.proposedCapReduction).toBeCloseTo(expectedReduction, 0);
      expect(projected.proposedTotal).toBeCloseTo(expectedCapped, 0);
    }
  });

  it("hoists appropriations flags once per refreshNationalBudgetRevenue pass instead of reading gameState per country", async () => {
    const { refreshNationalBudgetRevenue } = await import("./revenue");
    const memory = createInMemoryDb();
    memory.seed("gameState", [
      { _id: "current", currentTurn: 10, eraYear: 2027, universalTaxesEnabled: false },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "US",
        countryId: "US",
        gdp: 25_000_000_000_000,
        taxRates: { incomeTaxLow: 10, incomeTaxMiddle: 20, incomeTaxHigh: 30 },
        taxBases: { taxableIncome: 8_000_000_000_000 },
        spending: { total: 5_000_000_000_000 },
        debt: { principal: 0, interestRate: 3 },
      },
      {
        _id: "UK",
        countryId: "UK",
        gdp: 3_000_000_000_000,
        taxRates: { incomeTaxLow: 10, incomeTaxMiddle: 20, incomeTaxHigh: 30 },
        taxBases: { taxableIncome: 1_000_000_000_000 },
        spending: { total: 1_000_000_000_000 },
        debt: { principal: 0, interestRate: 3 },
      },
      {
        _id: "DE",
        countryId: "DE",
        gdp: 4_000_000_000_000,
        taxRates: { incomeTaxLow: 10, incomeTaxMiddle: 20, incomeTaxHigh: 30 },
        taxBases: { taxableIncome: 1_200_000_000_000 },
        spending: { total: 1_200_000_000_000 },
        debt: { principal: 0, interestRate: 3 },
      },
    ]);

    const gameStateCol = memory.collection("gameState");
    const findOneSpy = vi.spyOn(gameStateCol, "findOne");

    const updated = await refreshNationalBudgetRevenue(memory as unknown as Db);
    expect(updated).toBe(3);

    // One read for hoisted appropriations flags + at most one read for eraYear inside refresh (never 3x per country).
    const flagCalls = (findOneSpy.mock.calls as readonly unknown[][]).filter((call) => {
      const proj = (call[1] as { projection?: Record<string, number> } | undefined)?.projection;
      return Boolean(proj && ("universalTaxesEnabled" in proj || "appropriationsEnabled" in proj));
    });
    expect(flagCalls).toHaveLength(1);
  });
});
