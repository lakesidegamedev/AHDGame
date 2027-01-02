import { ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import type { DepartmentAccount, EnactedLaw } from "@/lib/db/types/budget";
import { legislationTypes as referenceTypes } from "@/lib/seeds/reference/legislationTypes";
import { getProjectedPoliticalLegislationTypes } from "@/lib/admin/seed/seedPoliticalLegislation";
import { createEmptyDepartmentAccount } from "./departments";
import { fiscalSupply } from "@/lib/appropriations/rules/programFunding";
import { grantSupply } from "@/lib/appropriations/rules";
import { DEPARTMENT_DEFINITIONS } from "./departmentCatalog";
import { buildCountryDepartmentSettlementPlan } from "./generalizedSettlementPlan";

const legislationTypes = [...referenceTypes, ...getProjectedPoliticalLegislationTypes()];

function law(
  typeId: string,
  optionIndex: number,
  jurisdictionMode?: EnactedLaw["jurisdictionMode"]
): EnactedLaw {
  return {
    _id: new ObjectId(),
    billId: new ObjectId(),
    legislationTypeId: typeId,
    title: typeId,
    scope: "national",
    countryId: "UK",
    budgetCost: 0,
    policyOptionIndex: optionIndex,
    budgetCategory: "healthcare",
    enactedAt: new Date(0),
    enactedYear: 2027,
    ...(jurisdictionMode ? { jurisdictionMode } : {}),
  };
}

function department(id: string) {
  return DEPARTMENT_DEFINITIONS.find((candidate) => candidate.id === id)!;
}

describe("generalized country department settlement plan", () => {
  it.each([
    [50, 25, 7 / 24],
    [100, 50, 0.5],
    [150, 75, 0.625],
    [200, 100, 2 / 3],
  ])(
    "settles a %i percent national health appropriation through its first rollout turn",
    (percent, outlays, strength) => {
      const lawId = "uk.health.prevention.primary";
      const state = grantSupply(
        undefined,
        { periodStart: 40, kind: "annual", lines: [{ programId: lawId, percent }] },
        40,
        40,
        "health-supply"
      );
      const result = buildCountryDepartmentSettlementPlan({
        countryId: "UK",
        turn: 40,
        year: 2027,
        accounts: {},
        legislationTypes,
        supply: fiscalSupply("UK", state, 40, 1, "national"),
        activeLawCosts: [{ law: law(lawId, 2), amount: 4800 }],
      });
      const settled = result.settlements[0]!;
      expect(settled.programOutlays).toBe(outlays);
      const delivered = settled.programs[0]!.implementation;
      expect(delivered.metricEffectMultiplier ?? delivered.implementationFactor).toBeCloseTo(
        strength,
        12
      );
      expect(delivered.rampFactor).toBe(0.5);
    }
  );

  it.each([99, 100, 101])(
    "preserves the national effect at %i percent when other obligations leave the same cash",
    (percent) => {
      const lawId = "uk.health.prevention.primary";
      const state = grantSupply(
        undefined,
        { periodStart: 40, kind: "annual", lines: [{ programId: lawId, percent }] },
        40,
        40,
        "health-supply"
      );
      const account = createEmptyDepartmentAccount(department("uk_health_department"));
      account.arrears = percent - 50;
      const plan = buildCountryDepartmentSettlementPlan({
        countryId: "UK",
        turn: 40,
        year: 2027,
        accounts: { [account.departmentId]: account },
        activeLawCosts: [{ law: law(lawId, 2), amount: 4800 }],
        legislationTypes,
        supply: fiscalSupply("UK", state, 40, 1, "national"),
      });
      const result = plan.settlements[0]!;
      expect(result.arrearsPaid + result.programOutlays).toBe(percent);
      expect(result.programOutlays).toBe(50);
      expect(result.programs[0]!.implementation.metricEffectMultiplier).toBeCloseTo(7 / 24, 12);
    }
  );

  it("runs every program in one department at its own full capacity", () => {
    const plan = buildCountryDepartmentSettlementPlan({
      countryId: "UK",
      turn: 1,
      year: 2027,
      accounts: {},
      activeLawCosts: [
        { law: law("uk.health.universalCare.primary", 2), amount: 4_800 },
        { law: law("uk.health.prevention.primary", 2), amount: 4_800 },
      ],
      legislationTypes,
    });
    expect(plan.skippedPrograms).toEqual([]);
    expect(plan.settlements).toHaveLength(1);
    expect(plan.settlements[0]).toMatchObject({
      departmentId: "uk_health_department",
      annualAuthority: 9_600,
      operatingAuthority: 9_600,
      capitalAuthority: 0,
      transferAuthority: 0,
      authorityAccrued: 200,
      programOutlays: 100,
      closingBalance: 100,
    });
    expect(
      plan.settlements[0]!.programs.map((program) => ({
        capacity: program.implementation.capacityRatio,
        ramp: program.implementation.rampFactor,
        delivered: program.implementation.implementationFactor,
      }))
    ).toEqual([
      { capacity: 1, ramp: 0.5, delivered: 0.5 },
      { capacity: 1, ramp: 0.5, delivered: 0.5 },
    ]);
  });

  it("creates no national program for regional discretion", () => {
    const plan = buildCountryDepartmentSettlementPlan({
      countryId: "UK",
      turn: 1,
      year: 2027,
      accounts: {},
      activeLawCosts: [
        {
          law: law("uk.health.universalCare.primary", 2, "regional_discretion"),
          amount: 4_800,
        },
      ],
      legislationTypes,
    });
    expect(plan.settlements).toEqual([]);
  });

  it("derives left-to-regions delivery from the enacted option", () => {
    const stateLedEducation = law("us.education.universalSchooling.primary", 0);
    stateLedEducation.countryId = "US";
    const plan = buildCountryDepartmentSettlementPlan({
      countryId: "US",
      turn: 1,
      year: 2027,
      accounts: {},
      activeLawCosts: [{ law: stateLedEducation, amount: 1_000 }],
      legislationTypes,
    });
    expect(plan.settlements).toEqual([]);
  });

  it("pays down retained encumbrance after a program leaves the active-law set", () => {
    const opening = createEmptyDepartmentAccount(department("uk_transport_department"));
    const account: DepartmentAccount = {
      ...opening,
      balance: 60,
      encumbered: 60,
      programs: {
        old_project: {
          programId: "old_project",
          legislationTypeId: "uk.infrastructure.transit.primary",
          policyOptionId: "l2",
          status: "operating",
          annualDemand: 4_800,
          periodDemand: 100,
          authorityThisTurn: 100,
          obligated: 60,
          encumbered: 60,
          outlaid: 40,
          cumulativeOutlays: 40,
          arrears: 0,
          fundingRatio: 1,
          capacityRatio: 1,
          coverageRatio: 1,
          rampFactor: 1,
          implementationFactor: 1,
          bindingConstraint: "none",
          lastSettledTurn: 1,
        },
      },
    };
    const plan = buildCountryDepartmentSettlementPlan({
      countryId: "UK",
      turn: 2,
      year: 2027,
      accounts: { [account.departmentId]: account },
      activeLawCosts: [],
      legislationTypes,
    });
    expect(plan.settlements[0]).toMatchObject({
      authorityAccrued: 0,
      encumbrancePaid: 60,
      closingBalance: 0,
      closingEncumbered: 0,
    });
    expect(plan.settlements[0]!.programs[0]).toMatchObject({
      programId: "old_project",
      status: "winding_down",
      encumbrancePaid: 60,
      closingEncumbered: 0,
      newEncumbrance: 0,
    });
  });

  it("does not rewrite programs owned by specialized account systems", () => {
    const opening = createEmptyDepartmentAccount(department("uk_defence_ministry"));
    const account: DepartmentAccount = {
      ...opening,
      programs: {
        specialized: {
          programId: "specialized",
          legislationTypeId: "specialized-law",
          policyOptionId: "current",
          status: "operating",
          annualDemand: 100,
          periodDemand: 2,
          authorityThisTurn: 2,
          obligated: 2,
          outlaid: 2,
          arrears: 0,
          fundingRatio: 1,
          capacityRatio: 1,
          coverageRatio: 1,
          rampFactor: 1,
          implementationFactor: 1,
          bindingConstraint: "none",
          lastSettledTurn: 1,
        },
      },
    };

    const plan = buildCountryDepartmentSettlementPlan({
      countryId: "UK",
      turn: 2,
      year: 2027,
      accounts: { [account.departmentId]: account },
      activeLawCosts: [],
      legislationTypes,
    });

    expect(account.accountPolicyId).toBe("defense");
    expect(plan.settlements).toEqual([]);
  });
});
