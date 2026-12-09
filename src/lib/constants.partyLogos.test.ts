import { describe, expect, it } from "vitest";
import { PARTY_LOGOS } from "./constants";
import { politicalParties as usParties } from "./seeds/reference/politicalParties";
import { ukParties } from "./countries/uk/data/ukParties";
import { deParties } from "./countries/de/data/deParties";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { brParties } from "./countries/br/data/brParties";
import { ieParties } from "./countries/ie/data/ieParties";
import { cnParties } from "./countries/cn/data/cnParties";
import { ruParties } from "./countries/ru/data/ruParties";
import { ddParties } from "./countries/dd/data/ddParties";
import { caParties } from "./countries/ca/data/caParties";

const ALL_SEEDS = [
  ...usParties,
  ...ukParties,
  ...deParties,
  ...jpParties,
  ...brParties,
  ...ieParties,
  ...cnParties,
  ...ruParties,
  ...ddParties,
  ...caParties,
];

describe("PARTY_LOGOS keying", () => {
  it("covers every US and Canadian 2027 default with a country-specific real logo", () => {
    const defaults = [...usParties, ...caParties].filter(
      (party) =>
        party.isDefault &&
        // An invented regional party has no real-world logo to point at.
        party.abbreviation !== "ASP" &&
        party.abbreviation !== "LSI" &&
        party.abbreviation !== "BFI" &&
        party.abbreviation !== "NEI" &&
        (!party.validForPresets || party.validForPresets.includes("2027-default"))
    );
    expect(defaults).toHaveLength(9);
    for (const party of defaults) {
      expect(PARTY_LOGOS[`${party.countryId}:${party.abbreviation}`]).toMatch(
        /^https:\/\/upload\.wikimedia\.org\/wikipedia\/(commons|en)\//
      );
    }
    expect(PARTY_LOGOS["CA:LIB"]).not.toBe(PARTY_LOGOS["US:LIB"]);
    expect(PARTY_LOGOS["CA:GRN"]).not.toBe(PARTY_LOGOS["US:GRN"]);
  });

  it("every key resolves to a seeded (country, abbreviation) pair", () => {
    // Logos are looked up by `${country}:${abbreviation}` so they stay
    // stable across reset presets (sequentialId shifts when 2019-only or
    // 1991-only seeds are filtered out — see deParties PDS=6/Linke=6).
    const seededKeys = new Set(ALL_SEEDS.map((seed) => `${seed.countryId}:${seed.abbreviation}`));
    const orphanedKeys = Object.keys(PARTY_LOGOS).filter((key) => !seededKeys.has(key));
    expect(orphanedKeys).toEqual([]);
  });

  it("never re-introduces sequentialId-shaped keys", () => {
    // `${country}:${number}` was the legacy keying scheme that caused
    // preset-specific defaults to inherit each other's logos on fresh
    // 1991 boots. Guard against accidental regressions.
    const numericKeys = Object.keys(PARTY_LOGOS).filter((key) => /:\d+$/.test(key));
    expect(numericKeys).toEqual([]);
  });
});
