import { describe, expect, it } from "vitest";
import { isWinterHolidaySeason } from "./holidaySeason";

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
