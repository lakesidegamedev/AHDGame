import { describe, it, expect, beforeEach, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { MarketSystemMode } from "@/lib/market/modes";

let marketMode: MarketSystemMode = "capital";
vi.mock("@/lib/market/featureFlag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/market/featureFlag")>();
  return { ...actual, getMarketSystemModeForDb: async () => marketMode };
});
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/currency/corporationCapital")>();
  return {
    ...actual,
    loadFxRatesByCurrency: async () =>
      new Map<string, number>([
        ["USD", 1],
        ["GBP", 0.8],
        ["JPY", 150],
      ]),
  };
});

const { loadAnnualSubsidyCostMaps } = await import("@/lib/subsidies/subsidyBudgetCosts");
const { annualSubsidyCostFromDailyRevenue } = await import("@/lib/subsidies/rules/subsidyCost");
const { getNationalBudgetId } = await import("@/lib/bonds/sovereign");

const corpId = new ObjectId();

/**
 * Minimal stand-in for the two `find(...).toArray()` reads and the one
 * getActiveSubsidies read this loader makes. MockDb's cursor does not honour a
 * projection argument, and the projection is the whole point of the field this
 * test exercises, so the collections are stubbed directly.
 */
function fakeDb(sector: Record<string, unknown>) {
  const docs: Record<string, unknown[]> = {
    subsidies: [
      {
        _id: new ObjectId(),
        countryId: "US",
        scope: "national",
        scopeType: "economy_wide",
        targetSectorType: null,
        targetStrategyId: null,
        domesticOnly: false,
        active: true,
      },
    ],
    corporations: [{ _id: corpId, headquartersState: "CA", countryId: "US" }],
    corporateSectors: [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        stateId: "CA",
        countryId: "US",
        sectorType: "manufacturing",
        strategyId: "standard",
        ...sector,
      },
    ],
  };
  return {
    collection: (name: string) => ({
      find: () => ({ toArray: async () => docs[name] ?? [] }),
    }),
  };
}

const billed = (maps: { nationalCostByBudgetId: Map<string, number> }) =>
  maps.nationalCostByBudgetId.get(getNationalBudgetId("US")) ?? 0;

describe("loadAnnualSubsidyCostMaps revenue basis (P3.5)", () => {
  beforeEach(() => {
    marketMode = "capital";
  });

  it("bills nameplate revenue below the plants tier, ignoring realizedRevenue", async () => {
    const maps = await loadAnnualSubsidyCostMaps(
      fakeDb({ revenue: 1000, realizedRevenue: 400 }) as any
    );
    expect(billed(maps)).toBeCloseTo(annualSubsidyCostFromDailyRevenue(1000));
  });

  it("bills realized revenue under plants, closing the nameplate overpay", async () => {
    marketMode = "plants";

    const maps = await loadAnnualSubsidyCostMaps(
      fakeDb({ revenue: 1000, realizedRevenue: 400 }) as any
    );
    expect(billed(maps)).toBeCloseTo(annualSubsidyCostFromDailyRevenue(400));
  });

  it("bills the identical figure at the calibration state (full realization)", async () => {
    marketMode = "plants";

    const maps = await loadAnnualSubsidyCostMaps(
      fakeDb({ revenue: 1000, realizedRevenue: 1000 }) as any
    );
    expect(billed(maps)).toBeCloseTo(annualSubsidyCostFromDailyRevenue(1000));
  });

  it("falls back to nameplate under plants when realizedRevenue is absent", async () => {
    marketMode = "plants";

    const maps = await loadAnnualSubsidyCostMaps(fakeDb({ revenue: 1000 }) as any);
    expect(billed(maps)).toBeCloseTo(annualSubsidyCostFromDailyRevenue(1000));
  });

  it("converts foreign-owned sectors using host-market currency rather than owner currency", async () => {
    marketMode = "plants";
    const foreignCorpId = new ObjectId();
    const docs: Record<string, unknown[]> = {
      subsidies: [
        {
          _id: new ObjectId(),
          countryId: "US",
          scope: "national",
          scopeType: "economy_wide",
          targetSectorType: null,
          targetStrategyId: null,
          domesticOnly: false,
          active: true,
        },
      ],
      corporations: [
        {
          _id: foreignCorpId,
          headquartersState: "TYO",
          countryId: "JP",
          liquidCurrencyCode: "JPY",
        },
      ],
      corporateSectors: [
        {
          _id: new ObjectId(),
          corporationId: foreignCorpId,
          stateId: "CA",
          countryId: "US",
          sectorType: "manufacturing",
          strategyId: "standard",
          revenue: 1_000,
          realizedRevenue: 1_000,
        },
      ],
    };
    const db = {
      collection: (name: string) => ({
        find: () => ({ toArray: async () => docs[name] ?? [] }),
      }),
    };

    const maps = await loadAnnualSubsidyCostMaps(db as any);
    // Sector is in US (USD host currency, rate 1), not JPY (rate 150).
    expect(billed(maps)).toBeCloseTo(annualSubsidyCostFromDailyRevenue(1_000));
  });
});
