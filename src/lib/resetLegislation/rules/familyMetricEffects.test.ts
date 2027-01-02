import { describe, expect, it } from "vitest";
import { resetLawFamilyById } from "../catalog";
import { familyMetricEffects, familyMetricIds, LAW_POSITIONS } from "./familyMetricEffects";

describe("familyMetricEffects", () => {
  const jobsInsurance = resetLawFamilyById("L02")!;
  const diplomacy = resetLawFamilyById("L54")!;

  it("adds separately authored metrics without changing the shared strength", () => {
    const effects = familyMetricEffects(jobsInsurance, "far_left")!;
    expect(effects.map((effect) => effect.metricId)).toEqual(familyMetricIds(jobsInsurance));
    expect(familyMetricIds(jobsInsurance)).toContain("42");
    expect(jobsInsurance.primaryMetricIds).not.toContain("42");
  });

  it("has no answer for a choice without a program", () => {
    expect(familyMetricEffects(jobsInsurance, "leave_to_states")).toBeNull();
  });

  it("returns no moved metrics for spending-only diplomacy (L54)", () => {
    expect(familyMetricIds(diplomacy)).toEqual([]);
    for (const position of LAW_POSITIONS) {
      expect(familyMetricEffects(diplomacy, position)).toEqual([]);
    }
    expect(familyMetricEffects(diplomacy, "leave_to_states")).toBeNull();
  });
});
