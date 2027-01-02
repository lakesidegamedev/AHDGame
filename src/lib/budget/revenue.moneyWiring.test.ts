import type { Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { calculateFederalRevenue, loadLatestSourcedImportAggregates } from "./revenue";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("./publicEnterpriseRevenue", () => ({
  calculateCountryOwnedBudgetRevenue: vi.fn().mockResolvedValue({ healthcareIncome: 0, other: 0 }),
}));
vi.mock("./spending", () => ({
  calculateFederalSpending: vi
    .fn()
    .mockResolvedValue({ byCategory: {}, stateGrants: 0, debtInterest: 0, total: 0 }),
}));
vi.mock("@/lib/era/context", () => ({
  getEraContext: vi.fn().mockResolvedValue({ year: null }),
}));

// UK: importValue base = 0.2 * GDP, tariffs rate 10%.
const UK_GDP = 14_400_000_000;

function ukBudget() {
  return {
    _id: "UK",
    countryId: "UK",
    gdp: UK_GDP,
    revenue: { other: 0 },
    taxBases: {
      taxableIncome: 0.5 * UK_GDP,
      domesticCorporateProfits: 0.1 * UK_GDP * 0.75,
      foreignCorporateProfits: 0.1 * UK_GDP * 0.25,
      wagesAndSalaries: 0.5 * UK_GDP,
      importValue: 0.2 * UK_GDP,
      taxableSales: 0.35 * UK_GDP,
    },
  };
}

const UK_RATES = {
  incomeTax: 0,
  domesticCorporateTax: 0,
  foreignCorporateTax: 0,
  payrollTax: 0,
  tariffs: 10,
  salesTax: 0,
};

describe("money wiring: national tariff income with sourced imports", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
  });

  function wire(budget: unknown, enactedLaws: unknown[] = []) {
    db.collectionMocks.federalBudget = {
      ...db.collectionMocks.federalBudget,
      findOne: vi.fn().mockResolvedValue(budget),
    } as typeof db.collectionMocks.federalBudget;
    db.collectionMocks.enactedLaws = {
      ...db.collectionMocks.enactedLaws,
      find: vi.fn().mockImplementation(() => ({
        toArray: vi.fn().mockResolvedValue(enactedLaws),
      })),
    } as typeof db.collectionMocks.enactedLaws;
    db.collection.mockImplementation((name: string) => db.collectionMocks[name]);
  }

  it.each(["CA", "UK"])("uses %s GDP when tax bases have not been seeded", async (countryId) => {
    const budget = { ...ukBudget(), _id: countryId, countryId, taxBases: undefined };
    wire(budget);
    db.collectionMocks.federalBudget.updateOne = vi.fn();
    db.collectionMocks.federalBudget.findOne.mockImplementation(async (query: { _id: string }) =>
      query._id === countryId ? budget : { ...budget, countryId: "US", gdp: 100 * UK_GDP }
    );
    const find = vi.fn().mockImplementation((query: { countryId: string }) => ({
      toArray: async () => [
        {
          _id: "region",
          countryId: query.countryId,
          gdp: query.countryId === countryId ? 100 : 10000,
        },
      ],
    }));
    db.collectionMocks.states = {
      ...db.collectionMocks.states,
      find,
    } as typeof db.collectionMocks.states;
    const rates = { ...UK_RATES, incomeTax: 10, tariffs: 0 };
    const first = await calculateFederalRevenue(db as unknown as Db, rates, countryId);
    const second = await calculateFederalRevenue(db as unknown as Db, rates, countryId);
    expect(find).toHaveBeenCalledWith({ countryId });
    expect(first.incomeTax).toBeGreaterThan(0);
    expect(first.incomeTax).toBeLessThan(100_000_000);
    expect(second).toEqual(first);
    expect(db.collectionMocks.federalBudget.updateOne).not.toHaveBeenCalled();
  });

  it("sourcedImports omitted: unchanged GDP-proxy tariffs (byte-identical to pre-wiring behavior)", async () => {
    wire(ukBudget());
    const revenue = await calculateFederalRevenue(db as unknown as Db, UK_RATES, "UK");
    // bases.importValue = 0.2 * UK_GDP, rate 10% -> tariffs = 0.02 * UK_GDP.
    expect(revenue.tariffs).toBeCloseTo(0.02 * UK_GDP, 6);
  });

  const revenueWith = (sourced: { tariffPaidAnchor: number }, fx?: ReadonlyMap<string, number>) => {
    wire(ukBudget());
    return calculateFederalRevenue(
      db as unknown as Db,
      UK_RATES,
      "UK",
      undefined,
      undefined,
      undefined,
      fx as never,
      sourced
    );
  };
  const ESTIMATE_DUTY = 0.02 * UK_GDP;

  it("keeps the national rate's income when sourced goods paid no duty", async () => {
    const revenue = await revenueWith({ tariffPaidAnchor: 0 });
    expect(revenue.tariffs).toBeCloseTo(ESTIMATE_DUTY, 6);
  });

  it("reads the same with and without the sourced flow, so the income cannot flip", async () => {
    wire(ukBudget());
    const without = await calculateFederalRevenue(db as unknown as Db, UK_RATES, "UK");
    const revenue = await revenueWith({ tariffPaidAnchor: 0 });
    expect(revenue.tariffs).toBe(without.tariffs);
    expect(revenue.total).toBe(without.total);
  });

  it("does not add a small real duty on top of the estimate that already covers it", async () => {
    const revenue = await revenueWith({ tariffPaidAnchor: 777 });
    expect(revenue.tariffs).toBeCloseTo(ESTIMATE_DUTY, 6);
  });

  it("books the real duty, in local currency, once it is larger than the estimate", async () => {
    const tariffPaidAnchor = (2 * ESTIMATE_DUTY) / TURNS_PER_YEAR;
    const fx = new Map([
      ["GBP", 0.8],
      ["USD", 5.0],
    ]);
    const revenue = await revenueWith({ tariffPaidAnchor }, fx);
    expect(revenue.tariffs).toBeCloseTo(2 * ESTIMATE_DUTY * 0.8, 3);
  });

  it("treats the anchor as local when the country's own rate is missing", async () => {
    const tariffPaidAnchor = (2 * ESTIMATE_DUTY) / TURNS_PER_YEAR;
    const revenue = await revenueWith({ tariffPaidAnchor }, new Map([["USD", 5.0]]));
    expect(revenue.tariffs).toBeCloseTo(2 * ESTIMATE_DUTY, 3);
  });
});

describe("loadLatestSourcedImportAggregates", () => {
  let db: MockDb;
  beforeEach(() => {
    db = createMockDb();
  });

  it("returns an empty map when no sourcingNetworkLoad doc exists at or before the turn", async () => {
    db.collectionMocks.sourcingNetworkLoad = {
      find: vi.fn().mockImplementation(() => ({
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue([]),
      })),
    } as never;
    db.collection.mockImplementation((name: string) => db.collectionMocks[name]);
    const result = await loadLatestSourcedImportAggregates(db as unknown as Db, 10);
    expect(result.size).toBe(0);
  });

  it("returns the latest doc's importAggregates keyed by countryId", async () => {
    db.collectionMocks.sourcingNetworkLoad = {
      find: vi.fn().mockImplementation(() => ({
        sort: vi.fn().mockReturnThis(),
        limit: vi.fn().mockReturnThis(),
        toArray: vi.fn().mockResolvedValue([
          {
            turn: 9,
            importAggregates: {
              UK: { tariffPaid: 50, importValue: 900 },
              JP: { tariffPaid: 10, importValue: 200 },
            },
          },
        ]),
      })),
    } as never;
    db.collection.mockImplementation((name: string) => db.collectionMocks[name]);
    const result = await loadLatestSourcedImportAggregates(db as unknown as Db, 10);
    expect(result.get("UK")).toEqual({ tariffPaid: 50, importValue: 900 });
    expect(result.get("JP")).toEqual({ tariffPaid: 10, importValue: 200 });
    expect(result.get("US")).toBeUndefined();
  });
});
