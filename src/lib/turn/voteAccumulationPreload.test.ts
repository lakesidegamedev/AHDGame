import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { Election } from "@/lib/db/types";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { createVoteTurnMemo } from "@/lib/elections/engine/tallyManagement";
import { hydrateVoteTurnMemo } from "./voteAccumulationPreload";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/elections/engine/govCoattail", () => ({
  preloadGovExecutiveApprovals: vi.fn().mockResolvedValue(new Map()),
}));

describe("vote accumulation party preload", () => {
  it("loads all countries once with only enrichment fields and caches empty countries", async () => {
    const db = createMockDb();
    const parties = ["US", "UK"].map((countryId) => ({
      _id: new ObjectId(),
      countryId,
      sequentialId: 1,
      abbreviation: countryId,
      economicPosition: 10,
      socialPosition: 20,
      chairId: new ObjectId(),
      regimeStatus: "approved",
    }));
    db.collection("politicalParties");
    db.collectionMocks.politicalParties!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(parties),
    });
    const elections = ["US", "UK", "US", "DE"].map(
      (countryId) => ({ countryId, state: "region" }) as Election
    );
    const memo = createVoteTurnMemo();
    await hydrateVoteTurnMemo(db as unknown as Db, memo, [], [], elections);

    expect(db.collectionMocks.politicalParties!.find).toHaveBeenCalledExactlyOnceWith(
      { countryId: { $in: ["US", "UK", "DE"] } },
      {
        projection: {
          sequentialId: 1,
          countryId: 1,
          abbreviation: 1,
          economicPosition: 1,
          socialPosition: 1,
          chairId: 1,
          regimeStatus: 1,
          ideologyShiftBaseline: 1,
        },
      }
    );
    expect(await memo.partiesByCountry.get("US")).toEqual([parties[0]]);
    expect(await memo.partiesByCountry.get("UK")).toEqual([parties[1]]);
    expect(await memo.partiesByCountry.get("DE")).toEqual([]);
  });
});
