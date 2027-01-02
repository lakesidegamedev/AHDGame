import { describe, expect, it, vi } from "vitest";
import {
  createDetectorProvider,
  DETECTOR_SOURCES,
  DETECTOR_STREAK_COLLECTION,
  loadDetectorWorld,
} from "./detectors";

interface Fake {
  resolved?: { endTurn: number; countryIds: string[]; regionIds: string[] }[];
  streaks: { _id: string; detectorId: string; key: string; count: number; lastTurn: number }[];
  unemployment: Record<string, number>;
}

function makeDb(fake: Fake) {
  const bulkWrite = vi.fn(async () => ({}));
  const cursor = (rows: unknown[]) => ({ toArray: async () => rows });
  const db = {
    collection(name: string) {
      return {
        find() {
          if (name === "states") {
            return cursor([
              { _id: "tx", countryId: "US" },
              { _id: "oh", countryId: "US" },
            ]);
          }
          if (name === "macroMetrics") {
            return cursor(
              Object.entries(fake.unemployment).map(([id, value]) => ({
                _id: id,
                economic: { unemploymentRate: { value } },
              }))
            );
          }
          if (name === DETECTOR_STREAK_COLLECTION) return cursor(fake.streaks);
          if (name === "crises") return cursor(fake.resolved ?? []);
          return cursor([]);
        },
        bulkWrite: name === DETECTOR_STREAK_COLLECTION ? bulkWrite : vi.fn(),
      };
    },
  };
  return { db: db as never, bulkWrite };
}

const regionalJobs = DETECTOR_SOURCES.find((s) => s.spec.id === "detector-regional-jobs")!;
const provider = createDetectorProvider(regionalJobs);

describe("regional jobs detector", () => {
  it("does not open on the first turn over the threshold, but starts the streak", async () => {
    const { db, bulkWrite } = makeDb({
      streaks: [],
      unemployment: { tx: 19, oh: 5 },
    });
    expect(await provider.load({ db, turn: 20 })).toEqual([]);
    const ops = (bulkWrite.mock.calls as unknown as unknown[][])[0][0] as {
      updateOne: { filter: { _id: string } };
    }[];
    expect(ops.map((op) => op.updateOne.filter._id)).toEqual(["detector-regional-jobs|tx"]);
  });

  it("opens once the run is long enough and names the region and its country", async () => {
    const { db } = makeDb({
      streaks: [
        {
          _id: "detector-regional-jobs|tx",
          detectorId: "detector-regional-jobs",
          key: "tx",
          count: 7,
          lastTurn: 19,
        },
      ],
      unemployment: { tx: 19, oh: 5 },
    });
    const candidates = await provider.load({ db, turn: 20 });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      definitionId: "emergent-regional-unemployment",
      scope: "state",
      countryIds: ["US"],
      regionIds: ["tx"],
    });
  });

  it("does not reopen in a region where one of the same kind just ended", async () => {
    const streaks = [
      {
        _id: "detector-regional-jobs|tx",
        detectorId: "detector-regional-jobs",
        key: "tx",
        count: 7,
        lastTurn: 19,
      },
    ];
    const cooling = makeDb({
      streaks,
      unemployment: { tx: 19 },
      resolved: [{ endTurn: 10, countryIds: ["US"], regionIds: ["tx"] }],
    });
    expect(await provider.load({ db: cooling.db, turn: 20 })).toEqual([]);

    const elsewhere = makeDb({
      streaks,
      unemployment: { tx: 19 },
      resolved: [{ endTurn: 10, countryIds: ["US"], regionIds: ["oh"] }],
    });
    expect(await provider.load({ db: elsewhere.db, turn: 20 })).toHaveLength(1);
  });

  it("drops a streak when the region recovers", async () => {
    const { db, bulkWrite } = makeDb({
      streaks: [
        {
          _id: "detector-regional-jobs|tx",
          detectorId: "detector-regional-jobs",
          key: "tx",
          count: 7,
          lastTurn: 19,
        },
      ],
      unemployment: { tx: 6 },
    });
    expect(await provider.load({ db, turn: 20 })).toEqual([]);
    const ops = (bulkWrite.mock.calls as unknown as unknown[][])[0][0] as {
      deleteMany: { filter: { _id: { $in: string[] } } };
    }[];
    expect(ops[0].deleteMany.filter._id.$in).toEqual(["detector-regional-jobs|tx"]);
  });
});

describe("detector sources", () => {
  it("covers recession, banking panic, debt, regional jobs, energy, markets and unrest with sustained runs", () => {
    expect(DETECTOR_SOURCES.map((s) => s.spec.definitionId).sort()).toEqual([
      "emergent-banking-panic",
      "emergent-debt-crisis",
      "emergent-deflation-trap",
      "emergent-energy-shortage",
      "emergent-inflation-crisis",
      "emergent-market-crash",
      "emergent-recession",
      "emergent-regional-unemployment",
      "emergent-unrest-wave",
      "emergent-unrest-wave",
      "emergent-unrest-wave",
    ]);
    for (const { spec } of DETECTOR_SOURCES) expect(spec.sustainedTurns).toBeGreaterThanOrEqual(3);
  });
});

describe("detector round trips", () => {
  it("reads the streak collection once per turn for all detectors", async () => {
    const streakFinds = vi.fn();
    const stateFinds = vi.fn();
    const cursor = (rows: unknown[]) => ({ toArray: async () => rows });
    const db = {
      collection(name: string) {
        return {
          find() {
            if (name === DETECTOR_STREAK_COLLECTION) streakFinds();
            if (name === "states") stateFinds();
            return cursor([]);
          },
          bulkWrite: vi.fn(),
          aggregate: () => cursor([]),
          findOne: async () => null,
        };
      },
    } as never;
    for (const source of DETECTOR_SOURCES) {
      await createDetectorProvider(source).load({ db, turn: 30 });
    }
    expect(streakFinds).toHaveBeenCalledTimes(1);
    expect(stateFinds).toHaveBeenCalledTimes(1);
    await createDetectorProvider(DETECTOR_SOURCES[0]).load({ db, turn: 31 });
    expect(streakFinds).toHaveBeenCalledTimes(2);
  });

  it("shares macro inputs across detectors and keeps regional readings in cursor order", async () => {
    const reads = vi.fn();
    const db = {
      collection(name: string) {
        return {
          find() {
            if (name === "states")
              return {
                toArray: async () => [
                  { _id: "tx", countryId: "US" },
                  { _id: "oh", countryId: "US" },
                ],
              };
            reads(name);
            return {
              toArray: async () => [
                { _id: "oh", economic: { unemploymentRate: { value: 11 } } },
                {
                  _id: "tx",
                  economic: { gdpGrowth: { value: -1 }, unemploymentRate: { value: 17 } },
                },
              ],
            };
          },
        };
      },
    } as never;
    const world = await loadDetectorWorld(db, 23);
    const recession = DETECTOR_SOURCES.find((s) => s.spec.definitionId === "emergent-recession")!;
    expect((await recession.read(world)).map((r) => r.value)).toEqual([-1]);
    expect((await regionalJobs.read(world)).map((r) => [r.key, r.value])).toEqual([
      ["oh", 11],
      ["tx", 17],
    ]);
    expect(reads.mock.calls).toEqual([["macroMetrics"]]);
  });

  it("shares one states read between the detectors and the crisis turn world", async () => {
    const stateFinds = vi.fn();
    const db = {
      collection() {
        return {
          find() {
            stateFinds();
            return { toArray: async () => [{ _id: "tx", countryId: "US" }] };
          },
        };
      },
    } as never;
    const first = await loadDetectorWorld(db, 40);
    const second = await loadDetectorWorld(db, 40);
    expect(second).toBe(first);
    expect(first.allStateIds).toEqual(["tx"]);
    expect(stateFinds).toHaveBeenCalledTimes(1);
  });
});
