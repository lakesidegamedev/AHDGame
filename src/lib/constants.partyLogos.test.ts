import { existsSync } from "node:fs";
import path from "node:path";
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
import { auParties } from "./countries/au/data/auParties";
import { frParties } from "./countries/fr/data/frParties";
import { inParties } from "./countries/in/data/inParties";
import { irParties } from "./countries/ir/data/irParties";
import { itParties } from "./countries/it/data/itParties";
import { krParties } from "./countries/kr/data/krParties";
import { mxParties } from "./countries/mx/data/mxParties";
import { ngParties } from "./countries/ng/data/ngParties";
import { saParties } from "./countries/sa/data/saParties";
import { trParties } from "./countries/tr/data/trParties";
import { twParties } from "./countries/tw/data/twParties";
import { uaParties } from "./countries/ukr/data/uaParties";
import { ukrParties2027 } from "./countries/ukr/data/ukrParties2027";
import { zaParties } from "./countries/za/data/zaParties";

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
  ...auParties,
  ...frParties,
  ...inParties,
  ...irParties,
  ...itParties,
  ...krParties,
  ...mxParties,
  ...ngParties,
  ...saParties,
  ...trParties,
  ...twParties,
  ...uaParties,
  ...ukrParties2027,
  ...zaParties,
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
      const url = PARTY_LOGOS[`${party.countryId}:${party.abbreviation}`];
      if (party.countryId === "US") {
        expect(url.startsWith("/party-logos/") && url.endsWith(".png")).toBe(true);
        expect(existsSync(path.join("public", url))).toBe(true);
      } else {
        expect(
          url.startsWith("https://upload.wikimedia.org/wikipedia/commons/") ||
            url.startsWith("https://upload.wikimedia.org/wikipedia/en/")
        ).toBe(true);
      }
    }
    expect(PARTY_LOGOS["CA:LIB"]).not.toBe(PARTY_LOGOS["US:LIB"]);
    expect(PARTY_LOGOS["CA:GRN"]).not.toBe(PARTY_LOGOS["US:GRN"]);
  });

  it("every local /party-logos/ entry exists on disk under public/", () => {
    const localEntries = Object.entries(PARTY_LOGOS).filter(([, url]) =>
      url.startsWith("/party-logos/")
    );
    expect(localEntries.length).toBeGreaterThan(0);
    const missing = localEntries.filter(([, url]) => !existsSync(path.join("public", url)));
    expect(missing).toEqual([]);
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
