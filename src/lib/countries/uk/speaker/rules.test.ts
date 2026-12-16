import { describe, expect, it } from "vitest";
import { countCommonsSpeakerElection, type CommonsSpeakerMember } from "./rules";

const members: CommonsSpeakerMember[] = [
  { id: "alice", party: "party-a", seats: 1, isNpp: false },
  { id: "bob", party: "party-b", seats: 1, isNpp: false },
  { id: "carol", party: "party-a", seats: 1, isNpp: false },
  { id: "members-a", party: "party-a", seats: 135, isNpp: true },
  { id: "members-b", party: "party-b", seats: 100, isNpp: true },
];

describe("Commons Speaker elections", () => {
  it("counts sitting MPs and their seats, while excluding executive candidates", () => {
    const result = countCommonsSpeakerElection(
      members,
      new Set(["carol"]),
      [
        { memberId: "alice", nominatedOnTurn: 10 },
        { memberId: "bob", nominatedOnTurn: 10 },
        { memberId: "carol", nominatedOnTurn: 9 },
      ],
      { alice: "alice", bob: "bob", carol: "bob", departed: "bob" }
    );
    expect(result).toEqual({
      winnerId: "alice",
      ranked: [
        { memberId: "alice", playerVotes: 1, nonPlayerVotes: 135, totalVotes: 136 },
        { memberId: "bob", playerVotes: 2, nonPlayerVotes: 100, totalVotes: 102 },
      ],
    });
  });

  it("leaves a vacancy if no eligible candidate receives a vote", () => {
    expect(
      countCommonsSpeakerElection(
        [{ id: "alice", party: "party-a", seats: 1, isNpp: false }],
        new Set(),
        [{ memberId: "alice", nominatedOnTurn: 10 }],
        {}
      ).winnerId
    ).toBeNull();
  });
});
