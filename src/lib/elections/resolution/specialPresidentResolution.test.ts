import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  seat: vi.fn(),
  initTally: vi.fn(),
  initUsTally: vi.fn(),
  ensureCampaign: vi.fn(),
  recordTenure: vi.fn(),
  resolveVp: vi.fn().mockResolvedValue({}),
  vacate: vi.fn(),
  snapshot: vi.fn(),
  candidateFind: vi.fn(),
  candidateBulk: vi.fn(),
  candidateUpdateMany: vi.fn(),
  tallyFindOne: vi.fn(),
  tallyUpdate: vi.fn(),
  electionUpdate: vi.fn(),
  campaignDelete: vi.fn(),
}));

vi.mock("@/lib/elections/resolution/presidentExecutiveSeating", () => ({
  seatPresidentialExecutive: m.seat,
}));
vi.mock("@/lib/elections/engine/tallyManagement", () => ({ initElectionVoteTally: m.initTally }));
vi.mock("@/lib/elections/presidential/presidentTallyInitialization", () => ({
  initPresidentVoteTally: m.initUsTally,
}));
vi.mock("@/lib/campaigns/createInitialCampaign", () => ({
  ensureCampaignForCandidate: m.ensureCampaign,
}));
vi.mock("@/lib/elections/resolution/presidentialTenureLedger", () => ({
  recordPresidentialTenure: m.recordTenure,
}));
vi.mock("@/lib/elections/resolution/presidentResolution", () => ({
  vacatePresidency: m.vacate,
}));
vi.mock("@/lib/elections/resolution/resolveVpIds", () => ({ resolveVpIds: m.resolveVp }));
vi.mock("@/lib/elections/liveResults/captureResultSnapshot", () => ({
  captureElectionResultSnapshot: m.snapshot,
}));

import { resolveSpecialPresidentElection } from "./specialPresidentResolution";

const db = {
  collection: (name: string) => {
    switch (name) {
      case "electionCandidates":
        return {
          find: () => ({ toArray: m.candidateFind }),
          bulkWrite: m.candidateBulk,
          updateMany: m.candidateUpdateMany,
        };
      case "electionVoteTallies":
        return { findOne: m.tallyFindOne, updateOne: m.tallyUpdate };
      case "elections":
        return { updateOne: m.electionUpdate };
      default:
        return { deleteMany: m.campaignDelete };
    }
  },
} as never;

const now = new Date("2027-04-01T00:00:00Z");
const ids = [new ObjectId(), new ObjectId(), new ObjectId()];
const candidate = (i: number) => ({
  _id: ids[i]!,
  electionId: new ObjectId(),
  characterName: `Candidate ${i}`,
  party: String(i),
  isNPP: true,
  nppId: new ObjectId(),
  status: "active",
});
const election = (over: Record<string, unknown> = {}) =>
  ({
    _id: new ObjectId(),
    electionType: "special_president",
    countryId: "FR",
    state: "FR",
    cycle: 300,
    ...over,
  }) as never;
const tally = (votes: number[], over: Record<string, unknown> = {}) =>
  ({
    finalized: false,
    totalVotes: Object.fromEntries(votes.map((v, i) => [String(ids[i]), v])),
    ...over,
  }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  m.candidateFind.mockResolvedValue([candidate(0), candidate(1), candidate(2)]);
  m.tallyFindOne.mockResolvedValue(null);
});

describe("two-round special presidential election", () => {
  it("seats a first round majority winner and finalizes the tally", async () => {
    const result = await resolveSpecialPresidentElection(
      db,
      election(),
      tally([60, 25, 15]),
      now,
      348
    );
    expect(result).toBe(true);
    expect(m.seat).toHaveBeenCalledTimes(1);
    expect(m.seat.mock.calls[0]![1].winnerCandidate._id).toBe(ids[0]);
    expect(m.candidateBulk).not.toHaveBeenCalled();
    expect(m.tallyUpdate.mock.calls.at(-1)![1].$set).toMatchObject({ finalized: true });
    expect(m.electionUpdate.mock.calls.at(-1)![1].$set).toMatchObject({ status: "resolved" });
  });

  it("opens a runoff between the top two when nobody passes half", async () => {
    const first = election();
    const result = await resolveSpecialPresidentElection(db, first, tally([40, 35, 25]), now, 348);
    expect(result).toBe(true);
    expect(m.seat).not.toHaveBeenCalled();
    const upserts = m.candidateBulk.mock.calls[0]![0];
    expect(upserts).toHaveLength(2);
    const runoff = m.electionUpdate.mock.calls[0]![1].$setOnInsert;
    expect(runoff).toMatchObject({
      electionType: "special_president",
      specialPresidentRound: 2,
      specialPresidentPredecessorId: (first as { _id: ObjectId })._id,
      status: "active",
      primaryEndTurn: 348,
      endTurn: 372,
    });
    expect(m.initTally).toHaveBeenCalledTimes(1);
    expect(m.electionUpdate.mock.calls.at(-1)![1].$set).toMatchObject({ status: "resolved" });
  });

  it("certifies the result and closes round one before the runoff opens", async () => {
    await resolveSpecialPresidentElection(db, election(), tally([40, 35, 25]), now, 348);
    expect(m.tallyUpdate.mock.calls[0]![1].$set.directPresidentialResult.outcome).toBe("runoff");
    const certified = m.tallyUpdate.mock.invocationCallOrder[0]!;
    const withdrawn = m.candidateUpdateMany.mock.invocationCallOrder[0]!;
    expect(certified).toBeLessThan(withdrawn);
    expect(withdrawn).toBeLessThan(m.candidateBulk.mock.invocationCallOrder[0]!);
  });

  it("seats the runoff plurality winner", async () => {
    await resolveSpecialPresidentElection(
      db,
      election({ specialPresidentRound: 2 }),
      tally([48, 52]),
      now,
      372
    );
    expect(m.seat.mock.calls[0]![1].winnerCandidate._id).toBe(ids[1]);
    expect(m.candidateBulk).not.toHaveBeenCalled();
  });

  it("leaves an election with no votes to the generic handling", async () => {
    expect(
      await resolveSpecialPresidentElection(db, election(), tally([0, 0, 0]), now, 348)
    ).toBeNull();
    expect(await resolveSpecialPresidentElection(db, election(), null, now, 348)).toBeNull();
    expect(m.seat).not.toHaveBeenCalled();
  });

  it("does not seat again when the tally is already finalized", async () => {
    const result = await resolveSpecialPresidentElection(
      db,
      election(),
      tally([60, 25, 15], { finalized: true }),
      now,
      348
    );
    expect(result).toBe(true);
    expect(m.seat).not.toHaveBeenCalled();
  });
});

describe("amended US presidential elections", () => {
  it("certifies the national plurality and seats its ticket without a runoff", async () => {
    const race = election({
      electionType: "president",
      countryId: "US",
      state: "US",
      usPresidentialMethod: "national_plurality",
    });
    await expect(
      resolveSpecialPresidentElection(db, race, tally([40, 35, 25]), now, 348)
    ).resolves.toBe(true);

    expect(m.tallyUpdate.mock.calls[0]![1].$set.usPresidentialResult).toEqual({
      outcome: "won",
      winnerId: ids[0]!.toString(),
    });
    expect(m.seat).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ winnerCandidate: expect.objectContaining({ _id: ids[0] }) })
    );
    expect(m.recordTenure).toHaveBeenCalledWith(db, "US", "0", expect.any(String));
    expect(m.candidateBulk).not.toHaveBeenCalled();
  });

  it("releases first-round filings before opening a runoff under the same method", async () => {
    const race = election({
      electionType: "president",
      countryId: "US",
      state: "US",
      usPresidentialMethod: "national_runoff",
    });
    await resolveSpecialPresidentElection(db, race, tally([40, 35, 25]), now, 348);

    expect(m.candidateUpdateMany.mock.invocationCallOrder[0]).toBeLessThan(
      m.candidateBulk.mock.invocationCallOrder[0]!
    );
    expect(m.candidateBulk.mock.calls[0]![0]).toHaveLength(2);
    expect(m.initUsTally).toHaveBeenCalledTimes(1);
    expect(m.ensureCampaign).toHaveBeenCalledTimes(2);
    expect(m.electionUpdate.mock.calls[0]![1].$setOnInsert).toMatchObject({
      status: "active",
      usPresidentialMethod: "national_runoff",
      specialPresidentRound: 2,
      endTurn: 372,
    });
    expect(m.seat).not.toHaveBeenCalled();
  });
});
