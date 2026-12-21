import { describe, expect, it } from "vitest";
import { computeUnfairMapBacklash, isUnfairMapBacklashEligibleType } from "./unfairMapBacklash";

describe("unfairMapBacklash", () => {
  it("identifies state congressional and executive election types as eligible", () => {
    expect(isUnfairMapBacklashEligibleType("house")).toBe(true);
    expect(isUnfairMapBacklashEligibleType("governor")).toBe(true);
    expect(isUnfairMapBacklashEligibleType("stateSenate")).toBe(true);
    expect(isUnfairMapBacklashEligibleType("president")).toBe(false);
  });

  it("returns neutral map when efficiency gap stays within ceiling or drawer is unknown", () => {
    expect(
      computeUnfairMapBacklash({
        efficiencyGap: 0.1,
        ceiling: 0.12,
        drawnByParty: "1",
        partyIdsInRace: new Set(["1", "2"]),
      }).size
    ).toBe(0);
    expect(
      computeUnfairMapBacklash({
        efficiencyGap: 0.25,
        ceiling: 0.12,
        drawnByParty: null,
        partyIdsInRace: new Set(["1", "2"]),
      }).size
    ).toBe(0);
  });

  it("boosts opposition parties while keeping the map-drawing party neutral", () => {
    const out = computeUnfairMapBacklash({
      efficiencyGap: 0.24,
      ceiling: 0.12,
      drawnByParty: "1",
      partyIdsInRace: new Set(["1", "2", "7"]),
    });
    expect(out.has("1")).toBe(false);
    expect(out.get("2")).toBeCloseTo(1.06, 10);
    expect(out.get("7")).toBeCloseTo(1.06, 10);
  });
});
