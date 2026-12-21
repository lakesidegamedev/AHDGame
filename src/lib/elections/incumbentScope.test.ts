import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { makeElection, makeCharacter, makeNPP } from "@/lib/test-utils/factories";
import { fetchDepsForElection } from "./enrichElection";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(() => {
    throw new Error("Unexpected ambient DB read");
  }),
}));

describe("incumbent identity scope", () => {
  it("keeps a foreign president from shadowing the US incumbent", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await db
      .collection("characters")
      .insertOne(makeCharacter({ countryId: "BR", currentOffice: { type: "president" } }));
    await db
      .collection("npps")
      .insertOne(
        makeNPP({ countryId: "US", name: "US incumbent", currentOffice: { type: "president" } })
      );
    const deps = await fetchDepsForElection(
      db,
      makeElection({ countryId: "US", electionType: "president" }),
      "summary"
    );
    expect(deps.incumbent?.name).toBe("US incumbent");
  });
  it("preserves legacy US country defaults and selects the exact Senate class", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const legacy = makeCharacter({
      name: "Legacy US president",
      currentOffice: { type: "president" },
    });
    const { countryId: _legacyCountry, ...legacyDocument } = legacy;
    await db.collection("characters").insertOne(legacyDocument);
    expect(
      (
        await fetchDepsForElection(
          db,
          makeElection({ countryId: "US", electionType: "president" }),
          "summary"
        )
      ).incumbent?.name
    ).toBe("Legacy US president");
    for (const senateClass of [1, 3] as const)
      await db.collection("npps").insertOne(
        makeNPP({
          countryId: "US",
          name: `Class ${senateClass}`,
          currentOffice: { type: "senate", state: "CT", senateClass },
        })
      );
    expect(
      (
        await fetchDepsForElection(
          db,
          makeElection({ countryId: "US", electionType: "senate", state: "CT", senateClass: 1 }),
          "summary"
        )
      ).incumbent?.name
    ).toBe("Class 1");
    expect(
      (
        await fetchDepsForElection(
          db,
          makeElection({ countryId: "US", electionType: "senate", state: "CT", senateClass: 3 }),
          "summary"
        )
      ).incumbent?.name
    ).toBe("Class 3");
  });

  it("loads statePartyOrgs in full view for regional non-presidential races", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await statePartyOrgCollection(db).insertMany([
      {
        _id: "OH_1",
        stateId: "OH",
        partyId: "1",
        countryId: "US",
        organization: 50,
        registration: 41,
      } as never,
      {
        _id: "PA_1",
        stateId: "PA",
        partyId: "1",
        countryId: "US",
        organization: 60,
        registration: 45,
      } as never,
    ]);
    const houseRace = makeElection({ countryId: "US", electionType: "house", state: "OH" });

    const summaryDeps = await fetchDepsForElection(db, houseRace, "summary");
    expect(summaryDeps.statePartyOrgs).toEqual([]);

    const fullDeps = await fetchDepsForElection(db, houseRace, "full");
    expect(fullDeps.statePartyOrgs).toHaveLength(1);
    expect(fullDeps.statePartyOrgs[0]).toMatchObject({
      stateId: "OH",
      partyId: "1",
      registration: 41,
    });
  });
});
