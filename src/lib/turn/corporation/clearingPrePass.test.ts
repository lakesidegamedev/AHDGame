/**
 * Boundary tests for runClearingPrePass, the extracted corporation-turn
 * clearing pre-pass (offer-book construction, clearing-factors run, book
 * invariant diagnostics, delivered advertising value, loyalty rollup).
 *
 * The extraction moved the `if (market.clearingEnabled)` block out of
 * index.ts verbatim, so these tests pin the new call boundary: a disabled
 * clearing tier must leave the market context and the contract maps exactly
 * as they arrived, with empty breach and loyalty outputs.
 */
import { describe, it, expect } from "vitest";
import { runClearingPrePass, type ClearingPrePassInput } from "./clearingPrePass";
import type { MarketContext } from "@/lib/market/marketContext";
import type { buildCorporationLookups } from "./buildLookups";
import { buildManufacturedSectorOutput } from "@/lib/products/rules/manufacturingRules";
import { commodityMixWeight, eraScaledBasePrices } from "@/lib/constants/commodities";
import type { MediaProductProject } from "@/lib/products/mediaProduct";
import { computeSupplyAgreementBuyerDemand } from "@/lib/corporations/groups/rules/inputDemand";

type Lookups = Awaited<ReturnType<typeof buildCorporationLookups>>;

function makeInput(overrides: Partial<ClearingPrePassInput> = {}): ClearingPrePassInput {
  return {
    lookups: {} as Lookups,
    market: { clearingEnabled: false } as MarketContext,
    turn: 12,
    currentYear: 1953,
    commandEconomyEnabled: false,
    supplyAgreementsEnabled: false,
    settleableAgreements: undefined,
    contractedByCorpCommodity: undefined,
    contractSettlementByCorp: new Map(),
    producedByCorpCommodity: new Map(),
    achievableByCorpCommodity: new Map(),
    stateLocalClearingBlockedByLegacyAgreement: false,
    brandLoyaltyEnabled: false,
    brandLoyaltySliceEnabled: false,
    qualityPremiumPricingEnabled: false,
    treasuryCashLedgerEnabled: false,
    ...overrides,
  };
}

describe("runClearingPrePass with clearing disabled", () => {
  it("returns empty breaches and loyalty updates without touching the market", () => {
    const market = { clearingEnabled: false } as MarketContext;
    const before = { ...market };
    const result = runClearingPrePass(makeInput({ market }));

    expect(result.clearingInvariantBreaches).toEqual([]);
    expect(result.brandLoyaltyUpdates).toEqual([]);
    expect(result.buyerDemandByCorpCommodity).toBeUndefined();
    expect(result.contractedByCorpCommodity).toBeUndefined();
    expect(market).toEqual(before);
  });

  it("passes the incoming contract reservation map through untouched", () => {
    const contractedByCorpCommodity = new Map([["corpA", new Map([["steel", 42]])]]);
    const result = runClearingPrePass(makeInput({ contractedByCorpCommodity }));

    expect(result.contractedByCorpCommodity).toBe(contractedByCorpCommodity);
    expect(result.contractedByCorpCommodity?.get("corpA")?.get("steel")).toBe(42);
  });
});

function makeSectorWorld() {
  const corp = { _id: "corp1", brandLoyalty: 0.5, brandPostureNorm: 0 };
  const sector = {
    _id: "sector1",
    corporationId: "corp1",
    sectorType: "manufacturing",
    strategyId: "standard",
    revenue: 1_000_000,
    producedUnits: 100,
    contractAchievableUnits: 100,
  };
  const lookups = {
    sectorsByCorp: new Map([["corp1", [sector]]]),
    corpById: new Map([["corp1", corp]]),
    globalCommodityBalances: new Map(),
    priceRatioByCommodity: new Map(),
    eraUnitScale: 1,
    exchangeRatesByCurrency: new Map([
      ["USD", 1],
      ["FRF", 1],
    ]),
    stateResourceCapacityByState: new Map(),
    countryClearingBooks: undefined,
    rawStateBalances: new Map(),
    statePriceRatioByState: new Map(),
    reachablePriceRatioByCountry: new Map(),
  } as unknown as Lookups;
  return { corp, sector, lookups };
}

describe("runClearingPrePass with clearing enabled", () => {
  it("attributes only cleared media deliveries to their outlet and state", () => {
    const { corp, sector, lookups } = makeSectorWorld();
    Object.assign(corp, { editorialStance: { economic: 4, social: -3 } });
    const outlet = {
      ...sector,
      _id: "station",
      sectorType: "media",
      countryId: "US",
      stateId: "US-CA",
      producedUnits: 1_000,
    };
    Object.assign(lookups, {
      sectorsByCorp: new Map([
        [
          "corp1",
          [sector, outlet, { ...outlet, _id: "closed", stateId: "US-NY", mothballed: true }],
        ],
      ]),
      stateCountryMap: new Map([["US-CA", "US"]]),
      globalCommodityBalances: new Map([["advertising", { supply: 1_000, demand: 1_000 }]]),
      editorialAudienceLeanByState: new Map(),
    });
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
    runClearingPrePass(makeInput({ lookups, market, fundedProducerTurn: true }));
    expect([...market.clearingBySectorId!.keys()]).toEqual(["station"]);
    expect(market.editorialOutletsByState).toEqual(
      new Map([
        [
          "US-CA",
          [
            {
              corporationId: "corp1",
              audienceShare: 1,
              attentionUnits: 100,
              stance: { economic: 4, social: -3 },
            },
          ],
        ],
      ])
    );
  });

  it("limits funded clearing to media and reserves only named buyer demand", () => {
    const { sector, lookups } = makeSectorWorld();
    Object.assign(sector, { capitalStock: 100 });
    const media = {
      ...sector,
      _id: "media1",
      sectorType: "media" as const,
      strategyId: "legacy_broadcast",
    };
    lookups.sectorsByCorp
      .get("corp1")!
      .push(Object.assign({ ...lookups.sectorsByCorp.get("corp1")![0] }, media));
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
    const result = runClearingPrePass(
      makeInput({
        lookups,
        market,
        fundedProducerTurn: true,
        supplyAgreementsEnabled: true,
        settleableAgreements: [
          {
            supplierCorpId: "supplier1",
            buyerCorpId: "corp1",
            commodity: "iron",
            volumeCap: 1_000_000,
            pricePremium: 0,
          },
        ],
      })
    );
    const legacy = computeSupplyAgreementBuyerDemand({
      sectors: [
        {
          ...sector,
          sectorType: "manufacturing",
          revenueAnchor: sector.revenue,
          capacityUnits: 100,
        },
        { ...media, revenueAnchor: media.revenue, capacityUnits: 100 },
      ],
      currentTurn: 12,
      unitScale: 1,
      plantsEnabled: true,
    });
    const expectedIron = legacy.get("corp1")!.get("iron");
    expect(expectedIron).toBeGreaterThan(0);
    expect(result.buyerDemandByCorpCommodity).toEqual(
      new Map([["corp1", new Map([["iron", expectedIron]])]])
    );
    expect(result.contractedByCorpCommodity?.get("supplier1")?.get("iron")).toBe(expectedIron);
    expect([...market.clearingBySectorId!.keys()]).toEqual(["media1"]);
  });

  it.each([221, 222, 233])(
    "keeps hardware input relief on its existing basis at turn %s",
    (turn) => {
      const { sector, lookups } = makeSectorWorld();
      Object.assign(sector, {
        sectorType: "technology",
        strategyId: "hardware",
        capitalStock: 100,
      });
      Object.assign(lookups, { preset: "1991-default", hardwareInputReliefStartTurn: 221 });
      const result = runClearingPrePass(
        makeInput({
          lookups,
          turn,
          market: { clearingEnabled: true, plantsEnabled: true } as MarketContext,
          supplyAgreementsEnabled: true,
          settleableAgreements: [],
        })
      );
      const expected = computeSupplyAgreementBuyerDemand({
        preset: "1991-default",
        hardwareInputReliefStartTurn: 221,
        sectors: [
          {
            ...sector,
            sectorType: "technology",
            revenueAnchor: sector.revenue,
            capacityUnits: 100,
          },
        ],
        currentTurn: turn,
        unitScale: 1,
        plantsEnabled: true,
      });
      expect(result.buyerDemandByCorpCommodity).toEqual(expected);
    }
  );

  it.each([
    { sectorType: "manufacturing", strategyId: "standard", commodity: "iron" },
    { sectorType: "media", strategyId: "legacy_broadcast", commodity: "energy" },
  ] as const)("reserves the actual $sectorType recipe's $commodity demand", (identity) => {
    const { sector, lookups } = makeSectorWorld();
    Object.assign(sector, identity, { capitalStock: 100 });
    const result = runClearingPrePass(
      makeInput({
        lookups,
        market: { clearingEnabled: true, plantsEnabled: true } as MarketContext,
        supplyAgreementsEnabled: true,
        settleableAgreements: [
          {
            supplierCorpId: "supplier1",
            buyerCorpId: "corp1",
            commodity: identity.commodity,
            volumeCap: 1_000_000,
            pricePremium: 0,
          },
        ],
      })
    );
    const expected = computeSupplyAgreementBuyerDemand({
      sectors: [{ ...sector, ...identity, revenueAnchor: sector.revenue, capacityUnits: 100 }],
      currentTurn: 12,
      unitScale: 1,
      plantsEnabled: true,
    });
    expect(result.buyerDemandByCorpCommodity).toEqual(expected);
    const required = expected.get("corp1")!.get(identity.commodity)!;
    expect(required).toBeGreaterThan(0);
    expect(result.contractedByCorpCommodity?.get("supplier1")?.get(identity.commodity)).toBeCloseTo(
      required
    );
  });

  it.each([
    { sectorType: "manufacturing", strategyId: "standard", commodity: "iron" },
    { sectorType: "media", strategyId: "legacy_broadcast", commodity: "energy" },
  ] as const)("delivers own-group $commodity to the actual $sectorType recipe", (identity) => {
    const { corp, sector, lookups } = makeSectorWorld();
    Object.assign(corp, { internalSupplyPolicy: { priority: "own", discount: 0.1 } });
    Object.assign(sector, identity, { capitalStock: 100, stateId: "NY", countryId: "US" });
    const supplier = {
      ...sector,
      _id: "supplier-sector",
      sectorType: identity.commodity === "energy" ? "energy" : "extraction",
      producedUnits: 100,
    };
    Object.assign(lookups, {
      sectorsByCorp: new Map([["corp1", [sector, supplier]]]),
      stateInputAvailabilityByState: new Map(),
      globalCommodityBalances: new Map([[identity.commodity, { supply: 100, demand: 1_000 }]]),
    });
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
    runClearingPrePass(makeInput({ lookups, market }));
    const received = market.internalSupplyReceiptsBySectorId?.get("sector1")?.received;
    expect(received?.[identity.commodity] ?? 0).toBeGreaterThan(0);
    const reserved = market.internalSupplyReceiptsBySectorId?.get("supplier-sector")?.reserved;
    expect(reserved?.[identity.commodity]).toBeCloseTo(received![identity.commodity]!);
  });

  it("does not read the new pricing mode while explicit costs are disabled", () => {
    const { sector, lookups } = makeSectorWorld();
    Object.defineProperty(sector, "costPlusCostBasis", {
      get() {
        throw new Error("disabled cost basis read");
      },
    });
    Object.defineProperty(sector, "pricingMode", {
      get() {
        throw new Error("disabled mode read");
      },
    });
    const market = {
      clearingEnabled: true,
      plantsEnabled: true,
      explicitPlantCostsEnabled: false,
    } as MarketContext;
    expect(() => runClearingPrePass(makeInput({ lookups, market }))).not.toThrow();
  });
  it("does not read media regulation history while the flag is off", () => {
    const { sector, lookups } = makeSectorWorld();
    sector.sectorType = "media";
    Object.defineProperty(sector, "outputUnitsByCommodity", {
      get() {
        throw new Error("disabled media history read");
      },
    });
    const market = { clearingEnabled: true, plantsEnabled: false } as MarketContext;

    expect(() => runClearingPrePass(makeInput({ lookups, market }))).not.toThrow();
  });
  it("does not read media product projects while their flag is off", () => {
    const { lookups } = makeSectorWorld();
    Object.defineProperty(lookups, "mediaProductProjectsBySectorId", {
      get() {
        throw new Error("disabled media product read");
      },
    });
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;

    expect(() => runClearingPrePass(makeInput({ lookups, market }))).not.toThrow();
  });
  it("applies live media title coverage to actual offers before commercial clearing", () => {
    const { sector, lookups } = makeSectorWorld();
    Object.assign(sector, {
      sectorType: "media",
      strategyId: "newspaper",
      revenue: 100_000,
      producedUnits: 100,
    });
    const project: MediaProductProject = {
      _id: "project-1",
      corporationId: "corp1",
      sectorId: "sector1",
      kindId: "newspaper_edition",
      title: "Daily Record",
      allocationShare: 0.5,
      stage: "mature",
      startedTurn: 1,
      stageStartedTurn: 2,
      developmentPaidAnchor: 10_000,
      paidThresholdAnchor: 10_000,
      elapsedDevelopmentTurns: 2,
      elapsedThresholdTurns: 2,
      developmentAdvertisingAnchor: 1_000,
      developmentAdvertisingTurns: 2,
    };
    Object.assign(lookups, {
      mediaProductSlatesEnabled: true,
      mediaProductProjectsBySectorId: new Map([["sector1", [project]]]),
      globalCommodityBalances: new Map([["advertising", { supply: 100, demand: 1_000 }]]),
    });
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;

    runClearingPrePass(makeInput({ lookups, market }));

    const clearing = market.clearingBySectorId?.get("sector1");
    expect(clearing?.soldByCommodity?.advertising).toBeCloseTo(0.575);
    expect(clearing?.deliveredUnitsByCommodity?.advertising).toBeCloseTo(5.75);
  });
  it("populates clearing results on the market and reports deterministic breaches", () => {
    const { lookups } = makeSectorWorld();
    const market = { clearingEnabled: true, plantsEnabled: false } as MarketContext;
    const result = runClearingPrePass(makeInput({ lookups, market }));

    expect(market.clearingBySectorId?.has("sector1")).toBe(true);
    expect(market.advertisingSellerDeliveredValueAnchorByCorpId).toBeDefined();
    expect(result.clearingInvariantBreaches.length).toBeGreaterThan(0);
    for (const breach of result.clearingInvariantBreaches) {
      expect(breach.startsWith("corporationTurn: ")).toBe(true);
    }
    expect(result.brandLoyaltyUpdates).toEqual([]);
    expect(result.buyerDemandByCorpCommodity).toBeUndefined();
    expect(result.contractedByCorpCommodity).toBeUndefined();
  });

  it("caps an owner against the audience, not against its rivals' delivery", () => {
    const { corp, sector, lookups } = makeSectorWorld();
    Object.assign(sector, {
      stateId: "US-CA",
      countryId: "US",
      sectorType: "media",
      strategyId: "standard",
      producedUnits: 2_000,
      soldFraction: 0.05,
      soldByCommodity: { advertising: 0.05 },
    });
    const secondOwned = {
      ...sector,
      _id: "sector3",
      producedUnits: 1_000,
    };
    const competitor = {
      ...sector,
      _id: "sector2",
      corporationId: "corp2",
      producedUnits: 1_000,
      soldFraction: 0.01,
      soldByCommodity: { advertising: 0.01 },
    };
    Object.assign(lookups, {
      sectorsByCorp: new Map([
        ["corp1", [sector, secondOwned]],
        ["corp2", [competitor]],
      ]),
      corpById: new Map([
        ["corp1", corp],
        ["corp2", { _id: "corp2", brandLoyalty: 0.5, brandPostureNorm: 0 }],
      ]),
      stateCountryMap: new Map([["US-CA", "US"]]),
      globalCommodityBalances: new Map([["advertising", { supply: 1_000, demand: 1_000 }]]),
      stateMetricsByState: new Map([
        [
          "US-CA",
          { mediaInformation: { pressFreedom: { value: 100 }, stateMediaControl: { value: 0 } } },
        ],
      ]),
    });
    const market = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaRegulationEnabled: true,
      mediaRegulationPolicyOptionIndex: 3,
    } as MarketContext;

    runClearingPrePass(makeInput({ lookups, market }));

    const dominantFill = market.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;
    const secondOwnedFill = market.clearingBySectorId?.get("sector3")?.soldByCommodity?.advertising;
    const competitorFill = market.clearingBySectorId?.get("sector2")?.soldByCommodity?.advertising;
    expect(dominantFill).toBeGreaterThan(0);
    expect(dominantFill).toBeCloseTo(secondOwnedFill ?? 0);
    const ownerUnits = 200 * (dominantFill ?? 0) + 100 * (secondOwnedFill ?? 0);
    const rivalUnits = 100 * (competitorFill ?? 0);
    // The old rule held the owner to 65% of what everyone delivered, so a thin
    // rival capped it. Measured against the audience, it may out-deliver that.
    expect(ownerUnits / (ownerUnits + rivalUnits)).toBeGreaterThan(0.65);
    expect(dominantFill).toBeLessThan(1);
    expect(
      market.clearingBySectorId?.get("sector1")?.regulationBlockedFraction ?? 0
    ).toBeGreaterThan(0);
    expect(competitorFill).toBeCloseTo(1);
  });
  it("scopes the pre-repeal Fairness Doctrine to US broadcast outlets", () => {
    const { corp, sector, lookups } = makeSectorWorld();
    Object.assign(corp, { editorialStance: { economic: 5, social: 5 } });
    Object.assign(sector, {
      stateId: "US-CA",
      countryId: "US",
      sectorType: "media",
      strategyId: "radio_network",
      producedUnits: 100,
    });
    const foreignCorp = {
      ...corp,
      _id: "corp2",
      editorialStance: { economic: 5, social: 5 },
    };
    const foreignBroadcast = {
      ...sector,
      _id: "sector2",
      corporationId: "corp2",
      stateId: "FR-IDF",
      countryId: "FR",
    };
    const newspaperCorp = {
      ...corp,
      _id: "corp3",
      editorialStance: { economic: 5, social: 5 },
    };
    const newspaper = {
      ...sector,
      _id: "sector3",
      corporationId: "corp3",
      strategyId: "standard",
    };
    Object.assign(lookups, {
      sectorsByCorp: new Map([
        ["corp1", [sector]],
        ["corp2", [foreignBroadcast]],
        ["corp3", [newspaper]],
      ]),
      corpById: new Map([
        ["corp1", corp],
        ["corp2", foreignCorp],
        ["corp3", newspaperCorp],
      ]),
      stateCountryMap: new Map([
        ["US-CA", "US"],
        ["FR-IDF", "FR"],
      ]),
      globalCommodityBalances: new Map([["advertising", { supply: 300, demand: 300 }]]),
      editorialAudienceLeanByState: new Map([
        ["US-CA", { economic: -5, social: -5 }],
        ["FR-IDF", { economic: -5, social: -5 }],
      ]),
    });
    const fairMarket = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaFairnessDoctrineEnabled: true,
      mediaEditorialEnabled: false,
    } as MarketContext;
    const postRepealMarket = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaFairnessDoctrineEnabled: false,
      mediaEditorialEnabled: false,
    } as MarketContext;

    runClearingPrePass(makeInput({ lookups, market: fairMarket }));
    const usFairnessFill =
      fairMarket.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;
    const foreignFairnessFill =
      fairMarket.clearingBySectorId?.get("sector2")?.soldByCommodity?.advertising;
    const newspaperFairnessFill =
      fairMarket.clearingBySectorId?.get("sector3")?.soldByCommodity?.advertising;
    runClearingPrePass(makeInput({ lookups, market: postRepealMarket }));
    const usPostRepealFill =
      postRepealMarket.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;
    const foreignPostRepealFill =
      postRepealMarket.clearingBySectorId?.get("sector2")?.soldByCommodity?.advertising;
    const newspaperPostRepealFill =
      postRepealMarket.clearingBySectorId?.get("sector3")?.soldByCommodity?.advertising;

    expect(usFairnessFill).toBeGreaterThan(0);
    expect(usFairnessFill).toBeLessThan(usPostRepealFill ?? 0);
    expect(foreignFairnessFill).toBeCloseTo(foreignPostRepealFill ?? 0);
    expect(newspaperFairnessFill).toBeCloseTo(newspaperPostRepealFill ?? 0);
  });

  it("limits the Fairness Doctrine to US outlets while preserving global editorial stance effects", () => {
    const { corp, sector, lookups } = makeSectorWorld();
    Object.assign(corp, { editorialStance: { economic: 5, social: 5 } });
    Object.assign(sector, {
      stateId: "GB-LON",
      countryId: "GB",
      sectorType: "media",
      strategyId: "standard",
      producedUnits: 100,
    });
    Object.assign(lookups, {
      globalCommodityBalances: new Map([["advertising", { supply: 100, demand: 100 }]]),
      editorialAudienceLeanByState: new Map([["GB-LON", { economic: -5, social: -5 }]]),
    });

    const fairnessMarket = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaFairnessDoctrineEnabled: true,
      mediaEditorialEnabled: false,
    } as MarketContext;
    const noFairnessMarket = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaFairnessDoctrineEnabled: false,
      mediaEditorialEnabled: false,
    } as MarketContext;
    const editorialMarket = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaFairnessDoctrineEnabled: false,
      mediaEditorialEnabled: true,
    } as MarketContext;

    runClearingPrePass(makeInput({ lookups, market: fairnessMarket }));
    const fairnessFill =
      fairnessMarket.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;
    runClearingPrePass(makeInput({ lookups, market: noFairnessMarket }));
    const noFairnessFill =
      noFairnessMarket.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;
    runClearingPrePass(makeInput({ lookups, market: editorialMarket }));
    const editorialFill =
      editorialMarket.clearingBySectorId?.get("sector1")?.soldByCommodity?.advertising;

    expect(fairnessFill).toBe(noFairnessFill);
    expect(editorialFill).toBeGreaterThan(0);
    expect(editorialFill).toBeLessThan(noFairnessFill ?? 0);
  });
  it("rolls loyalty up and keeps the in-memory corp docs consistent", () => {
    const { corp, lookups } = makeSectorWorld();
    const market = { clearingEnabled: true, plantsEnabled: false } as MarketContext;
    const result = runClearingPrePass(makeInput({ lookups, market, brandLoyaltyEnabled: true }));

    expect(result.brandLoyaltyUpdates.length).toBeGreaterThan(0);
    for (const lu of result.brandLoyaltyUpdates) {
      expect(lookups.corpById.get(lu.corpId)).toBe(corp);
      expect(corp.brandLoyalty).toBe(Math.round(lu.loyalty * 100) / 100);
      expect(corp.brandPostureNorm).toBe(Math.round(lu.postureNorm * 10000) / 10000);
    }
  });

  it("returns buyer demand and reservation maps on the agreements path", () => {
    const { lookups } = makeSectorWorld();
    const market = { clearingEnabled: true, plantsEnabled: false } as MarketContext;
    const result = runClearingPrePass(
      makeInput({
        lookups,
        market,
        supplyAgreementsEnabled: true,
        settleableAgreements: [],
        contractedByCorpCommodity: new Map(),
      })
    );

    expect(result.buyerDemandByCorpCommodity).toBeDefined();
    expect(result.contractedByCorpCommodity).toBeDefined();
    expect(result.contractedByCorpCommodity?.size).toBe(0);
  });

  it("rebuilds offers from current capacity and project stage instead of stale product maps", () => {
    const { lookups } = makeSectorWorld();
    const sector = lookups.sectorsByCorp.get("corp1")![0];
    Object.assign(sector, {
      capitalStock: 200,
      plantCount: 1,
      producedUnits: 100,
      operatingCapacityUnits: 200,
      productOutputCapacityUnits: 100,
      outputUnitsByCommodity: { vehicles: 20 },
      outputAnchorByCommodity: { vehicles: 5000 },
      productQualityByCommodity: { vehicles: 72 },
    });
    Object.assign(lookups, {
      productLinesV2Enabled: true,
      manufacturingProductByCorpId: new Map([
        [
          "corp1",
          {
            _id: "project-1",
            corporationId: "corp1",
            activeCorporationId: "corp1",
            kindId: "cement",
            stage: "mature",
            stageStartedTurn: 1,
            allocations: [{ sectorId: "sector1", share: 0.5 }],
            startedTurn: 1,
            developmentPaidAnchor: 400,
            paidThresholdAnchor: 500,
            elapsedDevelopmentTurns: 1,
            elapsedThresholdTurns: 1,
          },
        ],
      ]),
      productSectorQualityById: new Map([["sector1", 70]]),
    });
    const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
    const producedByCorpCommodity = new Map<string, Map<string, number>>();

    runClearingPrePass(
      makeInput({
        lookups,
        market,
        producedByCorpCommodity,
        supplyAgreementsEnabled: true,
        settleableAgreements: [],
        contractedByCorpCommodity: new Map(),
      })
    );

    const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
    const supplyRates = { steel: 0.4, building_materials: 0.2, vehicles: 0.5 };
    const unitValue = (["steel", "building_materials", "vehicles"] as const).reduce(
      (sum, commodity) =>
        sum + commodityMixWeight(supplyRates, basePrices, commodity) * basePrices[commodity]!,
      0
    );
    const expected = buildManufacturedSectorOutput({
      outputAnchor: 200 * unitValue,
      supplyRates,
      allocationShare: 0.5,
      stage: "mature",
      outputCommodity: "building_materials",
      basePrices,
      currentSectorQualityByCommodity: { steel: 70, building_materials: 70, vehicles: 70 },
      paidDevelopmentAnchor: 400,
      paidThresholdAnchor: 500,
    });
    expect(market.clearingBySectorId?.get("sector1")?.soldByCommodity).toHaveProperty("steel");
    expect(market.clearingBySectorId?.get("sector1")?.soldByCommodity).toHaveProperty(
      "building_materials"
    );
    expect(market.clearingBySectorId?.get("sector1")?.soldByCommodity).toHaveProperty("vehicles");
    expect(producedByCorpCommodity.get("corp1")?.get("steel")).toBeCloseTo(
      expected.outputUnitsByCommodity.steel!
    );
    expect(producedByCorpCommodity.get("corp1")?.get("building_materials")).toBeCloseTo(
      expected.outputUnitsByCommodity.building_materials!
    );
    expect(producedByCorpCommodity.get("corp1")?.get("vehicles")).toBeCloseTo(
      expected.outputUnitsByCommodity.vehicles!
    );
  });

  it("uses paid product brand in real clearing premiums only when quality pricing is enabled", () => {
    const clear = (productBrand: number, premiumEnabled: boolean) => {
      const { lookups, sector } = makeSectorWorld();
      Object.assign(sector, {
        strategyId: "vehicle_assembly",
        capitalStock: 200,
        plantCount: 1,
        operatingCapacityUnits: 200,
        pricingPosture: 0.2,
      });
      Object.assign(lookups, {
        productLinesV2Enabled: true,
        manufacturingProductByCorpId: new Map([
          [
            "corp1",
            {
              _id: "project-1",
              kindId: "passenger_car",
              stage: "mature",
              allocations: [{ sectorId: "sector1", share: 0.5 }],
              developmentPaidAnchor: 1_200,
              paidThresholdAnchor: 1_200,
              elapsedThresholdTurns: 12,
              productBrand,
            },
          ],
        ]),
        productSectorQualityById: new Map([["sector1", 60]]),
        globalCommodityBalances: new Map([["vehicles", { supply: 200, demand: 600 }]]),
        priceRatioByCommodity: new Map([["vehicles", 1]]),
      });
      const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
      const produced = new Map<string, Map<string, number>>();
      runClearingPrePass(
        makeInput({
          lookups,
          market,
          producedByCorpCommodity: produced,
          qualityPremiumPricingEnabled: premiumEnabled,
          supplyAgreementsEnabled: true,
          settleableAgreements: [],
          contractedByCorpCommodity: new Map(),
        })
      );
      return { clearing: market.clearingBySectorId!.get("sector1")!, produced };
    };

    const control = clear(0, true);
    const branded = clear(100, true);
    expect(branded.produced.get("corp1")?.get("vehicles")).toBeCloseTo(100);
    expect(branded.produced).toEqual(control.produced);
    expect(branded.clearing.soldByCommodity?.vehicles).toBe(1);
    expect(branded.clearing.offerFactorByCommodity?.vehicles).toBeGreaterThan(
      control.clearing.offerFactorByCommodity!.vehicles!
    );
    expect(clear(100, false).clearing.offerFactorByCommodity).toEqual(
      clear(0, false).clearing.offerFactorByCommodity
    );
  });

  it.each([
    ["development", 0],
    ["launch", 0.15],
    ["growth", 0.4],
    ["mature", 0.7],
    ["decline", 0.4],
    ["retired", 0],
  ] as const)(
    "applies the %s funded stage curve to market offers without changing recipe value",
    (stage, redirectShare) => {
      const { lookups } = makeSectorWorld();
      const sector = lookups.sectorsByCorp.get("corp1")![0];
      Object.assign(sector, {
        sectorType: "manufacturing",
        strategyId: "vehicle_assembly",
        capitalStock: 200,
        plantCount: 1,
        producedUnits: 100,
        operatingCapacityUnits: 200,
        productOutputCapacityUnits: 100,
      });
      Object.assign(lookups, {
        productLinesV2Enabled: true,
        manufacturingProductByCorpId: new Map([
          [
            "corp1",
            {
              _id: "project-1",
              corporationId: "corp1",
              activeCorporationId: "corp1",
              kindId: "passenger_car",
              stage,
              stageStartedTurn: 1,
              allocations: [{ sectorId: "sector1", share: 0.5 }],
              startedTurn: 1,
              developmentPaidAnchor: 500,
              paidThresholdAnchor: 500,
              elapsedDevelopmentTurns: 12,
              elapsedThresholdTurns: 12,
            },
          ],
        ]),
        productSectorQualityById: new Map([["sector1", 70]]),
      });
      const market = { clearingEnabled: true, plantsEnabled: true } as MarketContext;
      const producedByCorpCommodity = new Map<string, Map<string, number>>();

      runClearingPrePass(
        makeInput({
          lookups,
          market,
          producedByCorpCommodity,
          supplyAgreementsEnabled: true,
          settleableAgreements: [],
          contractedByCorpCommodity: new Map(),
        })
      );

      const basePrices = eraScaledBasePrices(lookups.eraUnitScale);
      const totalNominalValue = 200 * basePrices.vehicles!;
      const productUnits = 100 * redirectShare;
      const offered = market.clearingBySectorId?.get("sector1");
      expect(offered?.productProjectId).toBe("project-1");
      expect(offered?.productOutputTurn).toBe(12);
      expect(offered?.projectOutputUnitsByCommodity?.vehicles).toBeCloseTo(productUnits, 6);
      // Paid quality belongs only to the redirected product, not the
      // unallocated baseline units of the same commodity.
      expect(offered?.projectQualityByCommodity?.vehicles).toBeCloseTo(
        (
          {
            development: 70,
            launch: 70.2,
            growth: 71.2,
            mature: 73.5,
            decline: 71.2,
            retired: 70,
          } as const
        )[stage],
        6
      );
      expect(offered?.projectSoldUnitsByCommodity?.vehicles).toBeCloseTo(
        productUnits * (offered?.soldByCommodity?.vehicles ?? 0),
        6
      );
      expect(producedByCorpCommodity.get("corp1")?.get("vehicles")).toBeCloseTo(200, 6);
      const totalOfferedNominalValue =
        (producedByCorpCommodity.get("corp1")?.get("vehicles") ?? 0) * basePrices.vehicles!;
      expect(totalOfferedNominalValue).toBeCloseTo(totalNominalValue, 6);
    }
  );
});

describe("mixed extraction output placement", () => {
  it("keeps coal available when another output has no placement", () => {
    const { sector, lookups } = makeSectorWorld();
    Object.assign(sector, { sectorType: "extraction", stateId: "WY", strategyId: "standard" });
    lookups.statePlacementRatioByState = new Map([
      [
        "WY",
        new Map([
          ["coal", 0.5],
          ["timber", 0],
        ]),
      ],
    ]);
    lookups.globalCommodityBalances = new Map([
      ["coal", { supply: 1_000_000, demand: 1_000_000 }],
      ["timber", { supply: 1_000_000, demand: 1_000_000 }],
    ]);
    const market = {
      clearingEnabled: true,
      plantsEnabled: true,
      mediaRegulationEnabled: true,
    } as MarketContext;
    runClearingPrePass(makeInput({ lookups, market }));
    const clearing = market.clearingBySectorId?.get("sector1");
    expect(clearing?.deliveredUnitsByCommodity?.coal).toBeGreaterThan(0);
    expect(clearing?.deliveredUnitsByCommodity?.timber).toBe(0);
  });
});
