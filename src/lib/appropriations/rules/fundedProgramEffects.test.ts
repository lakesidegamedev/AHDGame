import { expect, it } from "vitest";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import { grantSupply } from "../rules";
import type { FiscalSupply } from "./programFunding";
import { regionalPolicyReceipts } from "./regionalPolicies";
import { treasuryProgramEffects } from "./treasuryProgramEffects";

function funding(percent: number): FiscalSupply {
  return {
    turn: 40,
    start: 1,
    fiscalStart: 40,
    state: grantSupply(
      undefined,
      {
        periodStart: 40,
        kind: "annual",
        lines: [{ programId: "clinics", percent }],
      },
      40,
      40,
      "health-act"
    ),
  };
}

it("limits a small regional program to its voted boost even if cash rounds up", () => {
  const policy: StatePolicy = {
    stateId: "BY",
    countryId: "DE",
    legislationTypeId: "clinics",
    policyOptionId: "open",
    policyOptionIndex: 1,
    enactedAt: new Date(0),
    enactedTurn: 1,
    economic: 0,
    social: 0,
    effectDirection: 1,
  };
  const result = regionalPolicyReceipts(
    1,
    [{ policy, cost: 1, category: "healthcare" }],
    new Map(),
    40,
    funding(150)
  );
  expect(result.programSettlements?.clinics).toMatchObject({
    authorizedCost: 1,
    fundedAmount: 2,
    implementationFactor: 1,
    metricEffectMultiplier: 1.25,
  });
});

it("curves the total paid per law and preserves independently protected amounts", () => {
  const line = { programId: "clinics", category: "healthcare", annual: 100, protected: false };
  const mixed = [line, { ...line, protected: true }, { ...line, programId: "unpriced", annual: 0 }];
  expect(treasuryProgramEffects(mixed, funding(200))).toEqual([
    { programId: "clinics", multiplier: 1.25 },
  ]);
  expect(treasuryProgramEffects(mixed, funding(0))).toEqual([
    { programId: "clinics", multiplier: 7 / 12 },
  ]);
  expect(treasuryProgramEffects(mixed, funding(100))).toEqual([]);
  expect(treasuryProgramEffects(mixed, undefined)).toEqual([]);
});
