import { describe, expect, it } from "vitest";
import {
  assignGeneralToFront,
  shiftAllFronts,
  suggestFronts,
  type TheaterFront,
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

describe("front plan", () => {
  const regions = ["A", "B", "C", "D", "E", "F", "G"].map((id) => ({ id, name: `Region ${id}` }));

  it("covers every region once and never overfills a front", () => {
    for (const count of [1, 2, 3, 5]) {
      const fronts = suggestFronts(regions, count);
      expect(fronts.flatMap((f) => f.regionIds).sort()).toEqual(regions.map((r) => r.id));
      expect(fronts.every((f) => f.regionIds.length <= 5 && f.regionIds.length > 0)).toBe(true);
    }
    expect(suggestFronts([], 3)).toEqual([]);
  });

  it("moves a general instead of cloning them, and leaves the enemy's orders alone", () => {
    const base = { terrain: "plains", weight: 0.5, control: 0, regionIds: ["A"] };
    const start: TheaterFront[] = [
      {
        ...base,
        id: "n",
        name: "North",
        assignedGeneralIds: { A: ["g"], B: ["e"] },
        frontOrders: { A: { g: "spearhead" }, B: { e: "pin_flank" } },
      },
      { ...base, id: "s", name: "South", regionIds: ["B"] },
    ];
    const next = assignGeneralToFront(start, {
      side: "A",
      frontId: "s",
      generalId: "g",
      order: "hold_fortify",
    });
    expect(next[0].assignedGeneralIds).toEqual({ A: [], B: ["e"] });
    expect(next[0].frontOrders).toEqual({ A: {}, B: { e: "pin_flank" } });
    expect(next[1].frontOrders?.A).toEqual({ g: "hold_fortify" });
  });

  it("keeps the fronts and the war total equal when an offensive names no front", () => {
    const fronts = [
      { id: "n", name: "N", regionIds: ["A"], terrain: "plains", weight: 0.25, control: 98 },
      { id: "s", name: "S", regionIds: ["B"], terrain: "plains", weight: 0.75, control: 10 },
    ];
    const moved = shiftAllFronts(fronts, 5, true);
    expect(moved.map((f) => f.control)).toEqual([100, 15]);
    expect(weightedConflictControl(moved)).toBe(36.25);
  });
});
