import { describe, expect, it } from "vitest";
import {
  boardModeEffects,
  boardSeatsForMode,
  resizeBoardForMode,
  resolveBoardMode,
} from "./boardMode";

describe("boardMode", () => {
  it("defaults unknown values to simplified", () => {
    expect(resolveBoardMode(undefined)).toBe("simplified");
    expect(resolveBoardMode("other")).toBe("simplified");
    expect(resolveBoardMode("none")).toBe("none");
    expect(resolveBoardMode("full")).toBe("full");
  });

  it("assigns seat counts by mode", () => {
    expect(boardSeatsForMode("none", 1_000_000)).toBe(0);
    expect(boardSeatsForMode("simplified", 1_000_000)).toBe(3);
    expect(boardSeatsForMode("full", 100_000)).toBe(3);
    expect(boardSeatsForMode("full", 500_000)).toBe(5);
  });

  it("gives public corps a slight buff for full and slight nerf plus risk for none", () => {
    expect(boardModeEffects({ mode: "full", isPublic: true })).toMatchObject({
      trustModifier: 0.03,
      regulatoryRiskPct: 0,
    });
    expect(boardModeEffects({ mode: "none", isPublic: true })).toMatchObject({
      trustModifier: -0.03,
      regulatoryRiskPct: 8,
    });
    expect(boardModeEffects({ mode: "none", isPublic: false })).toMatchObject({
      trustModifier: 0,
      regulatoryRiskPct: 0,
    });
  });

  it("resizes board seats cleanly when switching modes", () => {
    const existing = [
      {
        seat: 0,
        directorCharacterId: "d1",
        directorName: "Alice",
        termStartTurn: 0,
        termEndTurn: 144,
        votesReceived: 10,
        upForElection: false,
      },
    ];
    expect(
      resizeBoardForMode({ existing, mode: "none", totalShares: 500_000, currentTurn: 20 })
    ).toEqual({ boardMode: "none", boardSeatCount: 0, boardOfDirectors: [] });

    const expanded = resizeBoardForMode({
      existing,
      mode: "full",
      totalShares: 500_000,
      currentTurn: 20,
    });
    expect(expanded.boardSeatCount).toBe(5);
    expect(expanded.boardOfDirectors).toHaveLength(5);
    expect(expanded.boardOfDirectors[0].directorName).toBe("Alice");
    expect(expanded.boardOfDirectors[4].directorName).toBeNull();
  });
});
