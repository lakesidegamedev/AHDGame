import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { controlGroupRootByCorpId } from "@/lib/corporations/groups/controlGroups";
import { loadGroupNationalShares } from "./groupNationalShares";

const ids = Object.fromEntries(
  ["top", "parent", "sub", "deep", "minority", "rival"].map((name) => [name, new ObjectId()])
);
const share: Record<string, number> = {
  [String(ids.top)]: 1,
  [String(ids.parent)]: 30,
  [String(ids.sub)]: 20,
  [String(ids.deep)]: 4,
  [String(ids.minority)]: 15,
  [String(ids.rival)]: 30,
};
vi.mock("@/lib/corporations/marketShare", () => ({
  fetchCorporationNationalSectorSharesByCountry: async (
    _db: unknown,
    input: { corporationId: ObjectId }
  ) => new Map([["US", share[String(input.corporationId)] ?? 0]]),
}));

const owned = (owner: string, shares: number) => ({
  totalShares: 100,
  shareholders: [{ corporationId: ids[owner], shares }, { shares: 100 - shares }],
});
const corps = [
  { _id: ids.top, totalShares: 100, shareholders: [] },
  { _id: ids.parent, ...owned("top", 60) },
  { _id: ids.sub, ...owned("parent", 80) },
  { _id: ids.deep, ...owned("sub", 51) },
  { _id: ids.minority, ...owned("parent", 40) },
  { _id: ids.rival, totalShares: 100, shareholders: [] },
];

async function sharesSeenBy(name: string) {
  const db = createInMemoryDb() as unknown as Db;
  await db.collection("corporations").insertMany(corps as never);
  await db.collection("states").insertOne({ _id: "TX", countryId: "US" } as never);
  const sectors = [{ _id: "s1", stateId: "TX", sectorType: "tech" }];
  const shares = await loadGroupNationalShares(db, ids[name], sectors as never);
  return shares.get("s1");
}

describe("loadGroupNationalShares", () => {
  it("adds the whole chain of control from any company inside it", async () => {
    for (const name of ["top", "parent", "sub", "deep"]) expect(await sharesSeenBy(name)).toBe(55);
  });

  it("leaves minority stakes and rivals on their own", async () => {
    expect(await sharesSeenBy("minority")).toBe(15);
    expect(await sharesSeenBy("rival")).toBe(30);
  });

  it("finds the same group the turn charges", () => {
    const roots = controlGroupRootByCorpId(corps as never);
    const inGroup = corps.filter((c) => roots.get(String(c._id)) === String(ids.top));
    expect(inGroup.reduce((sum, c) => sum + share[String(c._id)], 0)).toBe(55);
  });
});
