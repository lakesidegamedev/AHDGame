import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";

const getGameTimeMock = vi.fn();

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: () => getGameTimeMock(),
}));

import { computeMomentumMap } from "./momentumService";

function mockCollection(docs: unknown[]) {
  const cursor = {
    sort: () => cursor,
    toArray: async () => docs,
  };
  return {
    find: () => cursor,
  };
}

function makeDb(data: Record<string, unknown[]>): Db {
  return {
    collection: (name: string) => mockCollection(data[name] ?? []),
  } as unknown as Db;
}

describe("computeMomentumMap", () => {
  beforeEach(() => {
    getGameTimeMock.mockReset();
    getGameTimeMock.mockResolvedValue({
      currentTurn: 20,
      effectiveNow: new Date("2026-06-01T00:00:00Z"),
    });
  });

  it("returns signed momentum bars for general and party-split primary races", async () => {
    const genElectionId = new ObjectId();
    const priElectionId = new ObjectId();
    const char1 = new ObjectId();
    const char2 = new ObjectId();
    const npp1 = new ObjectId();
    const npp2 = new ObjectId();

    const db = makeDb({
      elections: [
        {
          _id: genElectionId,
          electionType: "senate",
          state: "OH",
          status: "active",
          senateClass: 1,
          cycle: 3,
          startTurn: 1,
          primaryEndTurn: 10,
          endTurn: 30,
        },
        {
          _id: priElectionId,
          electionType: "governor",
          state: "PA",
          status: "active",
          cycle: 3,
          startTurn: 15,
          primaryEndTurn: 25,
          endTurn: 35,
        },
      ],
      electionCandidates: [
        {
          _id: new ObjectId(),
          electionId: genElectionId,
          characterId: char1,
          characterName: "Alice",
          isNPP: false,
          party: "democrat",
          support: 68,
          status: "active",
        },
        {
          _id: new ObjectId(),
          electionId: genElectionId,
          nppId: npp1,
          characterName: "Bob",
          isNPP: true,
          party: "republican",
          support: 41,
          status: "active",
        },
        {
          _id: new ObjectId(),
          electionId: priElectionId,
          characterId: char2,
          characterName: "Carol",
          isNPP: false,
          party: "democrat",
          support: 74,
          status: "active",
        },
        {
          _id: new ObjectId(),
          electionId: priElectionId,
          nppId: npp2,
          characterName: "Dan",
          isNPP: true,
          party: "democrat",
          support: 45,
          status: "active",
        },
      ],
      politicalParties: [
        {
          sequentialId: "democrat",
          name: "Democratic Party",
          abbreviation: "DEM",
          color: "#3B82F6",
        },
        {
          sequentialId: "republican",
          name: "Republican Party",
          abbreviation: "REP",
          color: "#EF4444",
        },
      ],
      states: [
        { _id: "OH", name: "Ohio" },
        { _id: "PA", name: "Pennsylvania" },
      ],
      characters: [
        { _id: char1, name: "Alice", party: "democrat" },
        { _id: char2, name: "Carol", party: "democrat" },
      ],
      npps: [
        { _id: npp1, name: "Bob", party: "republican" },
        { _id: npp2, name: "Dan", party: "democrat" },
      ],
      electionVoteTallies: [
        {
          electionId: genElectionId,
          totalVotes: {},
          primaryVotes: {},
        },
      ],
    });

    const res = await computeMomentumMap(db, "US");
    expect(res.types.map((t) => t.type)).toEqual(["senate", "governor"]);
    expect(res.races).toHaveLength(2);

    const senate = res.races.find((r) => r.electionType === "senate")!;
    expect(senate.stage).toBe("general");
    expect(senate.bars.map((b) => [b.name, b.momentum])).toEqual([
      ["Alice", 18],
      ["Bob", -9],
    ]);

    const govPrimary = res.races.find((r) => r.electionType === "governor")!;
    expect(govPrimary.stage).toBe("primary");
    expect(govPrimary.isPrimary).toBe(true);
    expect(govPrimary.primaryPartyId).toBe("democrat");
    expect(govPrimary.bars.map((b) => [b.name, b.momentum])).toEqual([
      ["Carol", 24],
      ["Dan", -5],
    ]);
    // Distinct colors within the same party primary
    expect(govPrimary.bars[0].color).not.toBe(govPrimary.bars[1].color);
  });

  it("returns empty arrays when the country has no active or upcoming races", async () => {
    const db = makeDb({ elections: [] });
    const res = await computeMomentumMap(db, "UK");
    expect(res).toEqual({ countryId: "UK", types: [], parties: [], races: [] });
  });
});
