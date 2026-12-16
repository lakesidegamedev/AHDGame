import { describe, expect, it } from "vitest";
import {
  clampCrisisInteractionInflationDelta,
  clampCrisisTurnInflationDelta,
} from "./inflationShock";

describe("crisis direct inflation shock caps", () => {
  it("passes small per-turn deltas through and caps oversized positive/negative shocks at +/-0.50 pp", () => {
    expect(clampCrisisTurnInflationDelta(0.25)).toBe(0.25);
    expect(clampCrisisTurnInflationDelta(-0.4)).toBe(-0.4);
    expect(clampCrisisTurnInflationDelta(0.9)).toBe(0.5);
    expect(clampCrisisTurnInflationDelta(3.0)).toBe(0.5);
    expect(clampCrisisTurnInflationDelta(-1.8)).toBe(-0.5);
    expect(clampCrisisTurnInflationDelta(0)).toBe(0);
    expect(clampCrisisTurnInflationDelta(Number.NaN)).toBe(0);
    expect(clampCrisisTurnInflationDelta(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("caps one-shot interaction/intent shocks at +/-0.75 pp while preserving fine stance ticks", () => {
    expect(clampCrisisInteractionInflationDelta(0.002)).toBe(0.002);
    expect(clampCrisisInteractionInflationDelta(0.6)).toBe(0.6);
    expect(clampCrisisInteractionInflationDelta(1.5)).toBe(0.75);
    expect(clampCrisisInteractionInflationDelta(3.0)).toBe(0.75);
    expect(clampCrisisInteractionInflationDelta(-2.0)).toBe(-0.75);
    expect(clampCrisisInteractionInflationDelta(Number.NaN)).toBe(0);
  });
});
