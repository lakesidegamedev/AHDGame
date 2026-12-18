import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { PoliticalParty } from "@/lib/db/types/party";

vi.mock("@/lib/auth", () => ({ getAuthUserWithCharacter: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn() }));

const characterId = new ObjectId();
const chairId = new ObjectId();

function makeParty(overrides: Partial<PoliticalParty> = {}): PoliticalParty {
  return {
    _id: new ObjectId(),
    sequentialId: 8,
    countryId: "UK",
    name: "The Revival Party",
    abbreviation: "TRP",
    color: "#123456",
    chairId,
    viceChairId: null,
    treasurerId: null,
    committeeIds: [],
    leadershipElectionMethod: "committee",
    ...overrides,
  } as unknown as PoliticalParty;
}

/** Member of the party, long-tenured, past every cooldown. */
async function mockViewer() {
  const { getAuthUserWithCharacter } = await import("@/lib/auth");
  vi.mocked(getAuthUserWithCharacter).mockResolvedValue({
    userId: new ObjectId().toString(),
    character: {
      _id: characterId,
      name: "Peggy O'Brian",
      party: "8",
      countryId: "UK",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      partyJoinedAt: new Date("2026-01-01T00:00:00Z"),
      partyJoinedTurn: 100,
    },
  } as never);
  const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
  vi.mocked(getCurrentTurn).mockResolvedValue(500);
}

function makeDb(): MockDb {
  const db = createMockDb();
  for (const name of [
    "nationalPartyElections",
    "nationalPartyCandidates",
    "nationalPartyVotes",
    "nationalCommitteeElections",
    "nationalCommitteeCandidates",
    "nationalCommitteeVotes",
    "characters",
    "users",
  ]) {
    db.collection(name);
  }
  // One open chair race, no candidates or votes yet.
  db.collectionMocks["nationalPartyElections"]!.find.mockReturnValue({
    toArray: async () => [
      {
        _id: new ObjectId(),
        partyId: "8",
        countryId: "UK",
        position: "chair",
        status: "voting",
        startTurn: 800,
        startTime: new Date("2026-11-01T00:00:00Z"),
        endTurn: 900,
        endTime: new Date("2026-12-01T00:00:00Z"),
      },
    ],
  } as never);
  db.collectionMocks["users"]!.findOne.mockResolvedValue({
    _id: new ObjectId(),
    createdAt: new Date("2025-01-01T00:00:00Z"),
  });
  return db;
}

describe("getNationalPartyElectionState — committee election method", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lets a rank-and-file member stand for leadership under the committee method", async () => {
    // The election method decides who VOTES, not who runs: every method's
    // player-facing description is phrased as an electorate rule, and the
    // enter route enforces no method restriction at all. Ticket #1291 — a
    // two-person party with an empty committee left the only non-chair member
    // unable to contest any leadership seat, with a dead button and no reason.
    await mockViewer();
    const db = makeDb();

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(
      db as unknown as Db,
      makeParty({ committeeIds: [] })
    );

    expect(state.canRun).toBe(true);
  });

  it("still bars that member from voting under the committee method", async () => {
    await mockViewer();
    const db = makeDb();

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(
      db as unknown as Db,
      makeParty({ committeeIds: [] })
    );

    expect(state.canVote).toBe(false);
  });

  it("lets a committee member both run and vote", async () => {
    await mockViewer();
    const db = makeDb();

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(
      db as unknown as Db,
      makeParty({ committeeIds: [characterId] })
    );

    expect(state.canRun).toBe(true);
    expect(state.canVote).toBe(true);
  });

  it("leaves both open under the default all-members method", async () => {
    await mockViewer();
    const db = makeDb();

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(
      db as unknown as Db,
      makeParty({ leadershipElectionMethod: "party" })
    );

    expect(state.canRun).toBe(true);
    expect(state.canVote).toBe(true);
  });

  it("keeps the tenure gate biting a short-tenured member", async () => {
    // Removing the committee rule from canRun must not let an under-tenured
    // member through — that gate is separate and still applies.
    const { getAuthUserWithCharacter } = await import("@/lib/auth");
    vi.mocked(getAuthUserWithCharacter).mockResolvedValue({
      userId: new ObjectId().toString(),
      character: {
        _id: characterId,
        name: "Fresh Join",
        party: "8",
        countryId: "UK",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        partyJoinedAt: new Date("2026-01-01T00:00:00Z"),
        partyJoinedTurn: 495, // 5 turns served, short of 24
      },
    } as never);
    const { getCurrentTurn } = await import("@/lib/turn/currentTurn");
    vi.mocked(getCurrentTurn).mockResolvedValue(500);
    const db = makeDb();

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(
      db as unknown as Db,
      makeParty({ leadershipElectionMethod: "party" })
    );

    expect(state.canRun).toBe(false);
    expect(state.canVote).toBe(false);
  });
});

describe("getNationalCommitteeState", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("disables the committee ballot during the new-character cooldown the vote route enforces", async () => {
    const { getAuthUserWithCharacter } = await import("@/lib/auth");
    vi.mocked(getAuthUserWithCharacter).mockResolvedValue({
      userId: new ObjectId().toString(),
      character: {
        _id: characterId,
        name: "Fresh Join",
        party: "8",
        countryId: "UK",
        createdAt: new Date("2026-01-01T00:00:00Z"),
        partyJoinedAt: new Date(),
      },
    } as never);
    const db = makeDb();
    db.collectionMocks["nationalCommitteeElections"]!.findOne.mockResolvedValue(null);

    const { getNationalCommitteeState } = await import("./leadership");
    const state = await getNationalCommitteeState(db as unknown as Db, makeParty());

    expect(state.runCooldownUntil).not.toBeNull();
    expect(state.canVote).toBe(false);
  });

  it("returns public avatars from the existing batch read in committee order", async () => {
    await mockViewer();
    const db = makeDb();
    db.collectionMocks["nationalCommitteeElections"]!.findOne.mockResolvedValue(null);
    const otherId = new ObjectId();
    const find = db.collectionMocks["characters"]!.find;
    find.mockReturnValue({
      toArray: async () => [
        { _id: otherId, name: "Other Member" },
        {
          _id: characterId,
          sequentialId: 27,
          name: "Committee Member",
          avatarUrl: "/committee.png",
        },
      ],
    } as never);

    const { getNationalCommitteeState } = await import("./leadership");
    const state = await getNationalCommitteeState(
      db as unknown as Db,
      makeParty({ committeeIds: [characterId, otherId] })
    );
    expect(state.committeeMembers).toMatchObject([
      { sequentialId: 27, name: "Committee Member", avatarUrl: "/committee.png" },
      { id: otherId.toString(), name: "Other Member" },
    ]);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it("keeps the ballot open for a member past the cooldown", async () => {
    await mockViewer();
    const db = makeDb();
    db.collectionMocks["nationalCommitteeElections"]!.findOne.mockResolvedValue(null);

    const { getNationalCommitteeState } = await import("./leadership");
    const state = await getNationalCommitteeState(db as unknown as Db, makeParty());

    expect(state.canVote).toBe(true);
  });

  it("returns candidate avatars, profile links and borders", async () => {
    await mockViewer();
    const db = makeDb();
    const electionId = new ObjectId();
    const candidateId = new ObjectId();
    const userId = new ObjectId();
    db.collectionMocks["nationalCommitteeElections"]!.findOne.mockResolvedValue({
      _id: electionId,
      partyId: "8",
      countryId: "UK",
      status: "voting",
      startTime: new Date("2026-11-01T00:00:00Z"),
      endTime: new Date("2026-11-09T00:00:00Z"),
      startTurn: 800,
      endTurn: 900,
      durationTurns: 168,
      winnerIds: [],
    });
    db.collectionMocks["nationalCommitteeCandidates"]!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          electionId,
          characterId: candidateId,
          characterName: "Forrest Gump",
          partyId: "8",
          countryId: "UK",
          status: "active",
        },
      ],
    });
    db.collectionMocks["nationalCommitteeVotes"]!.find.mockReturnValue({
      toArray: async () => [],
    });
    db.collectionMocks["characters"]!.find.mockImplementation(() => {
      const cursor = {
        toArray: async () => [
          {
            _id: candidateId,
            sequentialId: 42,
            name: "Forrest Gump",
            avatarUrl: "/forrest.png",
            userId,
          },
        ],
        project: () => cursor,
      };
      return cursor;
    });
    db.collectionMocks["users"]!.find.mockImplementation((query: { isBanned?: boolean }) => {
      const cursor = {
        toArray: async () =>
          query?.isBanned
            ? []
            : [
                {
                  _id: userId,
                  patreonProfileBorder: "gold-gradient",
                  patreonHighlightColor: "#d4a24c",
                  patreonTier: "supporter-plus",
                  patreonExpiresAt: null,
                },
              ],
        project: () => cursor,
      };
      return cursor;
    });

    const { getNationalCommitteeState } = await import("./leadership");
    const state = await getNationalCommitteeState(db as unknown as Db, makeParty());

    expect(state.election?.candidates).toEqual([
      expect.objectContaining({
        sequentialId: 42,
        characterName: "Forrest Gump",
        avatarUrl: "/forrest.png",
        borderKey: "gold-gradient",
        tintColor: "#d4a24c",
      }),
    ]);
  });
});

describe("getNationalPartyElectionState — candidate profiles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns candidate avatars, profile links and borders", async () => {
    await mockViewer();
    const db = makeDb();
    const electionId = new ObjectId();
    const candidateId = new ObjectId();
    const userId = new ObjectId();
    db.collectionMocks["nationalPartyElections"]!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: electionId,
          partyId: "8",
          countryId: "UK",
          position: "chair",
          status: "voting",
          startTurn: 800,
          startTime: new Date("2026-11-01T00:00:00Z"),
          endTurn: 900,
          endTime: new Date("2026-12-01T00:00:00Z"),
          durationTurns: 168,
        },
      ],
    });
    db.collectionMocks["nationalPartyCandidates"]!.find.mockReturnValue({
      toArray: async () => [
        {
          _id: new ObjectId(),
          electionId,
          characterId: candidateId,
          characterName: "Dwight David Eisenhower",
          partyId: "8",
          countryId: "UK",
          status: "active",
        },
      ],
    });
    db.collectionMocks["nationalPartyVotes"]!.aggregate.mockReturnValue({
      toArray: async () => [],
    });
    db.collectionMocks["nationalPartyVotes"]!.find.mockReturnValue({
      toArray: async () => [],
    });
    db.collectionMocks["characters"]!.find.mockImplementation(() => {
      const cursor = {
        toArray: async () => [
          {
            _id: candidateId,
            sequentialId: 43,
            name: "Dwight David Eisenhower",
            avatarUrl: "/ike.png",
            userId,
          },
        ],
        project: () => cursor,
      };
      return cursor;
    });
    db.collectionMocks["users"]!.find.mockImplementation((query: { isBanned?: boolean }) => {
      const cursor = {
        toArray: async () =>
          query?.isBanned
            ? []
            : [
                {
                  _id: userId,
                  patreonProfileBorder: "soft-glow",
                  patreonHighlightColor: "#abcdef",
                  patreonTier: "supporter",
                  patreonExpiresAt: null,
                },
              ],
        project: () => cursor,
      };
      return cursor;
    });

    const { getNationalPartyElectionState } = await import("./leadership");
    const state = await getNationalPartyElectionState(db as unknown as Db, makeParty());

    expect(state.elections.chair?.candidates).toEqual([
      expect.objectContaining({
        sequentialId: 43,
        characterName: "Dwight David Eisenhower",
        avatarUrl: "/ike.png",
        borderKey: "soft-glow",
        tintColor: "#abcdef",
      }),
    ]);
  });
});
