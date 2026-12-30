import { describe, expect, it } from "vitest";
import { ObjectId as MongoObjectId } from "mongodb";
import { presidentialRunoffPredecessorId, runoffSuccessorFilter } from "./presidentialRounds";

describe("presidential round links", () => {
  it("reads the first-round id from every country rule", () => {
    const predecessor = new MongoObjectId("6b3161e2534cb37142b4d9fc");
    expect(presidentialRunoffPredecessorId({ specialPresidentPredecessorId: predecessor })).toBe(
      predecessor.toString()
    );
    expect(presidentialRunoffPredecessorId({ brazilPresidentialPredecessorId: predecessor })).toBe(
      predecessor.toString()
    );
    expect(
      presidentialRunoffPredecessorId({
        russianPresidentialRound: { round: 2, predecessorElectionId: predecessor },
      })
    ).toBe(predecessor.toString());
    expect(presidentialRunoffPredecessorId({})).toBeUndefined();
  });

  it("finds the runoff opened from a first round in any country", () => {
    const firstRoundId = new MongoObjectId("6b3161e2534cb37142b4d9fc");
    expect(runoffSuccessorFilter(firstRoundId)).toEqual({
      status: { $ne: "cancelled" },
      $or: [
        { specialPresidentPredecessorId: firstRoundId },
        { brazilPresidentialPredecessorId: firstRoundId },
        { "russianPresidentialRound.predecessorElectionId": firstRoundId },
      ],
    });
  });
});
