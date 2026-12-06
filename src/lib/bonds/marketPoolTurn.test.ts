import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/sovereignDefault/snapshotLoader", () => ({
  loadCountrySovereignSnapshots: vi.fn(),
}));
vi.mock("@/lib/sovereignDefault/marketDemand", () => ({
  computeMarketDemand: vi.fn(),
}));
vi.mock("@/lib/bonds/sovereign", () => ({
  SOVEREIGN_ISSUANCE_INTERVAL_TURNS: 12,
}));

import { loadCountrySovereignSnapshots } from "@/lib/sovereignDefault/snapshotLoader";
import { computeMarketDemand } from "@/lib/sovereignDefault/marketDemand";
import {
  countriesForCurrency,
  latestMoneySupplyByCurrency,
  planPoolCashMoves,
  processBondMarketPoolTurn,
} from "./marketPoolTurn";

let db: MockDb;

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("bondMarketPools");
  db.collection("moneySupplySnapshots");
  db.collection("bonds");
});

describe("planPoolCashMoves", () => {
  it("never tops a short pool up: a pool holds only what it took in", () => {
    expect(planPoolCashMoves({ cashLocal: 50, targetCashLocal: 100 })).toEqual({ sweep: 0 });
    expect(planPoolCashMoves({ cashLocal: 0, targetCashLocal: 100 })).toEqual({ sweep: 0 });
  });
  it("sweeps down to 1.5x target when past 2x", () => {
    expect(planPoolCashMoves({ cashLocal: 300, targetCashLocal: 100 })).toEqual({ sweep: 150 });
  });
  it("does nothing between target and 2x target, or without a target", () => {
    expect(planPoolCashMoves({ cashLocal: 150, targetCashLocal: 100 })).toEqual({ sweep: 0 });
    expect(planPoolCashMoves({ cashLocal: 150, targetCashLocal: 0 })).toEqual({ sweep: 0 });
  });
});

describe("countriesForCurrency", () => {
  it("maps a currency back to its issuer countries", () => {
    expect(countriesForCurrency("GBP")).toContain("UK");
    expect(countriesForCurrency("USD")).toContain("US");
  });
});

describe("processBondMarketPoolTurn", () => {
  it("uses the previous-turn snapshot without an aggregate when every currency is present", async () => {
    db.collectionMocks.moneySupplySnapshots.find.mockReturnValue({
      toArray: async () => [{ currencyCode: "GBP", m2: 12_000, turn: 583 }],
    });
    const latest = await latestMoneySupplyByCurrency(db as never, ["GBP"], 584);
    expect(latest.get("GBP")?.m2).toBe(12_000);
    expect(db.collectionMocks.moneySupplySnapshots.aggregate).not.toHaveBeenCalled();
  });
  it("re-sizes the target from M2, mints nothing into a short pool, and stores sovereign appetite", async () => {
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "GBP", cashLocal: 100, targetCashLocal: 5 }],
    });
    db.collectionMocks.moneySupplySnapshots.aggregate.mockReturnValue({
      toArray: async () => [{ _id: "GBP", m2: 10_000, turn: 583 }],
    });
    vi.mocked(loadCountrySovereignSnapshots).mockImplementation(
      async (_db, codes) => new Map(codes.map((code) => [code, { countryCode: code } as never]))
    );
    vi.mocked(computeMarketDemand).mockReturnValue({ demandRatio: 0.7321, components: [] });

    const result = await processBondMarketPoolTurn(db as unknown as Db, 584, new Date());

    // Target becomes 5% of 10,000 = 500; the pool is 400 short and stays short.
    expect(result.sweptLocalByCurrency.GBP).toBeUndefined();
    expect(db.collectionMocks.bondMarketPools.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: "GBP" },
            update: {
              $set: expect.objectContaining({
                targetCashLocal: 500,
                appetiteByCountry: expect.objectContaining({ UK: 0.732 }),
                lastTurn: 584,
              }),
            },
          },
        },
      ],
      { ordered: false }
    );
    expect(result.appetitesRefreshed).toBeGreaterThan(0);
  });

  it("loads every pool's issuer snapshots in one batched call and keys appetite by country", async () => {
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [
        { _id: "GBP", cashLocal: 100, targetCashLocal: 5 },
        { _id: "USD", cashLocal: 100, targetCashLocal: 5 },
      ],
    });
    db.collectionMocks.moneySupplySnapshots.aggregate.mockReturnValue({ toArray: async () => [] });
    vi.mocked(loadCountrySovereignSnapshots).mockImplementation(
      async (_db, codes) => new Map(codes.map((code) => [code, { countryCode: code } as never]))
    );
    vi.mocked(computeMarketDemand).mockImplementation((snapshot) => ({
      demandRatio: snapshot.countryCode === "UK" ? 0.5 : 0.9,
      components: [],
    }));

    const result = await processBondMarketPoolTurn(db as unknown as Db, 584, new Date());

    expect(loadCountrySovereignSnapshots).toHaveBeenCalledTimes(1);
    expect(vi.mocked(loadCountrySovereignSnapshots).mock.calls[0]![1]).toEqual([
      ...countriesForCurrency("GBP"),
      ...countriesForCurrency("USD"),
    ]);
    const ops = db.collectionMocks.bondMarketPools.bulkWrite.mock.calls[0]![0] as Array<{
      updateOne: { filter: unknown; update: { $set?: Record<string, unknown> } };
    }>;
    const appetites = ops
      .map(({ updateOne }) => [updateOne.filter, updateOne.update.$set] as const)
      .filter(([, set]) => set?.appetiteByCountry);
    const expected = (currency: "GBP" | "USD") =>
      Object.fromEntries(
        countriesForCurrency(currency).map((code) => [code, code === "UK" ? 0.5 : 0.9])
      );
    expect(appetites).toEqual([
      [{ _id: "GBP" }, expect.objectContaining({ appetiteByCountry: expected("GBP") })],
      [{ _id: "USD" }, expect.objectContaining({ appetiteByCountry: expected("USD") })],
    ]);
    expect(expected("GBP")).toMatchObject({ UK: 0.5 });
    expect(result.poolsProcessed).toBe(2);
    // Both pools' inputs come from one batched read per collection.
    expect(db.collectionMocks.moneySupplySnapshots.aggregate).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.bonds.aggregate).not.toHaveBeenCalled();
  });

  it("holds maturing sovereign face as a working balance when that exceeds the M2 share", async () => {
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "GBP", cashLocal: 100, targetCashLocal: 5 }],
    });
    db.collectionMocks.moneySupplySnapshots.aggregate.mockReturnValue({
      toArray: async () => [{ _id: "GBP", m2: 10_000, turn: 583 }],
    });
    db.collectionMocks.bonds.find.mockReturnValue({
      toArray: async () => [{ currencyCode: "GBP", maturityTurn: 584, totalIssued: 6_000 }],
    });
    vi.mocked(loadCountrySovereignSnapshots).mockResolvedValue(new Map());

    await processBondMarketPoolTurn(db as unknown as Db, 584, new Date());

    expect(db.collectionMocks.bondMarketPools.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: { _id: "GBP" },
            update: { $set: expect.objectContaining({ targetCashLocal: 6_000, m2Local: 10_000 }) },
          },
        },
      ],
      { ordered: false }
    );
  });

  it("sweeps hoarded cash back out", async () => {
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "GBP", cashLocal: 3_000, targetCashLocal: 500 }],
    });
    db.collectionMocks.moneySupplySnapshots.aggregate.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks.bondMarketPools.findOneAndUpdate.mockResolvedValue({ cashLocal: 750 });
    vi.mocked(loadCountrySovereignSnapshots).mockResolvedValue(new Map());

    const result = await processBondMarketPoolTurn(db as unknown as Db, 584, new Date());

    expect(result.sweptLocalByCurrency.GBP).toBe(2_250);
    expect(db.collectionMocks.bondMarketPools.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "GBP", cashLocal: { $gte: 2_250 } },
      expect.objectContaining({ $inc: { cashLocal: -2_250, "lifetime.sweepOut": 2_250 } }),
      expect.anything()
    );
  });

  it("is a no-op with no pools", async () => {
    const result = await processBondMarketPoolTurn(db as unknown as Db, 1, new Date());
    expect(result.poolsProcessed).toBe(0);
  });
});
