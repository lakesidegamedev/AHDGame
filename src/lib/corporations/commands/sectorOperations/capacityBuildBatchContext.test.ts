import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";

vi.mock("@/lib/corporations/marketShare", () => ({
  fetchCorporationNationalSectorSharesByCountry: vi.fn().mockResolvedValue(new Map()),
  fetchSectorMarketSharePercent: vi.fn().mockResolvedValue(10),
  fetchCorporationNationalSectorSharePercent: vi.fn().mockResolvedValue(5),
  fetchSectorCompetitorCount: vi.fn().mockResolvedValue(10),
}));
vi.mock("@/lib/corporations/sectorGrowthCost", () => ({
  resolveCountryPrimeRate: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/corporations/economicActionLog", () => ({
  logEconomicAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/commodityDominanceContext", () => ({
  loadCommodityDominanceContext: vi.fn().mockResolvedValue(null),
  commodityDominanceFor: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/corporations/loadFundedBuildDemand", () => ({
  loadFundedBuildDemand: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemMode: vi.fn().mockResolvedValue("plants"),
  isMarketSystemMode: (m: string) => typeof m === "string",
  marketAtLeast: vi.fn().mockReturnValue(true),
}));

import { placeCapacityBuild } from "./buildCapacity";
import {
  createCapacityBuildBatchContext,
  flushCapacityBuildDecisions,
} from "./capacityBuildBatchContext";
import { loadFundedBuildDemand } from "@/lib/corporations/loadFundedBuildDemand";

function instrumentDb(raw: ReturnType<typeof createInMemoryDb>) {
  const counts: Record<string, number> = {};
  const bump = (key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  const db = {
    collection: (name: string) => {
      const col = raw.collection(name);
      return Object.assign(Object.create(col), {
        findOne: (...args: unknown[]) => {
          bump(`${name}.findOne`);
          return col.findOne(...(args as Parameters<typeof col.findOne>));
        },
        find: (...args: unknown[]) => {
          bump(`${name}.find`);
          return col.find(...(args as Parameters<typeof col.find>));
        },
        bulkWrite: (...args: unknown[]) => {
          bump(`${name}.bulkWrite`);
          return col.bulkWrite(...(args as Parameters<typeof col.bulkWrite>));
        },
        deleteMany: (...args: unknown[]) => {
          bump(`${name}.deleteMany`);
          return col.deleteMany(...(args as Parameters<typeof col.deleteMany>));
        },
      });
    },
  } as unknown as Db;
  return { db, counts };
}

describe("capacityBuildBatchContext", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shares immutable reads and flushes funnel telemetry once across a batch of quotes", async () => {
    const raw = createInMemoryDb();
    const corpId = new ObjectId();
    const ceoId = new ObjectId();
    await raw.collection("gameState").insertOne({
      _id: "current",
      currentTurn: 120,
      currentYear: 2027,
      startingYear: 2025,
    } as never);
    await raw.collection("gameConfig").insertOne({
      _id: "default",
      wholePlantsStage: 0,
      plantBuildPriceScale: 1,
      strengthUpkeepStage: 0,
      capexLiveBomStage: 0,
      materialCapexStage: 0,
      capacityBuildReserveTurns: 3,
      legacyTechMode: "off",
    } as never);
    await raw.collection("characters").insertOne({
      _id: ceoId,
      stats: { businessAcumen: 6 },
    } as never);
    await raw.collection("states").insertMany([
      { _id: "US-NY", countryId: "US" },
      { _id: "US-TX", countryId: "US" },
    ] as never);
    await raw.collection("macroMetrics").insertMany([
      { _id: "US-NY", economic: { costOfLiving: { value: 1.0 } } },
      { _id: "US-TX", economic: { costOfLiving: { value: 0.95 } } },
    ] as never);
    await raw.collection("exchangeRates").insertOne({
      currencyCode: "USD",
      rate: 1,
    } as never);

    const corporation = {
      _id: corpId,
      name: "Batchco",
      countryId: "US",
      type: "manufacturing",
      ceoId,
      ceoType: "player",
      liquidCapital: 100_000_000,
    } as unknown as Corporation;

    const sectors = [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        countryId: "US",
        stateId: "US-NY",
        sectorType: "manufacturing",
        capitalStock: 100,
      },
      {
        _id: new ObjectId(),
        corporationId: corpId,
        countryId: "US",
        stateId: "US-NY",
        sectorType: "energy",
        capitalStock: 100,
      },
      {
        _id: new ObjectId(),
        corporationId: corpId,
        countryId: "US",
        stateId: "US-TX",
        sectorType: "retail",
        capitalStock: 100,
      },
    ] as unknown as CorporateSector[];
    await raw.collection("corporateSectors").insertMany(sectors as never);

    const { db, counts } = instrumentDb(raw);
    const batchContext = createCapacityBuildBatchContext();

    const outcomes = await Promise.all(
      sectors.map((sector) =>
        placeCapacityBuild(db, {
          corporation,
          sector,
          userId: "u1",
          units: 10,
          preview: true,
          batchContext,
        })
      )
    );

    for (const outcome of outcomes) {
      expect(outcome.ok).toBe(true);
    }
    expect(counts["gameConfig.findOne"]).toBe(1);
    expect(counts["gameState.findOne"]).toBe(1);
    expect(counts["commodityPrices.find"]).toBe(1);
    expect(counts["exchangeRates.find"]).toBe(1);
    expect(counts["characters.findOne"]).toBe(1);
    expect(counts["states.findOne"]).toBe(2);
    expect(counts["macroMetrics.findOne"]).toBe(2);
    expect(loadFundedBuildDemand).toHaveBeenCalledTimes(1);
    expect(counts["capacityDecisionFunnels.bulkWrite"]).toBeUndefined();
    expect(counts["capacityDecisionFunnels.deleteMany"]).toBeUndefined();
    expect(batchContext.decisionObservations).toHaveLength(3);

    await flushCapacityBuildDecisions(db, batchContext);
    expect(counts["capacityDecisionFunnels.bulkWrite"]).toBe(1);
    expect(counts["capacityDecisionFunnels.deleteMany"]).toBe(1);

    // Second flush is a no-op once drained.
    await flushCapacityBuildDecisions(db, batchContext);
    expect(counts["capacityDecisionFunnels.bulkWrite"]).toBe(1);
    expect(counts["capacityDecisionFunnels.deleteMany"]).toBe(1);
  });
});
