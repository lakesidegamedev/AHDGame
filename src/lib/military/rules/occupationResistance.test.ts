import { describe, expect, it } from "vitest";
import { canFundResistance, stepOccupationResistance } from "./occupationResistance";

describe("occupationResistance rules", () => {
  it("gates resistance funding at 15% occupied depth", () => {
    expect(canFundResistance(14.9)).toBe(false);
    expect(canFundResistance(15)).toBe(true);
    expect(canFundResistance(80)).toBe(true);
  });

  it("cools down cleanly when the front sits on the border", () => {
    const out = stepOccupationResistance({
      current: { resistanceLevel: 20, civilianLossIndex: 10, occupierPosture: "garrison" },
      depthPct: 0,
      occupiedSide: null,
      currentTurn: 12,
    });
    expect(out.nextState.resistanceLevel).toBe(16);
    expect(out.supplyDrainPct).toBe(0);
    expect(out.advancePenaltyPct).toBe(0);
    expect(out.infamyDelta).toBe(0);
  });

  it("raises resistance faster with active partisan funding and caps supply drain at 25%", () => {
    const unfunded = stepOccupationResistance({
      current: { resistanceLevel: 20, occupierPosture: "garrison" },
      depthPct: 60,
      occupiedSide: "A",
      currentTurn: 50,
    });
    const funded = stepOccupationResistance({
      current: {
        resistanceLevel: 20,
        occupierPosture: "garrison",
        fundedResistanceBySide: {
          A: { fundedTurn: 48, expiresTurn: 60, budgetLevel: 3, fundedByCountry: "US" },
        },
      },
      depthPct: 60,
      occupiedSide: "A",
      currentTurn: 50,
    });
    expect(funded.nextState.resistanceLevel).toBeGreaterThan(unfunded.nextState.resistanceLevel);
    expect(funded.supplyDrainPct).toBeGreaterThan(unfunded.supplyDrainPct);

    const maxDrain = stepOccupationResistance({
      current: { resistanceLevel: 100, occupierPosture: "counterinsurgency" },
      depthPct: 100,
      occupiedSide: "A",
      currentTurn: 55,
    });
    expect(maxDrain.supplyDrainPct).toBeLessThanOrEqual(0.25);
    expect(maxDrain.advancePenaltyPct).toBeLessThanOrEqual(0.3);
    expect(maxDrain.infamyDelta).toBeGreaterThan(0);
  });

  it("lets rear_garrison orders suppress resistance faster", () => {
    const normal = stepOccupationResistance({
      current: { resistanceLevel: 40, occupierPosture: "garrison" },
      depthPct: 50,
      occupiedSide: "B",
      currentTurn: 20,
      frontSuppressionMult: 1,
    });
    const garrisoned = stepOccupationResistance({
      current: { resistanceLevel: 40, occupierPosture: "garrison" },
      depthPct: 50,
      occupiedSide: "B",
      currentTurn: 20,
      frontSuppressionMult: 1.5,
    });
    expect(garrisoned.nextState.resistanceLevel).toBeLessThan(normal.nextState.resistanceLevel);
  });
});
