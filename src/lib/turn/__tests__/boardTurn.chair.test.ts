import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

let corps: Array<Record<string, unknown>> = [];
let bulkOps: Array<Record<string, unknown>> = [];

vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({
    find: () => ({ toArray: async () => corps }),
    updateMany: async () => ({ modifiedCount: 0 }),
    bulkWrite: async (ops: Array<Record<string, unknown>>) => {
      bulkOps = ops;
    },
  }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({
    find: () => ({ toArray: async () => [] }),
  }),
}));
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn(async () => undefined) }));

import { processBoardTurn } from "../boardTurn";

function makeCorp(overrides: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    name: "Cobalt Finch",
    ceoId: new ObjectId(),
    ceoType: "character",
    ceoVacant: false,
    boardOfDirectors: [
      {
        seat: 0,
        directorCharacterId: new ObjectId(),
        directorName: "Avery Lane",
        termStartTurn: 0,
        termEndTurn: 100,
      },
      {
        seat: 1,
        directorCharacterId: new ObjectId(),
        directorName: "Marcus Sterling",
        termStartTurn: 0,
        termEndTurn: 100,
      },
    ],
    shareholders: [],
    totalShares: 100,
    ...overrides,
  };
}

function mergedSet(): Record<string, unknown> {
  return bulkOps.reduce<Record<string, unknown>>((acc, op) => {
    const update = (op.updateOne as { update?: { $set?: Record<string, unknown> } }).update;
    return { ...acc, ...(update?.$set ?? {}) };
  }, {});
}

describe("board chair term turn resolution", () => {
  beforeEach(() => {
    bulkOps = [];
    corps = [];
  });

  it("elects the chair for half a board term when a vote resolves", async () => {
    const corp: Record<string, unknown> = makeCorp({
      boardChairSeat: null,
      boardChairTermEndTurn: null,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: 18,
    });
    const board = corp.boardOfDirectors as Array<{ directorCharacterId: ObjectId }>;
    corp.boardChairVotes = {
      [board[0].directorCharacterId.toString()]: 1,
      [board[1].directorCharacterId.toString()]: 1,
    };
    corps = [corp];

    await processBoardTurn({} as never, 24);

    expect(mergedSet()).toMatchObject({
      boardChairSeat: 1,
      boardChairTermStartTurn: 24,
      boardChairTermEndTurn: 96,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: null,
    });
  });

  it("keeps a chair vote open for three turns while a seated director has not voted", async () => {
    const corp: Record<string, unknown> = makeCorp({
      boardChairSeat: null,
      boardChairTermEndTurn: null,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: 20,
    });
    const board = corp.boardOfDirectors as Array<{ directorCharacterId: ObjectId }>;
    corp.boardChairVotes = { [board[0].directorCharacterId.toString()]: 1 };
    corps = [corp];

    await processBoardTurn({} as never, 22);
    expect(mergedSet().boardChairSeat).toBeUndefined();

    await processBoardTurn({} as never, 23);
    expect(mergedSet()).toMatchObject({
      boardChairSeat: 1,
      boardChairTermStartTurn: 23,
      boardChairTermEndTurn: 95,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: null,
    });
  });

  it("elects the chair on the next turn when every seated director has voted", async () => {
    const corp: Record<string, unknown> = makeCorp({
      boardChairSeat: null,
      boardChairTermEndTurn: null,
      boardChairVoteOpenedTurn: 20,
    });
    const board = corp.boardOfDirectors as Array<{ directorCharacterId: ObjectId }>;
    corp.boardChairVotes = {
      [board[0].directorCharacterId.toString()]: 1,
      [board[1].directorCharacterId.toString()]: 1,
    };
    corps = [corp];

    await processBoardTurn({} as never, 20);
    expect(mergedSet().boardChairSeat).toBeUndefined();

    await processBoardTurn({} as never, 21);
    expect(mergedSet()).toMatchObject({
      boardChairSeat: 1,
      boardChairTermStartTurn: 21,
      boardChairTermEndTurn: 93,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: null,
    });
  });

  it("elects a sole seated director at the next turn without waiting three turns", async () => {
    const soleDirector = new ObjectId();
    const corp: Record<string, unknown> = makeCorp({
      boardOfDirectors: [
        {
          seat: 0,
          directorCharacterId: soleDirector,
          directorName: "Sole Owner",
          termStartTurn: 0,
          termEndTurn: 100,
        },
      ],
      boardChairSeat: null,
      boardChairTermEndTurn: null,
      boardChairVotes: { [soleDirector.toString()]: 0 },
      boardChairVoteOpenedTurn: 20,
    });
    corps = [corp];

    await processBoardTurn({} as never, 21);

    expect(mergedSet()).toMatchObject({
      boardChairSeat: 0,
      boardChairTermStartTurn: 21,
      boardChairTermEndTurn: 93,
      boardChairVotes: {},
      boardChairVoteOpenedTurn: null,
    });
  });

  it("still waits three turns when a second director is seated", async () => {
    const corp: Record<string, unknown> = makeCorp({
      boardChairSeat: null,
      boardChairTermEndTurn: null,
      boardChairVoteOpenedTurn: 20,
    });
    const board = corp.boardOfDirectors as Array<{ directorCharacterId: ObjectId }>;
    corp.boardChairVotes = { [board[0].directorCharacterId.toString()]: 1 };
    corps = [corp];

    await processBoardTurn({} as never, 21);
    expect(mergedSet().boardChairSeat).toBeUndefined();
  });

  it("clears the chair when the term ends without votes", async () => {
    const corp = makeCorp({ boardChairSeat: 0, boardChairTermEndTurn: 24 });
    corps = [corp];

    await processBoardTurn({} as never, 24);

    expect(mergedSet()).toMatchObject({
      boardChairSeat: null,
      boardChairTermStartTurn: null,
      boardChairTermEndTurn: null,
    });
  });

  it("keeps a chair whose term is still running", async () => {
    const corp = makeCorp({ boardChairSeat: 0, boardChairTermEndTurn: 48 });
    corps = [corp];

    await processBoardTurn({} as never, 24);

    expect(mergedSet().boardChairSeat).toBeUndefined();
  });
});
