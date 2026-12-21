import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { makeCandidate, makeCharacter, makeElection, makeParty } from "@/lib/test-utils/factories";
import { getGameTime } from "@/lib/time/gameTime";
import { resolveElections } from "./resolveElection";

vi.mock("@/lib/time/gameTime", () => ({ getGameTime: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(() => {
    throw new Error("Unexpected ambient database access");
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getGameTime).mockResolvedValue({
    currentTurn: 10,
    effectiveNow: new Date("2025-06-15T00:00:00Z"),
  } as never);
});

describe("resolveElections includeMomentum and support fog-of-war", () => {
  function setupDb() {
    const election = makeElection({
      countryId: "US",
      electionType: "senate",
      state: "OH",
      status: "active",
      startTurn: 1,
      primaryEndTurn: 5,
      endTurn: 30,
    });
    const dem = makeCandidate({
      electionId: election._id,
      party: "1",
      characterId: new ObjectId(),
      characterName: "Alice",
      status: "active",
      support: 72,
    });
    const rep = makeCandidate({
      electionId: election._id,
      party: "2",
      characterId: new ObjectId(),
      characterName: "Bob",
      status: "active",
      support: 35,
    });
    const characters = [
      makeCharacter({ _id: dem.characterId, name: "Alice", countryId: "US", party: "1" }),
      makeCharacter({ _id: rep.characterId, name: "Bob", countryId: "US", party: "2" }),
    ];
    const parties = [
      makeParty({ countryId: "US", sequentialId: 1, abbreviation: "DEM", name: "Democrats" }),
      makeParty({ countryId: "US", sequentialId: 2, abbreviation: "REP", name: "Republicans" }),
    ];

    const db = createMockDb();
    db.collection("electionCandidates").find.mockReturnValue({ toArray: async () => [dem, rep] });
    db.collection("characters").find.mockImplementation((filter: { countryId?: unknown }) => ({
      toArray: async () => (filter?.countryId ? [] : characters),
    }));
    db.collection("politicalParties").find.mockReturnValue({ toArray: async () => parties });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentYear: 2020,
      currentTurn: 10,
      isActive: true,
    });

    return { db: db as unknown as Db, election };
  }

  it("strips raw support for non-participants while populating momentum when includeMomentum is true", async () => {
    const { db, election } = setupDb();

    const [defaultRow] = await resolveElections(db, [election], {
      view: "summary",
      userId: "viewer-not-in-race",
      isAdmin: false,
    });
    expect(defaultRow.candidates.map((c) => c.support)).toEqual([undefined, undefined]);
    expect(defaultRow.candidates.map((c) => c.momentum)).toEqual([undefined, undefined]);

    const [campaignRow] = await resolveElections(db, [election], {
      view: "summary",
      userId: "viewer-not-in-race",
      isAdmin: false,
      includeMomentum: true,
    });
    expect(campaignRow.candidates.map((c) => c.support)).toEqual([undefined, undefined]);
    expect(campaignRow.candidates.map((c) => [c.characterName, c.momentum])).toEqual([
      ["Alice", 22],
      ["Bob", -15],
    ]);
  });

  it("keeps raw support alongside momentum for privileged admin viewers", async () => {
    const { db, election } = setupDb();

    const [adminRow] = await resolveElections(db, [election], {
      view: "summary",
      userId: "admin-user",
      isAdmin: true,
      includeMomentum: true,
    });
    expect(adminRow.candidates.map((c) => c.support)).toEqual([72, 35]);
    expect(adminRow.candidates.map((c) => c.momentum)).toEqual([22, -15]);
  });
});
