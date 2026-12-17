import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/countries/us/usNominationRecovery", () => ({
  recoverUsNominationWindows: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/turn/primaryResolution", () => ({
  resolvePrimariesIfNeeded: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/elections/engine/candidateEnrichment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/elections/engine/candidateEnrichment")>()),
  fetchEnrichedCandidates: vi.fn(),
}));
vi.mock("@/lib/elections/engine/tallyInitialization", () => ({ initElectionVoteTally: vi.fn() }));
vi.mock("@/lib/elections/presidential/presidentialElectionEngine", () => ({
  initPresidentVoteTally: vi.fn(),
}));
// Only the two scoring functions are stubbed; the rest of the module (the pure
// chair-lookup helpers the route also imports) keeps its real implementation, so
// adding an export upstream can't silently 500 this route under test.
vi.mock("@/lib/primaryScore", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/primaryScore")>()),
  calcPrimaryScore: vi.fn(),
  calcPresidentPrimaryScore: vi.fn(),
}));
vi.mock("@/lib/time/gameTime", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/time/gameTime")>()),
  getGameTime: vi.fn().mockResolvedValue({
    currentTurn: 100,
    effectiveNow: new Date(),
    lastTurnProcessed: new Date(),
    isActive: true,
    pausedAt: null,
  }),
}));

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("POST /api/admin/elections/resolve-primaries", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { requireAdmin } = await import("@/lib/api/requireAdmin");
    vi.mocked(requireAdmin).mockResolvedValue({
      ok: true,
      admin: { username: "admin" },
    } as never);
  });

  it("delegates a US presidential primary to the shared resolver", async () => {
    const electionId = new ObjectId();
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue(
      makeCursor([
        {
          _id: electionId,
          countryId: "US",
          electionType: "president",
          status: "active",
          usDualNominationPending: true,
        },
      ])
    );
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue(makeCursor([]));
    db.collectionMocks.electionCandidates.findOne.mockResolvedValue(null);
    const { POST } = await import("./route");
    expect((await POST()).status).toBe(200);
    const { resolvePrimariesIfNeeded } = await import("@/lib/turn/primaryResolution");
    expect(resolvePrimariesIfNeeded).toHaveBeenCalledWith(expect.any(Date), 100, {
      electionIds: [electionId],
    });
  });

  it("keeps unrelated UK resolution working beside an unmarked legacy US general tally", async () => {
    const us = new ObjectId(),
      uk = new ObjectId();
    const elections = [
      { _id: us, countryId: "US", electionType: "president", state: "US", status: "active" },
      { _id: uk, countryId: "UK", electionType: "commons", state: "SWE", status: "active" },
    ];
    const candidates = [0, 1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId: uk,
      characterId: new ObjectId(),
      characterName: `C${i}`,
      party: "1",
      status: "active",
      isNPP: false,
    }));
    candidates.push({
      _id: new ObjectId(),
      electionId: us,
      characterId: new ObjectId(),
      characterName: "President",
      party: "1",
      status: "active",
      isNPP: false,
    });
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue(makeCursor(elections));
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue(makeCursor(candidates));
    db.collection("electionVoteTallies");
    db.collectionMocks.electionVoteTallies.find.mockReturnValue(
      makeCursor([{ electionId: us, totalVotes: { x: 100 } }])
    );
    db.collection("politicalParties");
    db.collectionMocks.politicalParties.find.mockReturnValue(makeCursor([]));
    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((candidate) => ({
        candidateId: candidate._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 50,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockReturnValue(50);
    const { POST } = await import("./route");
    const response = await POST();
    expect(response.status).toBe(200);
    expect((await response.json()).eliminated).toBe(1);
    const { resolvePrimariesIfNeeded } = await import("@/lib/turn/primaryResolution");
    expect(resolvePrimariesIfNeeded).not.toHaveBeenCalled();
  });

  it("keeps top-3 UK commons candidates per party (not top-1)", async () => {
    const electionId = new ObjectId();
    const now = new Date();
    const election = {
      _id: electionId,
      electionType: "commons",
      status: "active",
      countryId: "UK",
      state: "SWE",
      primaryEndTime: new Date(now.getTime() - 3600_000),
      endTime: new Date(now.getTime() + 3600_000),
    };
    // 5 candidates in one party — UK advances 3, so 2 losers expected.
    const candidates = [1, 2, 3, 4, 5].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "uk_labour",
      characterName: `C${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(60)
      .mockReturnValueOnce(40)
      .mockReturnValueOnce(20);

    const { POST } = await import("./route");
    const res = await POST();
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.eliminated).toBe(2);
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toHaveLength(2);
    expect(withdrawnIds).toContain(candidates[3]._id.toString());
    expect(withdrawnIds).toContain(candidates[4]._id.toString());
    expect(withdrawnIds).not.toContain(candidates[0]._id.toString());
    expect(withdrawnIds).not.toContain(candidates[1]._id.toString());
    expect(withdrawnIds).not.toContain(candidates[2]._id.toString());
  });

  // The invariant here is that this force-resolve route agrees with the TURN
  // resolver, so an admin resolving early cannot produce a different field than
  // letting the turn run. ticket-1041 established it: the route omitted the
  // redistricting flag, capped at 1, and withdrew co-nominees the resolver would
  // have advanced. Data damage, not a display bug.
  //
  // PR #89 then changed the resolver itself. US House advanced the top 3 per
  // party whenever redistricting was on, which let a party's filler NPP survive
  // alongside the player who beat it and take a proportional slice of the
  // delegation, so winning a House primary decided nothing. The cap is now one
  // nominee per party in both paths.
  //
  // So the invariant is unchanged and the expected number moved with it: of five
  // candidates, one advances and four are withdrawn.
  it("advances one US house nominee per party", async () => {
    const electionId = new ObjectId();
    const now = new Date();
    const election = {
      _id: electionId,
      electionType: "house",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(now.getTime() - 3600_000),
      endTime: new Date(now.getTime() + 3600_000),
    };
    const candidates = [1, 2, 3, 4, 5].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "1",
      characterName: `C${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["gameState"] = db.collection("gameState");
    db.collectionMocks["gameState"].findOne.mockResolvedValue({
      _id: "current",
    });
    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(60)
      .mockReturnValueOnce(40)
      .mockReturnValueOnce(20);

    const { POST } = await import("./route");
    const res = await POST();
    const data = await res.json();

    expect(res.status).toBe(200);
    // Only the top scorer advances; the other four are withdrawn.
    expect(data.eliminated).toBe(4);
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toHaveLength(4);
    // calcPrimaryScore is mocked descending (100, 80, 60, 40, 20), so candidate
    // 0 is the nominee and everyone below it goes, including the two that the
    // superseded top-3 rule used to keep.
    expect(withdrawnIds).not.toContain(candidates[0]._id.toString());
    expect(withdrawnIds).toContain(candidates[1]._id.toString());
    expect(withdrawnIds).toContain(candidates[2]._id.toString());
    expect(withdrawnIds).toContain(candidates[3]._id.toString());
    expect(withdrawnIds).toContain(candidates[4]._id.toString());
  });

  it("keeps top-1 US senate candidate per party", async () => {
    const electionId = new ObjectId();
    const now = new Date();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(now.getTime() - 3600_000),
      endTime: new Date(now.getTime() + 3600_000),
    };
    const candidates = [1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: `C${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(60);

    const { POST } = await import("./route");
    const res = await POST();
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.eliminated).toBe(2);
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toHaveLength(2);
    expect(withdrawnIds).not.toContain(candidates[0]._id.toString());
  });

  it("skips UK election when all parties already have exactly maxAdvancing candidates", async () => {
    const electionId = new ObjectId();
    const now = new Date();
    const election = {
      _id: electionId,
      electionType: "commons",
      status: "active",
      countryId: "UK",
      state: "SWE",
      primaryEndTime: new Date(now.getTime() - 3600_000),
      endTime: new Date(now.getTime() + 3600_000),
    };
    const candidates = [1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "uk_labour",
      characterName: `C${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    // Tally already exists — route should not re-init
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([{ electionId }]));
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue({ electionId });

    const { POST } = await import("./route");
    const res = await POST();
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.eliminated).toBe(0);
    expect(data.talliesCreated).toBe(0);
    expect(db.collectionMocks["electionCandidates"].updateMany).not.toHaveBeenCalled();
    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).not.toHaveBeenCalled();
  });
});
