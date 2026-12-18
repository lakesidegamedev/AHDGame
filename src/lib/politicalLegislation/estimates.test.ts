import type { Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { UK_LAWS } from "../countries/uk/data/ukLaws";
import { US_STATE_TAX_LAWS } from "@/lib/countries/us/data/usStateTaxLaws";
import { attachPoliticalLegislationEstimates } from "./estimates";
import { projectLawToLegislationType } from "./project";
import { getCatalog } from "./catalog";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("attachPoliticalLegislationEstimates", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
    for (const name of ["states", "federalBudget"]) db.collection(name);
    db.collectionMocks.states.find = vi.fn().mockImplementation(() => ({
      toArray: vi
        .fn()
        .mockResolvedValue([{ _id: "uk1", countryId: "UK", gdp: 19_800, population: 52_600_000 }]),
    }));
    db.collectionMocks.federalBudget.findOne = vi.fn().mockResolvedValue({
      taxRates: { payrollTax: 7.2 },
      taxBases: { wagesAndSalaries: 7_200_000_000 },
    });
  });

  it("prices a regional income tier against its share and falls back to the legacy rate", async () => {
    db.collection("stateBudgets");
    db.collectionMocks.stateBudgets.findOne.mockResolvedValue({
      taxRates: { incomeTax: 7 },
      taxBases: { taxableIncome: 50_000_000 },
      incomeTaxShares: { low: 0.1, middle: 0.5, high: 0.4 },
    });
    const law = getCatalog("US").find((law) => law.id === "us.tax.stateIncomeTax__income_low")!;
    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [projectLawToLegislationType(law) as unknown as Record<string, unknown>],
      "us",
      "nc",
      null
    );
    expect(doc.taxSliderEstimate).toMatchObject({ currentRate: 7, revenueDeltaPerPoint: 50_000 });
  });

  it("prices a regional capital-gains tier against its tier share and carve-out", async () => {
    db.collection("stateBudgets");
    db.collectionMocks.stateBudgets.findOne.mockResolvedValue({
      taxRates: { incomeTax: 7, capitalGainsTaxHigh: 12 },
      taxBases: { taxableIncome: 50_000_000 },
      incomeTaxShares: { low: 0.1, middle: 0.5, high: 0.4 },
    });
    const law = getCatalog("US").find(
      (candidate) => candidate.id === "us.tax.stateIncomeTax__capital_high"
    )!;
    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [projectLawToLegislationType(law) as unknown as Record<string, unknown>],
      "us",
      "nc",
      null
    );
    // 50M taxable income × 0.4 high-income share × 0.20 capital-gains carve-out ÷ 100.
    expect(doc.taxSliderEstimate).toMatchObject({
      currentRate: 12,
      revenueDeltaPerPoint: 40_000,
    });
  });

  it("attaches per-level estimates to program laws on the rollup base", async () => {
    const nhs = projectLawToLegislationType(
      UK_LAWS.find((l) => l.id === "uk.health.universalCare.primary")!
    );
    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [nhs as unknown as Record<string, unknown>],
      "uk",
      null,
      null
    );
    const estimates = doc.estimates as Array<{ level: number; cost: number; net: number }>;
    expect(estimates).toHaveLength(5);
    expect(estimates[0].cost).toBe(0);
    expect(estimates[4].cost).toBeGreaterThan(425_000_000);
    expect(estimates[4].net).toBeLessThan(0);
  });

  it("attaches the live current rate and per-point revenue delta to sliders", async () => {
    const ni = projectLawToLegislationType(UK_LAWS.find((l) => l.id === "uk.tax.payrollTax")!);
    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [ni as unknown as Record<string, unknown>],
      "uk",
      null,
      null
    );
    const slider = doc.taxSliderEstimate as { currentRate: number; revenueDeltaPerPoint: number };
    expect(slider.currentRate).toBe(7.2);
    expect(slider.revenueDeltaPerPoint).toBe(72_000_000);
  });

  it("reads stateBudgets for regional tax sliders when regionId is set", async () => {
    db.collection("stateBudgets");
    db.collectionMocks.stateBudgets.findOne = vi.fn().mockResolvedValue({
      taxRates: { incomeTax: 7 },
      taxBases: { taxableIncome: 50_000_000 },
    });
    const income = projectLawToLegislationType(
      US_STATE_TAX_LAWS.find((l) => l.id === "us.tax.stateIncomeTax")!
    );
    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [income as unknown as Record<string, unknown>],
      "us",
      "nc",
      null
    );
    const slider = doc.taxSliderEstimate as { currentRate: number; revenueDeltaPerPoint: number };
    expect(slider.currentRate).toBe(7);
    expect(slider.revenueDeltaPerPoint).toBe(500_000);
    expect(db.collectionMocks.stateBudgets.findOne).toHaveBeenCalledWith(
      { _id: "NC", countryId: "US" },
      expect.anything()
    );
  });

  it("passes legacy docs and legacy countries through untouched", async () => {
    const legacy = {
      _id: "jp_old_law",
      policyOptions: [
        {
          id: "a",
          name: "Option A",
          stance: "center" as const,
          effectDirection: 0 as const,
          economic: 0,
          social: 0,
        },
      ],
    };
    const sameDocs = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [legacy],
      "jp",
      null,
      null
    );
    expect(sameDocs[0]).toBe(legacy);
    const ukLegacy = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [legacy],
      "uk",
      null,
      null
    );
    expect(ukLegacy[0].estimates).toBeUndefined();
  });

  it("attaches exact-rate metadata to reviewed legacy tax instruments", async () => {
    db.collectionMocks.federalBudget.findOne = vi.fn().mockResolvedValue({
      taxRates: { foreignCorporateTax: 23 },
      taxBases: { foreignCorporateProfits: 900_000_000 },
    });
    const foreignCorporateTax = {
      _id: "xx_foreign_corporation_tax",
      countryScope: "jp",
      nationalOnly: true,
      taxRateChange: { scope: "national", taxType: "foreignCorporateTax" },
      policyOptions: [0, 23, 65].map((rate) => ({
        id: `xx_foreign_corporation_tax_${rate}`,
        rate,
      })),
    };

    const [doc] = await attachPoliticalLegislationEstimates(
      db as unknown as Db,
      [foreignCorporateTax as unknown as Record<string, unknown>],
      "jp",
      null,
      null,
      true
    );

    expect(doc.taxSliderEstimate).toMatchObject({
      minRate: 0,
      maxRate: 65,
      step: 0.01,
      currentRate: 23,
      revenueDeltaPerPoint: 9_000_000,
    });
  });
});
