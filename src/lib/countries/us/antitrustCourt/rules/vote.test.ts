import { describe, expect, it } from "vitest";
import { tallyAntitrustCourtVote } from "./vote";

describe("antitrust court votes", () => {
  it("counts current player ballots and automated economic positions", () => {
    expect(
      tallyAntitrustCourtVote(
        [
          { seatNumber: 1, characterId: "current", tenureId: "new", automated: false },
          { seatNumber: 2, economicLean: -2, automated: true },
          { seatNumber: 3, economicLean: 3, automated: true },
          { seatNumber: 4, economicLean: 0, automated: true },
        ],
        [
          { seatNumber: 1, characterId: "former", tenureId: "old", vote: "dismiss" },
          { seatNumber: 1, characterId: "current", tenureId: "new", vote: "order" },
        ]
      )
    ).toEqual({ order: 2, dismiss: 1, outcome: "order" });
  });

  it("dismisses ties and ignores votes by former justices", () => {
    expect(
      tallyAntitrustCourtVote(
        [
          { seatNumber: 1, characterId: "successor", tenureId: "new", automated: false },
          { seatNumber: 2, economicLean: -1, automated: true },
          { seatNumber: 3, economicLean: 1, automated: true },
        ],
        [{ seatNumber: 1, characterId: "successor", tenureId: "old", vote: "order" }]
      )
    ).toEqual({ order: 1, dismiss: 1, outcome: "dismiss" });
  });
});
