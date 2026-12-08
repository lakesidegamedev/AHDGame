import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { boundedHistoryFilter } from "./historyPruneFilter";
import { RETENTION_POLICIES, RetentionMode } from "./policy";
import { TURN_LOG_MIN_AGE_MS, wealthListComparisonTurn } from "./rules/historyWindows";

const now = Date.UTC(2026, 11, 8);
const noMatch = { _id: { $exists: false } };

function fixture(rows: unknown[] = []) {
  const aggregate = vi.fn(() => ({ toArray: async () => rows }));
  const findOne = vi.fn(async () => rows[0]);
  const collection = vi.fn(() => ({ aggregate, findOne }));
  return { db: { collection } as unknown as Db, collection, aggregate, findOne };
}

describe("bounded history eligibility", () => {
  it.each([
    ["corporationPortfolioHistory", 720, 20_000],
    ["wealthListHistory", 168, 20_000],
    ["analyticsRecords", 2160, 20_000],
    ["turnLogs", 2160, 20_000],
    ["securityTelemetry", 504, 256],
  ])("caps %s while retaining %s turns", (collection, windowTurns, batchLimit) => {
    expect(RETENTION_POLICIES.find((policy) => policy.collection === collection)).toMatchObject({
      batchLimit,
      mode: RetentionMode.ARCHIVE_DELETE,
      windowTurns,
    });
  });

  it.each([NaN, Infinity, -1, 0, 1, 1.5])("ignores an unusable cutoff %s", async (cutoff) => {
    const { db, collection } = fixture();
    expect(await boundedHistoryFilter(db, "corporationPortfolioHistory", cutoff, now, {})).toEqual(
      noMatch
    );
    expect(collection).not.toHaveBeenCalled();
  });

  it("only expires delivery markers with known turns strictly before the cutoff", async () => {
    const { db } = fixture();
    const filter = await boundedHistoryFilter(db, "analyticsRecords", 121, now, {});
    expect(filter.value).toEqual({ $gt: 0, $lt: 121 });
    expect(filter._id.$regex.test("posthog-event:" + "a1".repeat(32))).toBe(true);
    for (const id of ["player-wealth", "character-activation:live:123", "posthog-event:legacy"]) {
      expect(filter._id.$regex.test(id)).toBe(false);
    }
  });

  it("applies the security export boundary without a wall-clock conversion", async () => {
    const { db, collection } = fixture();
    expect(await boundedHistoryFilter(db, "securityTelemetry", 496, now, {})).toEqual({
      turn: { $lt: 496 },
    });
    expect(collection).not.toHaveBeenCalled();
  });

  it("protects the current iteration clock anchor and recent wall-clock diagnostics", async () => {
    const { db, findOne } = fixture([{ turn: 800 }]);
    const iteration = { type: "Alpha" as const, number: 2 };
    expect(await boundedHistoryFilter(db, "turnLogs", 900, now, { iteration })).toEqual({
      turn: { $lt: 800 },
      createdAt: { $lt: new Date(now - TURN_LOG_MIN_AGE_MS) },
    });
    expect(findOne).toHaveBeenCalledWith(
      { success: true, "iteration.type": "Alpha", "iteration.number": 2 },
      { sort: { turn: -1, gameTime: -1 }, projection: { turn: 1 } }
    );
    expect(await boundedHistoryFilter(db, "turnLogs", 700, now, { iteration })).toMatchObject({
      turn: { $lt: 700 },
    });
  });

  it("keeps all turn logs when clock recovery has no successful log", async () => {
    const { db } = fixture();
    expect(await boundedHistoryFilter(db, "turnLogs", 900, now, {})).toEqual(noMatch);
  });

  it("retains the newest 500 chart rows and all rows at the boundary turn", async () => {
    const dense = new ObjectId();
    const sparse = new ObjectId();
    const irregular = new ObjectId();
    const { db, aggregate } = fixture([
      { _id: dense, floor: [{ turn: 900 }] },
      { _id: sparse, floor: [] },
      { _id: irregular, floor: [{ turn: 420 }] },
    ]);
    expect(await boundedHistoryFilter(db, "corporationPortfolioHistory", 700, now, {})).toEqual({
      $or: [
        { corporationId: dense, turn: { $lt: 700 } },
        { corporationId: irregular, turn: { $lt: 420 } },
      ],
    });
    expect(aggregate).toHaveBeenCalledWith(
      [
        { $project: { _id: 1 } },
        {
          $lookup: {
            from: "corporationPortfolioHistory",
            localField: "_id",
            foreignField: "corporationId",
            pipeline: [
              { $sort: { turn: -1 } },
              { $skip: 499 },
              { $limit: 1 },
              { $project: { _id: 0, turn: 1 } },
            ],
            as: "floor",
          },
        },
      ],
      { maxTimeMS: 10_000 }
    );
  });

  it("keeps the leaderboard comparison point even when it predates the age window", async () => {
    const { db, aggregate } = fixture([
      { _id: "nyse", floor: [{ turn: 80 }] },
      { _id: "ftse", floor: [] },
      { _id: "global", floor: [{ turn: 420 }] },
    ]);
    expect(await boundedHistoryFilter(db, "wealthListHistory", 400, now, {})).toEqual({
      $or: [
        { exchange: "nyse", turn: { $lt: 80 } },
        { exchange: "global", turn: { $lt: 400 } },
      ],
    });
    expect(aggregate).toHaveBeenCalledWith(
      [
        { $project: { turn: 1 } },
        {
          $lookup: expect.objectContaining({
            foreignField: "exchange",
            let: { target: { $max: [1, { $subtract: ["$turn", 24] }] } },
            pipeline: [
              { $match: { $expr: { $lte: ["$turn", "$$target"] } } },
              { $sort: { turn: -1 } },
              { $limit: 1 },
              { $project: { _id: 0, turn: 1 } },
            ],
          }),
        },
      ],
      { maxTimeMS: 10_000 }
    );
    expect(wealthListComparisonTurn(25)).toBe(1);
    expect(wealthListComparisonTurn(50)).toBe(26);
  });

  it("keeps small collections with no group old enough for pruning", async () => {
    const { db } = fixture([{ _id: "global", floor: [] }]);
    expect(await boundedHistoryFilter(db, "wealthListHistory", 400, now, {})).toEqual(noMatch);
  });
});
