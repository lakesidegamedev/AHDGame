import { describe, expect, it } from "vitest";
import {
  cohortTailModulusEligible,
  criticalLogisticsStaggerEligible,
  glutStaggerEligible,
  glutStaggerFilter,
} from "./cohort";

describe("cohort stagger alignment", () => {
  it("leaves ambiguous turn arithmetic to the original eligibility check", () => {
    expect(glutStaggerFilter(Number.MAX_SAFE_INTEGER)).toEqual({});
    expect(glutStaggerFilter(Number.NaN)).toEqual({});
    expect(glutStaggerFilter(0.5)).toEqual({});
  });

  it("aligns modulus 2 and modulus 4 cohort wakeups with every glutStaggerEligible slot", () => {
    for (let i = 0; i < 256; i++) {
      const corpId = `650000000000000000${i.toString(16).padStart(6, "0")}`;
      for (let turn = 0; turn < 16; turn++) {
        if (glutStaggerEligible(corpId, turn)) {
          expect(cohortTailModulusEligible(corpId, turn, 2)).toBe(true);
          expect(cohortTailModulusEligible(corpId, turn, 4)).toBe(true);
        }
      }
    }
  });

  it("gives criticalLogisticsStaggerEligible two slots per 8-turn cycle on modulus-4 cohorts", () => {
    const corpId = "650000000000000000000000";
    let fullHits = 0;
    let mod4Hits = 0;
    for (let turn = 0; turn < 8; turn++) {
      if (criticalLogisticsStaggerEligible(corpId, turn)) {
        fullHits++;
        if (cohortTailModulusEligible(corpId, turn, 4)) mod4Hits++;
      }
    }
    expect(fullHits).toBe(3);
    expect(mod4Hits).toBe(2);
  });
});
