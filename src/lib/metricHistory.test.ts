vi.mock("@/lib/turn/withTurnValueSettlement", () => ({
  withTurnValueSettlement: async (
    db: unknown,
    _phase: string,
    _turn: number,
    work: (db: unknown) => Promise<unknown>
  ) => work(db),
}));
import { historyAppendInfo } from "@/lib/test-utils/historyAppendInfo";
import { describe, it, expect, vi } from "vitest";
import type { Db } from "mongodb";
import { METRIC_HISTORY_CAP, snapshotMetricHistory } from "./metricHistory";

const mongoDb = (value: unknown): Db => value as Db;

function makeDb(stateMetrics: unknown[]) {
  const bulkWrite = vi.fn().mockResolvedValue({ ok: 1 });

  return {
    collection: vi.fn((name: string) => {
      // SP5: economic fixtures live on macroMetrics; the political store is
      // empty here and both history collections share the captured bulkWrite.
      if (name === "macroMetrics") {
        return {
          find: () => ({ toArray: async () => stateMetrics }),
        };
      }
      if (name === "stateMetrics") {
        return {
          find: () => ({ toArray: async () => [] }),
        };
      }

      if (name === "stateMetricHistory" || name === "macroMetricsHistory") {
        return { bulkWrite };
      }

      throw new Error(`Unexpected collection: ${name}`);
    }),
    _bulkWrite: bulkWrite,
  };
}

describe("snapshotMetricHistory", () => {
  it("snapshots precomputed national docs once using their stored values", async () => {
    const db = makeDb([
      { _id: "TX", economic: { unemploymentRate: { value: 5 } } },
      { _id: "NY", economic: { unemploymentRate: { value: 3 } } },
      {
        _id: "federal",
        economic: {
          unemploymentRate: { value: 9.5 },
          gdpGrowth: { value: 2.7 },
        },
      },
    ]);

    const snapshots = await snapshotMetricHistory(mongoDb(db), 12);
    expect(snapshots).toBe(3);

    expect(db._bulkWrite).toHaveBeenCalledTimes(1);

    const [ops] = db._bulkWrite.mock.calls[0] as Array<
      Array<{ updateOne: { filter: { _id: string }; update: unknown } }>
    >;
    expect(ops.map((op) => op.updateOne.filter._id)).toEqual(["TX", "NY", "federal"]);
    const federalOp = ops[2];
    const update = federalOp.updateOne.update as Array<{ $set: Record<string, unknown> }>;
    expect(historyAppendInfo(update[0].$set["economic.unemploymentRate"])).toEqual({
      point: { turn: 12, value: 9.5 },
      cap: METRIC_HISTORY_CAP,
    });
    expect(historyAppendInfo(update[0].$set["economic.gdpGrowth"])).toEqual({
      point: { turn: 12, value: 2.7 },
      cap: METRIC_HISTORY_CAP,
    });
  });

  it("writes independent snapshots in batches of 25", async () => {
    const docs = Array.from({ length: 26 }, (_, index) => ({
      _id: `state-${index}`,
      economic: { unemploymentRate: { value: index } },
    }));
    const db = makeDb(docs);
    expect(await snapshotMetricHistory(mongoDb(db), 12)).toBe(26);
    expect(db._bulkWrite.mock.calls.map(([ops]) => ops.length)).toEqual([25, 1]);
    expect(db._bulkWrite.mock.calls.every(([, options]) => options.ordered === false)).toBe(true);
  });
});
