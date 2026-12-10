import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn() }));
vi.mock("@/lib/congress/nominationPeople", () => ({
  loadNominationPeople: vi.fn(async (_db, _countryId, rows: unknown[]) =>
    rows.map(() => ({ nominee: undefined, nominator: undefined }))
  ),
}));
vi.mock("@/lib/congress/governmentVoteBreakdown", () => ({
  computeCabinetNominationTally: vi.fn(async () => ({
    votesFor: 58,
    votesAgainst: 39,
    votesAbstain: 3,
  })),
  computeCabinetNominationTallies: vi.fn(
    async (_db, _countryId, noms: Array<{ _id: ObjectId }>) =>
      new Map(
        noms.map((n) => [n._id.toString(), { votesFor: 58, votesAgainst: 39, votesAbstain: 3 }])
      )
  ),
  computeCabinetNominationBreakdown: vi.fn(async () => ({
    voteByParty: [{ party: "democrat", partyName: "Democrat", for: 58, against: 0, abstain: 0 }],
    voters: [{ name: "Sen. Vance", party: "democrat", vote: "for", isNPP: false }],
  })),
}));

import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { GET } from "./route";

describe("GET /api/congress/fomc-nominations", () => {
  const userId = new ObjectId();
  const retiredCharId = new ObjectId();
  const activeSenatorId = new ObjectId();
  const nomineeCharId = new ObjectId();
  const nominationId = new ObjectId();

  beforeEach(() => {
    vi.clearAllMocks();
    const f = createTransactionalMemoryDb();
    f.memory.seed("users", [{ _id: userId, activeCharacterId: activeSenatorId }]);
    f.memory.seed("characters", [
      { _id: retiredCharId, userId, countryId: "US", name: "Retired Char" },
      { _id: activeSenatorId, userId, countryId: "US", name: "Active Senator" },
      {
        _id: nomineeCharId,
        userId: new ObjectId(),
        countryId: "US",
        name: "Jane Powell",
        sequentialId: 42,
      },
    ]);
    f.memory.seed("electedOfficials", [
      { _id: new ObjectId(), characterId: activeSenatorId, officeType: "senate", countryId: "US" },
    ]);
    f.memory.seed("centralBanks", [
      {
        _id: "US",
        countryId: "US",
        fomcBoard: [
          { seatId: "seat-1", isChair: true },
          { seatId: "seat-2", isChair: false },
        ],
      },
    ]);
    f.memory.seed("fomcNominations", [
      {
        _id: nominationId,
        countryId: "US",
        bankId: "US",
        seatId: "seat-1",
        makeChair: true,
        alignment: "hawk",
        nomineeCharacterId: nomineeCharId,
        nomineeNppId: null,
        occupantType: "player",
        nomineeName: "Jane Powell",
        nomineeParty: "independent",
        proposedByPresidentId: new ObjectId(),
        proposedByPresidentName: "President Smith",
        status: "active",
        votesFor: 1,
        votesAgainst: 0,
        votesAbstain: 0,
        votes: { [activeSenatorId.toString()]: "for" },
        votingEndsOnTurn: 580,
        proposedAt: new Date("2026-12-01T00:00:00Z"),
      },
    ]);
    vi.mocked(getDb).mockResolvedValue(f.db);
    vi.mocked(getAuthUser).mockResolvedValue({ userId: userId.toString() } as never);
  });

  it("uses active character lookup and seat-weighted Senate tallies on the list view", async () => {
    const res = await GET(new Request("http://localhost/api/congress/fomc-nominations"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isSenator).toBe(true);
    expect(body.nominations).toHaveLength(1);
    expect(body.nominations[0]).toMatchObject({
      id: nominationId.toString(),
      kind: "fomc",
      positionName: "Federal Reserve Chair",
      votesFor: 58,
      votesAgainst: 39,
      votesAbstain: 3,
      myVote: "for",
    });
  });

  it("returns full Senate detail with party breakdown and voters when ?id= is provided", async () => {
    const res = await GET(
      new Request(`http://localhost/api/congress/fomc-nominations?id=${nominationId.toString()}`)
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      id: nominationId.toString(),
      kind: "fomc",
      countryId: "US",
      makeChair: true,
      alignment: "hawk",
      positionName: "Federal Reserve Chair",
      nomineeSequentialId: 42,
      votesFor: 58,
      votesAgainst: 39,
      votesAbstain: 3,
      myVote: "for",
      isSenator: true,
    });
    expect(body.voteByParty).toHaveLength(1);
    expect(body.voters).toHaveLength(1);
  });

  it("returns 400 on an invalid id and 404 when the nomination does not exist", async () => {
    const badRes = await GET(
      new Request("http://localhost/api/congress/fomc-nominations?id=not-an-object-id")
    );
    expect(badRes.status).toBe(400);

    const missingRes = await GET(
      new Request(`http://localhost/api/congress/fomc-nominations?id=${new ObjectId().toString()}`)
    );
    expect(missingRes.status).toBe(404);
  });
});
