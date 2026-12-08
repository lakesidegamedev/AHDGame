import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";

const mockGetDb = vi.fn();
const mockGetAuthUser = vi.fn();
const mockGetGameTime = vi.fn();
const mockNominations = vi.fn();
const mockCharacter = vi.fn();
const mockSenator = vi.fn();

vi.mock("@/lib/mongodb", () => ({ getDb: () => mockGetDb() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: () => mockGetAuthUser() }));
vi.mock("@/lib/time/gameTime", () => ({ getGameTime: () => mockGetGameTime() }));
vi.mock("@/lib/db/repositories/fomcNominations", () => ({
  fomcNominationsCollection: () => ({
    find: () => ({ sort: () => ({ toArray: () => mockNominations() }) }),
  }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({ findOne: () => mockCharacter() }),
}));
vi.mock("@/lib/db/repositories/electedOfficials", () => ({
  electedOfficialsCollection: () => ({ findOne: () => mockSenator() }),
}));
// One seat per voter — enough to prove the route reports the tally it is given.
vi.mock("@/lib/congress/governmentVoteBreakdown", () => ({
  computeCabinetNominationTally: async (
    _db: unknown,
    _country: string,
    votes: Record<string, string> = {}
  ) => {
    const tally = { votesFor: 0, votesAgainst: 0, votesAbstain: 0 };
    for (const vote of Object.values(votes)) {
      if (vote === "for") tally.votesFor += 1;
      else if (vote === "against") tally.votesAgainst += 1;
      else tally.votesAbstain += 1;
    }
    return tally;
  },
}));
vi.mock("@/lib/congress/nominationPeople", () => ({
  loadNominationPeople: async (
    _db: unknown,
    _country: string,
    noms: { nomineeName: string; proposedByPresidentName?: string }[]
  ) =>
    noms.map((n) => ({
      nominee: {
        name: n.nomineeName,
        href: null,
        avatarUrl: null,
        partyName: null,
        partyColor: null,
      },
      nominator: {
        name: n.proposedByPresidentName ?? "President",
        href: null,
        avatarUrl: null,
        partyName: null,
        partyColor: null,
      },
    })),
}));

import { GET } from "./route";

const CHAR_ID = new ObjectId();

function chairNomination(votes: Record<string, "for" | "against">) {
  return {
    _id: new ObjectId(),
    countryId: "US",
    bankId: "US",
    seatId: "seat-1",
    makeChair: true,
    nomineeCharacterId: new ObjectId(),
    nomineeNppId: null,
    nomineeName: "Luca de Coyoten",
    occupantType: "player" as const,
    alignment: "neutral",
    proposedByPresidentId: new ObjectId("000000000000000000000002"),
    proposedByPresidentName: "Chuck Schumer",
    status: "active" as const,
    votesFor: 80,
    votesAgainst: 9,
    votesAbstain: 0,
    votes,
    votingEndsOnTurn: 517,
    proposedAt: new Date("2026-12-08T04:09:03.000Z"),
    createdAt: new Date("2026-12-08T04:09:03.000Z"),
    updatedAt: new Date("2026-12-08T04:09:03.000Z"),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetDb.mockResolvedValue({});
  mockGetGameTime.mockResolvedValue({ currentTurn: 505, effectiveNow: new Date() });
  mockCharacter.mockResolvedValue({ _id: CHAR_ID });
  mockSenator.mockResolvedValue({ characterId: CHAR_ID, officeType: "senate", countryId: "US" });
});

describe("GET /api/congress/fomc-nominations", () => {
  it("lists a pending chair nomination with its office, tally and turn deadline", async () => {
    const nomination = chairNomination({ [CHAR_ID.toString()]: "for", b: "for", c: "against" });
    mockNominations.mockResolvedValue([nomination]);
    mockGetAuthUser.mockResolvedValue({ userId: CHAR_ID.toString() });

    const res = await GET();
    const body = await res.json();

    expect(body.isSenator).toBe(true);
    expect(body.currentTurn).toBe(505);
    expect(body.nominations).toHaveLength(1);
    expect(body.nominations[0]).toMatchObject({
      id: nomination._id.toString(),
      countryCode: "us",
      positionName: "Federal Reserve Chair",
      seatId: "seat-1",
      makeChair: true,
      nomineeCharacterName: "Luca de Coyoten",
      proposedByPresidentName: "Chuck Schumer",
      votesFor: 2,
      votesAgainst: 1,
      // Turn clock, not wall clock: no timestamp for an FOMC vote.
      votingEndsAt: null,
      votingEndsOnTurn: 517,
      currentTurn: 505,
      myVote: "for",
    });
    expect(body.nominations[0].proposedAt).toBe("2026-12-08T04:09:03.000Z");
    expect(body.nominations[0].nominee.name).toBe("Luca de Coyoten");
  });

  it("names governor seats from their seat id", async () => {
    mockNominations.mockResolvedValue([
      { ...chairNomination({}), seatId: "seat-3", makeChair: false, nomineeName: "Ana Reyes" },
    ]);
    mockGetAuthUser.mockResolvedValue(null);
    mockCharacter.mockResolvedValue(null);

    const body = await (await GET()).json();

    expect(body.isSenator).toBe(false);
    expect(body.nominations[0].positionName).toBe("Fed Governor, Seat 3");
    expect(body.nominations[0].myVote).toBeNull();
  });

  it("returns an empty list when the Senate has nothing pending", async () => {
    mockNominations.mockResolvedValue([]);
    mockGetAuthUser.mockResolvedValue(null);
    mockCharacter.mockResolvedValue(null);
    mockSenator.mockResolvedValue(null);

    const body = await (await GET()).json();

    expect(body.nominations).toEqual([]);
    expect(body.isSenator).toBe(false);
  });
});
