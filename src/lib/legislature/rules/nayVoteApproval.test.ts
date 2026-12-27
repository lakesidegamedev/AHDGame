import { describe, it, expect } from "vitest";
import {
  NAY_VOTE_APPROVAL_WEIGHT,
  invertImpactsForNay,
  partitionEnactedBillVoters,
} from "./nayVoteApproval";

describe("nayVoteApproval rules", () => {
  it("inverts and scales bucket approval impacts at 50% weight by default", () => {
    expect(NAY_VOTE_APPROVAL_WEIGHT).toBe(0.5);
    expect(
      invertImpactsForNay({
        "wealth:low": 6,
        "wealth:high": -4,
        "age:young": 1,
        "education:college": 0,
      })
    ).toEqual({
      "wealth:low": -3,
      "wealth:high": 2,
      "age:young": -0.5,
    });
  });

  it("ignores non-finite values and returns empty for non-positive weight", () => {
    expect(invertImpactsForNay({ "wealth:low": Number.NaN, "wealth:high": 4 })).toEqual({
      "wealth:high": -2,
    });
    expect(invertImpactsForNay({ "wealth:low": 4 }, 0)).toEqual({});
    expect(invertImpactsForNay({ "wealth:low": 4 }, -0.5)).toEqual({});
  });

  it("partitions Aye, Nay, and Abstain voters across chambers and override votes", () => {
    const result = partitionEnactedBillVoters({
      votes: {
        "507f1f77bcf86cd799439011": "for",
        "507f1f77bcf86cd799439012": "against",
        "507f1f77bcf86cd799439013": "abstain",
        npp_507f1f77bcf86cd799439014: "against",
      },
      otherChamberVotes: {
        "507f1f77bcf86cd799439015": "for",
        "507f1f77bcf86cd799439016": "against",
      },
      vetoOverrideVotes: {
        // Switched from against to for on final override ballot
        "507f1f77bcf86cd799439012": "for",
      },
    });

    expect(result.forVoters).toEqual([
      "507f1f77bcf86cd799439011",
      "507f1f77bcf86cd799439012",
      "507f1f77bcf86cd799439015",
    ]);
    expect(result.againstVoters).toEqual(["507f1f77bcf86cd799439014", "507f1f77bcf86cd799439016"]);
    expect(result.forVoters).not.toContain("507f1f77bcf86cd799439013");
    expect(result.againstVoters).not.toContain("507f1f77bcf86cd799439013");
  });
});
