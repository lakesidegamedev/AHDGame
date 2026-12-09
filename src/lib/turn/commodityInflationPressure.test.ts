import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  commodityShortagePressureForCountry,
  loadCommodityPressureSnapshots,
} from "./commodityInflationPressure";

describe("loadCommodityPressureSnapshots", () => {
  it("queries tradeFlowSnapshots at turn <= priceTurn descending and attaches reachable books", async () => {
    const db = createMockDb();
    db.collection("commodityPrices");
    db.collectionMocks.commodityPrices!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          commodity: "vehicles",
          basePrice: 25_000,
          globalSupply: 344_562,
          globalDemand: 210_849,
          nationalPrices: { US: 62_000, RU: 136_000 },
          nationalSupply: { US: 337_531, RU: 101 },
          nationalDemand: { US: 120_581, RU: 3_489 },
          turn: 527,
        },
      ]),
    });
    db.collection("commodityPriceHistory");
    db.collectionMocks.commodityPriceHistory!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("tradeFlowSnapshots");
    db.collectionMocks.tradeFlowSnapshots!.findOne = vi.fn().mockResolvedValue({
      books: {
        RU: {
          vehicles: {
            supply: 101,
            domesticDemand: 3_489,
            imports: 0,
            exports: 0,
            blockedSupply: 337_531,
          },
        },
      },
    });

    const snapshots = await loadCommodityPressureSnapshots(db as unknown as Db, 527);

    expect(db.collectionMocks.tradeFlowSnapshots!.findOne).toHaveBeenCalledWith(
      { turn: { $lte: 527 }, books: { $exists: true } },
      { sort: { turn: -1 }, projection: { books: 1 } }
    );
    expect(snapshots[0]?.reachableBooks?.RU?.blockedSupply).toBe(337_531);
    expect(commodityShortagePressureForCountry(snapshots, "RU")).toBeGreaterThan(1.5);
    expect(commodityShortagePressureForCountry(snapshots, "US")).toBe(0);
  });
});
