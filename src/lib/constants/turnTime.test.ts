import { describe, expect, it } from "vitest";
import {
  DRAFT_SEED_PRESET_IDS,
  SEED_PRESET_IDS,
  STARTING_YEAR,
  getStartingYearForPreset,
  isDraftSeedPreset,
} from "./turnTime";
import { getCycleAnchors } from "@/lib/elections/cycleAnchorContext";

describe("getStartingYearForPreset", () => {
  it("every era preset returns its own starting year", () => {
    // Regression: 1999/2007/2023 were missing branches and fell through to
    // 2019, which desynced GameState.startingYear from the preset era and
    // corrupted every cycle-anchor computation for those worlds.
    expect(getStartingYearForPreset("1953-default")).toBe(1953);
    expect(getStartingYearForPreset("1979-default")).toBe(1979);
    expect(getStartingYearForPreset("1991-default")).toBe(1991);
    expect(getStartingYearForPreset("1999-default")).toBe(1999);
    expect(getStartingYearForPreset("2007-default")).toBe(2007);
    expect(getStartingYearForPreset("2019-default")).toBe(2019);
    expect(getStartingYearForPreset("2023-default")).toBe(2023);
  });

  it("publishes the 2027 preset with its own calendar", () => {
    expect(getStartingYearForPreset("2027-default")).toBe(2027);
    expect(SEED_PRESET_IDS).toContain("2027-default");
    expect(DRAFT_SEED_PRESET_IDS).not.toContain("2027-default");
    expect(isDraftSeedPreset("2027-default")).toBe(false);
    expect(isDraftSeedPreset("2023-default")).toBe(false);
  });

  it("1991-default → 1991", () => {
    expect(getStartingYearForPreset("1991-default")).toBe(1991);
  });

  it("2019-default → STARTING_YEAR (2019)", () => {
    expect(getStartingYearForPreset("2019-default")).toBe(STARTING_YEAR);
    expect(getStartingYearForPreset("2019-default")).toBe(2019);
  });

  it("1999-default cycle anchors are positive", () => {
    const anchors = getCycleAnchors({
      startingYear: getStartingYearForPreset("1999-default"),
      preset: "1999-default",
    });
    for (const [key, turn] of Object.entries(anchors)) {
      if (turn == null) continue;
      expect(turn, key).toBeGreaterThan(0);
    }
  });

  it("2007-default has no election anchors to borrow", () => {
    expect(() =>
      getCycleAnchors({
        startingYear: getStartingYearForPreset("2007-default"),
        preset: "2007-default",
      })
    ).toThrow(/electionAnchors/);
  });

  it("2027-default cycle anchors are positive", () => {
    const anchors = getCycleAnchors({
      startingYear: getStartingYearForPreset("2027-default"),
      preset: "2027-default",
    });
    for (const [key, turn] of Object.entries(anchors)) {
      if (turn == null) continue;
      expect(turn, key).toBeGreaterThan(0);
    }
  });

  it("empty preset falls back to STARTING_YEAR", () => {
    expect(getStartingYearForPreset("empty")).toBe(STARTING_YEAR);
  });

  it("2019-no-parties falls back to STARTING_YEAR", () => {
    expect(getStartingYearForPreset("2019-no-parties")).toBe(STARTING_YEAR);
  });

  it("unknown preset id falls back to STARTING_YEAR (safe default)", () => {
    expect(getStartingYearForPreset("nonexistent-foo")).toBe(STARTING_YEAR);
  });
});
