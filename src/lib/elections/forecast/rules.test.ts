import { describe, expect, it } from "vitest";
import {
  brierScore,
  buildForecastLeaderboard,
  normalizeForecast,
  winnerFromCandidates,
} from "./rules";

describe("forecast league rules", () => {
  it("normalises positive fields to one and drops empty entries", () => {
    expect(normalizeForecast({ a: 2, b: 2, c: 0 })).toEqual({ a: 0.5, b: 0.5 });
    expect(normalizeForecast({ a: 1 })).toBeNull();
    expect(normalizeForecast({ a: -1, b: 1 })).toBeNull();
  });

  it("keeps an equal third of the probability for each candidate", () => {
    expect(normalizeForecast({ a: 1, b: 1, c: 1 })).toEqual({
      a: 1 / 3,
      b: 1 / 3,
      c: 1 / 3,
    });
  });

  it("scores the whole distribution, not just the winner", () => {
    const certain = brierScore({ a: 1, b: 0 }, "a");
    const spread = brierScore({ a: 0.5, b: 0.5 }, "a");
    const wrong = brierScore({ a: 0, b: 1 }, "a");
    expect(certain).toBe(0);
    expect(spread).toBeGreaterThan(certain);
    expect(wrong).toBeGreaterThan(spread);
  });

  it("treats an omitted candidate as zero probability", () => {
    expect(brierScore({ a: 1 }, "b")).toBeGreaterThan(brierScore({ a: 0.5, b: 0.5 }, "b"));
  });

  it("divides by the full field so naming fewer candidates is not a shortcut", () => {
    const shortBallot = brierScore({ a: 1 }, "b", 4);
    const fullBallot = brierScore({ a: 0.5, b: 0.5, c: 0, d: 0 }, "b", 4);
    expect(shortBallot).toBeGreaterThan(fullBallot);
  });

  it("ranks a clear winner and refuses a tie", () => {
    expect(
      winnerFromCandidates(
        [
          { id: "a", electoralVotes: 300 },
          { id: "b", electoralVotes: 238 },
        ],
        true
      )
    ).toBe("a");
    expect(
      winnerFromCandidates([
        { id: "a", totalVotes: 100 },
        { id: "b", totalVotes: 100 },
      ])
    ).toBeNull();
  });

  it("orders the leaderboard by average Brier and then by races scored", () => {
    const board = buildForecastLeaderboard([
      { characterId: "a", name: "A", brier: 0.2 },
      { characterId: "b", name: "B", brier: 0.1 },
      { characterId: "a", name: "A", brier: 0.4 },
    ]);
    expect(board.map((row) => row.characterId)).toEqual(["b", "a"]);
    expect(board[1].races).toBe(2);
    expect(board[1].averageBrier).toBeCloseTo(0.3, 10);
    expect(board[1].bestBrier).toBeCloseTo(0.2, 10);
  });
});
