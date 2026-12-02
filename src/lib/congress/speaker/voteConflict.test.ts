import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  SpeakerElectionChangedError,
  castLeadershipVoteBallot,
} from "@/lib/congress/leadershipVoteBallots";
import { SPEAKER_REJECTION_ID } from "./ballotOptions";
import { handleSpeakerAction } from "./actions";

vi.mock("@/lib/time/gameTime", () => ({
  getGameTime: vi.fn().mockResolvedValue({ currentTurn: 1, effectiveNow: new Date(0) }),
}));
vi.mock("@/lib/congress/leadershipVoteBallots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/congress/leadershipVoteBallots")>()),
  castLeadershipVoteBallot: vi.fn(),
}));

const characterId = new ObjectId();
const userId = new ObjectId();
let db: ReturnType<typeof createMockDb>;
beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("characters").findOne.mockResolvedValue({ _id: characterId, party: "1" });
  db.collection("electedOfficials").findOne.mockResolvedValue({ characterId, officeType: "house" });
  db.collection("speakerElections").findOne.mockResolvedValue({
    status: "voting",
    startedAt: new Date(0),
    endsOnTurn: 10,
  });
});
async function vote() {
  return handleSpeakerAction({
    db: db as unknown as Db,
    partyMap: new Map(),
    house: { composition: [{ party: "1", seats: 1 }], majorityParty: "1" } as never,
    authUser: { userId: userId.toString() },
    action: "vote",
    nominationId: SPEAKER_REJECTION_ID,
  });
}
it("returns a conflict if the election changes during submission", async () => {
  vi.mocked(castLeadershipVoteBallot).mockRejectedValue(new SpeakerElectionChangedError());
  expect(await vote()).toEqual({
    success: false,
    status: 409,
    error: "Speaker election has ended or changed",
  });
});
it("propagates unexpected ballot errors", async () => {
  vi.mocked(castLeadershipVoteBallot).mockRejectedValue(new Error("database failure"));
  await expect(vote()).rejects.toThrow("database failure");
});

it("clears the prior result when an admin starts a fresh election", async () => {
  db.collection("speakerElections").findOne.mockResolvedValue({
    status: "closed",
    outcome: "rejected",
  });
  db.collection("speakerNominations");
  db.collection("congressLeaders").findOne.mockResolvedValue(null);
  const result = await handleSpeakerAction({
    db: db as unknown as Db,
    partyMap: new Map(),
    house: { composition: [{ party: "1", seats: 1 }], majorityParty: "1" } as never,
    authUser: { userId: userId.toString(), isAdmin: true },
    action: "start_election",
  });
  expect(result.success).toBe(true);
  expect(db.collectionMocks.speakerElections!.updateOne).toHaveBeenCalledWith(
    { _id: "current" },
    expect.objectContaining({
      $set: expect.objectContaining({ status: "voting", outcome: null, rejectionVotes: {} }),
    }),
    { upsert: true }
  );
});
