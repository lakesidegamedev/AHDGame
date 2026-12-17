import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { activeForeignOperationsRestrictions, foreignOperationsRestrictionId } from "./store";

describe("foreign operation restriction storage", () => {
  it("loads only the active host and industry using their stable identity", async () => {
    const db = createInMemoryDb();
    const corporationId = new ObjectId();
    const createdBy = new ObjectId();
    const row = (
      hostCountryId: "US" | "UK",
      sectorType: "energy" | "retail",
      expiresTurn?: number
    ) => ({
      _id: foreignOperationsRestrictionId(hostCountryId, sectorType, corporationId),
      hostCountryId,
      sectorType,
      corporationId,
      createdBy,
      createdTurn: 1,
      ...(expiresTurn === undefined ? {} : { expiresTurn }),
    });
    const active = row("US", "energy", 11);
    db.seed("foreignOperationsRestrictions", [active, row("US", "retail"), row("UK", "energy")]);
    const load = (currentTurn: number) =>
      activeForeignOperationsRestrictions(db as unknown as Db, {
        hostCountryId: "US",
        sectorType: "energy",
        currentTurn,
      });
    expect(await load(10)).toEqual([active]);
    expect(await load(11)).toEqual([]);
  });
});
