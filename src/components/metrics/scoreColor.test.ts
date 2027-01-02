import { describe, it, expect } from "vitest";
import { scoreColor } from "./scoreColor";

const CSS_TOKEN_COLOR = /^(var\(--[a-z-]+\)|color-mix\(in srgb, .+\))$/;

describe("scoreColor", () => {
  it("returns a theme CSS custom property token with no raw hex literals", () => {
    const color = scoreColor(72);
    expect(color).toMatch(CSS_TOKEN_COLOR);
    expect(color).not.toMatch(/#[0-9a-f]{3,8}/i);
  });

  it("maps high scores and low scores to distinct colors", () => {
    expect(scoreColor(95)).not.toEqual(scoreColor(10));
  });

  it("produces distinct colors across the tier boundaries", () => {
    const tiers = [95, 80, 60, 45, 25, 5].map(scoreColor);
    expect(new Set(tiers).size).toBeGreaterThanOrEqual(5);
    for (const color of tiers) {
      expect(color).toMatch(CSS_TOKEN_COLOR);
      expect(color).not.toMatch(/#[0-9a-f]{3,8}/i);
    }
  });

  it("clamps out-of-range scores without throwing", () => {
    expect(scoreColor(-20)).toBe("var(--error)");
    expect(scoreColor(150)).toMatch(CSS_TOKEN_COLOR);
  });
});
