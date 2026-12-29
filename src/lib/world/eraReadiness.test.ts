import { describe, expect, it } from "vitest";
import { SHIPPING_PRESETS } from "@/lib/world/eraRoster";
import {
  CORE_COUNTRIES,
  COUNTRY_START_PARTS,
  countryStartStatus,
  ERA_START_REPORT,
  eraReadiness,
} from "./eraReadiness";

describe("era readiness", () => {
  it("covers every shipping era and every core country in it", () => {
    expect(Object.keys(ERA_START_REPORT).sort()).toEqual([...SHIPPING_PRESETS].sort());
    for (const preset of SHIPPING_PRESETS) {
      const entry = ERA_START_REPORT[preset];
      if (!entry.starts) {
        expect(entry.error, `${preset} must say why it does not start`).toBeTruthy();
        continue;
      }
      expect(Object.keys(entry.countries).sort(), preset).toEqual([...CORE_COUNTRIES].sort());
    }
  });

  it("calls 1979 and 2027 ready and keeps every unfinished era closed", () => {
    expect(eraReadiness("2027-default")).toEqual({
      ready: true,
      readyCountries: 20,
      reason: null,
    });
    expect(eraReadiness("1999-default").ready).toBe(false);
    expect(eraReadiness("1979-default")).toMatchObject({ ready: true, readyCountries: 20 });
    expect(eraReadiness("1991-default").reason).toContain("of 20 core countries");
    expect(eraReadiness("2019-no-parties").ready).toBe(false);
    expect(eraReadiness("empty").ready).toBe(true);
  });

  it("counts a country that is absent from the report as unfinished", () => {
    const countries = { ...ERA_START_REPORT["2027-default"].countries };
    delete countries.MX;
    const entries = {
      ...ERA_START_REPORT,
      "2027-default": { starts: true, countries },
    };
    expect(eraReadiness("2027-default", entries)).toMatchObject({
      ready: false,
      readyCountries: 19,
    });
  });

  it("separates ready, partly built and not built", () => {
    expect(countryStartStatus([])).toBe("ready");
    expect(countryStartStatus(["partyBranches"])).toBe("partly built");
    expect(countryStartStatus(COUNTRY_START_PARTS)).toBe("not built");
  });
});
