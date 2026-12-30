import { describe, it, expect } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { isLegislationFrozen } from "./legislationFreeze";

function world() {
  const mem = createInMemoryDb();
  mem.seed("gameState", [{ _id: "current", preset: "2027-default", currentTurn: 100 }]);
  mem.seed("governmentFormations", [{ _id: "CA", countryId: "CA", status: "pending" }]);
  return { mem, db: mem as unknown as Db };
}

describe("isLegislationFrozen", () => {
  it("freezes a parliamentary country whose government is still forming", async () => {
    const { db } = world();
    expect(await isLegislationFrozen(db, "CA")).toBe(true);
  });

  it("does not freeze a country that has reformed to a presidential republic", async () => {
    const { mem, db } = world();
    mem.seed("countryState", [{ _id: "CA", countryId: "CA", governmentType: "presidential" }]);
    expect(await isLegislationFrozen(db, "CA")).toBe(false);
  });

  it("never freezes a presidential country with no pending formation", async () => {
    const { db } = world();
    expect(await isLegislationFrozen(db, "US")).toBe(false);
  });

  it("does not freeze a formed parliamentary government", async () => {
    const { mem, db } = world();
    await mem
      .collection("governmentFormations")
      .updateOne({ _id: "CA" }, { $set: { status: "formed" } });
    expect(await isLegislationFrozen(db, "CA")).toBe(false);
  });
});
