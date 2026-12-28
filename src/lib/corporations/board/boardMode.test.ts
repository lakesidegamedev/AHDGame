import { describe, expect, it } from "vitest";
import { boardModeEffects, boardSeatsForMode, resolveBoardMode } from "./boardMode";

describe("boardMode", () => {
  it("defaults unknown values to simplified", () => {
    expect(resolveBoardMode(undefined)).toBe("simplified");
    expect(resolveBoardMode("other")).toBe("simplified");
    expect(resolveBoardMode("none")).toBe("none");
    expect(resolveBoardMode("full")).toBe("full");
  });

  it("assigns seat counts by mode", () => {
    expect(boardSeatsForMode("none", 1_000_000)).toBe(0);
    expect(boardSeatsForMode("simplified", 1_000_000)).toBe(3);
    expect(boardSeatsForMode("full", 100_000)).toBe(3);
    expect(boardSeatsForMode("full", 500_000)).toBe(5);
  });

  it("gives public corps a slight buff for full and slight nerf plus risk for none", () => {
    expect(boardModeEffects({ mode: "full", isPublic: true })).toMatchObject({
      trustModifier: 0.03,
      regulatoryRiskPct: 0,
    });
    expect(boardModeEffects({ mode: "none", isPublic: true })).toMatchObject({
      trustModifier: -0.03,
      regulatoryRiskPct: 8,
    });
    expect(boardModeEffects({ mode: "none", isPublic: false })).toMatchObject({
      trustModifier: 0,
      regulatoryRiskPct: 0,
    });
  });
});
