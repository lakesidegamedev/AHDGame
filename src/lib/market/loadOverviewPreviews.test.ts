import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadOverviewPreviews } from "./loadOverviewPreviews";

const { readStocks, readCommodities, readCapConfig } = vi.hoisted(() => ({
  readStocks: vi.fn(),
  readCommodities: vi.fn(),
  readCapConfig: vi.fn(),
}));

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/repositories/stockExchangeSnapshots", () => ({
  stockExchangeSnapshotsCollection: () => ({ findOne: readStocks }),
}));
vi.mock("@/lib/db/repositories/gameConfig", () => ({
  gameConfigCollection: () => ({ findOne: readCapConfig }),
}));
vi.mock("@/lib/db/repositories/commodityPrices", () => ({
  commodityPricesCollection: () => ({ find: () => ({ toArray: readCommodities }) }),
}));

describe("initial Market overview", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    readStocks.mockResolvedValue(null);
    readCommodities.mockResolvedValue([]);
    readCapConfig.mockResolvedValue(null);
  });

  it("serializes stock IDs and sends only overview fields", async () => {
    const id = new ObjectId();
    readStocks.mockResolvedValue({
      listings: [
        { _id: id, sequentialId: 1, name: "Example", marketCap: 450, sharePrice: 18 },
        { _id: new ObjectId(), sequentialId: 2, name: "NPP", isNpp: true, marketCap: 500 },
      ],
    });
    readCommodities.mockResolvedValue([{ commodity: "oil", basePrice: 10, globalPrice: 50 }]);

    const previews = await loadOverviewPreviews();
    expect(previews.stocks).toEqual([
      { _id: id.toHexString(), sequentialId: 1, name: "Example", sharePrice: 18 },
    ]);
    expect(previews.movers?.[0]).toMatchObject({
      commodity: "oil",
      basePrice: 10,
      globalPrice: 50,
    });
    expect(previews.movers).toHaveLength(5);
  });

  it("starts stocks and commodity prices while cap config is pending", async () => {
    const capConfig = Promise.withResolvers<{
      producerPriceMaxMultiplier: number;
      commodityNominalPriceIndex: number;
    }>();
    readCapConfig.mockReturnValue(capConfig.promise);
    readCommodities.mockResolvedValue([{ commodity: "oil", basePrice: 10, globalPrice: 50 }]);

    const previews = loadOverviewPreviews();
    await Promise.resolve();
    try {
      expect(readStocks).toHaveBeenCalledOnce();
      expect(readCommodities).toHaveBeenCalledOnce();
    } finally {
      capConfig.resolve({ producerPriceMaxMultiplier: 4, commodityNominalPriceIndex: 1.25 });
    }

    expect((await previews).capped).toContainEqual({
      commodity: "oil",
      label: "Crude Oil",
      vsBasePct: 400,
    });
  });

  it("keeps price movers and stock data when cap config rejects", async () => {
    readCapConfig.mockRejectedValue(new Error("config unavailable"));
    readCommodities.mockResolvedValue([{ commodity: "oil", basePrice: 10, globalPrice: 50 }]);

    const previews = await loadOverviewPreviews();

    expect(previews.stocks).toEqual([]);
    expect(previews.capped).toEqual([]);
    expect(previews.movers?.[0]).toMatchObject({ commodity: "oil", globalPrice: 50 });
    expect(previews.movers?.[0]).not.toHaveProperty("priceCeiling");
    expect(previews.movers?.[0]).not.toHaveProperty("priceCapBasis");
  });
});
