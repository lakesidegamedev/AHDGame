import type { Db } from "mongodb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { DepartmentAccount, FederalBudget } from "@/lib/db/types/budget";
import {
  loadDepartmentDeliveryMultipliersByCountry,
  loadRegionalDeliveryMultipliersByRegion,
  resolveDepartmentDeliveryExpectations,
  resolveDepartmentDeliveryMultipliers,
  resolveRegionalDeliveryMultipliers,
} from "./deliveryMultipliers";

function account(programs: DepartmentAccount["programs"]): DepartmentAccount {
  return {
    departmentId: "department",
    portfolioId: "health",
    portfolioIds: ["health"],
    accountPolicyId: "civil_operating",
    balance: 0,
    encumbered: 0,
    arrears: 0,
    accruedThroughTurn: 7,
    capacityPools: {},
    programs,
  };
}

describe("resolveDepartmentDeliveryMultipliers", () => {
  it("maps current political-law programs to their delivered share", () => {
    const result = resolveDepartmentDeliveryMultipliers({
      currentTurn: 7,
      accounts: {
        department: account({
          program: {
            programId: "program",
            legislationTypeId: "uk.health.universalCare.primary",
            policyOptionId: "l4",
            status: "operating",
            annualDemand: 100,
            periodDemand: 10,
            authorityThisTurn: 10,
            obligated: 4,
            outlaid: 4,
            arrears: 0,
            fundingRatio: 0.8,
            capacityRatio: 0.5,
            coverageRatio: 1,
            rampFactor: 1,
            implementationFactor: 0.4,
            bindingConstraint: "capacity",
            lastSettledTurn: 7,
          },
        }),
      },
    });
    expect(result.get("uk.health.universalCare.primary")).toBe(0.4);
  });

  it("fails stale settlements closed and bridges the public-health slice id", () => {
    const result = resolveDepartmentDeliveryMultipliers({
      currentTurn: 8,
      accounts: {
        department: account({
          program: {
            programId: "program",
            legislationTypeId: "us.health.prevention.primary",
            policyOptionId: "l4",
            status: "operating",
            annualDemand: 100,
            periodDemand: 10,
            authorityThisTurn: 10,
            obligated: 10,
            outlaid: 10,
            arrears: 0,
            fundingRatio: 1,
            capacityRatio: 1,
            coverageRatio: 1,
            rampFactor: 1,
            implementationFactor: 1,
            bindingConstraint: "none",
            lastSettledTurn: 7,
          },
        }),
      },
    });
    expect(result.get("us.health.prevention.primary")).toBe(0);
  });

  it("fails an expected administered law closed when its program is missing", () => {
    const result = resolveDepartmentDeliveryMultipliers({
      currentTurn: 8,
      accounts: {},
      expectedLawIds: new Set(["uk.health.universalCare.primary"]),
    });
    expect(result.get("uk.health.universalCare.primary")).toBe(0);
  });

  it("forces national delivery to zero for a regional-only responsibility model", () => {
    const lawId = "uk.health.universalCare.primary";
    const result = resolveDepartmentDeliveryMultipliers({
      currentTurn: 7,
      expectedLawIds: new Set([lawId]),
      nationalDeliveryExcludedLawIds: new Set([lawId]),
      accounts: {
        department: account({
          program: {
            programId: "program",
            legislationTypeId: lawId,
            policyOptionId: "l4",
            status: "operating",
            annualDemand: 100,
            periodDemand: 10,
            authorityThisTurn: 10,
            obligated: 10,
            outlaid: 10,
            arrears: 0,
            fundingRatio: 1,
            capacityRatio: 1,
            coverageRatio: 1,
            rampFactor: 1,
            implementationFactor: 1,
            bindingConstraint: "none",
            lastSettledTurn: 7,
          },
        }),
      },
    });
    expect(result.get(lawId)).toBe(0);
  });
});

describe("Treasury program effects", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the historic federal budget id for both fetched and preloaded receipts", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("federalBudget", [
      {
        _id: "federal",
        treasuryAccrual: {
          turn: 7,
          programMetricEffects: [{ programId: "clinics", multiplier: 1.25 }],
        },
      },
    ]);
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const fetched = await loadDepartmentDeliveryMultipliersByCountry(db, 7, true, ["US"]);
    const preloaded = await loadDepartmentDeliveryMultipliersByCountry(
      db,
      7,
      true,
      ["US"],
      db.collection<FederalBudget>("federalBudget").find({}).toArray()
    );
    expect(fetched.get("US")?.get("clinics")).toBe(1.25);
    expect(preloaded).toEqual(fetched);
    expect((await loadDepartmentDeliveryMultipliersByCountry(db, 7, true, ["DE"])).has("US")).toBe(
      false
    );
  });

  it("requires a current receipt after activation and leaves administered and excluded effects to their owner", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("federalBudget", [
      {
        _id: "DE",
        countryId: "DE",
        departmentAccounts: {
          test: {
            programs: {
              active: {
                legislationTypeId: "department",
                lastSettledTurn: 7,
                implementationFactor: 1,
                metricEffectMultiplier: 1.2,
              },
              old: {
                legislationTypeId: "old",
                lastSettledTurn: 6,
                implementationFactor: 1,
                metricEffectMultiplier: 1.25,
              },
              legacy: {
                legislationTypeId: "legacy",
                lastSettledTurn: 7,
                implementationFactor: 1.8,
              },
            },
          },
        },
        treasuryAccrual: {
          turn: 7,
          programMetricEffects: [
            { programId: "foreign-clinics", multiplier: 1.25 },
            { programId: "department", multiplier: 1.3 },
            { programId: "old", multiplier: 1.3 },
            { programId: "regional-only", multiplier: 1.3 },
          ],
        },
      },
    ]);
    memory.seed("legislationTypes", [
      { _id: "foreign-clinics", countryScope: "de", policyOptions: [{ id: "l2" }] },
      {
        _id: "regional-only",
        countryScope: "de",
        administration: { defaultJurisdictionMode: "regional_discretion" },
        policyOptions: [{ id: "l2", implementation: { programId: "regional-only" } }],
      },
    ]);
    memory.seed(
      "enactedLaws",
      ["foreign-clinics", "regional-only"].map((legislationTypeId) => ({
        legislationTypeId,
        scope: "national",
        countryId: "DE",
        policyOptionIndex: 0,
      }))
    );
    const load = async (turn: number) =>
      (await loadDepartmentDeliveryMultipliersByCountry(db, turn, true, ["DE"])).get("DE")!;
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "8");
    expect((await load(7)).has("foreign-clinics")).toBe(false);
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const effects = await load(7);
    expect(effects.get("foreign-clinics")).toBe(1.25);
    expect(effects.get("department")).toBe(1.2);
    expect(effects.get("old")).toBe(0);
    expect(effects.get("regional-only")).toBe(0);
    expect(effects.get("legacy")).toBe(1);
    expect((await load(8)).has("foreign-clinics")).toBe(false);
  });
});

describe("resolveDepartmentDeliveryExpectations", () => {
  it("recognizes legacy US laws and authored regional-only defaults", () => {
    const result = resolveDepartmentDeliveryExpectations(
      [
        {
          legislationTypeId: "us.fixture",
          policyOptionIndex: 0,
        },
      ],
      [
        {
          _id: "us.fixture",
          administration: {
            primaryPortfolioId: "health",
            lawKind: "service_program",
            implementationMode: "direct",
            allowedJurisdictionModes: ["regional_discretion"],
            defaultJurisdictionMode: "regional_discretion",
            policyFamilyId: "us.fixture",
          },
          policyOptions: [
            {
              id: "option",
              name: "Option",
              stance: "center",
              effectDirection: 1,
              economic: 0,
              social: 0,
              implementation: {
                programId: "us.fixture:option",
                fundingSemantics: "appropriation_included",
                appropriationClass: "operating",
                obligationPriority: 5,
              },
            },
          ],
        },
      ]
    );
    expect(result.expectedByCountry.get("US")).toEqual(new Set(["us.fixture"]));
    expect(result.excludedByCountry.get("US")).toEqual(new Set(["us.fixture"]));
  });
});

describe("resolveRegionalDeliveryMultipliers", () => {
  it("reads the spending jurisdiction's own settlement when both regional ledgers are present", async () => {
    const memory = createInMemoryDb();
    const region = { legislationTypeId: "transit", lastSettledTurn: 7, implementationFactor: 0.5 };
    memory.seed("regionalBudgets", [{ _id: "GA", programSettlements: { transit: region } }]);
    memory.seed("stateBudgets", [
      {
        _id: "GA",
        regionalProgramSettlements: {
          transit: { ...region, implementationFactor: 1, metricEffectMultiplier: 1.25 },
        },
      },
    ]);
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      const rates = await loadRegionalDeliveryMultipliersByRegion(
        memory as unknown as Db,
        7,
        true,
        ["GA"]
      );
      expect(rates.get("GA")?.get("transit")).toBe(0.5);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses settlements through their cadence window and fails stale delivery closed", () => {
    const programs = {
      program: {
        programId: "program",
        legislationTypeId: "uk.health.universalCare.primary",
        policyOptionId: "l4",
        authorizedCost: 100,
        fundedAmount: 40,
        unfundedAmount: 60,
        implementationFactor: 0.4,
        obligationPriority: 5,
        lastSettledTurn: 7,
        validThroughTurn: 9,
      },
    };
    expect(
      resolveRegionalDeliveryMultipliers(programs, 7).get("uk.health.universalCare.primary")
    ).toBe(0.4);
    expect(
      resolveRegionalDeliveryMultipliers(programs, 8).get("uk.health.universalCare.primary")
    ).toBe(0.4);
    expect(
      resolveRegionalDeliveryMultipliers(programs, 10).get("uk.health.universalCare.primary")
    ).toBe(0);
  });

  it("treats legacy settlements without a validity window as single-turn records", () => {
    const programs = {
      program: {
        programId: "program",
        legislationTypeId: "uk.health.universalCare.primary",
        policyOptionId: "l4",
        authorizedCost: 100,
        fundedAmount: 40,
        unfundedAmount: 60,
        implementationFactor: 0.4,
        obligationPriority: 5,
        lastSettledTurn: 7,
      },
    };
    expect(
      resolveRegionalDeliveryMultipliers(programs, 8).get("uk.health.universalCare.primary")
    ).toBe(0);
  });
});
