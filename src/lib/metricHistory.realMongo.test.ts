import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { METRIC_HISTORY_CAP, snapshotMetricHistory } from "./metricHistory";

it.skipIf(!REAL_MONGO_ENABLED)(
  "appends once to mature histories and recovers mixed histories without repricing a turn",
  async () => {
    const mongo = await startIsolatedMongod("ahd-macro-history-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const metrics = db.collection<{ _id: string; economic: Record<string, { value: number }> }>(
        "macroMetrics"
      );
      type Series = Array<{ turn: number; value: number }>;
      const history = db.collection<{ _id: string; economic: Record<string, Series | null> }>(
        "macroMetricsHistory"
      );
      const points = Array.from({ length: METRIC_HISTORY_CAP }, (_, i) => ({ turn: i, value: i }));
      await metrics.insertOne({ _id: "A", economic: { output: { value: 8 } } });
      await history.insertOne({ _id: "A", economic: { output: points } });
      const updates: unknown[] = [];
      client.on("commandStarted", (event) => {
        if (event.command.update === "macroMetricsHistory")
          updates.push(event.command.updates[0].u);
      });
      const turn = METRIC_HISTORY_CAP;
      expect(await snapshotMetricHistory(db, turn)).toBe(1);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toHaveProperty("$push");
      const first = [...points.slice(1), { turn, value: 8 }];
      expect((await history.findOne({ _id: "A" }))!.economic.output).toEqual(first);

      await metrics.updateOne({ _id: "A" }, { $set: { "economic.output.value": 19 } });
      await metrics.insertMany(
        ["B", "C", "D"].map((_id) => ({
          _id,
          economic: { output: { value: 7 }, cost: { value: 4 } },
        }))
      );
      const future = [
        { turn: turn + 3, value: 10 },
        { turn: 1, value: 0 },
      ];
      await history.insertMany([
        { _id: "B", economic: { output: future, cost: [] } },
        { _id: "C", economic: { output: null, cost: [] } },
      ]);
      await snapshotMetricHistory(db, turn);
      expect((await history.findOne({ _id: "A" }))!.economic.output).toEqual(first);
      expect((await history.findOne({ _id: "B" }))!.economic).toEqual({
        output: future,
        cost: [{ turn, value: 4 }],
      });
      for (const _id of ["C", "D"]) {
        expect((await history.findOne({ _id }))!.economic).toEqual({
          output: [{ turn, value: 7 }],
          cost: [{ turn, value: 4 }],
        });
      }
      await Promise.all([snapshotMetricHistory(db, turn + 1), snapshotMetricHistory(db, turn + 1)]);
      expect((await history.findOne({ _id: "A" }))!.economic.output).toEqual([
        ...first.slice(1),
        { turn: turn + 1, value: 19 },
      ]);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  30_000
);
