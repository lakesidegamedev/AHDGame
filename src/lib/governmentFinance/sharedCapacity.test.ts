import { describe, expect, it } from "vitest";
import type { DepartmentAccount } from "@/lib/db/types/budget";
import { lawTargets, rebaseResiduals } from "@/lib/politicalLegislation/dynamics";
import { getProjectedPoliticalLegislationTypes } from "@/lib/admin/seed/seedPoliticalLegislation";
import { withLawAdministration } from "./lawAdministrationCatalog";
import { resolveDepartmentDeliveryMultipliers } from "./deliveryMultipliers";
import { sharedCapacityMultipliers } from "./sharedCapacity";

const types = new Map(
  withLawAdministration(getProjectedPoliticalLegislationTypes()).map((type) => [type._id, type])
);
const care = "uk.health.universalCare.primary";
const prevention = "uk.health.prevention.primary";
const army = "uk.defense.armedForces.primary";

function program(lawId: string, turn: number) {
  const option = types.get(lawId)!.policyOptions![2]!;
  return {
    programId: option.implementation!.programId,
    legislationTypeId: lawId,
    policyOptionId: option.id,
    status: "operating",
    capacityRatio: 1,
    implementationFactor: 1,
    lastSettledTurn: turn,
  };
}
function accounts(turn: number) {
  const programs = [program(care, turn), program(prevention, turn)];
  const capacityType = Object.keys(
    types.get(care)!.policyOptions![2]!.implementation!.capacityDemand!
  )[0]!;
  return {
    health: {
      capacityPools: {
        [capacityType]: {
          capacityType,
          maintenanceDemand: 0,
          sourceBreakdown: { workforce: 100, facilities: 0, systems: 0, efficiency: 0 },
        },
      },
      programs: Object.fromEntries(programs.map((row) => [row.programId, row])),
    },
  } as unknown as Record<string, DepartmentAccount>;
}

describe("moving a region off shared capacity", () => {
  const delivered = resolveDepartmentDeliveryMultipliers({
    currentTurn: 7,
    accounts: accounts(7),
    expectedLawIds: new Set([care, prevention]),
    selfSettledLawIds: new Set([army]),
  });
  const shared = sharedCapacityMultipliers({
    countryId: "UK",
    turn: 7,
    accounts: accounts(7),
    delivered,
    types,
  })!;

  it("counts every law in full now, including defence laws with no program of their own", () => {
    expect([care, prevention, army].map((id) => delivered.get(id))).toEqual([1, 1, 1]);
  });

  it("recovers what the laws were worth when they split the department", () => {
    expect([care, prevention, army].map((id) => shared.get(id))).toEqual([0.5, 0.5, 0]);
  });

  it("holds every target where it was and lets the next law change act in full", () => {
    const levels = new Map([care, prevention, army].map((id) => [id, 2]));
    const before = lawTargets("UK", levels, shared);
    const after = lawTargets("UK", levels, delivered);
    const residuals = Object.fromEntries(
      Object.keys(before).map((id) => [id, 30])
    ) as typeof before;
    const moved = rebaseResiduals(residuals, before, after);
    for (const id of Object.keys(before) as (keyof typeof before)[])
      expect(after[id] + moved[id]).toBeCloseTo(before[id] + residuals[id], 9);
    const raised = lawTargets("UK", new Map([...levels, [army, 3]]), delivered);
    expect(raised["defense.armedForces"] - after["defense.armedForces"]).toBeCloseTo(12.5, 9);
  });

  it("waits for a turn whose departments actually settled", () => {
    expect(
      sharedCapacityMultipliers({
        countryId: "UK",
        turn: 8,
        accounts: accounts(7),
        delivered,
        types,
      })
    ).toBeNull();
  });
});
