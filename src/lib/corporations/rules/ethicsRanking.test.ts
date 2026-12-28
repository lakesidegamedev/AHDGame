import { describe, expect, it } from "vitest";
import { computeCorporateEthicsScore } from "./ethicsRanking";

const clean = {
  hasAntitrustCase: false,
  hasDivestitureOrder: false,
  loanDefaults: 0,
  licenceActions: [],
};

describe("corporate conduct score", () => {
  it("starts a company with no record at the baseline", () => {
    expect(computeCorporateEthicsScore(clean)).toEqual({ score: 75, tier: "sound", factors: [] });
  });

  it("lists factors that add up to the score", () => {
    const result = computeCorporateEthicsScore({
      boardReputation: 30,
      hasAntitrustCase: true,
      hasDivestitureOrder: false,
      loanDefaults: 2,
      licenceActions: ["sanctions", "commercial"],
    });
    expect(result.factors).toEqual([
      { label: "Board reputation", points: -8 },
      { label: "Open competition case", points: -10 },
      { label: "Defaulted bank loans", points: -20 },
      { label: "Foreign licence actions", points: -7 },
    ]);
    expect(result.score).toBe(30);
    expect(result.tier).toBe("predatory");
  });

  it("does not blame a company for a ban signed for commercial reasons", () => {
    expect(
      computeCorporateEthicsScore({ ...clean, licenceActions: ["commercial", "commercial"] }).score
    ).toBe(75);
  });
});
