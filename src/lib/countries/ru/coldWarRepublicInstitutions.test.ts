import { describe, expect, it } from "vitest";
import { getCountryConfig, getCountryConfigForRuntime } from "@/lib/constants/countries";

describe("Soviet republic world institutions", () => {
  it.each([
    ["1953-default", 708, 640],
    ["1979-default", 607, 615],
  ] as const)("uses complete chambers only when marked for %s", (preset, seats, upper) => {
    const old = getCountryConfig("RU", preset);
    expect(getCountryConfigForRuntime("RU", preset, null)).toEqual(old);
    const current = getCountryConfigForRuntime("RU", preset, { ruColdWarRepublicRegions: true });
    expect(current.legislature.lowerChamber.seats).toBe(seats);
    expect(current.legislature.upperChamber?.seats).toBe(upper);
    expect(current.coalitionThreshold).toBe(Math.floor(seats / 2) + 1);
  });
  it("does not alter another era or country", () => {
    expect(
      getCountryConfigForRuntime("RU", "1991-default", { ruColdWarRepublicRegions: true })
    ).toEqual(getCountryConfig("RU", "1991-default"));
    expect(
      getCountryConfigForRuntime("UK", "1953-default", { ruColdWarRepublicRegions: true })
    ).toEqual(getCountryConfig("UK", "1953-default"));
  });
});
