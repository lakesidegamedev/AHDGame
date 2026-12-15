import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

let corps: Array<Record<string, unknown>> = [];
let bulkOps: Array<Record<string, unknown>> = [];

vi.mock("@/lib/db/repositories/corporations", () => ({
  corporationsCollection: () => ({
    find: () => ({ toArray: async () => corps }),
    bulkWrite: async (ops: Array<Record<string, unknown>>) => {
      bulkOps = ops;
    },
  }),
}));
vi.mock("@/lib/notifications", () => ({ createNotifications: vi.fn(async () => undefined) }));

import { processBoardTurn } from "../boardTurn";

function makeCorp(overrides: Record<string, unknown> = {}) {
  return {
    _id: new ObjectId(),
    name: "Cobalt Finch",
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
      boardChairTermEndTurn: 48,
      boardChairVotes: {},
    });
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
