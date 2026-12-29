vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { stubElectionCandidates } from "@/lib/test-utils/stubElectionCandidates";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const NOW = new Date("2026-09-15T12:00:00Z");

/**
 * Candidacies swept out by a completed or cancelled election are withdrawn the
 * same way a manual withdrawal is, so their campaigns must be archived too —
 * otherwise the race's Campaign Operations list keeps rendering them.
 */
describe("stale / cancelled election sweeps — campaign archival", () => {
  let db: MockDb;
  const electionId = new ObjectId();
  const characterId = new ObjectId();
  const candidacyId = new ObjectId();

  function stubFind(collection: string, docs: unknown[]) {
    const cursor = {
      project: () => cursor,
      sort: () => cursor,
      toArray: async () => docs,
    };
    db.collectionMocks[collection]!.find.mockReturnValue(cursor as never);
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("elections");
    db.collection("electionCandidates");
    db.collection("campaigns");
    db.collection("bgFoundingAssemblyCounts");
    db.collection("electionVoteTallies");
    stubFind("bgFoundingAssemblyCounts", []);
    stubFind("electionVoteTallies", []);
    db.collectionMocks.campaigns!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks.campaigns!.bulkWrite.mockResolvedValue({ modifiedCount: 1 });

    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("cleanupStaleElectionCandidates archives campaigns of candidates in completed elections", async () => {
    stubFind("elections", [{ _id: electionId }]);
    stubElectionCandidates(db, [{ _id: candidacyId, electionId, characterId, status: "active" }]);

    const { cleanupStaleElectionCandidates } = await import("@/lib/elections/scheduling/engine");
    await cleanupStaleElectionCandidates(NOW);

    expect(db.collectionMocks.campaigns!.bulkWrite).toHaveBeenCalled();
    const { filter, update } =
      db.collectionMocks.campaigns!.bulkWrite.mock.calls[0][0][0].updateMany;
    expect(filter.electionId).toEqual(electionId);
    expect(filter.candidateId.$in.map(String)).toContain(characterId.toString());
    expect(update.$set.status).toBe("archived");
  });

  it("cleanupStaleElectionCandidates leaves unseated Bulgarian founding races and runoffs alone", async () => {
    const runoffId = new ObjectId();
    stubFind("bgFoundingAssemblyCounts", [
      { electionIds: [electionId.toHexString()], runoffElectionIds: [runoffId.toHexString()] },
    ]);
    stubFind("elections", [{ _id: electionId }, { _id: runoffId }]);
    stubElectionCandidates(db, [{ _id: candidacyId, electionId, characterId, status: "active" }]);

    const { cleanupStaleElectionCandidates } = await import("@/lib/elections/scheduling/engine");
    await cleanupStaleElectionCandidates(NOW);

    expect(db.collectionMocks.electionCandidates!.updateMany).not.toHaveBeenCalled();
    expect(db.collectionMocks.campaigns!.bulkWrite).not.toHaveBeenCalled();
  });

  it("cleanupStaleElectionCandidates keeps the field of a race that failed to resolve", async () => {
    const strandedId = new ObjectId();
    const longAgo = new Date(NOW.getTime() - 48 * 3_600_000);
    stubFind("elections", [
      { _id: electionId, endTime: NOW },
      { _id: strandedId, endTime: longAgo },
    ]);
    stubFind("electionVoteTallies", [{ electionId }]);
    stubElectionCandidates(db, []);

    const { cleanupStaleElectionCandidates } = await import("@/lib/elections/scheduling/engine");
    await cleanupStaleElectionCandidates(NOW);

    const [filter] = db.collectionMocks.electionCandidates!.updateMany.mock.calls[0];
    expect(filter.electionId.$in.map(String)).toEqual([strandedId.toHexString()]);
  });

  // snapElection's cancellation sweep deliberately has no campaign archival:
  // `triggerSnapElection` is gated to parliamentary countries and cancels the
  // country's lowerChamber races, while `isCampaignEligibleElection` limits
  // campaigns to US races and direct-election presidencies. No campaign can
  // exist on an election that sweep cancels, so archiving there is dead code.
});
