import { describe, expect, it } from "vitest";
import { financialAusteritySpending } from "@/lib/livingConflict/rules/financialFiscal";
import { computeHealthcareCoverageDemand } from "@/lib/market/producerMarket/healthcareCoverageRules";
import { householdTransferFunding } from "@/lib/market/producerMarket/publicBuyerRules";
import {
  regionalSupplyLine,
  legacyProgramProtected,
  suppliedCategories,
  type FiscalSupply,
  type SupplyBudgetLine,
} from "./programFunding";

describe("legislated cash reaching consumers", () => {
  const health = "us.health.universalCare.primary";
  const clinics = "us.health.prevention.primary";
  const pension = "us.health.socialInsurance.primary";
  const annual = { healthcare: 1440, pensions: 480, education: 960 };
  const lines = [
    { programId: health, category: "healthcare", annual: 960 },
    { programId: clinics, category: "healthcare", annual: 480 },
    { programId: pension, category: "pensions", annual: 480 },
    { programId: "schools", category: "education", annual: 960 },
  ].map((row) => ({
    ...row,
    protected: legacyProgramProtected(row.programId, row.category),
  })) satisfies SupplyBudgetLine[];
  const supply: FiscalSupply = { start: 1, turn: 49, fiscalStart: 1 };

  it("preserves existing national insurance schemes and separately prices their administration", () => {
    for (const id of [
      "uk_nhs_funding",
      "us_federal_healthcare_funding",
      "jp_national_health_insurance",
      "cn_medical_insurance",
    ]) {
      expect(legacyProgramProtected(id, "healthcare")).toBe(true);
    }
    expect(legacyProgramProtected("us_medicaid_integrity", "healthcare")).toBe(false);
  });

  it("retains guaranteed cash and health coverage while an annual clinic program lapses", () => {
    const actual = suppliedCategories(annual, lines, supply);
    expect(actual).toEqual({ healthcare: 960, pensions: 480, education: 0 });
    expect(
      householdTransferFunding(
        [{ countryId: "US", byCategory: actual }],
        [{ accountId: "wallet", countryId: "US", stateId: "TX" }],
        new Map(),
        new Map([["US", 1]]),
        48
      )[0]?.amount
    ).toBe(10);
    const care = computeHealthcareCoverageDemand({
      states: [
        { stateId: "TX", countryId: "US", population: 100, stateHealthcareAnnualAnchor: 480 },
      ],
      federalBudgets: [
        { countryId: "US", federalHealthcareAnnualAnchor: actual.healthcare!, effectiveScale: 1 },
      ],
      turnsPerYear: 48,
    });
    expect(care.byState[0]).toMatchObject({
      federalCoveragePerTurnAnchor: 20,
      stateCoveragePerTurnAnchor: 10,
    });
  });

  it("keeps the clinic separate from statutory coverage through a temporary fiscal cap", () => {
    const capped = financialAusteritySpending(
      {
        byCategory: { healthcare: 1440 },
        supplyPrograms: lines.slice(0, 2),
        total: 1440,
        stateGrants: 0,
        debtInterest: 0,
      },
      720
    );
    expect(suppliedCategories(capped.byCategory, capped.supplyPrograms, supply)).toEqual({
      healthcare: 480,
    });
  });

  it("routes a single regional booking to its consumer and keeps separately booked credits", () => {
    const covered = regionalSupplyLine({
      legislationTypeId: "L16",
      policyOptionId: "center",
      authorizedCost: 120,
    });
    const clinic = regionalSupplyLine({
      legislationTypeId: "L18",
      policyOptionId: "center",
      authorizedCost: 40,
    });
    expect(
      suppliedCategories({ resetLegislation: 160, health: 50 }, [covered, clinic], supply)
    ).toEqual({ healthcare: 170, health: 0, resetLegislation: 0 });
    const credit = { programId: "schools", category: "education", annual: 120, protected: false };
    expect(suppliedCategories({ education: 100 }, [credit], supply)).toEqual({ education: -20 });
  });

  it("restores the original authorizations at the voted levels without compounding", () => {
    const restored = {
      ...supply,
      turn: 50,
      state: {
        revision: 1,
        grants: [
          {
            periodStart: 49,
            kind: "annual" as const,
            effectiveTurn: 50,
            through: 96,
            billId: "passed",
            lines: [
              { programId: clinics, percent: 50 },
              { programId: "schools", percent: 150 },
            ],
          },
        ],
      },
    };
    expect(suppliedCategories(annual, lines, restored)).toEqual({
      healthcare: 1200,
      pensions: 480,
      education: 1440,
    });
    expect(suppliedCategories(annual, lines, undefined)).toEqual(annual);
    expect(annual.healthcare).toBe(1440);
  });
});
