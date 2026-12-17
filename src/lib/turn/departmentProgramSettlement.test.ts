import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { FederalBudget } from "@/lib/db/types/budget";
import { calculateFederalLawAnnualCosts } from "@/lib/budget/spending";
import { processDepartmentProgramSettlement } from "./departmentProgramSettlement";

vi.mock("@/lib/budget/spending", () => ({
  calculateFederalLawAnnualCosts: vi.fn(),
}));

const law = {
  _id: new ObjectId(),
  billId: new ObjectId(),
  legislationTypeId: "us_public_health",
  title: "Public Health Workforce Expansion Act",
  scope: "national",
  countryId: "US",
  budgetCost: 0,
  annualCostPerCapita: 93,
  policyOptionIndex: 1,
  budgetCategory: "healthcare",
  enactedAt: new Date(0),
  enactedYear: 2026,
} as const;

const legislationType = {
  _id: "us_public_health",
  administration: {
    primaryPortfolioId: "health",
    primaryDepartmentId: "us_health_department",
    responsiblePositionId: "secretary_of_health",
    lawKind: "service_program",
    implementationMode: "direct",
    allowedJurisdictionModes: ["national_direct"],
    defaultJurisdictionMode: "national_direct",
    policyFamilyId: "us_public_health",
  },
  policyOptions: [
    {
      id: "public_health_opt_0",
      implementation: {
        programId: "us_public_health_zero_cost",
        fundingSemantics: "appropriation_included",
        appropriationClass: "operating",
        obligationPriority: 6,
        capacityType: "public_health_operations",
      },
    },
    {
      id: "public_health_opt_1",
      implementation: {
        programId: "us_public_health_workforce",
        fundingSemantics: "appropriation_included",
        appropriationClass: "operating",
        obligationPriority: 6,
        capacityType: "public_health_operations",
        outcome: { category: "healthcare", metricId: "publicHealthPreparedness" },
      },
    },
  ],
};

function seedDb() {
  const memory = createInMemoryDb();
  memory.seed("federalBudget", [
    {
      _id: "federal",
      countryId: "US",
      treasuryBalance: 10_000,
      gdp: 1_000_000,
      revenue: { total: 20_000 },
      spending: {
        byCategory: { healthcare: 9_300 },
        stateGrants: 0,
        debtInterest: 0,
        total: 9_300,
      },
    },
  ]);
  memory.seed("legislationTypes", [legislationType]);
  return memory;
}

describe("processDepartmentProgramSettlement", () => {
  beforeEach(() => {
    vi.mocked(calculateFederalLawAnnualCosts).mockResolvedValue({
      items: [{ law: law as never, amount: 9_300 }],
      activeLaws: [law as never],
      eraYear: null,
      commandEconomyEnabled: false,
    });
  });

  it("holds discretionary administration in a historical federal budget and persists its receipt", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const memory = seedDb();
      delete memory.collection("federalBudget").docs[0].countryId;
      const first = await processDepartmentProgramSettlement(memory as unknown as Db, 40, {});
      expect(first).toMatchObject({ programsSettled: 1, authorityAccrued: 0, outlaid: 0 });
      const budget = memory.collection("federalBudget").docs[0];
      expect(budget).toMatchObject({
        departmentAccounts: { us_health_department: { accruedThroughTurn: 40 } },
        treasuryBalance: 10000,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("accrues and settles without touching treasury, then replays as a no-op", async () => {
    const memory = seedDb();
    const db = memory as unknown as Db;
    const first = await processDepartmentProgramSettlement(db, 10, {});
    expect(first).toMatchObject({
      enabled: true,
      programsSettled: 1,
      reconciliation: "balanced",
    });
    const afterFirst = await db
      .collection<FederalBudget>("federalBudget")
      .findOne({ countryId: "US" });
    expect(afterFirst?.treasuryBalance).toBe(10_000);
    expect(afterFirst?.departmentAccounts?.us_health_department?.accruedThroughTurn).toBe(10);
    expect(
      afterFirst?.departmentAccounts?.us_health_department?.programs.us_public_health_workforce
        ?.implementationFactor
    ).toBe(0.4);

    const replay = await processDepartmentProgramSettlement(db, 10, {});
    expect(replay).toMatchObject({ enabled: true, programsSettled: 0 });
    const afterReplay = await db
      .collection<FederalBudget>("federalBudget")
      .findOne({ countryId: "US" });
    expect(afterReplay?.departmentAccounts?.us_health_department).toEqual(
      afterFirst?.departmentAccounts?.us_health_department
    );
  });

  it("settles an active zero-cost administered option instead of dropping its delivery", async () => {
    const memory = seedDb();
    const db = memory as unknown as Db;
    const zeroCostLaw = { ...law, policyOptionIndex: 0 };
    vi.mocked(calculateFederalLawAnnualCosts).mockResolvedValue({
      items: [],
      activeLaws: [zeroCostLaw as never],
      eraYear: null,
      commandEconomyEnabled: false,
    });

    const result = await processDepartmentProgramSettlement(db, 10, {});

    expect(result).toMatchObject({ programsSettled: 1, authorityAccrued: 0 });
    const after = await db.collection<FederalBudget>("federalBudget").findOne({ countryId: "US" });
    expect(
      after?.departmentAccounts?.us_health_department?.programs.us_public_health_zero_cost
    ).toMatchObject({ annualDemand: 0, fundingRatio: 1, lastSettledTurn: 10 });
  });

  it("winds down when the selected law is no longer active", async () => {
    const memory = seedDb();
    const db = memory as unknown as Db;
    await processDepartmentProgramSettlement(db, 10, {});
    vi.mocked(calculateFederalLawAnnualCosts).mockResolvedValue({
      items: [],
      activeLaws: [],
      eraYear: null,
      commandEconomyEnabled: false,
    });
    const result = await processDepartmentProgramSettlement(db, 11, {});
    expect(result.programsSettled).toBe(1);
    const after = await db.collection<FederalBudget>("federalBudget").findOne({ countryId: "US" });
    expect(
      after?.departmentAccounts?.us_health_department?.programs.us_public_health_workforce?.status
    ).toBe("closed");
  });
});
