import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { COMMODITY_BASE_PRICES } from "@/lib/constants/commodities";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import { CONSUMER_ECONOMY_BASKET } from "@/lib/market/producerMarket/consumerEconomyRules";
import { extractTransportFundingIndexes } from "@/lib/market/producerMarket/mobilityDemandRules";
import { publicBuyerFunding } from "@/lib/market/producerMarket/publicBuyerRules";
import { shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import { producerStageEnv } from "./producerStageEnv";
import {
  PRIMARY_TRANSPORT_LAW_IDS,
  applyMobilityWeightsToProducts,
  buildPublicTransitOverlay,
  loadEnactedTransportPolicyLevels,
} from "./publicTransitDemand";
import type { CorporationLookups } from "./types";

function stubLookups(over: Partial<CorporationLookups> = {}): CorporationLookups {
  return {
    federalBudgets: [
      {
        countryId: "US",
        currencyCode: "USD",
        spending: { byCategory: { infrastructure: 180_000_000_000 } },
      } as never,
    ],
    exchangeRatesByCurrency: new Map([["USD", 1]]),
    ...over,
  } as unknown as CorporationLookups;
}

describe("publicTransitDemand turn wiring", () => {
  it("defaults producerPublicTransitStage to 0 (off) in producerStageEnv", () => {
    expect(producerStageEnv(null).publicTransitStage).toBe(0);
    expect(producerStageEnv({}).publicTransitStage).toBe(0);
    expect(producerStageEnv({ producerPublicTransitStage: 1 }).publicTransitStage).toBe(1);
  });

  it("queries only primary transit and highway law IDs in loadEnactedTransportPolicyLevels", async () => {
    const toArray = vi.fn().mockResolvedValue([
      {
        scope: "national",
        countryId: "US",
        stateId: "federal",
        legislationTypeId: "us.infrastructure.transit.primary",
        policyOptionIndex: 3,
      },
      {
        scope: "national",
        countryId: "US",
        stateId: "federal",
        legislationTypeId: "us.infrastructure.highways.primary",
        policyOptionIndex: 1,
      },
    ]);
    const find = vi.fn().mockReturnValue({ toArray });
    const db = { collection: vi.fn().mockReturnValue({ find }) } as unknown as Db;

    const extracted = await loadEnactedTransportPolicyLevels(db);
    expect(find).toHaveBeenCalledWith(
      { legislationTypeId: { $in: [...PRIMARY_TRANSPORT_LAW_IDS] } },
      expect.objectContaining({ projection: expect.objectContaining({ legislationTypeId: 1 }) })
    );
    expect(extracted.nationalByCountry.get("US")).toEqual({ transit: 75, highways: 25 });
  });

  it("reads politicalBoardByState for v2 countries and falls back to stateMetricsByState for legacy countries", () => {
    const base = publicBuyerFunding(
      [
        {
          countryId: "US",
          byCategory: { infrastructure: 180_000_000_000 },
          plannedEconomy: false,
          stateWeights: new Map([
            ["US_NY", 2_000_000],
            ["US_TX", 2_000_000],
          ]),
          plantShare: 0.01,
        },
      ],
      48,
      GOVERNMENT_COMMODITY_DEMAND
    ).map((f) => ({
      ...f,
      lines: f.lines.map((l) => ({ ...l, book: shadowBook(l.book, l.commodity, f.countryId) })),
    }));

    const lookups = stubLookups({
      politicalBoardByState: new Map([
        [
          "US_NY",
          {
            "infrastructure.transit": 88,
            "infrastructure.highways": 30,
            "infrastructure.condition": 40,
          } as never,
        ],
      ]),
      stateMetricsByState: new Map([
        [
          "US_TX",
          {
            infrastructure: {
              publicTransit: { value: 15 },
              roadCondition: { value: 85 },
            },
          } as never,
        ],
      ]),
      stateTransportSpendingByState: new Map([
        ["US_NY", 40_000_000_000],
        ["US_TX", 40_000_000_000],
      ]),
    });

    const overlay = buildPublicTransitOverlay({
      funding: base,
      lookups,
      states: [
        { _id: "US_NY", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
        { _id: "US_TX", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
      ],
      plantShareByCountry: new Map([["US", 0.01]]),
      enactedPolicies: extractTransportFundingIndexes([]),
      includeStateBudgets: true,
    });

    const nyW = overlay.householdWeightsByState.get("US_NY")!;
    const txW = overlay.householdWeightsByState.get("US_TX")!;
    expect(nyW.freightWeight).toBeGreaterThan(txW.freightWeight * 3);
    expect(txW.vehiclesWeight).toBeGreaterThan(nyW.vehiclesWeight * 1.8);
    expect(overlay.funding[0].fundingLocal).toBeGreaterThan(base[0].fundingLocal);

    // Treasury-funded public purchases: state lines stay off the federal public buyer.
    const treasuryFunded = buildPublicTransitOverlay({
      funding: base,
      lookups,
      states: [
        { _id: "US_NY", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
        { _id: "US_TX", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
      ],
      plantShareByCountry: new Map([["US", 0.01]]),
      enactedPolicies: extractTransportFundingIndexes([]),
      includeStateBudgets: false,
    });
    expect(treasuryFunded.funding[0].fundingLocal).toBeCloseTo(base[0].fundingLocal, 6);
    expect(
      treasuryFunded.funding[0].byBudgetLine.some((row) => row.category.startsWith("state_"))
    ).toBe(false);
  });

  it("adds freight cleanly onto products when active basket omitted freight (CONSUMER_ECONOMY_BASKET)", () => {
    const products = Object.entries(CONSUMER_ECONOMY_BASKET).map(([commodity, weight]) => ({
      commodity,
      book: "world",
      maximumUnitPrice:
        COMMODITY_BASE_PRICES[commodity as keyof typeof COMMODITY_BASE_PRICES] * 1.25,
      weight: weight!,
    }));
    expect(products.some((p) => p.commodity === "freight")).toBe(false);

    const updated = applyMobilityWeightsToProducts({
      products,
      mobilityWeights: { freightWeight: 0.045, vehiclesWeight: 0.035 },
      stateId: "US_NY",
      countryId: "US",
      referencePrice: (c) => COMMODITY_BASE_PRICES[c],
      priceHeadroom: 1.25,
    });
    const freight = updated.find((p) => p.commodity === "freight")!;
    const vehicles = updated.find((p) => p.commodity === "vehicles")!;
    expect(freight).toBeDefined();
    expect(freight.book).toBe("country:US");
    expect(freight.weight).toBe(0.045);
    expect(vehicles.weight).toBe(0.035);
  });
});
