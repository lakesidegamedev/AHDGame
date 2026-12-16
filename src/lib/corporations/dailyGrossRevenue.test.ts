import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CurrencyCode } from "@/lib/constants/currencies";

vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("basic"),
  marketAtLeast: () => false,
}));
vi.mock("@/lib/currency/gdpAnchorRate", () => ({
  loadWorldEraUnitScale: vi.fn().mockResolvedValue(1),
}));

// USD and JPY both float against the anchor. At 1953 rates a yen is worth a
// tiny fraction of a dollar, which is exactly what the old bare sum ignored.
const USD_PER_ANCHOR = 1;
const JPY_PER_ANCHOR = 360;

vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/currency/corporationCapital")>();
  return {
    ...actual,
    loadValuationFxRates: vi.fn().mockResolvedValue(
      new Map([
        ["USD", USD_PER_ANCHOR],
        ["JPY", JPY_PER_ANCHOR],
      ])
    ),
  };
});

const corpId = new ObjectId();
const CORP: Pick<Corporation, "_id" | "countryId" | "liquidCurrencyCode"> = {
  _id: corpId,
  countryId: "US",
  liquidCurrencyCode: "USD",
};

function dbWithSectors(sectors: Record<string, unknown>[]): Db {
  return {
    collection: () => ({
      find: () => ({ toArray: vi.fn().mockResolvedValue(sectors) }),
    }),
  } as unknown as Db;
}

describe("corpDailyGrossRevenueLocal (ticket #1118)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("converts a foreign sector out of its host currency instead of adding it raw", async () => {
    const { corpDailyGrossRevenueLocal } = await import("./dailyGrossRevenue");
    // The reporter's shape: one large Kansai sector in yen beside US sectors.
    const db = dbWithSectors([
      { revenue: 268_000_000, countryId: "JP", sectorType: "retail" },
      { revenue: 15_000_000, countryId: "US", sectorType: "retail" },
    ]);

    const total = await corpDailyGrossRevenueLocal(db, CORP);

    // 268,000,000 JPY is ~744,444 USD, so the honest total is ~15.74M, not the
    // ~283M a bare sum produced.
    expect(total).toBeGreaterThan(15_700_000);
    expect(total).toBeLessThan(15_800_000);
  });

  it("does not distort a corp whose sectors are all in its own currency", async () => {
    const { corpDailyGrossRevenueLocal } = await import("./dailyGrossRevenue");
    const db = dbWithSectors([
      { revenue: 4_000_000, countryId: "US", sectorType: "retail" },
      { revenue: 1_000_000, countryId: "US", sectorType: "logistics" },
    ]);

    expect(await corpDailyGrossRevenueLocal(db, CORP)).toBeCloseTo(5_000_000, 0);
  });

  it("returns 0 for a corp with no sectors rather than NaN", async () => {
    const { corpDailyGrossRevenueLocal } = await import("./dailyGrossRevenue");
    expect(await corpDailyGrossRevenueLocal(dbWithSectors([]), CORP)).toBe(0);
  });

  it("skips sectors with no revenue without poisoning the total", async () => {
    const { corpDailyGrossRevenueLocal } = await import("./dailyGrossRevenue");
    const db = dbWithSectors([
      { revenue: 0, countryId: "JP", sectorType: "retail" },
      { countryId: "US", sectorType: "retail" },
      { revenue: 2_000_000, countryId: "US", sectorType: "retail" },
    ]);

    expect(await corpDailyGrossRevenueLocal(db, CORP)).toBeCloseTo(2_000_000, 0);
  });
});

describe("corpTechCashFloorLocal (ticket #1506)", () => {
  it("prices the era-scaled tech floor in the corp's own currency", async () => {
    const { corpTechCashFloorLocal } = await import("./dailyGrossRevenue");
    const fx: ReadonlyMap<CurrencyCode, number> = new Map<CurrencyCode, number>([
      ["USD", USD_PER_ANCHOR],
      ["JPY", JPY_PER_ANCHOR],
    ]);
    expect(corpTechCashFloorLocal(CORP, { eraUnitScale: 1, fxByCurrency: fx })).toBeCloseTo(
      5_000_000
    );
    expect(
      corpTechCashFloorLocal(
        { countryId: "JP", liquidCurrencyCode: "JPY" } as Pick<
          Corporation,
          "countryId" | "liquidCurrencyCode"
        >,
        { eraUnitScale: 0.04, fxByCurrency: fx }
      )
    ).toBeCloseTo(200_000 * JPY_PER_ANCHOR);
  });

  it("is returned with the pricing basis even when the corp has no revenue", async () => {
    const { corpDailyGrossRevenuePricingLocal } = await import("./dailyGrossRevenue");
    const pricing = await corpDailyGrossRevenuePricingLocal(dbWithSectors([]), CORP);
    expect(pricing.dailyGrossRevenueLocal).toBe(0);
    expect(pricing.techCashFloorLocal).toBeCloseTo(5_000_000);
  });
});
