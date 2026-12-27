import { describe, it, expect } from "vitest";
import {
  floorCrisisDuration,
  MIN_CRISIS_DURATION_TURNS,
  MIN_INTERACTIVE_RESPONSE_TURNS,
  resolveCrisisDuration,
} from "./crisisDuration";

describe("floorCrisisDuration", () => {
  it("raises short durations to the minimum", () => {
    expect(floorCrisisDuration(3)).toBe(MIN_CRISIS_DURATION_TURNS);
    expect(floorCrisisDuration(8)).toBe(MIN_CRISIS_DURATION_TURNS);
    expect(floorCrisisDuration(23)).toBe(24);
  });

  it("leaves durations at or above the minimum untouched", () => {
    expect(floorCrisisDuration(24)).toBe(24);
    expect(floorCrisisDuration(48)).toBe(48);
  });

  it("passes indefinite (null) duration through unchanged", () => {
    expect(floorCrisisDuration(null)).toBeNull();
  });
});

describe("resolveCrisisDuration", () => {
  it("keeps authored duration for non-interactive crises", () => {
    expect(resolveCrisisDuration(2, { interactive: false })).toBe(2);
    expect(resolveCrisisDuration(6, { interactive: false })).toBe(6);
    expect(resolveCrisisDuration(24, { interactive: false })).toBe(24);
    expect(resolveCrisisDuration(null, { interactive: false })).toBeNull();
  });

  it("enforces at least 24 turns for interactive crises so players have a realistic response window", () => {
    expect(resolveCrisisDuration(3, { interactive: true })).toBe(MIN_INTERACTIVE_RESPONSE_TURNS);
    expect(resolveCrisisDuration(6, { interactive: true })).toBe(MIN_INTERACTIVE_RESPONSE_TURNS);
    expect(resolveCrisisDuration(12, { interactive: true })).toBe(MIN_INTERACTIVE_RESPONSE_TURNS);
    expect(resolveCrisisDuration(48, { interactive: true })).toBe(48);
    expect(resolveCrisisDuration(null, { interactive: true })).toBeNull();
  });
});
