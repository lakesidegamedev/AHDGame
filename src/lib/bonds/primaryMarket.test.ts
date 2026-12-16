import type { Db as SessionDb } from "mongodb";
vi.mock("@/lib/db/sessionDb", () => ({
  withSessionDb: (db: SessionDb, work: (db: SessionDb) => unknown) => work(db),
  boundSession: () => undefined,
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/bonds/marketPool", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bonds/marketPool")>();
  return {
    ...actual,
    loadBondQuote: vi.fn(),
  };
});

vi.mock("@/lib/banking/settlementJournal", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/banking/settlementJournal")>();
  return { ...actual, settleTransition: vi.fn().mockResolvedValue({ status: "applied" }) };
});

import { loadBondQuote } from "@/lib/bonds/marketPool";
import {
  corporateUnderwritingCapacityLocal,
  placeUnsoldBondUnits,
  settlePlacementProceeds,
  planCorporateUnderwriting,
  planSovereignMonetization,
  planSovereignUnderwriting,
  unsoldPlacementBudget,
  unsoldPlacementCap,
} from "./primaryMarket";

describe("corporateUnderwritingCapacityLocal", () => {
  it("is independent of the requested size, so the issue screen can quote it first", () => {
    const pool = {
      poolCashLocal: 100_000,
      poolM2Local: 1_000_000,
      rating: "BBB" as const,
    };
    // Same 7.5k a 20-unit request would have placed in the plan below.
    expect(corporateUnderwritingCapacityLocal(pool)).toBe(7_500);
    expect(
      planCorporateUnderwriting({ ...pool, requestedUnits: 1_000, pricePerUnitLocal: 1_000 })
        .capacityLocal
    ).toBe(corporateUnderwritingCapacityLocal(pool));
  });

  it("falls back to the pool's own cash when M2 is unknown", () => {
    expect(
      corporateUnderwritingCapacityLocal({
        poolCashLocal: 10_000_000,
        poolM2Local: undefined,
        rating: "AAA",
      })
    ).toBe(2_000_000);
  });
});

describe("planCorporateUnderwriting", () => {
  it("uses calibrated secondary liquidity after reclassification", () => {
    expect(
      planCorporateUnderwriting({
        requestedUnits: 20,
        poolCashLocal: 100000,
        poolM2Local: 2000,
        poolLiquidityTargetLocal: 50000,
        rating: "BBB",
        pricePerUnitLocal: 1000,
      }).placedUnits
    ).toBe(7);
  });
  it("writes a slice of the liquidity cash scaled by credit tier", () => {
    // Liquidity cash = min(pool cash 100k, 5% of M2 1M = 50k) = 50k; 20% commit = 10k;
    // BBB factor 0.75 -> 7.5k -> 7 units at 1,000.
    const plan = planCorporateUnderwriting({
      requestedUnits: 20,
      poolCashLocal: 100_000,
      poolM2Local: 1_000_000,
      rating: "BBB",
      pricePerUnitLocal: 1_000,
    });
    expect(plan).toMatchObject({ placedUnits: 7, unsoldUnits: 13, fillRatio: 0.35 });
  });

  it("fills a small issue completely", () => {
    const plan = planCorporateUnderwriting({
      requestedUnits: 3,
      poolCashLocal: 100_000,
      poolM2Local: 1_000_000,
      rating: "AAA",
      pricePerUnitLocal: 1_000,
    });
    expect(plan).toMatchObject({ placedUnits: 3, unsoldUnits: 0, fillRatio: 1 });
  });
});

describe("planSovereignUnderwriting", () => {
  it("commits most of the pool at neutral appetite and less as appetite falls", () => {
    const strong = planSovereignUnderwriting({
      requestedUnits: 1_000,
      poolCashLocal: 1_000_000,
      appetite: 1.2,
      pricePerUnitLocal: 1_000,
    });
    const weak = planSovereignUnderwriting({
      requestedUnits: 1_000,
      poolCashLocal: 1_000_000,
      appetite: 0.3,
      pricePerUnitLocal: 1_000,
    });
    expect(strong.placedUnits).toBe(900);
    expect(weak.placedUnits).toBe(225);
    expect(weak.fillRatio).toBe(0.225);
  });

  it("never goes below the appetite floor", () => {
    const shunned = planSovereignUnderwriting({
      requestedUnits: 1_000,
      poolCashLocal: 1_000_000,
      appetite: 0,
      pricePerUnitLocal: 1_000,
    });
    expect(shunned.placedUnits).toBe(90);
  });
});

describe("unsoldPlacementBudget", () => {
  it("reserves half the attainable target and spends a tenth of the rest", () => {
    expect(unsoldPlacementBudget(150_000, 100_000)).toBe(10_000);
    expect(unsoldPlacementBudget(40_000, 100_000)).toBe(2_000);
    expect(unsoldPlacementBudget(150_000, 0)).toBe(15_000);
  });
});

describe("unsoldPlacementCap", () => {
  it("places two percent of the requested size per turn, at least one unit", () => {
    expect(unsoldPlacementCap(1_000, 500)).toBe(20);
    expect(unsoldPlacementCap(10, 4)).toBe(1);
    expect(unsoldPlacementCap(1_000, 5)).toBe(5);
    expect(unsoldPlacementCap(1_000, 0)).toBe(0);
  });
});

describe("planSovereignMonetization", () => {
  it("caps the bank's take at a share of GDP", () => {
    expect(
      planSovereignMonetization({ unsoldUnits: 1_000, gdpLocal: 100_000, pricePerUnitLocal: 1_000 })
    ).toEqual({ units: 2, considerationLocal: 2_000 });
    expect(
      planSovereignMonetization({ unsoldUnits: 1, gdpLocal: 100_000_000, pricePerUnitLocal: 1_000 })
    ).toEqual({ units: 1, considerationLocal: 1_000 });
  });
});

describe("placeUnsoldBondUnits", () => {
  let db: MockDb;
  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    db.collection("bonds");
    db.collection("bondMarketPools");
  });

  it("does not place previously unsold sovereign units during a lockout", async () => {
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      maturityTurn: 640,
      couponRate: 5,
      unsoldUnits: 100,
      publicFloat: 0,
      totalIssued: 0,
    };
    db.collectionMocks.bonds.find.mockReturnValue({
      sort: () => ({ toArray: async () => [bond] }),
    });
    const budgets = db.collection("federalBudget");
    budgets.find.mockReturnValue({ toArray: async () => [{ _id: "federal" }] });
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "USD", cashLocal: 150_000, targetCashLocal: 0 }],
    });
    vi.mocked(loadBondQuote).mockResolvedValue({ askPerUnit: 1_020 } as never);

    const result = await placeUnsoldBondUnits(db as unknown as Db, 600, new Date());

    expect(result.unitsPlaced).toBe(0);
    expect(loadBondQuote).not.toHaveBeenCalled();
    expect(budgets.find).toHaveBeenCalledWith(
      { _id: { $in: ["federal"] }, marketAccessLockedUntilTurn: { $gt: 600 } },
      { projection: { _id: 1 } }
    );
  });

  it("places company bonds when an older sovereign issue cannot use the cash reserve", async () => {
    db.collection("exchangeRates").find.mockReturnValue({
      toArray: async () => [{ currencyCode: "USD", rate: 1 }],
    });
    const corpId = new ObjectId();
    db.collection("corporations").find.mockReturnValue({
      toArray: async () => [
        { _id: corpId, countryId: "US", liquidCurrencyCode: "USD", name: "Synthetic issuer" },
      ],
    });
    db.collection("corporations").updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    const bond = {
      _id: new ObjectId(),
      corporationId: corpId,
      currencyCode: "USD",
      couponRate: 5,
      requestedUnits: 1_000,
      unsoldUnits: 600,
      publicFloat: 400,
      totalIssued: 400_000,
      marketPrice: 1,
      matured: false,
      defaulted: false,
    };
    db.collectionMocks.bonds.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            ...bond,
            _id: new ObjectId(),
            issuerType: "sovereign",
            countryId: "US",
            requestedUnits: 1_000_000,
            unsoldUnits: 1_000_000,
          },
          bond,
        ],
      }),
    });
    // The target is far above the pool's cash. The 15k budget buys 14 units at the 1,020 ask.
    db.collectionMocks.bondMarketPools.findOne.mockResolvedValue({
      cashLocal: 300_000,
      targetCashLocal: 100_000_000,
    });
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "USD", cashLocal: 300_000, targetCashLocal: 100_000_000 }],
    });
    db.collectionMocks.bondMarketPools.findOneAndUpdate.mockResolvedValue({ cashLocal: 100_000 });
    vi.mocked(loadBondQuote).mockResolvedValue({ askPerUnit: 1_020 } as never);
    db.collectionMocks.bonds.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });

    const result = await placeUnsoldBondUnits(db as unknown as Db, 600, new Date());

    expect(result.unitsPlaced).toBe(14);
    expect(db.collectionMocks.bondMarketPools.find).toHaveBeenCalledTimes(1);
    expect(result.sovereignFaceByCountry.size).toBe(0);
    expect(db.collectionMocks.bonds.updateOne).toHaveBeenCalledWith(
      {
        _id: bond._id,
        corporationId: corpId,
        unsoldUnits: 600,
        matured: false,
        defaulted: false,
        sovereignMaturityClaim: { $exists: false },
      },
      expect.objectContaining({
        $inc: { unsoldUnits: -14, publicFloat: 14, totalIssued: 14_000 },
      })
    );
    expect(result.corporateProceedsByCorp.size).toBe(0);
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: corpId }),
      expect.objectContaining({ $inc: { liquidCapital: 14_280 } })
    );
    const quoteSnapshot = vi.mocked(loadBondQuote).mock.calls[0]?.[2]?.pools;
    expect(quoteSnapshot?.get("USD")?.cashLocal).toBe(285_720);
  });

  it("does nothing when the pool has no cash", async () => {
    db.collectionMocks.bonds.find.mockReturnValue({
      sort: () => ({
        toArray: async () => [
          {
            _id: new ObjectId(),
            corporationId: new ObjectId(),
            currencyCode: "USD",
            requestedUnits: 100,
            unsoldUnits: 50,
            matured: false,
            defaulted: false,
            marketPrice: 1,
          },
        ],
      }),
    });
    db.collectionMocks.bondMarketPools.findOne.mockResolvedValue({ cashLocal: 0 });
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "USD", cashLocal: 0 }],
    });
    const result = await placeUnsoldBondUnits(db as unknown as Db, 1, new Date());
    expect(result.unitsPlaced).toBe(0);
    expect(db.collectionMocks.bonds.updateOne).not.toHaveBeenCalled();
  });

  it("reports actual sovereign placement cash separately from debt face", async () => {
    db.collection("exchangeRates");
    db.collectionMocks.exchangeRates.find.mockReturnValue({
      toArray: async () => [{ currencyCode: "USD", rate: 1 }],
    });
    const bond = {
      _id: new ObjectId(),
      issuerType: "sovereign",
      countryId: "US",
      currencyCode: "USD",
      couponRate: 5,
      requestedUnits: 1_000,
      unsoldUnits: 600,
      publicFloat: 400,
      totalIssued: 400_000,
      marketPrice: 1,
      matured: false,
      defaulted: false,
    };
    db.collectionMocks.bonds.find.mockReturnValue({
      sort: () => ({ toArray: async () => [bond] }),
    });
    db.collectionMocks.bondMarketPools.findOne.mockResolvedValue({
      cashLocal: 150_000,
      targetCashLocal: 0,
    });
    db.collectionMocks.bondMarketPools.find.mockReturnValue({
      toArray: async () => [{ _id: "USD", cashLocal: 150_000, targetCashLocal: 0 }],
    });
    db.collectionMocks.bondMarketPools.findOneAndUpdate.mockResolvedValue({ cashLocal: 100_000 });
    vi.mocked(loadBondQuote).mockResolvedValue({ askPerUnit: 1_020 } as never);
    db.collectionMocks.bonds.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });

    const result = await placeUnsoldBondUnits(db as unknown as Db, 600, new Date());

    expect(result.sovereignFaceByCountry.get("US")).toEqual({
      face: 14_000,
      cashPaid: 14_280,
      annualCoupon: 700,
    });
  });
});

describe("settlePlacementProceeds", () => {
  it("batches issuer credits while retaining each currency conversion and skipping absent issuers", async () => {
    const db = createMockDb();
    const ids = [new ObjectId(), new ObjectId(), new ObjectId(), new ObjectId()];
    const corporations = db.collection("corporations");
    corporations.find.mockReturnValue({
      toArray: async () => [
        { _id: ids[0], countryId: "US", liquidCurrencyCode: "USD" },
        { _id: ids[1], countryId: "UK", liquidCurrencyCode: "GBP" },
      ],
    });
    const now = new Date();
    await settlePlacementProceeds(
      db as unknown as Db,
      {
        bondsTouched: 4,
        unitsPlaced: 4,
        corporateProceedsByCorp: new Map([
          [ids[0]!.toHexString(), { local: 200, currency: "GBP" }],
          [ids[1]!.toHexString(), { local: 100, currency: "USD" }],
          [ids[2]!.toHexString(), { local: 300, currency: "USD" }],
          [ids[3]!.toHexString(), { local: 0, currency: "USD" }],
        ]),
        sovereignFaceByCountry: new Map(),
      },
      new Map([
        ["USD", 1],
        ["GBP", 2],
      ]),
      now
    );
    expect(corporations.find).toHaveBeenCalledExactlyOnceWith(
      { _id: { $in: ids.slice(0, 3) } },
      { projection: { liquidCurrencyCode: 1, countryId: 1 } }
    );
    expect(corporations.bulkWrite).toHaveBeenCalledExactlyOnceWith([
      {
        updateOne: {
          filter: { _id: ids[0] },
          update: { $inc: { liquidCapital: 100 }, $set: { updatedAt: now } },
        },
      },
      {
        updateOne: {
          filter: { _id: ids[1] },
          update: { $inc: { liquidCapital: 200 }, $set: { updatedAt: now } },
        },
      },
    ]);
    expect(corporations.findOne).not.toHaveBeenCalled();
    expect(corporations.updateOne).not.toHaveBeenCalled();
  });
});
