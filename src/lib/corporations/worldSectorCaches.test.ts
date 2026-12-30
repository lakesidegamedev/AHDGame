import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import { loadSharedSlidingDepositRuntimeInputs } from "@/lib/extraction/slidingDepositContext";
import { loadReachableBooks } from "@/lib/trade/queries/loadReachableBooks";
import { loadFundedBuildDemand } from "./loadFundedBuildDemand";
import {
  getWorldSectorSnapshot,
  invalidateSectorSnapshotCache,
  withLiveCompanySectors,
} from "./sectorSnapshotCache";
import { loadTechDiffusionSnapshot } from "./techTree/diffusion";

/** Mimics production, where every getDb() call returns a new wrapper around one client. */
function createClientDb(findOne: (name: string) => unknown = () => null) {
  const client = {};
  const reads = new Map<string, number>();
  const count = (name: string) => reads.set(name, (reads.get(name) ?? 0) + 1);
  const cursor = { toArray: async () => [], project: () => cursor, sort: () => cursor };
  const connect = () =>
    ({
      client,
      databaseName: "world",
      collection: (name: string) => ({
        find: vi.fn(() => (count(name), cursor)),
        aggregate: vi.fn(() => (count(name), cursor)),
        findOne: vi.fn(async () => (count(name), findOne(name))),
      }),
    }) as unknown as Db;
  return { connect, reads: (name: string) => reads.get(name) ?? 0 };
}

describe("world sector caches across database handles", () => {
  it("shares one sector scan between requests and rereads after an order", async () => {
    const world = createClientDb();
    await getWorldSectorSnapshot(world.connect(), 5);
    await getWorldSectorSnapshot(world.connect(), 5);
    expect(world.reads("corporateSectors")).toBe(1);
    invalidateSectorSnapshotCache(world.connect());
    await getWorldSectorSnapshot(world.connect(), 5);
    expect(world.reads("corporateSectors")).toBe(2);
  });

  it("shares the method operator scan for pages but not for turn code", async () => {
    const world = createClientDb();
    await loadTechDiffusionSnapshot(world.connect(), { countryIds: ["UK"] });
    await loadTechDiffusionSnapshot(world.connect(), { countryIds: ["FR"] });
    expect(world.reads("corporateSectors")).toBe(1);
    await loadTechDiffusionSnapshot(world.connect());
    await loadTechDiffusionSnapshot(world.connect());
    expect(world.reads("corporateSectors")).toBe(3);
  });

  it("shares deposit inputs within a turn and reloads on the next", async () => {
    const world = createClientDb();
    await loadSharedSlidingDepositRuntimeInputs(world.connect(), "2027-default", 5);
    await loadSharedSlidingDepositRuntimeInputs(world.connect(), "2027-default", 5);
    expect(world.reads("corporateSectors")).toBe(1);
    await loadSharedSlidingDepositRuntimeInputs(world.connect(), "2027-default", 6);
    expect(world.reads("corporateSectors")).toBe(2);
  });

  it("does not keep a missing trade book for the rest of the turn", async () => {
    let doc: unknown = null;
    const world = createClientDb(() => doc);
    expect(await loadReachableBooks(world.connect(), 5)).toBeNull();
    doc = { books: { UK: {} } };
    expect(await loadReachableBooks(world.connect(), 5)).toEqual({ UK: {} });
    await loadReachableBooks(world.connect(), 5);
    expect(world.reads("tradeFlowSnapshots")).toBe(2);
  });

  it("does not keep last turn's demand once this turn settles", async () => {
    let turn = 4;
    const world = createClientDb(() => ({ turn, books: [] }));
    const observed = { currentTurn: 5, worldEpochId: "world" };
    expect((await loadFundedBuildDemand(world.connect(), observed))?.turn).toBe(4);
    turn = 5;
    expect((await loadFundedBuildDemand(world.connect(), observed))?.turn).toBe(5);
    await loadFundedBuildDemand(world.connect(), observed);
    expect(world.reads("producerMarketOutcomes")).toBe(2);
  });
});

describe("withLiveCompanySectors", () => {
  it("replaces only the viewed company's rows and leaves the snapshot alone", () => {
    const own = new ObjectId();
    const other = new ObjectId();
    const row = (corporationId: ObjectId, plantCount: number) =>
      ({ _id: new ObjectId(), corporationId, plantCount }) as CorporateSector;
    const snapshot = [row(own, 1), row(other, 9)];
    const live = [row(own, 3), row(own, 2)];
    const merged = withLiveCompanySectors(snapshot, own, live);
    expect(merged.map((sector) => sector.plantCount)).toEqual([9, 3, 2]);
    expect(snapshot).toHaveLength(2);
  });
});
