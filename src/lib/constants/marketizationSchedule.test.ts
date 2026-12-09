import { describe, expect, it } from "vitest";
import { scheduledMarketizationLevel } from "@/lib/economy/rules/commandEconomy";
import { MARKETIZATION_SCHEDULE } from "./marketizationSchedule";

describe("marketizationSchedule", () => {
  it("drives the marketization rule at each step's final year", () => {
    for (const [countryId, steps] of Object.entries(MARKETIZATION_SCHEDULE)) {
      for (const { throughYear, level } of steps ?? []) {
        expect(scheduledMarketizationLevel(countryId, throughYear)).toBe(level);
      }
    }
  });

  it("keeps a step for every country that is still planned in 1953", () => {
    for (const countryId of ["RU", "CN", "DD", "PL", "HU", "CS", "BG", "RO", "YU"] as const) {
      expect(MARKETIZATION_SCHEDULE[countryId]?.length).toBeGreaterThan(0);
    }
  });
});
