import { describe, expect, it } from "vitest";
import {
  BOARD_CHAIR_TERM_TURNS,
  BOARD_TERM_TURNS,
  chairTermExpired,
  tallyChairVotes,
} from "./rules";

describe("board chair term rules", () => {
  it("sets the chair term to half a director term", () => {
    expect(BOARD_CHAIR_TERM_TURNS).toBe(BOARD_TERM_TURNS / 2);
  });

  it("treats a chair term as expired when it has no end turn or has passed", () => {
    expect(chairTermExpired(null, 10)).toBe(true);
    expect(chairTermExpired(undefined, 10)).toBe(true);
    expect(chairTermExpired(10, 10)).toBe(true);
    expect(chairTermExpired(11, 10)).toBe(false);
  });

  it("counts only seated directors voting for seated seats and breaks ties by lowest seat", () => {
    const board = [
      { seat: 0, directorCharacterId: "a" },
      { seat: 1, directorCharacterId: "b" },
      { seat: 2, directorCharacterId: "c" },
      { seat: 3, directorCharacterId: "d" },
    ];
    const { winnerSeat, counts } = tallyChairVotes({
      votes: { a: 1, b: 2, c: 1, d: 2, outsider: 0 },
      board,
    });
    expect(counts).toEqual({ "1": 2, "2": 2 });
    expect(winnerSeat).toBe(1);
  });
});
