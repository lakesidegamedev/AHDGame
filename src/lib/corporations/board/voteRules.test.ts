import { describe, expect, it } from "vitest";

import {
  BOARD_REMOVAL_VOTE_COOLDOWN_TURNS,
  BOARD_REMOVAL_VOTE_PASS_PCT,
  BOARD_VOTE_MIN_TURNS,
  SOLE_DIRECTOR_CHAIR_VOTE_TURNS,
  UNCONTESTED_BOARD_VOTE_TURNS,
  boardRemovalCooldownRemaining,
  boardVoteMinTurns,
  boardVoteReady,
  boardVoteResolvesTurn,
  boardVoteTurnsRemaining,
  boardVoteUncontested,
  chairVoteMinTurns,
  seatedDirectorIds,
  soleDirectorChairVoteUncontested,
  tallyBoardRemovalVotes,
} from "./voteRules";

describe("board vote timing rules", () => {
  it("keeps a vote open for the minimum three turns", () => {
    expect(BOARD_VOTE_MIN_TURNS).toBe(3);
    expect(boardVoteReady(10, 12)).toBe(false);
    expect(boardVoteReady(10, 13)).toBe(true);
    expect(boardVoteResolvesTurn(10)).toBe(13);
    expect(boardVoteTurnsRemaining(10, 11)).toBe(2);
    expect(boardVoteTurnsRemaining(10, 13)).toBe(0);
  });

  it("lets legacy votes without an open turn resolve", () => {
    expect(boardVoteReady(null, 20)).toBe(true);
    expect(boardVoteReady(undefined, 20)).toBe(true);
    expect(boardVoteResolvesTurn(null)).toBeNull();
    expect(boardVoteTurnsRemaining(null, 20)).toBe(0);
  });

  it("shares a 24-turn removal cooldown", () => {
    expect(BOARD_REMOVAL_VOTE_COOLDOWN_TURNS).toBe(24);
    expect(boardRemovalCooldownRemaining(30, 10)).toBe(20);
    expect(boardRemovalCooldownRemaining(30, 30)).toBe(0);
    expect(boardRemovalCooldownRemaining(null, 10)).toBe(0);
  });

  it("weights removal votes by shares and requires 60 percent of votes cast", () => {
    expect(BOARD_REMOVAL_VOTE_PASS_PCT).toBe(60);
    const shareholders = [
      { characterId: "a", shares: 700 },
      { characterId: "b", shares: 300 },
      { corporationId: "corp1", shares: 100 },
    ];
    expect(
      tallyBoardRemovalVotes({
        votes: { a: "yes", b: "no", "corp:corp1": "no" },
        shareholders,
      })
    ).toEqual({
      yesShares: 700,
      noShares: 400,
      totalCastShares: 1100,
      thresholdShares: 660,
      passed: true,
    });

    expect(
      tallyBoardRemovalVotes({
        votes: { a: "yes", b: "no" },
        shareholders: [
          { characterId: "a", shares: 599 },
          { characterId: "b", shares: 401 },
        ],
      })
    ).toMatchObject({
      yesShares: 599,
      totalCastShares: 1000,
      thresholdShares: 600,
      passed: false,
    });
    expect(
      tallyBoardRemovalVotes({
        votes: { a: "no", b: "yes" },
        shareholders,
      }).passed
    ).toBe(false);
    expect(tallyBoardRemovalVotes({ votes: { a: "yes" }, shareholders: [] })).toEqual({
      yesShares: 0,
      noShares: 0,
      totalCastShares: 0,
      thresholdShares: 0,
      passed: false,
    });
    expect(
      tallyBoardRemovalVotes({
        votes: { ghost: "yes" },
        shareholders: [{ characterId: "a", shares: 100 }],
      }).passed
    ).toBe(false);
  });

  it("passes a removal vote at exactly 60 percent of votes cast", () => {
    const shareholders = [
      { characterId: "a", shares: 60 },
      { characterId: "b", shares: 40 },
      { characterId: "c", shares: 900 },
    ];
    expect(tallyBoardRemovalVotes({ votes: { a: "yes", b: "no" }, shareholders })).toEqual({
      yesShares: 60,
      noShares: 40,
      totalCastShares: 100,
      thresholdShares: 60,
      passed: true,
    });
  });

  it("does not count shareholders who do not vote", () => {
    const shareholders = [
      { characterId: "a", shares: 100 },
      { characterId: "b", shares: 900 },
    ];
    expect(tallyBoardRemovalVotes({ votes: { a: "yes" }, shareholders })).toEqual({
      yesShares: 100,
      noShares: 0,
      totalCastShares: 100,
      thresholdShares: 60,
      passed: true,
    });
    expect(tallyBoardRemovalVotes({ votes: { a: "no" }, shareholders }).passed).toBe(false);
    expect(tallyBoardRemovalVotes({ votes: {}, shareholders })).toMatchObject({
      totalCastShares: 0,
      thresholdShares: 0,
      passed: false,
    });
  });
});

describe("sole director chair votes", () => {
  const board = [
    { seat: 0, directorCharacterId: "a" },
    { seat: 1, directorCharacterId: null },
  ];

  it("treats the only seated director's own vote as uncontested", () => {
    expect(soleDirectorChairVoteUncontested({ votes: { a: 0 }, board })).toBe(true);
    expect(SOLE_DIRECTOR_CHAIR_VOTE_TURNS).toBe(1);
    expect(chairVoteMinTurns({ votes: { a: 0 }, board })).toBe(1);
  });

  it("keeps the six-turn window for a contested board", () => {
    const twoSeated = [
      { seat: 0, directorCharacterId: "a" },
      { seat: 1, directorCharacterId: "b" },
    ];
    expect(soleDirectorChairVoteUncontested({ votes: { a: 1 }, board: twoSeated })).toBe(false);
    expect(chairVoteMinTurns({ votes: { a: 1 }, board: twoSeated })).toBe(BOARD_VOTE_MIN_TURNS);
  });

  it("ignores votes for another seat or from a departed director", () => {
    expect(soleDirectorChairVoteUncontested({ votes: { a: 1 }, board })).toBe(false);
    expect(soleDirectorChairVoteUncontested({ votes: { ghost: 0 }, board })).toBe(false);
    expect(
      soleDirectorChairVoteUncontested({
        votes: {},
        board: [{ seat: 0, directorCharacterId: null }],
      })
    ).toBe(false);
  });
});

describe("uncontested board votes", () => {
  it("counts seated directors and ignores empty seat ids", () => {
    expect(
      seatedDirectorIds([
        { directorCharacterId: "a" },
        { directorCharacterId: null },
        { directorCharacterId: "" },
      ])
    ).toEqual(["a"]);
  });

  it("settles on the next turn once every seated director has voted", () => {
    expect(UNCONTESTED_BOARD_VOTE_TURNS).toBe(1);
    expect(boardVoteUncontested({ seatedDirectorIds: ["a"], voterIds: ["a"] })).toBe(true);
    expect(boardVoteUncontested({ seatedDirectorIds: ["a", "b"], voterIds: ["a", "b"] })).toBe(
      true
    );
    expect(boardVoteMinTurns({ seatedDirectorIds: ["a", "b"], voterIds: ["a", "b"] })).toBe(1);
  });

  it("keeps the six-turn window while a seated director has not voted", () => {
    expect(boardVoteUncontested({ seatedDirectorIds: ["a", "b"], voterIds: ["a"] })).toBe(false);
    // Extra votes from people outside the board do not close the vote.
    expect(
      boardVoteUncontested({ seatedDirectorIds: ["a", "b"], voterIds: ["a", "outsider"] })
    ).toBe(false);
    expect(boardVoteMinTurns({ seatedDirectorIds: ["a", "b"], voterIds: ["a"] })).toBe(
      BOARD_VOTE_MIN_TURNS
    );
  });

  it("does not treat a board with no seated directors as uncontested", () => {
    expect(boardVoteUncontested({ seatedDirectorIds: [], voterIds: ["a"] })).toBe(false);
    expect(boardVoteMinTurns({ seatedDirectorIds: [], voterIds: ["a"] })).toBe(
      BOARD_VOTE_MIN_TURNS
    );
  });

  it("shortens a chair vote only when every seated director cast a valid vote", () => {
    const twoSeated = [
      { seat: 0, directorCharacterId: "a" },
      { seat: 1, directorCharacterId: "b" },
    ];
    expect(chairVoteMinTurns({ votes: { a: 1, b: 1 }, board: twoSeated })).toBe(1);
    expect(chairVoteMinTurns({ votes: { a: 1 }, board: twoSeated })).toBe(BOARD_VOTE_MIN_TURNS);
    expect(chairVoteMinTurns({ votes: { a: 1, b: 5 }, board: twoSeated })).toBe(
      BOARD_VOTE_MIN_TURNS
    );
    expect(chairVoteMinTurns({ votes: { a: 1, b: 1, ghost: 0 }, board: twoSeated })).toBe(1);
  });
});
