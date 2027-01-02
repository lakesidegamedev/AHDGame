import { describe, expect, it } from "vitest";
import { resetLawFamilyById } from "../catalog";
import { familyMetricEffects, familyMetricIds } from "./familyMetricEffects";

describe("familyMetricEffects", () => {
  const jobsInsurance = resetLawFamilyById("L02")!;

  it("adds separately authored metrics without changing the shared strength", () => {
    const effects = familyMetricEffects(jobsInsurance, "far_left")!;
    expect(effects.map((effect) => effect.metricId)).toEqual(familyMetricIds(jobsInsurance));
    expect(familyMetricIds(jobsInsurance)).toContain("42");
    expect(jobsInsurance.primaryMetricIds).not.toContain("42");
  });

  it("has no answer for a choice without a program", () => {
    expect(familyMetricEffects(jobsInsurance, "leave_to_states")).toBeNull();
  });
});
