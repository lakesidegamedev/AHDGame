import { describe, expect, it } from "vitest";
import { resetLawFamilyById } from "../catalog";
import { familyMetricEffects, familyMetricIds, LAW_POSITIONS } from "./familyMetricEffects";

function scoreFor(familyId: string, choice: string, metricId: string): number {
  const family = resetLawFamilyById(familyId)!;
  const effects = familyMetricEffects(family, choice)!;
  return effects.find((effect) => effect.metricId === metricId)!.favorableNormalizedPoints;
}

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

  it("wires diplomacy (L54) to strategic supply security across all five stances", () => {
    expect(familyMetricIds(diplomacy)).toContain("58");
    for (const position of LAW_POSITIONS) {
      const effects = familyMetricEffects(diplomacy, position);
      expect(effects).not.toBeNull();
      expect(effects!.some((effect) => effect.metricId === "58")).toBe(true);
    }
    expect(scoreFor("L54", "far_left", "58")).toBeGreaterThan(scoreFor("L54", "far_right", "58"));
    expect(familyMetricEffects(diplomacy, "leave_to_states")).toBeNull();
  });

  it("uses perMetricResponses for genuine two-sided tradeoffs across ideologies", () => {
    // L30: far_left boosts renewables (37) and cuts emissions (36); far_right boosts energy security (58).
    expect(scoreFor("L30", "far_left", "37")).toBeGreaterThan(scoreFor("L30", "far_right", "37"));
    expect(scoreFor("L30", "far_left", "36")).toBeGreaterThan(scoreFor("L30", "far_right", "36"));
    expect(scoreFor("L30", "far_right", "58")).toBeGreaterThan(scoreFor("L30", "far_left", "58"));

    // L50: far_left reduces violent crime (31) and preventable mortality (19); far_right boosts civil liberties (50).
    expect(scoreFor("L50", "far_left", "31")).toBeGreaterThan(scoreFor("L50", "far_right", "31"));
    expect(scoreFor("L50", "far_left", "19")).toBeGreaterThan(scoreFor("L50", "far_right", "19"));
    expect(scoreFor("L50", "far_right", "50")).toBeGreaterThan(scoreFor("L50", "far_left", "50"));

    // L10: far_left leads on completion (11) & mobility (40); far_right school choice leads on attainment (12).
    expect(scoreFor("L10", "far_left", "11")).toBeGreaterThan(scoreFor("L10", "far_right", "11"));
    expect(scoreFor("L10", "far_right", "12")).toBeGreaterThan(scoreFor("L10", "far_left", "12"));

    // L18: far_left leads on preventable mortality (19); far_right leads on wait times (18) & research (15).
    expect(scoreFor("L18", "far_left", "19")).toBeGreaterThan(scoreFor("L18", "far_right", "19"));
    expect(scoreFor("L18", "far_right", "18")).toBeGreaterThan(scoreFor("L18", "far_left", "18"));
    expect(scoreFor("L18", "far_right", "15")).toBeGreaterThan(scoreFor("L18", "far_left", "15"));

    // L35: far_left wins recidivism (34) & incarceration (33); far_right wins crime deterrence (31, 32).
    expect(scoreFor("L35", "far_left", "34")).toBeGreaterThan(scoreFor("L35", "far_right", "34"));
    expect(scoreFor("L35", "far_right", "31")).toBeGreaterThan(scoreFor("L35", "far_left", "31"));
    expect(scoreFor("L35", "far_left", "50")).toBeGreaterThan(scoreFor("L35", "far_right", "50"));

    // L63 & L64: new families carry two-sided tradeoffs as well.
    expect(scoreFor("L63", "far_left", "36")).toBeGreaterThan(scoreFor("L63", "far_right", "36"));
    expect(scoreFor("L63", "far_right", "58")).toBeGreaterThan(scoreFor("L63", "far_left", "58"));
    expect(scoreFor("L64", "far_left", "41")).toBeGreaterThan(scoreFor("L64", "far_right", "41"));
    expect(scoreFor("L64", "far_right", "25")).toBeGreaterThan(scoreFor("L64", "far_left", "25"));
  });
});
