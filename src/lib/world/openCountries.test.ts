import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { seedCountryGameStates } from "@/lib/admin/seed/seedCountryGameStates";
import { getEnabledCountryIdsFromDb, getSimulatedCountryIds } from "@/lib/countryAccess";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { openableCountries, resolveOpenCountries } from "./openCountries";
import type { RegionMode } from "./rp/rpModeManifest";

async function openIn(preset: string, requested?: string[], regionMode: RegionMode = "full") {
  const db = createInMemoryDb() as unknown as Db;
  await seedCountryGameStates(db, preset, Number(preset.slice(0, 4)), undefined, {
    regionMode,
    openCountries: resolveOpenCountries(preset, regionMode, requested),
  });
  return { db, open: [...(await getEnabledCountryIdsFromDb(db))].sort() };
}

describe("choosing a world's open countries when it starts", () => {
  it("starts the same era with whichever countries are asked for", async () => {
    expect((await openIn("1953-default", ["us", "uk", "dd", "ru"])).open).toEqual([
      "DD",
      "RU",
      "UK",
      "US",
    ]);
    expect((await openIn("1953-default", ["FR", "CN"])).open).toEqual(["CN", "FR"]);
  });

  it("uses the era's own list when none is given", async () => {
    const defaults = openableCountries("1953-default").filter((country) => country.openByDefault);
    expect((await openIn("1953-default")).open).toEqual(defaults.map(({ id }) => id).sort());
  });

  it("keeps running the countries it closes", async () => {
    const { db, open } = await openIn("2027-default", ["UK"], "rp");
    expect(open).toEqual(["UK"]);
    expect(await getSimulatedCountryIds(db)).toEqual(expect.arrayContaining(["US", "FR", "JP"]));
  });

  it("refuses a country the era cannot run, and an empty list", () => {
    expect(() => resolveOpenCountries("1953-default", "full", ["JP"])).toThrow("Not finished");
    expect(() => resolveOpenCountries("1953-default", "full", ["ZA"])).toThrow("ZA cannot");
    expect(() => resolveOpenCountries("1953-default", "full", [])).toThrow("at least one");
  });
});
