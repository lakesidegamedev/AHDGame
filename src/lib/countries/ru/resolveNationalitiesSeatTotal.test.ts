import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { resolveNationalitiesSeatTotal } from "./resolveNationalitiesSeatTotal";

describe("Soviet republic administrative seat capacity", () => {
  it("only provides 25 seats for a republic in a marked Cold War world", async () => {
    const mem = createInMemoryDb();
    mem.seed("countryGameStates", [{ _id: "RU" }]);
    const db = mem as unknown as Db;
    expect(await resolveNationalitiesSeatTotal(db, "SU_UKR", "1953-default")).toBeNull();
    mem.collection("countryGameStates").docs[0].ruColdWarRepublicRegions = true;
    for (const id of ["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"]) {
      expect(await resolveNationalitiesSeatTotal(db, id, "1953-default")).toBe(25);
      expect(await resolveNationalitiesSeatTotal(db, id, "1979-default")).toBe(25);
    }
    expect(await resolveNationalitiesSeatTotal(db, "SU_UNKNOWN", "1953-default")).toBeNull();
    expect(await resolveNationalitiesSeatTotal(db, "SU_UKR", "1991-default")).toBeNull();
  });
});
