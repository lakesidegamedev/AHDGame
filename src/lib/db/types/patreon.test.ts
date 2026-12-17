import { describe, expect, it } from "vitest";
import {
  canUseProfileBorder,
  isBorderSeasonallyActive,
  resolveVisibleProfileBorder,
} from "./patreon";

const IN_SEASON = new Date(2026, 11, 17);
const OUT_OF_SEASON = new Date(2026, 6, 4);

describe("seasonal and tier-gated profile borders", () => {
  it("allows non-supporters to use free seasonal borders during the winter window", () => {
    expect(
      canUseProfileBorder("winter-evergreen", {
        tier: null,
        isActive: false,
        date: IN_SEASON,
      })
    ).toBe(true);
    expect(
      canUseProfileBorder("frost-glass", {
        tier: null,
        isActive: false,
        date: IN_SEASON,
      })
    ).toBe(true);
    expect(
      canUseProfileBorder("holiday-gold", {
        tier: null,
        isActive: false,
        date: IN_SEASON,
      })
    ).toBe(true);
  });

  it("hides seasonal borders outside December 1 through January 6 for non-admins", () => {
    expect(isBorderSeasonallyActive("winter-evergreen", IN_SEASON)).toBe(true);
    expect(isBorderSeasonallyActive("winter-evergreen", OUT_OF_SEASON)).toBe(false);
    expect(
      resolveVisibleProfileBorder("winter-evergreen", {
        tier: null,
        isActive: false,
        date: OUT_OF_SEASON,
      })
    ).toBeNull();
    expect(
      resolveVisibleProfileBorder("winter-evergreen", {
        tier: null,
        isActive: false,
        isAdmin: true,
        date: OUT_OF_SEASON,
      })
    ).toBe("winter-evergreen");
  });

  it("enforces Supporter, Supporter+, and Champion gates on seasonal borders", () => {
    // Non-supporter blocked from Supporter seasonal border
    expect(
      canUseProfileBorder("holly-velvet", { tier: null, isActive: false, date: IN_SEASON })
    ).toBe(false);

    // Supporter allowed holly-velvet, blocked from Supporter+ twinkle-lights
    expect(
      canUseProfileBorder("holly-velvet", { tier: "supporter", isActive: true, date: IN_SEASON })
    ).toBe(true);
    expect(
      canUseProfileBorder("twinkle-lights", { tier: "supporter", isActive: true, date: IN_SEASON })
    ).toBe(false);

    // Supporter+ allowed twinkle-lights and gilded-wreath, blocked from Champion northern-solstice
    expect(
      canUseProfileBorder("twinkle-lights", {
        tier: "supporter-plus",
        isActive: true,
        date: IN_SEASON,
      })
    ).toBe(true);
    expect(
      canUseProfileBorder("gilded-wreath", {
        tier: "supporter-plus",
        isActive: true,
        date: IN_SEASON,
      })
    ).toBe(true);
    expect(
      canUseProfileBorder("northern-solstice", {
        tier: "supporter-plus",
        isActive: true,
        date: IN_SEASON,
      })
    ).toBe(false);

    // Champion allowed northern-solstice
    expect(
      canUseProfileBorder("northern-solstice", {
        tier: "supporter-plus-plus",
        isActive: true,
        date: IN_SEASON,
      })
    ).toBe(true);
  });
});
