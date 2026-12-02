vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (_db: unknown, work: (db: unknown) => Promise<unknown>) => work(_db),
  afterCommit: (_db: unknown, effect: () => Promise<unknown>) => effect(),
  unboundDb: (db: unknown) => db,
  boundSession: () => undefined,
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

// External side-effect deps — stubbed so the resolver runs in isolation.
vi.mock("@/lib/wiki/markCongressLeadership", () => ({
  markCongressLeadershipHeld: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { leadership: 0 },
}));
vi.mock("@/lib/congress/leadershipElections", () => ({
  vacateCongressLeadershipRole: vi.fn().mockResolvedValue(undefined),
  isLeadershipElectionClosed: vi.fn().mockReturnValue(true),
}));
vi.mock("@/lib/congress/governmentVoteBreakdown", () => ({
  computeCongressLeadershipTally: vi.fn().mockResolvedValue({ votesFor: 10 }),
}));

describe("resolveSpeakerElection — announce idempotency", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("speakerElections");
    db.collection("speakerNominations");
    db.collection("congressLeaders");
  });

  function mockNominationsCursor(docs: unknown[]) {
    const cursor = {
      sort: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue(docs),
    };
    db.collectionMocks.speakerNominations!.find.mockReturnValue(cursor as never);
  }

  function seedVotingElectionWithWinner() {
    db.collectionMocks.speakerElections!.findOne.mockResolvedValue({
      _id: "current",
      status: "voting",
    });
    const winnerId = new ObjectId();
    mockNominationsCursor([
      {
        _id: new ObjectId(),
        nomineeId: winnerId,
        nomineeName: "Winner",
        nomineeParty: "2",
        nominatedById: winnerId,
        votesFor: 10,
        votes: {},
        status: "voting",
        createdAt: new Date(0),
      },
    ]);
  }

  it("announces exactly once when it wins the atomic election close", async () => {
    seedVotingElectionWithWinner();
    db.collection("characters");
    db.collectionMocks.characters!.findOne.mockResolvedValue({
      avatarUrl: "https://cdn.example/us-speaker.png",
    });
    db.collectionMocks.speakerElections!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });

    const { resolveSpeakerElection } = await import("./resolveSpeakerElection");
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    const resolved = await resolveSpeakerElection(db as unknown as Db, new Map(), true);

    expect(resolved).toBe(true);
    expect(sendCountryGameEvent).toHaveBeenCalledTimes(1);
    expect(sendCountryGameEvent).toHaveBeenCalledWith("US", {
      title: "Leadership Election Result: Speaker of the House",
      description: "**Winner** has been elected as **Speaker of the House**.",
      color: 0,
      footer: { text: "A House Divided" },
      timestamp: expect.any(String),
      thumbnail: { url: "https://cdn.example/us-speaker.png" },
    });
  });

  it("does not announce when another worker already closed the election", async () => {
    seedVotingElectionWithWinner();
    // Simulate the concurrent loser: the guarded close matches zero documents.
    db.collectionMocks.speakerElections!.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });

    const { resolveSpeakerElection } = await import("./resolveSpeakerElection");
    const { sendCountryGameEvent } = await import("@/lib/discordWebhooks");
    const resolved = await resolveSpeakerElection(db as unknown as Db, new Map(), true);

    expect(resolved).toBe(true);
    expect(sendCountryGameEvent).not.toHaveBeenCalled();
  });
  it.each([10, 15])(
    "leaves the chair vacant when rejection receives %i votes against 10",
    async (rejections) => {
      seedVotingElectionWithWinner();
      db.collectionMocks.speakerElections!.findOne.mockResolvedValue({
        _id: "current",
        status: "voting",
        rejectionVotes: { voter: "for" },
      });
      const { computeCongressLeadershipTally } =
        await import("@/lib/congress/governmentVoteBreakdown");
      vi.mocked(computeCongressLeadershipTally)
        .mockResolvedValueOnce({ votesFor: rejections } as never)
        .mockResolvedValueOnce({ votesFor: 10 } as never);
      const { resolveSpeakerElection } = await import("./resolveSpeakerElection");
      const { vacateCongressLeadershipRole } = await import("@/lib/congress/leadershipElections");
      await resolveSpeakerElection(db as unknown as Db, new Map(), true);
      expect(vacateCongressLeadershipRole).toHaveBeenCalled();
      expect(db.collectionMocks.speakerElections!.updateOne).toHaveBeenCalledWith(
        { _id: "current" },
        expect.objectContaining({
          $set: expect.objectContaining({ status: "closed", outcome: "rejected" }),
        })
      );
      expect(db.collectionMocks.speakerNominations!.updateMany).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ $set: expect.objectContaining({ status: "failed" }) })
      );
      expect(db.collectionMocks.congressLeaders!.updateOne).not.toHaveBeenCalled();
    }
  );

  it("elects the leading candidate when rejection has fewer votes", async () => {
    seedVotingElectionWithWinner();
    db.collectionMocks.speakerElections!.findOne.mockResolvedValue({
      _id: "current",
      status: "voting",
      rejectionVotes: { voter: "for" },
    });
    const { computeCongressLeadershipTally } =
      await import("@/lib/congress/governmentVoteBreakdown");
    vi.mocked(computeCongressLeadershipTally)
      .mockResolvedValueOnce({ votesFor: 9 } as never)
      .mockResolvedValueOnce({ votesFor: 10 } as never);
    const { resolveSpeakerElection } = await import("./resolveSpeakerElection");
    await resolveSpeakerElection(db as unknown as Db, new Map(), true);
    expect(db.collectionMocks.congressLeaders!.updateOne).toHaveBeenCalled();
  });
});
