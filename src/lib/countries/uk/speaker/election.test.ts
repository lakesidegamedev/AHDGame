import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  actOnCommonsSpeakerElection,
  assertSpeakerCanJoinCabinet,
  processCommonsSpeakerElection,
} from "./election";

const mpId = new ObjectId();
const nppId = new ObjectId();

function fixture() {
  const mock = createMockDb();
  mock.collection("elections").findOne.mockResolvedValue({ endTurn: 200 });
  mock
    .collection("electedOfficials")
    .find()
    .toArray.mockResolvedValue([
      { characterId: mpId, characterName: "MP", party: "party-a", seatsHeld: 1 },
      { nppId, isNPP: true, characterName: "NPP", party: "party-a", seatsHeld: 14 },
    ]);
  return { mock, db: mock as unknown as Db };
}

describe("Commons Speaker lifecycle", () => {
  it("opens a new ballot when Commons elections start a new parliament", async () => {
    const { mock, db } = fixture();
    mock.collection("gameState").findOne.mockResolvedValue({
      ukCommonsSpeaker: { parliament: "150", revision: 3, holder: { memberId: mpId.toString() } },
    });

    await processCommonsSpeakerElection(db, 200);

    expect(mock.collectionMocks.gameState.updateOne).toHaveBeenCalledWith(
      { _id: "current", "ukCommonsSpeaker.revision": 3 },
      {
        $set: {
          ukCommonsSpeaker: {
            parliament: "200",
            revision: 4,
            election: {
              nominationEndsOnTurn: 212,
              votingEndsOnTurn: 224,
              nominations: [],
              ballots: {},
            },
          },
        },
      }
    );
  });

  it("accepts a sitting MP's vote and certifies the elected Speaker", async () => {
    const { mock, db } = fixture();
    const election = {
      nominationEndsOnTurn: 212,
      votingEndsOnTurn: 224,
      nominations: [{ memberId: mpId.toString(), nominatedOnTurn: 201 }],
      ballots: {},
    };
    mock.collection("gameState").findOne.mockResolvedValue({
      ukCommonsSpeaker: { parliament: "200", revision: 3, election },
    });
    mock.collectionMocks.gameState.updateOne.mockResolvedValue({ modifiedCount: 1 });

    await expect(
      actOnCommonsSpeakerElection(db, mpId, { action: "vote", candidateId: mpId.toString() }, 213)
    ).resolves.toEqual({ status: 200 });
    await processCommonsSpeakerElection(db, 224);

    expect(mock.collectionMocks.gameState.updateOne.mock.lastCall?.[1]).toMatchObject({
      $set: {
        ukCommonsSpeaker: {
          holder: { memberId: mpId.toString(), electedOnTurn: 224 },
          lastResult: [{ playerVotes: 1, nonPlayerVotes: 14, totalVotes: 15 }],
        },
      },
    });
  });

  it("rejects a serving Speaker's Cabinet appointment", async () => {
    const { mock, db } = fixture();
    mock.collection("gameState").findOne.mockResolvedValue({
      ukCommonsSpeaker: { parliament: "200", revision: 4, holder: { memberId: mpId.toString() } },
    });

    await expect(assertSpeakerCanJoinCabinet(db, "UK", [mpId])).rejects.toThrow(
      "The Commons Speaker cannot serve in the Cabinet"
    );
    expect(mock.collectionMocks.gameState.updateOne).not.toHaveBeenCalled();
  });
});
