vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: async (db: unknown, work: (db: unknown) => unknown) => work(db),
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { castLeadershipVoteBallot } from "@/lib/congress/leadershipVoteBallots";

let db: MockDb;

beforeEach(() => {
  db = createMockDb();
  db.collection("houseLeadershipBallots");
  db.collection("houseLeadershipNominations");
  db.collection("electedOfficials");
});

describe("leadershipVoteBallots", () => {
  it("moves a voter from the previous nomination to the new nomination atomically", async () => {
    const voterCharacterId = new ObjectId();
    const previousNominationId = new ObjectId();
    const nextNominationId = new ObjectId();
    const now = new Date("2026-04-29T21:30:00Z");

    db.collectionMocks["houseLeadershipBallots"]!.findOneAndUpdate.mockResolvedValue({
      nominationId: previousNominationId,
    });
    db.collectionMocks["houseLeadershipBallots"]!.findOne.mockResolvedValue({
      nominationId: nextNominationId,
      ballotToken: "token-1",
    });
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      characterId: voterCharacterId,
      officeType: "house",
      seatsHeld: 1,
    });

    const result = await castLeadershipVoteBallot(db as never, {
      ballotCollectionName: "houseLeadershipBallots",
      nominationCollectionName: "houseLeadershipNominations",
      nominationId: nextNominationId,
      voterCharacterId,
      role: "majority_leader",
      now,
      ballotToken: "token-1",
    });

    expect(result.previousNominationId?.equals(previousNominationId)).toBe(true);
    expect(db.collectionMocks["houseLeadershipNominations"]!.updateOne).toHaveBeenNthCalledWith(
      1,
      {
        _id: previousNominationId,
        role: "majority_leader",
        status: { $in: ["open", "voting"] },
        [`votes.${voterCharacterId.toString()}`]: { $exists: true },
      },
      expect.objectContaining({
        $unset: { [`votes.${voterCharacterId.toString()}`]: "" },
        $inc: { votesFor: -1 },
      })
    );
    expect(db.collectionMocks["houseLeadershipNominations"]!.updateOne).toHaveBeenNthCalledWith(
      2,
      {
        _id: nextNominationId,
        role: "majority_leader",
        status: { $in: ["open", "voting"] },
        [`votes.${voterCharacterId.toString()}`]: { $exists: false },
      },
      expect.objectContaining({
        $set: expect.objectContaining({
          [`votes.${voterCharacterId.toString()}`]: "for",
          status: "voting",
        }),
        $inc: { votesFor: 1 },
      })
    );
  });

  it("increments votesFor by the voter's seatsHeld (ticket #1053)", async () => {
    const voterCharacterId = new ObjectId();
    const nominationId = new ObjectId();
    const now = new Date("2026-04-29T21:30:00Z");

    db.collectionMocks["houseLeadershipBallots"]!.findOneAndUpdate.mockResolvedValue(null);
    db.collectionMocks["houseLeadershipBallots"]!.findOne.mockResolvedValue({
      nominationId,
      ballotToken: "token-2",
    });
    db.collectionMocks["electedOfficials"]!.findOne.mockResolvedValue({
      characterId: voterCharacterId,
      officeType: "house",
      seatsHeld: 12,
    });

    await castLeadershipVoteBallot(db as never, {
      ballotCollectionName: "houseLeadershipBallots",
      nominationCollectionName: "houseLeadershipNominations",
      nominationId,
      voterCharacterId,
      role: "majority_leader",
      now,
      ballotToken: "token-2",
    });

    expect(db.collectionMocks["houseLeadershipNominations"]!.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: nominationId }),
      expect.objectContaining({
        $inc: { votesFor: 12 },
      })
    );
  });
  it.each([true, false])(
    "moves between a candidate and rejection (rejecting=%s)",
    async (rejecting) => {
      const voterCharacterId = new ObjectId();
      const candidate = new ObjectId();
      const reject = new ObjectId("000000000000000000000000");
      const previous = rejecting ? candidate : reject;
      const next = rejecting ? reject : candidate;
      db.collection("speakerLeadershipBallots");
      db.collection("speakerNominations");
      db.collection("speakerElections");
      db.collectionMocks.speakerLeadershipBallots!.findOneAndUpdate.mockResolvedValue({
        nominationId: previous,
      });
      db.collectionMocks.speakerLeadershipBallots!.findOne.mockResolvedValue({
        nominationId: next,
        ballotToken: "token",
      });
      db.collectionMocks.speakerElections!.updateOne.mockResolvedValue({ matchedCount: 1 });
      const startedAt = new Date(0);
      await castLeadershipVoteBallot(db as never, {
        ballotCollectionName: "speakerLeadershipBallots",
        nominationCollectionName: "speakerNominations",
        voterCharacterId,
        nominationId: next,
        now: new Date(),
        ballotToken: "token",
        speakerElectionStartedAt: startedAt,
      });
      const voteField = `rejectionVotes.${voterCharacterId}`;
      expect(db.collectionMocks.speakerElections!.updateOne).toHaveBeenCalledWith(
        { _id: "current", status: "voting" },
        rejecting ? { $set: { [voteField]: "for" } } : { $unset: { [voteField]: "" } }
      );
      expect(db.collectionMocks.speakerNominations!.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: candidate }),
        expect.objectContaining(
          rejecting ? { $unset: expect.anything() } : { $inc: expect.anything() }
        )
      );
    }
  );

  it("rejects a ballot if the Speaker election has closed or changed", async () => {
    db.collection("speakerLeadershipBallots");
    db.collection("speakerNominations");
    db.collection("speakerElections");
    db.collectionMocks.speakerElections!.updateOne.mockResolvedValue({ matchedCount: 0 });
    await expect(
      castLeadershipVoteBallot(db as never, {
        ballotCollectionName: "speakerLeadershipBallots",
        nominationCollectionName: "speakerNominations",
        voterCharacterId: new ObjectId(),
        nominationId: new ObjectId("000000000000000000000000"),
        now: new Date(),
        speakerElectionStartedAt: new Date(0),
      })
    ).rejects.toThrow("Speaker election has ended or changed");
    expect(db.collectionMocks.speakerLeadershipBallots!.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
