import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { TAX_BASE_GROWTH_PREMIUM_CAP } from "@/lib/budget/revenue";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

vi.mock("@/lib/budget/backgroundBudget", () => ({
  loadBackgroundBudgetSources: vi.fn().mockResolvedValue(new Map()),
}));

// Keep the real per-turn growth helpers + normalizeFederalTaxRates; stub only the
// heavy cross-collection revenue calc.
vi.mock("@/lib/budget/revenue", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/budget/revenue")>();
  return {
    ...actual,
    calculateFederalRevenue: vi.fn().mockResolvedValue({ total: 42, incomeTax: 42, tradeTax: 0 }),
  };
});

const FED_TAX_RATES = { incomeTax: 20, salesTax: 5, tariffs: 3, foreignCorporateTax: 15 };
const FED_BASES = {
  taxableIncome: 1000,
  wagesAndSalaries: 1000,
  domesticCorporateProfits: 500,
  foreignCorporateProfits: 200,
  importValue: 400,
  taxableSales: 800,
};
const STATE_BASES = {
  taxableIncome: 100,
  taxableSales: 80,
  domesticCorporateProfits: 50,
  foreignCorporateProfits: 20,
  propertyValue: 300,
};

describe("processFiscalBaseGrowth", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as never);

    function setup<T>(name: string, data: T[]) {
      db.collection(name);
      db.collectionMocks[name]!.find = vi.fn().mockReturnValue({
        project: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue(data) }),
        toArray: vi.fn().mockResolvedValue(data),
      });
      db.collectionMocks[name]!.updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
      db.collectionMocks[name]!.bulkWrite = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    }

    setup("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        taxRates: FED_TAX_RATES,
        taxBases: { ...FED_BASES },
        economicFactors: { inflationRate: 2 },
      },
    ]);
    setup("stateBudgets", [{ _id: "CA", countryId: "US", taxBases: { ...STATE_BASES } }]);
    // SP5: economic factors are read from macroMetrics.
    setup("macroMetrics", [
      {
        _id: "federal", // national doc for US
        economic: {
          wageGrowth: { value: 3 },
          tradeGrowth: { value: 2 },
          gdpGrowth: { value: 2.5 },
        },
      },
      {
        _id: "CA",
        economic: {
          wageGrowth: { value: 6 },
          tradeGrowth: { value: 4 },
          gdpGrowth: { value: 3 },
        },
      },
    ]);
    setup("states", [{ _id: "CA", countryId: "US" }]);
  });

  it("grows federal taxableIncome by ONE per-turn wage slice (not the full annual jump)", async () => {
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);

    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const basesSet = ops[0].updateOne.update.$set.taxBases;
    expect(basesSet.taxableIncome).toBeCloseTo(1000 * (1 + 3 / 100 / TURNS_PER_YEAR), 6);
    expect(basesSet.importValue).toBeCloseTo(400 * (1 + 2 / 100 / TURNS_PER_YEAR), 6);
    // NOT the full annual jump
    expect(basesSet.taxableIncome).toBeLessThan(1000 * (1 + 3 / 100));
  });

  it("leaves a background country's macro receipts alone", async () => {
    const { loadBackgroundBudgetSources } = await import("@/lib/budget/backgroundBudget");
    vi.mocked(loadBackgroundBudgetSources).mockResolvedValueOnce(
      new Map([["US", { countryId: "US" }]]) as never
    );
    db.collectionMocks.federalBudget!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "federal",
          countryId: "US",
          taxRates: FED_TAX_RATES,
          taxBases: { ...FED_BASES },
          debt: { principal: 1 },
          revenue: { total: 470 },
        },
      ]),
    });
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);
    const set =
      db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0][0].updateOne.update.$set;
    expect(set.taxBases).toBeDefined();
    expect(set.revenue).toBeUndefined();
    expect(set.surplus).toBeUndefined();
  });

  it("compounds four growth steps on a four-turn cadence", async () => {
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(4, 4);
    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const basesSet = ops[0].updateOne.update.$set.taxBases;
    expect(basesSet.taxableIncome).toBeCloseTo(1000 * (1 + 3 / 100 / TURNS_PER_YEAR) ** 4, 6);
  });

  it("refreshes economicFactors.{wageGrowth,tradeGrowth} from national metrics", async () => {
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);

    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const factorSet = ops[0].updateOne.update.$set;
    expect(factorSet["economicFactors.wageGrowth"]).toBe(3);
    expect(factorSet["economicFactors.tradeGrowth"]).toBe(2);
    // gdpGrowth is mirrored every turn too; it used to be an annual snapshot
    // that the budget page showed while every other surface read the live doc.
    expect(factorSet["economicFactors.gdpGrowth"]).toBe(2.5);
  });

  it("mirrors the GDP-weighted regional growth when the country has no national doc", async () => {
    db.collectionMocks.federalBudget!.find = vi.fn().mockReturnValue({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { _id: "FR", countryId: "FR", taxRates: FED_TAX_RATES, taxBases: { ...FED_BASES } },
        ]),
    });
    db.collectionMocks.macroMetrics!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "FR_IDF", economic: { gdpGrowth: { value: -8 }, tradeGrowth: { value: -2 } } },
        { _id: "FR_ARA", economic: { gdpGrowth: { value: 4 }, tradeGrowth: { value: 6 } } },
      ]),
    });
    db.collectionMocks.states!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "FR_IDF", countryId: "FR", gdp: 300 },
        { _id: "FR_ARA", countryId: "FR", gdp: 100 },
      ]),
    });
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);
    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const factorSet = ops[0].updateOne.update.$set;
    expect(factorSet["economicFactors.gdpGrowth"]).toBeCloseTo(-5, 9);
    expect(factorSet["economicFactors.tradeGrowth"]).toBeCloseTo(0, 9);
  });

  it("recomputes federal revenue off the grown bases", async () => {
    const revenue = await import("@/lib/budget/revenue");
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);

    expect(revenue.calculateFederalRevenue).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "federal",
      expect.objectContaining({
        taxBases: expect.objectContaining({ taxableIncome: expect.any(Number) }),
      })
    );
    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    expect(ops[0].updateOne.update.$set.revenue.total).toBe(42);
    expect(db.collectionMocks.federalBudget!.bulkWrite).toHaveBeenCalledOnce();
  });

  it("grows state bases by the STATE's own per-turn factors", async () => {
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    const out = await processFiscalBaseGrowth(1);

    const ops = db.collectionMocks.stateBudgets!.bulkWrite.mock.calls[0]?.[0];
    const caBases = ops?.[0]?.updateOne?.update?.$set?.taxBases;
    // CA wageGrowth is 6 (its own), not the national 3.
    //
    // `TAX_BASE_GROWTH_PREMIUM_CAP` does NOT bind here, and that is the point of
    // leaving this expectation at the raw 6: the ceiling is nominal GDP growth
    // plus the premium - CA's gdpGrowth 3 + inflation 2 + 2 = 7 - so an ordinary
    // wage rate passes through untouched. The cap is a guard against divergence,
    // not a tax on normal growth (#1323).
    expect(6).toBeLessThan(3 + 2 + TAX_BASE_GROWTH_PREMIUM_CAP);
    expect(caBases.taxableIncome).toBeCloseTo(100 * (1 + 6 / 100 / TURNS_PER_YEAR), 6);
    expect(out.statesProcessed).toBe(1);
    expect(out.countriesProcessed).toBe(1);
  });

  it("grows excisableGoods, extractionValue, and estateValue and refreshes state revenue and surplus", async () => {
    db.collectionMocks.stateBudgets!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: "CA",
          countryId: "US",
          stateGdp: 1_000,
          taxBases: {
            ...STATE_BASES,
            excisableGoods: 80,
            extractionValue: 25,
            estateValue: 18,
          },
          taxRates: {
            incomeTax: 6,
            salesTax: 7,
            domesticCorporateTax: 8,
            foreignCorporateTax: 8,
            propertyTax: 1,
            exciseTax: 8,
            severanceTax: 2,
            estateTax: 5,
          },
          revenue: { federalGrants: 10, other: 2, resourceRoyalties: 1, total: 0 },
          spending: { byCategory: { education: 20 }, total: 20 },
        },
      ]),
    });

    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);

    const stateSet =
      db.collectionMocks.stateBudgets!.bulkWrite.mock.calls[0]?.[0]?.[0]?.updateOne?.update?.$set;
    expect(stateSet.taxBases.excisableGoods).toBeGreaterThan(80);
    expect(stateSet.taxBases.extractionValue).toBeGreaterThan(25);
    expect(stateSet.taxBases.estateValue).toBeGreaterThan(18);
    expect(stateSet.revenue).toBeDefined();
    expect(stateSet.revenue.capitalGainsTax).toBeGreaterThan(0);
    expect(stateSet.revenue.exciseTax).toBeGreaterThan(0);
    expect(stateSet.revenue.severanceTax).toBeGreaterThan(0);
    expect(stateSet.revenue.estateTax).toBeGreaterThan(0);
    expect(stateSet.surplus).toBeCloseTo(stateSet.revenue.total - 20, 6);
  });

  it("leaves wage growth on the national rate and reads no plants while the labour stage is off", async () => {
    db.collection("corporateSectors");
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(1);
    expect(db.collectionMocks.corporateSectors!.find).not.toHaveBeenCalled();
    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const factorSet = ops[0].updateOne.update.$set;
    expect(factorSet["economicFactors.wageGrowth"]).toBe(3);
  });

  it("builds wage growth from state unemployment and the plants' wage move under the labour stage", async () => {
    db.collection("gameConfig");
    db.collectionMocks.gameConfig!.findOne = vi
      .fn()
      .mockResolvedValue({ _id: "default", producerLabourWageStage: 1 });
    db.collectionMocks.macroMetrics!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: "federal", economic: { wageGrowth: { value: 3 } } },
        { _id: "CA", economic: { unemploymentRate: { value: 2.5 } } },
      ]),
    });
    db.collectionMocks.states!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: "CA", countryId: "US", gdp: 100 }]),
    });
    db.collection("corporateSectors");
    // A plant already paying its target share (0.65 in a tight market): no wage move.
    db.collectionMocks.corporateSectors!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          stateId: "CA",
          producerSettlement: {
            revenue: 1500,
            inputsConsumed: 500,
            inventoryWriteOff: 0,
            otherOperatingPaid: 100,
            labourPaid: 650,
            labourArrears: 0,
          },
        },
      ]),
    });
    const { processFiscalBaseGrowth } = await import("./fiscalBaseGrowth");
    await processFiscalBaseGrowth(7);
    expect(db.collectionMocks.corporateSectors!.find).toHaveBeenCalledWith(
      { "producerSettlement.turn": 7 },
      expect.objectContaining({ projection: expect.any(Object) })
    );
    const ops = db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0];
    const factorSet = ops[0].updateOne.update.$set;
    // Macro-anchored neutral (0.5 * gdp 2.5 + 0.5 * infl 2.0 = 2.25) + 0.3 x (4.5 - 2.5) = 2.85.
    expect(factorSet["economicFactors.wageGrowth"]).toBeCloseTo(2.85, 9);
  });
});
