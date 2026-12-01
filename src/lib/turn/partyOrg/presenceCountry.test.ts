import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { checkPartyPresence } from "./presence";

describe("country-scoped state party presence", () => {
  it("does not count a same-numbered party from another country", async () => {
    const memory = createInMemoryDb();
    await memory
      .collection("characters")
      .insertOne({ _id: new ObjectId(), countryId: "DE", homeState: "CA", party: "1" });
    const db = memory as unknown as Db;
    expect(await checkPartyPresence(db, "CA", "1", "US")).toBe(false);
    expect(await checkPartyPresence(db, "CA", "1", "DE")).toBe(true);
  });
  it.each([null, undefined])("counts legacy US membership with country %s", async (countryId) => {
    const memory = createInMemoryDb();
    await memory
      .collection("characters")
      .insertOne({
        _id: new ObjectId(),
        ...(countryId === undefined ? {} : { countryId }),
        homeState: "CA",
        party: "1",
      });
    const db = memory as unknown as Db;
    expect(await checkPartyPresence(db, "CA", "1", "US")).toBe(true);
    expect(await checkPartyPresence(db, "CA", "1", "DE")).toBe(false);
  });
});
