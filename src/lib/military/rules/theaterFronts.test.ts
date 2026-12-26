import { describe, expect, it } from "vitest";
import {
  resolveSideFrontOrderModifier,
  resolveStrategicMissionEffect,
  validateTheaterFronts,
  weightedConflictControl,
} from "./theaterFronts";

describe("theaterFronts rules", () => {
  it("validates 1..5 fronts and rejects overlapping regions", () => {
    const ok = validateTheaterFronts([
      {
        id: "north",
        name: "North",
        regionIds: ["ME", "NH"],
        terrain: "forest",
        weight: 2,
        control: 10,
      },
      { id: "south", name: "South", regionIds: ["MA"], terrain: "urban", weight: 2, control: 30 },
    ]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.normalized[0].weight).toBe(0.5);
      expect(weightedConflictControl(ok.normalized)).toBe(20);
    }

    const dup = validateTheaterFronts([
      { id: "f1", name: "One", regionIds: ["TX"], terrain: "plain", weight: 1, control: 0 },
      { id: "f2", name: "Two", regionIds: ["TX"], terrain: "plain", weight: 1, control: 0 },
    ]);
    expect(dup.ok).toBe(false);
  });

  it("computes bounded modifiers for general orders", () => {
    const spear = resolveSideFrontOrderModifier({ g1: "spearhead" });
    const hold = resolveSideFrontOrderModifier({ g1: "hold_fortify" });
    expect(spear.attackMult).toBeGreaterThan(hold.attackMult);
    expect(hold.defenseMult).toBeGreaterThan(spear.defenseMult);
  });

  it("caps bomber strike output penalty at 15% and requires eligible assets", () => {
    const noAir = resolveStrategicMissionEffect({
      mission: { kind: "bomb_defense", targetStateId: "OH" },
      win: true,
      margin: 50,
      hasAirOrMissilePower: false,
      hasNavalPower: false,
    });
    expect(noAir.applied).toBe(false);

    const strike = resolveStrategicMissionEffect({
      mission: { kind: "bomb_defense", targetStateId: "OH" },
      win: true,
      margin: 80,
      hasAirOrMissilePower: true,
      hasNavalPower: false,
    });
    expect(strike.applied).toBe(true);
    expect(strike.capacityPenaltyPct).toBeLessThanOrEqual(0.15);
    expect(strike.durationTurns).toBe(12);
  });
});
