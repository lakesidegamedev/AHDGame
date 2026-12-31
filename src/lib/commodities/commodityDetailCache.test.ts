import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import {
  clearCommodityDetailCache,
  getCachedCommodityWorldSnapshot,
  getCachedWorldBookTotals,
} from "./commodityDetailCache";

function createClientDb(
  options: {
    outcomes?: () => Promise<
      { _id: { turn: number; commodity: string }; supply: number; demand: number }[]
    >;
    sectors?: () => Promise<unknown[]>;
  } = {}
) {
  const client = {};
  const counts = new Map<string, number>();
  const bump = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  const outcomesFn =
    options.outcomes ??
    (async () => [{ _id: { turn: 10, commodity: "fertilizers" }, supply: 100, demand: 90 }]);
  const sectorsFn = options.sectors ?? (async () => []);

  const connect = () =>
    ({
      client,
      databaseName: "world",
      collection: (name: string) => ({
        find: vi.fn(() => {
          bump(name);
          const cursor = {
            project: () => cursor,
            toArray: async () => (name === "corporateSectors" ? sectorsFn() : []),
          };
          return cursor;
        }),
        aggregate: vi.fn(() => {
          bump(name);
          return { toArray: outcomesFn };
        }),
      }),
    }) as unknown as Db;

  return { connect, reads: (name: string) => counts.get(name) ?? 0 };
}

describe("commodityDetailCache", () => {
  beforeEach(() => {
    clearCommodityDetailCache();
  });

  it("shares one world scan across concurrent requests and separate Db handles", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const world = createClientDb({
      sectors: async () => {
        await gate;
        return [];
      },
    });

    const p1 = getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    const p2 = getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    const p3 = getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    release();
    await Promise.all([p1, p2, p3]);

    expect(world.reads("corporateSectors")).toBe(1);
    expect(world.reads("corporations")).toBe(1);
    expect(world.reads("states")).toBe(1);

    // Subsequent request on the same turn stays cached
    await getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    expect(world.reads("corporateSectors")).toBe(1);
  });

  it("invalidates the world snapshot on turn advance and sector writes", async () => {
    const world = createClientDb();
    await getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    expect(world.reads("corporateSectors")).toBe(1);

    invalidateSectorSnapshotCache(world.connect());
    await getCachedCommodityWorldSnapshot(world.connect(), 100, { sectorType: 1 });
    expect(world.reads("corporateSectors")).toBe(2);

    await getCachedCommodityWorldSnapshot(world.connect(), 101, { sectorType: 1 });
    expect(world.reads("corporateSectors")).toBe(3);
  });

  it("dedupes concurrent world book total aggregations and does not pin empty or failed results", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const world = createClientDb({
      outcomes: async () => {
        await gate;
        return [{ _id: { turn: 90, commodity: "fertilizers" }, supply: 50, demand: 40 }];
      },
    });

    const [a, b] = await Promise.all([
      (() => {
        const p = getCachedWorldBookTotals(world.connect(), {
          commodity: "fertilizers",
          fromTurn: 1,
          toTurn: 90,
          worldEpochId: "epoch1",
        });
        return p;
      })(),
      (() => {
        const p = getCachedWorldBookTotals(world.connect(), {
          commodity: "fertilizers",
          fromTurn: 1,
          toTurn: 90,
          worldEpochId: "epoch1",
        });
        release();
        return p;
      })(),
    ]);
    expect(world.reads("producerMarketOutcomes")).toBe(1);
    expect(a.get("fertilizers:90")).toEqual({ supply: 50, demand: 40 });
    expect(b.get("fertilizers:90")).toEqual({ supply: 50, demand: 40 });

    // Empty history short-circuits cleanly without querying
    const empty = await getCachedWorldBookTotals(world.connect(), {
      commodity: "fertilizers",
      fromTurn: Infinity,
      toTurn: -Infinity,
      worldEpochId: "epoch1",
    });
    expect(empty.size).toBe(0);
    expect(world.reads("producerMarketOutcomes")).toBe(1);

    // Failed aggregation is evicted so next request retries
    let calls = 0;
    const flaky = createClientDb({
      outcomes: async () => {
        calls += 1;
        if (calls === 1) throw new Error("pool timeout");
        return [{ _id: { turn: 10, commodity: "natural_gas" }, supply: 12, demand: 10 }];
      },
    });
    await expect(
      getCachedWorldBookTotals(flaky.connect(), {
        commodity: "natural_gas",
        fromTurn: 1,
        toTurn: 10,
        worldEpochId: "epoch1",
      })
    ).rejects.toThrow("pool timeout");
    const recovered = await getCachedWorldBookTotals(flaky.connect(), {
      commodity: "natural_gas",
      fromTurn: 1,
      toTurn: 10,
      worldEpochId: "epoch1",
    });
    expect(recovered.get("natural_gas:10")).toEqual({ supply: 12, demand: 10 });
    expect(flaky.reads("producerMarketOutcomes")).toBe(2);

    // Empty totals are not pinned
    const emptyWorld = createClientDb({ outcomes: async () => [] });
    await getCachedWorldBookTotals(emptyWorld.connect(), {
      commodity: "natural_gas",
      fromTurn: 1,
      toTurn: 10,
      worldEpochId: "epoch1",
    });
    await getCachedWorldBookTotals(emptyWorld.connect(), {
      commodity: "natural_gas",
      fromTurn: 1,
      toTurn: 10,
      worldEpochId: "epoch1",
    });
    expect(emptyWorld.reads("producerMarketOutcomes")).toBe(2);
  });
});
