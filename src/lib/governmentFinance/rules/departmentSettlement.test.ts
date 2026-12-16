import { describe, expect, it } from "vitest";
import { settleDepartmentAccount } from "./departmentSettlement";
import type {
  DepartmentAccountPolicyInput,
  DepartmentAccountSettlementInput,
  DepartmentProgramClaimInput,
} from "./types";

const civilPolicy: DepartmentAccountPolicyInput = {
  canOverdraft: false,
  usesEncumbrance: true,
  arrearsMode: "record",
};

function program(
  programId: string,
  priority: DepartmentProgramClaimInput["priority"],
  requestedOutlay: number,
  overrides: Partial<DepartmentProgramClaimInput> = {}
): DepartmentProgramClaimInput {
  return {
    programId,
    legislationTypeId: `${programId}_law`,
    policyOptionId: `${programId}_option`,
    status: "operating",
    priority,
    annualDemand: requestedOutlay * 48,
    periodDemand: requestedOutlay,
    requestedOutlay,
    requestedEncumbrance: 0,
    capacity: {
      capacityType: "fixture_operations",
      maintenanceDemand: 0,
      programDemand: 100,
      sourceBreakdown: { workforce: 100, facilities: 0, systems: 0, efficiency: 0 },
    },
    coverageRatio: 1,
    rampFactor: 1,
    createsArrearsOnShortfall: false,
    ...overrides,
  };
}

function fixture(overrides: Partial<DepartmentAccountSettlementInput> = {}) {
  return {
    departmentId: "fixture_department",
    turn: 10,
    accruedThroughTurn: 9,
    openingBalance: 0,
    openingEncumbered: 0,
    openingArrears: 0,
    authority: 100,
    policy: civilPolicy,
    programs: [program("continuity", 5, 70), program("new", 6, 70)],
    ...overrides,
  } satisfies DepartmentAccountSettlementInput;
}

describe("department account settlement", () => {
  it.each([
    [0, 0],
    [25, 5 / 16],
    [50, 7 / 12],
    [100, 1],
    [150, 1.25],
    [200, 4 / 3],
  ])(
    "uses the %i paid for this service to determine its metric strength",
    (authority, strength) => {
      const result = settleDepartmentAccount(
        fixture({
          authority,
          programs: [program("clinic", 5, 200, { metricFundingBaseline: 100 })],
        })
      );
      const delivery = result.programs[0]!.implementation;
      expect(delivery.implementationFactor).toBe(authority / 200);
      expect(delivery.metricEffectMultiplier ?? delivery.implementationFactor).toBeCloseTo(
        strength,
        12
      );
      expect(result.programOutlays + result.closingBalance).toBe(authority);
    }
  );

  it("caps rounded cash at the voted ratio without penalizing the same paid work at a higher vote", () => {
    const strength = (vote: number, paid: number) => {
      const result = settleDepartmentAccount(
        fixture({
          authority: paid,
          programs: [
            program("clinic", 5, Math.round(6 * vote), {
              metricFundingBaseline: 6,
              metricFundingLimit: vote,
            }),
          ],
        })
      );
      const delivery = result.programs[0]!.implementation;
      return delivery.metricEffectMultiplier ?? delivery.implementationFactor;
    };
    expect(strength(1.08, 6)).toBe(1);
    expect(strength(1.09, 6)).toBe(1);
    expect(strength(1.09, 7)).toBeCloseTo((1.09 * (4 - 1.09)) / 3, 12);
  });

  it("constrains an expansion by rollout, service capacity, and actual current outlays", () => {
    const claim = program("clinic", 5, 200, { metricFundingBaseline: 100, rampFactor: 0.5 });
    const settle = (p: DepartmentProgramClaimInput) =>
      settleDepartmentAccount(
        fixture({
          authority: 200,
          programs: [p],
        })
      ).programs[0]!.implementation;
    expect(settle(claim).metricEffectMultiplier).toBeCloseTo(2 / 3, 12);
    expect(
      settle({ ...claim, capacity: { ...claim.capacity, programDemand: 200 } })
        .metricEffectMultiplier
    ).toBeCloseTo(1 / 3, 12);
    expect(
      settle({ ...claim, requestedOutlay: 0, requestedEncumbrance: 200 }).metricEffectMultiplier
    ).toBe(0);
    expect(settle(program("clinic", 5, 200))).not.toHaveProperty("metricEffectMultiplier");
  });

  it("pays protected obligations before current programs", () => {
    const result = settleDepartmentAccount(
      fixture({
        openingBalance: 40,
        openingEncumbered: 30,
        openingArrears: 20,
        authority: 80,
      })
    );
    expect(result).toMatchObject({
      arrearsPaid: 20,
      encumbrancePaid: 30,
      programOutlays: 70,
      closingBalance: 0,
      closingEncumbered: 0,
      closingArrears: 0,
    });
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "continuity", allocated: 70 },
      { programId: "new", allocated: 0 },
    ]);
  });

  it("distributes same-tier shortfalls pro rata with deterministic residual cents", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 5,
        programs: [program("alpha", 5, 3), program("beta", 5, 3)],
      })
    );
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "alpha", allocated: 3 },
      { programId: "beta", allocated: 2 },
    ]);
  });

  it("settles lower allocation-order groups before higher groups within a legal tier", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 175,
        programs: [
          program("required", 5, 100, { allocationOrder: 0 }),
          program("lower_percent", 5, 75, { allocationOrder: 76 }),
          program("higher_percent", 5, 150, { allocationOrder: 151 }),
        ],
      })
    );
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "required", allocated: 100 },
      { programId: "lower_percent", allocated: 75 },
      { programId: "higher_percent", allocated: 0 },
    ]);
  });

  it("continues to share shortfalls within an equal allocation-order group", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 5,
        programs: [
          program("alpha", 5, 4, { allocationOrder: 101 }),
          program("beta", 5, 4, { allocationOrder: 101 }),
        ],
      })
    );
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "alpha", allocated: 3 },
      { programId: "beta", allocated: 2 },
    ]);
  });

  it("applies Cabinet weights only within the same legal priority tier", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 100,
        programs: [
          program("protected_by_tier", 4, 40, { allocationWeight: 0 }),
          program("emphasized", 5, 100, { allocationWeight: 75 }),
          program("deemphasized", 5, 100, { allocationWeight: 25 }),
        ],
      })
    );
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "protected_by_tier", allocated: 40 },
      { programId: "emphasized", allocated: 45 },
      { programId: "deemphasized", allocated: 15 },
    ]);
  });

  it("caps a weighted program at demand and redistributes the remainder", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 80,
        programs: [
          program("small", 5, 10, { allocationWeight: 90 }),
          program("large", 5, 100, { allocationWeight: 10 }),
        ],
      })
    );
    expect(result.programs.map(({ programId, allocated }) => ({ programId, allocated }))).toEqual([
      { programId: "small", allocated: 10 },
      { programId: "large", allocated: 70 },
    ]);
  });

  it("records arrears only for obligations that survive nonpayment", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 50,
        programs: [
          program("mandatory", 4, 80, { createsArrearsOnShortfall: true }),
          program("discretionary", 5, 80),
        ],
      })
    );
    expect(result.programs[0]).toMatchObject({ allocated: 50, newArrears: 30 });
    expect(result.programs[1]).toMatchObject({ allocated: 0, newArrears: 0 });
    expect(result.closingArrears).toBe(30);
  });

  it("retains and pays program-attributed arrears without diverging from the account", () => {
    const retained = settleDepartmentAccount(
      fixture({
        openingArrears: 30,
        authority: 0,
        programs: [
          program("mandatory", 4, 40, {
            openingArrears: 30,
            createsArrearsOnShortfall: true,
          }),
        ],
      })
    );
    expect(retained.programs[0]).toMatchObject({
      arrearsPaid: 0,
      newArrears: 40,
      closingArrears: 70,
    });
    expect(retained.closingArrears).toBe(70);

    const paid = settleDepartmentAccount(
      fixture({
        turn: 11,
        accruedThroughTurn: 10,
        openingBalance: 20,
        openingArrears: retained.closingArrears,
        authority: 0,
        programs: [
          program("mandatory", 4, 0, {
            openingArrears: retained.programs[0]!.closingArrears,
            createsArrearsOnShortfall: true,
          }),
        ],
      })
    );
    expect(paid.programs[0]).toMatchObject({
      arrearsPaid: 20,
      newArrears: 0,
      closingArrears: 50,
    });
    expect(paid).toMatchObject({ arrearsPaid: 20, closingArrears: 50, closingBalance: 0 });
  });

  it("pays retained encumbrances during repeal and accepts no new obligation", () => {
    const result = settleDepartmentAccount(
      fixture({
        openingBalance: 60,
        openingEncumbered: 60,
        authority: 0,
        programs: [
          program("repealed", 5, 0, {
            requestedEncumbrance: 50,
            openingEncumbered: 60,
            repealTurn: 10,
          }),
        ],
      })
    );
    expect(result).toMatchObject({
      encumbrancePaid: 60,
      newEncumbrance: 0,
      closingEncumbered: 0,
      closingBalance: 0,
    });
    expect(result.programs[0]).toMatchObject({ status: "winding_down", allocated: 0 });
  });

  it("preserves the account byte-for-byte on same-turn replay", () => {
    const input = fixture({ accruedThroughTurn: 10, openingBalance: 80, openingEncumbered: 20 });
    expect(settleDepartmentAccount(input)).toEqual({
      departmentId: "fixture_department",
      turn: 10,
      replayed: true,
      authorityAccrued: 0,
      arrearsPaid: 0,
      encumbrancePaid: 0,
      programOutlays: 0,
      totalOutlays: 0,
      newEncumbrance: 0,
      newArrears: 0,
      overdraft: 0,
      closingBalance: 80,
      closingEncumbered: 20,
      closingArrears: 0,
      programs: [],
    });
  });

  it("records explicit overdraft only when the account policy permits it", () => {
    const result = settleDepartmentAccount(
      fixture({
        authority: 10,
        policy: { ...civilPolicy, canOverdraft: true, arrearsMode: "sovereign_overdraft" },
        programs: [program("defense_upkeep", 3, 100)],
      })
    );
    expect(result).toMatchObject({ overdraft: 90, programOutlays: 100, closingBalance: 0 });
  });

  it("rejects empty program ids and out-of-range priority tiers", () => {
    expect(() => settleDepartmentAccount(fixture({ programs: [program("", 5, 10)] }))).toThrow(
      "department program id cannot be empty"
    );
    expect(() =>
      settleDepartmentAccount(
        fixture({ programs: [program("__protected_arrears__:collision", 5, 10)] })
      )
    ).toThrow("department program id uses a reserved prefix");
    expect(() =>
      settleDepartmentAccount(fixture({ programs: [program("invalid-priority", 8 as never, 10)] }))
    ).toThrow("invalid priority claim tier");
  });

  it("conserves money and remains monotone over bounded funding inputs", () => {
    let previousDelivery = 0;
    for (let authority = 0; authority <= 500; authority += 7) {
      const result = settleDepartmentAccount(
        fixture({ authority, programs: [program("service", 5, 300)] })
      );
      expect(result.authorityAccrued + result.overdraft).toBe(
        result.totalOutlays + result.closingBalance
      );
      expect(result.closingEncumbered).toBeLessThanOrEqual(result.closingBalance);
      const delivery = result.programs[0]!.implementation.implementationFactor;
      expect(delivery).toBeGreaterThanOrEqual(previousDelivery);
      previousDelivery = delivery;
    }
  });
});
