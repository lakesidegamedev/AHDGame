import { describe, expect, it } from "vitest";
import type { Corporation } from "@/lib/db/types/corporation";
import { nextBoardElectionTurn, openBoardSeats } from "./boardHolders";

type Board = Corporation["boardOfDirectors"];

function seat(overrides: Partial<NonNullable<Board>[number]>) {
  return {
    seat: 0,
    directorCharacterId: null,
    directorName: null,
    termStartTurn: 100,
    termEndTurn: 148,
    votesReceived: 0,
    upForElection: false,
    ...overrides,
  };
}

describe("openBoardSeats", () => {
  it("lists vacant seats in order", () => {
    const board = [
      seat({ seat: 0, directorName: "Ada" }),
      seat({ seat: 1 }),
      seat({ seat: 2 }),
    ] as Board;
    expect(openBoardSeats(board)).toEqual([1, 2]);
  });

  it("returns nothing for a full board or no board", () => {
    expect(openBoardSeats([seat({ seat: 0, directorName: "Ada" })] as Board)).toEqual([]);
    expect(openBoardSeats(undefined)).toEqual([]);
  });
});

describe("nextBoardElectionTurn", () => {
  it("returns the earliest term end among filled seats", () => {
    const board = [
      seat({ seat: 0, directorName: "Ada", termEndTurn: 190 }),
      seat({ seat: 1, directorName: "Bo", termEndTurn: 160 }),
      seat({ seat: 2, termEndTurn: 120 }),
    ] as Board;
    expect(nextBoardElectionTurn(board)).toBe(160);
  });

  it("ignores vacant seats and returns null without directors", () => {
    expect(nextBoardElectionTurn([seat({ seat: 0, termEndTurn: 120 })] as Board)).toBeNull();
    expect(nextBoardElectionTurn(undefined)).toBeNull();
  });
});
