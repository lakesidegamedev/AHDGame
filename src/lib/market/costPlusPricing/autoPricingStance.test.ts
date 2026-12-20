import { describe, expect, it } from "vitest";
import {
  AUTO_PRICING_STANCES,
  AUTO_PRICING_STANCE_SPECS,
  isAutoPricingStance,
  resolveAutoPricingTargetMarkup,
} from "./autoPricingStance";

describe("autoPricingStance", () => {
  it("resolves distinct target markups for balanced, undercut, and margin stances", () => {
    expect(resolveAutoPricingTargetMarkup("balanced")).toBe(0);
    expect(resolveAutoPricingTargetMarkup("undercut")).toBe(-0.08);
    expect(resolveAutoPricingTargetMarkup("margin")).toBe(0.15);
    expect(resolveAutoPricingTargetMarkup(null)).toBe(0);
    expect(resolveAutoPricingTargetMarkup(undefined)).toBe(0);
  });

  it("validates stance ids and exposes plain-English specs", () => {
    for (const s of AUTO_PRICING_STANCES) {
      expect(isAutoPricingStance(s)).toBe(true);
      expect(AUTO_PRICING_STANCE_SPECS[s].label.length).toBeGreaterThan(3);
      expect(AUTO_PRICING_STANCE_SPECS[s].description.length).toBeGreaterThan(10);
    }
    expect(isAutoPricingStance("invalid")).toBe(false);
  });
});
