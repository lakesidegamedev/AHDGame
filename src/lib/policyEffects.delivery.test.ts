import { describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getFederalMultiplier } from "@shared/constants/formulas";
import type { LegislationType } from "@/lib/db/types/legislation";
import {
  calculateMetricTarget,
  computeTickRates,
  processStatePolicyEffects,
  resolvePolicyDeliveryMultiplier,
  type ActivePolicy,
  type LegislationTypeMap,
} from "./policyEffects";

const managedType = {
  _id: "managed",
  name: "Managed fixture",
  effectTarget: { metricCategoryId: "education", metricId: "workforceSkill", scope: "state" },
  policyOptions: [
    {
      id: "option",
      effectDirection: 1,
      metricEffects: [{ category: "education", metricId: "workforceSkill", ratePerTurn: 2 }],
      implementation: {
        programId: "managed:option",
        fundingSemantics: "appropriation_included",
        appropriationClass: "operating",
        obligationPriority: 5,
      },
    },
  ],
} as unknown as LegislationType;

const policy = {
  stateId: "fixture",
  legislationTypeId: "managed",
  policyOptionId: "option",
  policyOptionIndex: 0,
  effectDirection: 1,
  scopeMultiplier: 1,
  deliveryMultiplier: 0.25,
} as unknown as ActivePolicy;

const types = new Map([[managedType._id, managedType]]) as LegislationTypeMap;

describe("legacy policy delivery scaling", () => {
  it("scales both decay targets and direct tick rates", () => {
    const fullTarget = calculateMetricTarget(
      null,
      "education",
      "workforceSkill",
      [{ ...policy, deliveryMultiplier: 1 }],
      types,
      1,
      50
    );
    const partialTarget = calculateMetricTarget(
      null,
      "education",
      "workforceSkill",
      [policy],
      types,
      1,
      50
    );
    expect(partialTarget - 50).toBeCloseTo((fullTarget - 50) * 0.25);
    expect(computeTickRates([policy], types).education?.workforceSkill).toBe(0.5);
  });

  it("uses paid above-baseline strength for both decay targets and tick rates", () => {
    const delivered = resolvePolicyDeliveryMultiplier(policy, types, new Map([["managed", 1.25]]));
    const target = (deliveryMultiplier: number) =>
      calculateMetricTarget(
        null,
        "education",
        "workforceSkill",
        [{ ...policy, deliveryMultiplier }],
        types,
        1,
        50
      );
    expect(delivered).toBe(1.25);
    expect(target(delivered) - 50).toBeCloseTo((target(1) - 50) * 1.25);
    expect(
      computeTickRates([{ ...policy, deliveryMultiplier: delivered }], types).education
        ?.workforceSkill
    ).toBe(2.5);
  });

  it("fails a migrated program closed when its delivery record is absent", () => {
    expect(resolvePolicyDeliveryMultiplier(policy, types, new Map())).toBe(0);
    expect(resolvePolicyDeliveryMultiplier(policy, types, new Map([["managed", 0.4]]))).toBe(0.4);
  });

  it("applies a successor government's own settled national policy in the turn", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const metric = { value: 10, trend: 0 };
    memory.seed("gameState", [
      { _id: "current", currentTurn: 40, preset: "2027-default", worldEpochId: "metric-strength" },
    ]);
    memory.seed("states", [{ _id: "SCO", countryId: "SCO", population: 100 }]);
    memory.seed("macroMetrics", [
      { _id: "SCO", countryId: "SCO", economic: { unemploymentRate: metric } },
    ]);
    memory.seed("stateBaselines", [
      { _id: "SCO", baselines: { economic: { unemploymentRate: 10 } } },
    ]);
    memory.seed("statePolicies", [
      {
        stateId: "sco_national",
        legislationTypeId: "local-law",
        policyOptionId: "l2",
        effectDirection: 1,
      },
      {
        stateId: "federal",
        legislationTypeId: "foreign-law",
        policyOptionId: "l2",
        effectDirection: 1,
      },
    ]);
    const lawType = (id: string, ratePerTurn: number) =>
      ({
        _id: id,
        policyOptions: [
          {
            id: "l2",
            effectDirection: 1,
            metricEffects: [{ category: "economic", metricId: "unemploymentRate", ratePerTurn }],
          },
        ],
      }) as unknown as LegislationType;
    memory.seed("federalBudget", [
      {
        _id: "SCO",
        countryId: "SCO",
        treasuryAccrual: {
          turn: 40,
          programMetricEffects: [{ programId: "local-law", multiplier: 1.25 }],
        },
      },
    ]);
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    try {
      await processStatePolicyEffects(
        db,
        [lawType("local-law", 2), lawType("foreign-law", 10)],
        40
      );
      const after = await db
        .collection<{ _id: string; economic: { unemploymentRate: typeof metric } }>("macroMetrics")
        .findOne({ _id: "SCO" });
      expect(after?.economic.unemploymentRate.value).toBeCloseTo(
        10 + 2 * 1.25 * getFederalMultiplier("SCO"),
        6
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("preserves the legacy path for an option without program metadata", () => {
    const unmanaged = {
      ...managedType,
      _id: "unmanaged",
      policyOptions: [{ id: "option", effectDirection: 1 }],
    } as unknown as LegislationType;
    const unmanagedPolicy = {
      ...policy,
      legislationTypeId: "unmanaged",
    } as unknown as ActivePolicy;
    expect(
      resolvePolicyDeliveryMultiplier(
        unmanagedPolicy,
        new Map([[unmanaged._id, unmanaged]]),
        new Map()
      )
    ).toBe(1);
  });
});
