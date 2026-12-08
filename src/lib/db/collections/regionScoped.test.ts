import { describe, expect, it } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { REGION_SCOPED_COLLECTIONS } from "@/lib/referendum/transfer/regionScopedCollections";
import { SECEDE_FANOUT } from "@/lib/referendum/secede/fanoutPolicy";
import { regionScopedCollection } from "./regionScoped";

const collections = [
  ...new Set([
    ...REGION_SCOPED_COLLECTIONS.map((scope) => scope.collection),
    ...SECEDE_FANOUT.map((scope) => scope.collection),
    "statePartyOrg" as const,
    "seats" as const,
  ]),
];

describe("regional collection handles", () => {
  it.each(collections)("opens %s on the supplied mock database", async (name) => {
    const db = createMockDb();
    const handle = regionScopedCollection(db, name);
    expect(db.collection).toHaveBeenCalledExactlyOnceWith(name);
    expect(handle).toBe(db.collectionMocks[name]);

    const filter = { countryId: "UK" };
    await handle.findOne(filter, { projection: { _id: 1 } });
    expect(db.collectionMocks[name].findOne).toHaveBeenCalledExactlyOnceWith(filter, {
      projection: { _id: 1 },
    });
  });
});
