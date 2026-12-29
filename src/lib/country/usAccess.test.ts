import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { seedCountryGameStates } from "@/lib/admin/seed/seedCountryGameStates";
import {
  getAllCountryAccess,
  getEnabledCountryIdsFromDb,
  getSimulatedCountryIds,
} from "@/lib/countryAccess";
import { getCountryTier } from "./countryTier";

async function seeded(...presets: Array<[string, number]>): Promise<Db> {
  const db = createInMemoryDb() as unknown as Db;
  for (const [preset, year] of presets) await seedCountryGameStates(db, preset, year);
  return db;
}

describe("whether players may join the United States", () => {
  it("is closed in 1953 but still fully simulated", async () => {
    const db = await seeded(["1953-default", 1953]);
    expect((await getAllCountryAccess(db)).US).toMatchObject({
      enabledForPlayers: false,
      registered: true,
    });
    const open = await getEnabledCountryIdsFromDb(db);
    expect(open).not.toContain("US");
    expect(open).not.toContain("PL");
    expect(open).toEqual(expect.arrayContaining(["UK", "FR", "DE", "IT", "RU", "TR", "DD"]));
    expect(await getSimulatedCountryIds(db)).toContain("US");
    expect(await getCountryTier(db, "US")).toBe("npp");
  });

  it("opens again when the world moves to an era that offers it", async () => {
    const db = await seeded(["1953-default", 1953], ["2027-default", 2027]);
    expect((await getAllCountryAccess(db)).US.enabledForPlayers).toBe(true);
    expect(await getCountryTier(db, "US")).toBe("player");
  });
});
