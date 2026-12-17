import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { loadFundedBuildDemand } from "./loadFundedBuildDemand";
import { loadBuildRoomContext, supplyMixSharesCountryDemand } from "./buildRoom";

describe("funded build advice queries", () => {
  it("reads one compact epoch-scoped summary and preserves its observed turn", async () => {
    const mock = createMockDb();
    const collection = mock.collection("producerMarketOutcomes");
    collection.findOne.mockResolvedValue({
      turn: 778,
      books: [{ countryId: "UK", commodity: "construction_services", funded: 1080, filled: 72 }],
      regionalBuildBooks: [],
    });
    const source = await loadFundedBuildDemand(mock as unknown as Db, {
      currentTurn: 779,
      worldEpochId: "world",
    });
    expect(source?.turn).toBe(778);
    expect(source?.rows({ construction_services: 1 }, "SCO", "UK").at(-1)?.unmet).toBe(1008);
    expect(collection.findOne).toHaveBeenCalledWith(
      { _id: { $in: ["world:779", "world:778"] } },
      { sort: { turn: -1 }, projection: { turn: 1, books: 1, regionalBuildBooks: 1 } }
    );
    expect(mock.collectionMocks.producerEconomyTurns).toBeUndefined();
  });
  it("leaves regional measurements unknown on a historical receipt", async () => {
    const mock = createMockDb();
    mock.collection("producerMarketOutcomes").findOne.mockResolvedValue({ turn: 778, books: [] });
    const source = await loadFundedBuildDemand(mock as unknown as Db, {
      currentTurn: 778,
      worldEpochId: "world",
    });
    expect(source?.rows({ healthcare_services: 1 }, "SCO", "UK")[0].unmet).toBeNull();
  });
  it("makes the picker use national funded construction demand instead of a zero state ledger", async () => {
    const mock = createMockDb();
    mock
      .collection("gameState")
      .findOne.mockResolvedValue({ currentTurn: 778, worldEpochId: "world" });
    mock.collection("producerMarketOutcomes").findOne.mockResolvedValue({
      turn: 778,
      books: [{ countryId: "UK", commodity: "construction_services", funded: 1080, filled: 72 }],
      regionalBuildBooks: [],
    });
    mock.collection("commodityPrices").find.mockReturnValue({
      toArray: async () => [
        { commodity: "construction_services", stateSupply: { SCO: 0 }, stateDemand: { SCO: 0 } },
      ],
    });
    const context = await loadBuildRoomContext(mock as unknown as Db);
    expect(context.demandGapUnits({ construction_services: 1 }, "SCO", "UK")).toBe(1008);
    expect(supplyMixSharesCountryDemand({ construction_services: 1 }, context.funded)).toBe(true);
    expect(supplyMixSharesCountryDemand({ healthcare_services: 1 }, context.funded)).toBe(true);
    expect(supplyMixSharesCountryDemand({ construction_services: 1 })).toBe(false);
  });
  it("counts idle capacity outside the chosen state for national demand and excludes other countries", async () => {
    const mock = createMockDb();
    const world = { currentTurn: 50, worldEpochId: "world" };
    mock.collection("gameState").findOne.mockResolvedValue(world);
    mock.collection("producerMarketOutcomes").findOne.mockResolvedValue({
      turn: 50,
      books: [{ countryId: "US", commodity: "network_services", funded: 100, filled: 0 }],
      regionalBuildBooks: [],
    });
    const markets = [{ _id: "CA", countryId: "US" as const }];
    mock.collection("states").find.mockReturnValue({
      toArray: async () => [
        ...markets,
        { _id: "NY", countryId: "US" },
        { _id: "ENG", countryId: "UK" },
      ],
    });
    const sector = {
      corporationId: "other",
      sectorType: "telecommunications",
      producedUnits: 0,
      operatingCapacityUnits: 2000,
    };
    mock.collection("corporateSectors").find.mockReturnValue({
      toArray: async () => [
        { ...sector, stateId: "NY" },
        { ...sector, stateId: "ENG", producedUnits: undefined },
      ],
    });
    const supply = { network_services: 1 };
    const context = await loadBuildRoomContext(mock as unknown as Db, { world, supply, markets });
    expect(context.demandRows?.(supply, "CA", "US")?.at(-1)).toMatchObject({
      unmet: 100,
      capacityUnits: 0,
    });
    expect(mock.collection("corporateSectors").find).toHaveBeenCalledWith(
      { sectorType: { $in: expect.arrayContaining(["telecommunications"]) } },
      expect.anything()
    );
    expect(mock.collection("producerMarketOutcomes").findOne).toHaveBeenCalledTimes(1);
  });
});
