import { afterEach, describe, expect, it } from "vitest";
import {
  isNewYearHolidayWindow,
  isWinterHolidaySeason,
  newYearCelebrationYear,
  setSeasonalEffectsEnabled,
  SEASONAL_EFFECTS_STORAGE_KEY,
} from "./holidaySeason";

describe("isWinterHolidaySeason", () => {
  it("is active from December 1 through January 6", () => {
    expect(isWinterHolidaySeason(new Date(2026, 11, 1))).toBe(true);
    expect(isWinterHolidaySeason(new Date(2026, 11, 17))).toBe(true);
    expect(isWinterHolidaySeason(new Date(2026, 11, 25))).toBe(true);
    expect(isWinterHolidaySeason(new Date(2026, 11, 31))).toBe(true);
    expect(isWinterHolidaySeason(new Date(2027, 0, 1))).toBe(true);
    expect(isWinterHolidaySeason(new Date(2027, 0, 6))).toBe(true);
  });

  it("is inactive outside the December 1 to January 6 window", () => {
    expect(isWinterHolidaySeason(new Date(2026, 10, 30))).toBe(false);
    expect(isWinterHolidaySeason(new Date(2027, 0, 7))).toBe(false);
    expect(isWinterHolidaySeason(new Date(2026, 6, 4))).toBe(false);
  });
});

describe("New Year holiday window", () => {
  it("is active from December 31 through January 2", () => {
    expect(isNewYearHolidayWindow(new Date(2026, 11, 30))).toBe(false);
    expect(isNewYearHolidayWindow(new Date(2026, 11, 31))).toBe(true);
    expect(isNewYearHolidayWindow(new Date(2027, 0, 1))).toBe(true);
    expect(isNewYearHolidayWindow(new Date(2027, 0, 2))).toBe(true);
    expect(isNewYearHolidayWindow(new Date(2027, 0, 3))).toBe(false);
  });

  it("celebrates the upcoming year on Dec 31 and current year on Jan 1-2", () => {
    expect(newYearCelebrationYear(new Date(2026, 11, 31))).toBe(2027);
    expect(newYearCelebrationYear(new Date(2027, 0, 1))).toBe(2027);
    expect(newYearCelebrationYear(new Date(2027, 0, 2))).toBe(2027);
  });
});

describe("seasonal effects storage helper", () => {
  afterEach(() => {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(SEASONAL_EFFECTS_STORAGE_KEY);
    }
  });

  it("persists on/off toggle in localStorage safely", () => {
    if (typeof window === "undefined") return;
    setSeasonalEffectsEnabled(false);
    expect(window.localStorage.getItem(SEASONAL_EFFECTS_STORAGE_KEY)).toBe("off");
    setSeasonalEffectsEnabled(true);
    expect(window.localStorage.getItem(SEASONAL_EFFECTS_STORAGE_KEY)).toBe("on");
  });
});
