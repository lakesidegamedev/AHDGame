import { describe, expect, it } from "vitest";
import { nextBoardElectionTurn } from "./electionSchedule";

describe("nextBoardElectionTurn", () => {
  it("returns the earliest term end among filled seats", () => {
    expect(
      nextBoardElectionTurn([
        { directorName: "Ada", termEndTurn: 190 },
        { directorName: "Bo", termEndTurn: 160 },
        { directorName: null, termEndTurn: 120 },
      ])
    ).toBe(160);
  });

  it("returns null when no seat has a director", () => {
    expect(nextBoardElectionTurn([{ directorName: null, termEndTurn: 120 }])).toBeNull();
    expect(nextBoardElectionTurn(undefined)).toBeNull();
    expect(nextBoardElectionTurn([])).toBeNull();
  });
});
