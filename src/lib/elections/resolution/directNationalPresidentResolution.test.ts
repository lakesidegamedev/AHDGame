import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import type { Election } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";

const mocks = vi.hoisted(() => ({
  seatExecutive: vi.fn().mockResolvedValue(undefined),
  recordTenure: vi.fn().mockResolvedValue(undefined),
  postSuccessionNews: vi.fn().mockResolvedValue(undefined),
  vacatePresidency: vi.fn().mockResolvedValue(undefined),
  initElectionVoteTally: vi.fn().mockResolvedValue(undefined),
  captureSnapshot: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/elections/resolution/presidentExecutiveSeating", () => ({
  seatPresidentialExecutive: mocks.seatExecutive,
}));
vi.mock("@/lib/elections/resolution/presidentialTenureLedger", () => ({
  recordPresidentialTenure: mocks.recordTenure,
}));
vi.mock("@/lib/elections/resolution/successionNews", () => ({
  postSuccessionNews: mocks.postSuccessionNews,
}));
vi.mock("@/lib/elections/resolution/presidentResolution", () => ({
  vacatePresidency: mocks.vacatePresidency,
}));
vi.mock("@/lib/elections/engine/tallyInitialization", () => ({
  initElectionVoteTally: mocks.initElectionVoteTally,
}));
vi.mock("@/lib/elections/liveResults/captureResultSnapshot", () => ({
  captureElectionResultSnapshot: mocks.captureSnapshot,
}));

import {
  DIRECT_PRESIDENT_RUNOFF_TURNS,
  decideDirectNationalPresident,
  resolveDirectNationalPresidentElection,
  usesTwoRoundDirectPresident,
} from "./directNationalPresidentResolution";

const NOW = new Date("2027-06-01T00:00:00Z");

function makeElection(countryId: string, overrides: Partial<Election> = {}): Election {
  return {
    _id: new ObjectId(),
    countryId: countryId as Election["countryId"],
    electionType: "president",
    state: countryId,
    cycle: 1,
    status: "completed",
    totalSeats: 1,
    startTurn: 1,
    primaryEndTurn: 1,
    endTurn: 13,
    startTime: NOW,
    primaryEndTime: NOW,
    endTime: NOW,
    durationHours: 12,
    primaryDurationHours: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("directNationalPresidentResolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("classifies two-round vs plurality direct presidential countries", () => {
    for (const c of ["FR", "IR", "UKR", "TR"]) {
      expect(usesTwoRoundDirectPresident(c)).toBe(true);
    }
    for (const c of ["MX", "KR", "TW"]) {
      expect(usesTwoRoundDirectPresident(c)).toBe(false);
    }
  });

  it("requires >50% in round 1 for two-round countries and triggers runoff otherwise", () => {
    expect(decideDirectNationalPresident("FR", { a: 45, b: 35, c: 20 }, 1)).toEqual({
      outcome: "runoff",
      finalistIds: ["a", "b"],
    });
    expect(decideDirectNationalPresident("TR", { a: 51, b: 30, c: 19 }, 1)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
    expect(decideDirectNationalPresident("IR", { a: 50, b: 50 }, 1)).toEqual({
      outcome: "runoff",
      finalistIds: ["a", "b"],
    });
    expect(decideDirectNationalPresident("UKR", { a: 49, b: 48 }, 2)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
  });

  it("resolves plurality countries outright in round 1 without runoff", () => {
    expect(decideDirectNationalPresident("MX", { a: 40, b: 35, c: 25 }, 1)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
    expect(decideDirectNationalPresident("KR", { a: 38, b: 37, c: 25 }, 1)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
    expect(decideDirectNationalPresident("TW", { a: 42, b: 33, c: 25 }, 1)).toEqual({
      outcome: "won",
      winnerId: "a",
    });
  });

  it("vacates presidency when tally is missing or zero votes were cast", async () => {
    const db = createMockDb();
    const election = makeElection("MX");

    const resNull = await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      null,
      NOW,
      13
    );
    expect(resNull).toBe(true);
    expect(mocks.vacatePresidency).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    const cId = new ObjectId();
    db.collection("electionCandidates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: cId,
          electionId: election._id,
          characterName: "Alice",
          party: "p1",
          status: "active",
        },
      ]),
    });
    const tally = {
      electionId: election._id,
      totalVotes: { [String(cId)]: 0 },
      finalized: false,
    } as unknown as ElectionVoteTally;

    const resZero = await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      tally,
      NOW,
      13
    );
    expect(resZero).toBe(true);
    expect(mocks.vacatePresidency).toHaveBeenCalledTimes(1);
    expect(mocks.seatExecutive).not.toHaveBeenCalled();
  });

  it("opens a 12-turn general-only round-2 runoff when round 1 has no majority", async () => {
    const db = createMockDb();
    const election = makeElection("FR");
    const c1 = new ObjectId();
    const c2 = new ObjectId();
    const c3 = new ObjectId();
    db.collection("electionCandidates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { _id: c1, electionId: election._id, characterName: "A", party: "p1", status: "active" },
        { _id: c2, electionId: election._id, characterName: "B", party: "p2", status: "active" },
        { _id: c3, electionId: election._id, characterName: "C", party: "p3", status: "active" },
      ]),
    });
    db.collection("electionVoteTallies").findOne.mockResolvedValue(null);
    const tally = {
      electionId: election._id,
      totalVotes: { [String(c1)]: 400, [String(c2)]: 350, [String(c3)]: 250 },
      finalized: false,
    } as unknown as ElectionVoteTally;

    const resolved = await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      tally,
      NOW,
      20
    );

    expect(resolved).toBe(true);
    expect(mocks.seatExecutive).not.toHaveBeenCalled();
    expect(mocks.initElectionVoteTally).toHaveBeenCalledTimes(1);
    const initArgs = mocks.initElectionVoteTally.mock.calls[0];
    expect(initArgs[1]).toHaveLength(2);
    expect(initArgs[2]).toBe("FR");

    const runoffInsert = db
      .collection("elections")
      .updateOne.mock.calls.find(
        (call: Array<{ $setOnInsert?: Partial<Election> }>) => call[1]?.$setOnInsert
      )?.[1]?.$setOnInsert as Partial<Election>;
    expect(runoffInsert).toBeDefined();
    expect(runoffInsert.specialPresidentRound).toBe(2);
    expect(runoffInsert.primaryDurationHours).toBe(0);
    expect(runoffInsert.durationHours).toBe(DIRECT_PRESIDENT_RUNOFF_TURNS);
    expect(runoffInsert.startTurn).toBe(20);
    expect(runoffInsert.primaryEndTurn).toBe(20);
    expect(runoffInsert.endTurn).toBe(20 + DIRECT_PRESIDENT_RUNOFF_TURNS);

    // The first round must point at the runoff it opened, so its page can link
    // to the deciding race instead of waiting forever for a result.
    const firstRoundLink = db
      .collection("elections")
      .updateOne.mock.calls.find(
        (call: Array<{ $set?: Partial<Election> }>) => call[1]?.$set?.specialPresidentRunoffId
      )?.[1]?.$set as Partial<Election>;
    expect(firstRoundLink).toBeDefined();
    expect(String(firstRoundLink.specialPresidentRunoffId)).toHaveLength(24);
  });

  it("seats the plurality winner, records tenure, and cleans up", async () => {
    const db = createMockDb();
    const election = makeElection("KR");
    const c1 = new ObjectId();
    const c2 = new ObjectId();
    const c3 = new ObjectId();
    const winner = {
      _id: c1,
      electionId: election._id,
      characterName: "Kim",
      party: "kr_dpk",
      status: "active",
    };
    db.collection("electionCandidates").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        winner,
        {
          _id: c2,
          electionId: election._id,
          characterName: "Lee",
          party: "kr_ppp",
          status: "active",
        },
        {
          _id: c3,
          electionId: election._id,
          characterName: "Park",
          party: "ind",
          status: "active",
        },
      ]),
    });
    const tally = {
      electionId: election._id,
      totalVotes: { [String(c1)]: 420, [String(c2)]: 380, [String(c3)]: 200 },
      finalized: false,
    } as unknown as ElectionVoteTally;

    const resolved = await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      tally,
      NOW,
      30
    );

    expect(resolved).toBe(true);
    expect(mocks.seatExecutive).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ election, winnerCandidate: winner, now: NOW, turn: 30 })
    );
    expect(mocks.recordTenure).toHaveBeenCalledWith(db, "KR", "kr_dpk", election._id.toString());
    expect(mocks.postSuccessionNews).toHaveBeenCalledWith("KR", {
      event: "seated",
      office: "president",
      holderName: "Kim",
    });
    expect(db.collection("electionVoteTallies").updateOne).toHaveBeenCalledWith(
      { electionId: election._id },
      { $set: { finalized: true, resolvedAtTurn: 30, updatedAt: NOW } }
    );
    expect(db.collection("campaigns").deleteMany).toHaveBeenCalledWith({
      electionId: election._id,
    });
    expect(mocks.captureSnapshot).toHaveBeenCalledWith(db, election, NOW);
  });

  it("closes round one before inserting the runoff candidacies", async () => {
    const db = createMockDb();
    const election = makeElection("FR");
    const ids = [new ObjectId(), new ObjectId()];
    const candidates = db.collection("electionCandidates");
    candidates.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(
        ids.map((_id, i) => ({
          _id,
          electionId: election._id,
          characterName: `C${i}`,
          party: `p${i}`,
          status: "active",
        }))
      ),
    });
    const tallies = db.collection("electionVoteTallies");
    tallies.findOne.mockResolvedValue(null);

    await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      {
        electionId: election._id,
        totalVotes: { [String(ids[0])]: 50, [String(ids[1])]: 50 },
        finalized: false,
      } as unknown as ElectionVoteTally,
      NOW,
      13
    );

    const certified = tallies.updateOne.mock.invocationCallOrder[0]!;
    const withdrawn = candidates.updateMany.mock.invocationCallOrder[0]!;
    const inserted = candidates.bulkWrite.mock.invocationCallOrder[0]!;
    expect(tallies.updateOne.mock.calls[0]?.[1]).toMatchObject({
      $set: { directPresidentialResult: { outcome: "runoff" } },
    });
    expect(certified).toBeLessThan(withdrawn);
    expect(withdrawn).toBeLessThan(inserted);
  });

  it("resumes an interrupted runoff from the certified result after candidacies closed", async () => {
    const db = createMockDb();
    const election = makeElection("IR");
    const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
    const candidates = db.collection("electionCandidates");
    candidates.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(
        ids.map((_id, i) => ({
          _id,
          electionId: election._id,
          characterName: `C${i}`,
          party: `p${i}`,
          status: "withdrawn",
        }))
      ),
    });
    db.collection("electionVoteTallies").findOne.mockResolvedValue(null);

    await resolveDirectNationalPresidentElection(
      db as unknown as Db,
      election,
      {
        electionId: election._id,
        totalVotes: {
          [String(ids[0])]: 40,
          [String(ids[1])]: 35,
          [String(ids[2])]: 25,
        },
        directPresidentialResult: {
          outcome: "runoff",
          finalistIds: [String(ids[0]), String(ids[1])],
        },
        finalized: false,
      } as unknown as ElectionVoteTally,
      NOW,
      14
    );

    expect(candidates.find).toHaveBeenCalledWith({ electionId: election._id });
    expect(mocks.vacatePresidency).not.toHaveBeenCalled();
    const finalists = mocks.initElectionVoteTally.mock.calls[0]?.[1] as Array<{ status: string }>;
    expect(finalists).toHaveLength(2);
    expect(finalists.every((c) => c.status === "active")).toBe(true);
  });
});
