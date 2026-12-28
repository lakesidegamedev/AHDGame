import { describe, expect, it } from "vitest";
import { getPresetSeats } from "@/lib/seats/rules/historicalSeats";
import { seatsForCountry } from "@/lib/constants/presetSeatGroups";
import { backgroundCountriesFor } from "@/lib/world/eraRoster";
import { getPresetEnablementTier, getPresetEnablementCountries } from "./seedCountryGameStates";

/** Bootstrap gating for the 2027 background tier (#5702), at unit level. */
describe("2027 background countries at bootstrap", () => {
  it("seats every country in 2027-default now that all 8 EU countries and AR are promoted", () => {
    const seats = getPresetSeats("2027-default");
    expect(backgroundCountriesFor("2027-default")).toEqual([]);
    const full = [
      "US",
      "CA",
      "UK",
      "JP",
      "DE",
      "CN",
      "RU",
      "FR",
      "BR",
      "UKR",
      "PL",
      "TR",
      "IT",
      "SE",
      "NG",
      "IN",
      "AU",
      "KR",
      "TW",
      "SA",
      "IR",
      "MX",
      "ZA",
      "IE",
      "HU",
      "RO",
      "BG",
      "ES",
      "AT",
      "FI",
      "GR",
      "AR",
    ] as const;
    const expected = full.reduce((n, id) => n + seatsForCountry("2027-default", id).length, 0);
    expect(seats).toHaveLength(expected);
  });

  it("keeps background countries registered and seeded as countries", () => {
    const countries = getPresetEnablementCountries("2027-default") ?? [];
    for (const countryId of backgroundCountriesFor("2027-default")) {
      expect(countries, countryId).toContain(countryId);
      expect(getPresetEnablementTier("2027-default", countryId)).toEqual({
        enabledForPlayers: false,
        economyPreview: false,
        status: "beta",
      });
    }
  });

  it("does not change seating for a preset without background countries", () => {
    const seats = getPresetSeats("2019-default");
    expect(seats.length).toBeGreaterThan(0);
    for (const countryId of ["US", "UK", "JP"] as const) {
      for (const seat of seatsForCountry("2019-default", countryId)) expect(seats).toContain(seat);
    }
  });
});
