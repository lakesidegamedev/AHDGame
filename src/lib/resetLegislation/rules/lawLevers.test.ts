import { describe, expect, it } from "vitest";
import { minWageFloorMultiplier } from "@/lib/labour/laborCost";
import {
  LAW_LEVER_PHASE_TURNS,
  crossBorderFreightCost,
  NEUTRAL_LAW_LEVERS,
  lawLever,
  lawLeverNote,
  lawLeverTargets,
  stepLawLevers,
} from "./lawLevers";

describe("law levers", () => {
  it("stays neutral for a country that never changed its law, whatever it opened with", () => {
    expect(
      lawLeverTargets({ enacted: {}, opening: { L07: "center_right", L48: "far_left" } })
    ).toEqual(NEUTRAL_LAW_LEVERS);
  });

  it("measures a new law from the law the world opened with", () => {
    const from = (opening: string) =>
      lawLeverTargets({
        enacted: { L07: "far_right", L48: "far_left" },
        opening: { L07: opening },
      });
    expect(from("center").importFreight).toBeCloseTo(0.8, 9);
    expect(from("center_right").importFreight).toBeCloseTo(0.8 / 0.9, 9);
    expect(from("far_right").importFreight).toBe(1);
    expect(from("center").readiness).toBe(6);
  });

  it("walks in over the phase and never jumps", () => {
    const targets = lawLeverTargets({ enacted: { L05: "far_left" }, opening: {} });
    let levers = stepLawLevers({}, targets);
    expect(levers.monopolyCharge).toBeLessThan(1.04);
    for (let turn = 1; turn < LAW_LEVER_PHASE_TURNS; turn++)
      levers = stepLawLevers(levers, targets);
    expect(levers.monopolyCharge).toBe(1.5);
  });

  it("walks from where a lever stands when one law replaces another", () => {
    const standing = { ...NEUTRAL_LAW_LEVERS, importFreight: 0.8 };
    const next = stepLawLevers(
      standing,
      lawLeverTargets({ enacted: { L07: "center_right" }, opening: {} })
    );
    expect(next.importFreight).toBeGreaterThan(0.8);
    expect(next.importFreight).toBeLessThan(0.82);
  });

  it("sets no wage floor without a wage law and starts a new one where nobody is paid less", () => {
    expect(lawLeverTargets({ enacted: {}, opening: { L04: "far_left" } }).wageFloor).toBe(0);
    const first = stepLawLevers({}, lawLeverTargets({ enacted: { L04: "far_left" }, opening: {} }));
    expect(first.wageFloor).toBeGreaterThan(0.25);
    expect(minWageFloorMultiplier("agriculture", first.wageFloor)).toBe(1);
    expect(stepLawLevers({ wageFloor: 0.26 }, NEUTRAL_LAW_LEVERS).wageFloor).toBe(0);
  });

  it("raises low-pay industries' wages more at each stronger wage law", () => {
    const farms = ["far_right", "center_right", "center", "center_left", "far_left"].map((choice) =>
      minWageFloorMultiplier(
        "agriculture",
        lawLeverTargets({ enacted: { L04: choice }, opening: {} }).wageFloor
      )
    );
    expect(farms[1]).toBe(1);
    expect(farms[2]).toBeGreaterThan(1);
    expect(farms[3]).toBeGreaterThan(farms[2]!);
    expect(farms[4]).toBeGreaterThan(farms[3]!);
  });

  it("charges only routes that cross a border, from both ends' laws", () => {
    const levers = new Map([
      ["US", { exportFreight: 0.8, importFreight: 1.2 }],
      ["CA", { importFreight: 0.9 }],
    ]);
    expect(crossBorderFreightCost(levers, "US", "US")).toBe(1);
    expect(crossBorderFreightCost(levers, "US", "CA")).toBeCloseTo(0.72, 9);
    expect(crossBorderFreightCost(levers, "CA", "US")).toBeCloseTo(1.2, 9);
    expect(crossBorderFreightCost(undefined, "US", "CA")).toBe(1);
  });

  it("reads a missing or broken stored value as neutral", () => {
    expect(lawLever(undefined, "exportFreight")).toBe(1);
    expect(lawLever({ readiness: Number.NaN }, "readiness")).toBe(0);
  });

  it("explains each lever in the law picker, compared with the law in force", () => {
    expect(lawLeverNote("L07", "far_right", "center")).toBe(
      "Shipping cost on imports: 20% lower than now, within 24 turns."
    );
    expect(lawLeverNote("L05", "center", "center")).toBe(
      "Monopoly charge on dominant companies: same as now."
    );
    expect(lawLeverNote("L48", "far_right", "center")).toContain("6 points lower");
    expect(lawLeverNote("L04", "center_right", "center")).toContain("already pays");
    expect(lawLeverNote("L54", "far_left", "center")).toContain("does not move any");
    expect(lawLeverNote("L01", "center", "center")).toBeNull();
  });
});
