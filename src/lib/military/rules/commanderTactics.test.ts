import { describe, expect, it } from "vitest";
import { reconUncertaintyBand, resolveTacticMatchup } from "./commanderTactics";

describe("commanderTactics rules", () => {
  it("keeps standard vs standard completely neutral", () => {
    const out = resolveTacticMatchup("standard", "standard", 0, 0);
    expect(out.attackerMult).toBe(1);
    expect(out.defenderMult).toBe(1);
  });

  it("applies rock-paper-scissors counters bounded within [0.88, 1.14]", () => {
    const blunted = resolveTacticMatchup("armored_breakthrough", "defense_in_depth", 0, 0);
    expect(blunted.attackerMult).toBeLessThan(1);
    expect(blunted.defenderMult).toBeGreaterThan(1);
    expect(blunted.note).toContain("Defense in Depth");

    const countered = resolveTacticMatchup("air_land_blitz", "attrition_barrage", 2, 0);
    expect(countered.attackerMult).toBeCloseTo(1.14, 3);
    expect(countered.defenderMult).toBeGreaterThanOrEqual(0.88);
  });

  it("narrows forecast uncertainty band as recon rises", () => {
    expect(reconUncertaintyBand(0)).toBe(14);
    expect(reconUncertaintyBand(1)).toBe(9);
    expect(reconUncertaintyBand(2)).toBe(4);
  });
});
