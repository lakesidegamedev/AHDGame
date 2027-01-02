import { getSectorLaborShare } from "@/lib/labour/laborCost";
import { COLD_CAPACITY_UPKEEP_FRACTION } from "@/lib/corporations/investment/rules";
import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CorporateSector } from "@/lib/db/types";
import {
  COMMODITY_BASE_PRICES,
  eraScaledBasePrices,
  type CommodityType,
} from "@/lib/constants/commodities";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { makeCorporation } from "@/lib/test-utils/factories";
import { NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree/effects";
import { advanceProducerEconomy } from "@/lib/market/producerMarket/production";
import { producerRunBudget, recentSoldOf } from "@/lib/market/producerMarket/productionPlan";
import { newEntrantProducerBooks } from "@/lib/market/producerMarket/openingState";
import { shadowCountryBooks } from "@/lib/market/producerMarket/shadowCarryRules";
import {
  createProducerPhysicalScratch,
  prepareProducerPhysicalSector,
  withStateBooks,
  type ProducerPhysicalEnv,
} from "./producerPhysicalPreparation";

function fixture() {
  const corporation = makeCorporation({ countryId: "US", liquidCurrencyCode: "USD" });
  const sector: CorporateSector = {
    _id: new ObjectId(),
    corporationId: corporation._id,
    countryId: "US",
    stateId: "CA",
    sectorType: "financial",
    targetGrowthRate: 0,
    currentGrowthRate: 0,
    currentGrowthCost: 0,
    revenue: 999999,
    profitMargin: 99,
    workers: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    capitalStock: 240,
    capacityBookAnchor: 100,
    buildQueue: [],
    producerCapacity: { worldEpoch: "world", turn: 0 },
    producerInventory: { worldEpoch: "world", turn: 0, inputStock: [], outputStock: [] },
  };
  const env: ProducerPhysicalEnv = {
    currentTurn: 1,
    currentYear: 1991,
    techTreesEnabled: false,
    labour: { wagesEnabled: true, unionsEnabled: false, fullEnabled: false },
    wageIndexByState: new Map(),
    automationIndexByState: new Map(),
    pendingStrikeEvents: [],
    labourDemandByState: new Map(),
    lookups: {
      preset: "1991-default",
      eraUnitScale: 1,
      labourTightnessByState: new Map(),
      stateResourceCapacityByState: new Map(),
      priceRatioByCommodity: new Map(),
      activeDisasterEffectsByState: new Map(),
      rawWorkforceSkillByState: new Map(),
      extractionCapacityUtilBySector: new Map(),
    },
  };
  const input = { worldEpoch: "world", env, corporation, sector, inputPriceHeadroom: 1.25 };
  return { input, env, sector };
}

describe("physical producer preparation", () => {
  it("reuses matching market snapshots and separates different policy bids", () => {
    const { input, env, sector } = fixture();
    env.lookups.reachablePriceRatioByCountry = new Map([
      ["US", new Map<CommodityType, number>([["financial_services", 1.2]])],
      ["DE", new Map<CommodityType, number>([["financial_services", 1.8]])],
    ]);
    env.lookups.statePriceRatioByState = new Map([
      ["CA", new Map<CommodityType, number>([["financial_services", 1.1]])],
      ["TX", new Map<CommodityType, number>([["financial_services", 1.5]])],
    ]);
    const scratch = createProducerPhysicalScratch();
    const tech = NEUTRAL_TECH_EFFECTS;
    const first = prepareProducerPhysicalSector({
      ...input,
      scratch,
      resolvedTechEffects: tech,
    }).prepared.plan;
    const second = prepareProducerPhysicalSector({
      ...input,
      scratch,
      resolvedTechEffects: tech,
    }).prepared.plan;
    expect(second.inputs).toBe(first.inputs);
    expect(second.outputs).toEqual(first.outputs);
    expect(scratch.stateMarkets.get("US")?.size).toBe(1);

    const changed = prepareProducerPhysicalSector({
      ...input,
      sector: { ...sector, productionPolicyLevel: 20 },
      scratch,
      resolvedTechEffects: tech,
    }).prepared.plan;
    const uncached = prepareProducerPhysicalSector({
      ...input,
      sector: { ...sector, productionPolicyLevel: 20 },
      resolvedTechEffects: tech,
    }).prepared.plan;
    expect(changed.inputs).toEqual(uncached.inputs);
    expect(changed.outputs).toEqual(uncached.outputs);
    expect(scratch.stateMarkets.get("US")?.size).toBe(1);

    for (const location of [
      { stateId: "TX", countryId: "US" as const },
      { stateId: "CA", countryId: "DE" as const },
    ]) {
      const locationSector = { ...sector, ...location };
      const cached = prepareProducerPhysicalSector({
        ...input,
        sector: locationSector,
        scratch,
        resolvedTechEffects: tech,
      }).prepared.plan;
      const fresh = prepareProducerPhysicalSector({
        ...input,
        sector: locationSector,
        resolvedTechEffects: tech,
      }).prepared.plan;
      expect(cached.inputs).toEqual(fresh.inputs);
      expect(cached.outputs).toEqual(fresh.outputs);
    }
    expect(scratch.stateMarkets.get("US")?.size).toBe(2);
    expect(scratch.stateMarkets.get("DE")?.size).toBe(1);
  });

  it("rebuilds the bid and input rows when price headroom changes", () => {
    const { input } = fixture();
    const scratch = createProducerPhysicalScratch();
    const prepare = (inputPriceHeadroom: number) => {
      const facts = { ...input, inputPriceHeadroom, resolvedTechEffects: NEUTRAL_TECH_EFFECTS };
      const cached = prepareProducerPhysicalSector({ ...facts, scratch });
      expect(cached).toStrictEqual(prepareProducerPhysicalSector(facts));
      return cached.prepared.plan.inputs;
    };
    const original = prepare(1.25);
    expect(prepare(0.75)).not.toBe(original);
    expect(prepare(1.25)).toStrictEqual(original);
  });

  it("shares base prices across local recipes and keeps their bids separate", () => {
    const { input, sector } = fixture();
    const scratch = createProducerPhysicalScratch();
    const freight: CorporateSector = {
      ...sector,
      sectorType: "logistics",
      strategyId: "freight_only",
    };
    const sites: CorporateSector[] = [
      sector,
      freight,
      { ...freight, stateId: "TX" },
      { ...sector, countryId: "DE" },
    ];
    for (const site of sites) {
      const facts = { ...input, sector: site };
      expect(prepareProducerPhysicalSector({ ...facts, scratch })).toStrictEqual(
        prepareProducerPhysicalSector(facts)
      );
    }
    const local = scratch.stateMarkets.get("US")!.get("CA")!;
    const otherState = scratch.stateMarkets.get("US")!.get("TX")!;
    const otherCountry = scratch.stateMarkets.get("DE")!.get("CA")!;
    expect(local.quotes.size).toBe(2);
    expect(otherState.quotes.size).toBe(1);
    expect(otherCountry.quotes.size).toBe(1);
    const [finance, logistics] = local.quotes.keys();
    expect(otherCountry.quotes.has(finance)).toBe(true);
    expect(otherState.quotes.has(logistics)).toBe(true);
    expect(local.quotes.get(finance)).not.toBe(otherCountry.quotes.get(finance));
    expect(local.quotes.get(logistics)).not.toBe(otherState.quotes.get(logistics));
    expect(local.marketBases).not.toBe(otherState.marketBases);
    expect(local.marketBases).not.toBe(otherCountry.marketBases);
  });

  it("shares the output market across plant vintages while keeping the input bid limits", () => {
    const { input, sector } = fixture();
    const scratch = createProducerPhysicalScratch();
    const priceWithVintage = (capacityVintageYear: number, softwareFactor: number) => {
      const facts = {
        ...input,
        sector: { ...sector, capacityVintageYear },
        resolvedTechEffects: {
          ...NEUTRAL_TECH_EFFECTS,
          inputRateMult: { software: softwareFactor },
        },
      };
      const cached = prepareProducerPhysicalSector({ ...facts, scratch });
      expect(cached).toStrictEqual(prepareProducerPhysicalSector(facts));
      return cached.prepared.plan;
    };
    const recent = priceWithVintage(1990, 1);
    const old = priceWithVintage(1950, 3);
    expect(scratch.stateMarkets.get("US")?.size).toBe(1);
    expect(old.outputs).toStrictEqual(recent.outputs);
    expect(old.inputs).not.toStrictEqual(recent.inputs);
  });

  it("shares neutral quotes across firms without sharing payroll or changed commodity rates", () => {
    const { input } = fixture();
    const scratch = createProducerPhysicalScratch();
    const quote = (tech: typeof NEUTRAL_TECH_EFFECTS) => {
      const facts = {
        ...input,
        corporation: makeCorporation({ countryId: "US" }),
        resolvedTechEffects: tech,
      };
      const cached = prepareProducerPhysicalSector({ ...facts, scratch });
      expect(cached).toStrictEqual(prepareProducerPhysicalSector(facts));
      return cached.prepared.plan.inputs;
    };
    const first = quote(NEUTRAL_TECH_EFFECTS);
    const second = quote({
      ...NEUTRAL_TECH_EFFECTS,
      laborCostMultiplier: 0.9,
      inputRateMult: { software: 1, coal: 0.8 },
      outputRateMult: { financial_services: 1, steel: 1.5 },
    });
    expect(second).toBe(first);
    expect(quote({ ...NEUTRAL_TECH_EFFECTS, inputRateMult: { software: 1.1 } })).not.toBe(first);
    expect(
      quote({ ...NEUTRAL_TECH_EFFECTS, outputRateMult: { financial_services: 1.2 } })
    ).not.toBe(first);
  });

  it("reuses normalized recipes for matching strategy, tech and policy inputs", () => {
    const { input } = fixture();
    const tech = {
      ...NEUTRAL_TECH_EFFECTS,
      outputRateMult: { financial_services: 1.2 },
      inputRateMult: { software: 1.1 },
    };
    const scratch = createProducerPhysicalScratch();
    const first = prepareProducerPhysicalSector({
      ...input,
      scratch,
      resolvedTechEffects: tech,
    }).prepared.plan;
    const second = prepareProducerPhysicalSector({
      ...input,
      scratch,
      resolvedTechEffects: tech,
    }).prepared.plan;
    expect(second.inputs).toEqual(first.inputs);
    expect(second.outputs).toEqual(first.outputs);
    expect(scratch.stateMarkets.get("US")?.get("CA")?.quotes.size).toBe(1);
  });
  it("reuses strategy rates after a retained transition timestamp has expired", () => {
    const { input, env, sector } = fixture();
    env.currentTurn = 20;
    sector.transitionFromStrategyId = "standard";
    sector.transitionStartTurn = 1;
    sector.retoolRescaleApplied = true;
    sector.producerCapacity!.turn = 19;
    sector.producerInventory!.turn = 19;
    const strategyRatesCache = new Map();
    prepareProducerPhysicalSector({ ...input, scratch: { strategyRatesCache } });
    expect(strategyRatesCache.size).toBe(1);
  });
  it("maps country-scoped plan books without changing the source sector", () => {
    const { input, sector } = fixture();
    sector.sectorType = "logistics";
    sector.strategyId = "freight_only";
    const baseline = prepareProducerPhysicalSector(input).prepared.plan;
    const mapped = prepareProducerPhysicalSector({ ...input, countryBook: true }).prepared.plan;
    expect(mapped).toEqual(shadowCountryBooks(baseline, "US"));
    expect(sector.producerInventory?.outputStock).toEqual([]);
  });

  it("keeps receipt signals aligned with country book remapping", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "logistics";
    sector.strategyId = "freight_only";
    env.stockCoverTurns = 1;
    env.shortageAskStage = 2;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: 0,
      soldUnits: 3,
      products: [
        {
          commodity: "freight",
          book: "state:CA",
          offeredUnits: 5,
          soldUnits: 3,
          askingUnitPrice: 8,
        },
      ],
    };
    const baseline = prepareProducerPhysicalSector(input).prepared.plan;
    const mapped = prepareProducerPhysicalSector({ ...input, countryBook: true }).prepared.plan;
    expect(mapped.recentAskByOutput).toEqual({ "freight|country:US": 8 });
    expect(mapped.recentOfferedByOutput).toEqual({ "freight|country:US": 5 });
    expect(mapped.askBracketByOutput).toEqual({
      "freight|country:US": { ask: 8, soldUnits: 3, offeredUnits: 5 },
    });
    expect(mapped).toEqual(shadowCountryBooks(baseline, "US"));
  });

  it("prepares a newly admitted site with paid construction and no same-turn capacity", () => {
    const { input, sector, env } = fixture();
    const order = {
      unitsOrdered: 12,
      costPaidAnchor: 30,
      startTurn: env.currentTurn,
      onlineTurn: env.currentTurn + 2,
      deliveryBaseFraction: 0,
    };
    sector.capitalStock = 0;
    sector.capacityBookAnchor = 0;
    sector.buildQueue = [order];
    delete sector.producerCapacity;
    delete sector.producerInventory;
    const opening = newEntrantProducerBooks(sector, "sector", input.worldEpoch, 0);
    expect(opening).toMatchObject({ producerCapacity: { worldEpoch: input.worldEpoch, turn: 0 } });
    Object.assign(sector, opening);

    const { plan, target } = prepareProducerPhysicalSector(input).prepared;
    expect(plan.capacityUnits).toBe(0);
    expect(target.capacity.buildQueue).toEqual([order]);
  });

  it("prepares an existing site with a due cohort and a current-turn paid order", () => {
    const { input, sector, env } = fixture();
    const due = {
      unitsOrdered: 12,
      costPaidAnchor: 30,
      startTurn: env.currentTurn - 1,
      onlineTurn: env.currentTurn,
      deliveryBaseFraction: 0,
    };
    const pending = { ...due, startTurn: env.currentTurn, onlineTurn: env.currentTurn + 2 };
    const beforeDelivery = prepareProducerPhysicalSector(input).prepared.plan.capacityUnits;
    sector.buildQueue = [due];
    const withDelivery = prepareProducerPhysicalSector(input).prepared.plan.capacityUnits;
    expect(withDelivery).toBeGreaterThan(beforeDelivery);
    sector.buildQueue.push(pending);

    const { plan, target } = prepareProducerPhysicalSector(input).prepared;
    expect(plan.capacityUnits).toBe(withDelivery);
    expect(target.capacity.buildQueue).toEqual([due, pending]);
  });

  it("carries the last settled advertising offer into its shortage-price plan", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "media";
    env.stockCoverTurns = 1;
    env.shortageAskStage = 2;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: 0,
      soldUnits: 1,
      products: [
        {
          commodity: "advertising",
          book: "world",
          offeredUnits: 20,
          soldUnits: 1,
          askingUnitPrice: 10,
        },
      ],
    };
    const { plan } = prepareProducerPhysicalSector(input).prepared;
    expect(plan.recentOfferedByOutput).toEqual({ "advertising|world": 20 });
    expect(recentSoldOf(plan, "advertising", "world")).toBe(1);
    expect(plan.recentAskByOutput).toEqual({ "advertising|world": 10 });
  });

  it("carries last settled offers into recentOfferedByOutput for non-advertising products too", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "telecommunications";
    env.stockCoverTurns = 1;
    env.shortageAskStage = 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: 0,
      soldUnits: 1.5,
      products: [
        {
          commodity: "network_services",
          book: "world",
          offeredUnits: 20,
          soldUnits: 1.2,
          askingUnitPrice: 27_687,
        },
        {
          commodity: "software",
          book: "world",
          offeredUnits: 5,
          soldUnits: 0.3,
          askingUnitPrice: 2_930,
        },
      ],
    };
    const { plan } = prepareProducerPhysicalSector(input).prepared;
    expect(plan.recentOfferedByOutput).toEqual({
      "network_services|world": 20,
      "software|world": 5,
    });
  });

  it("reads last run's unit cost for a site with a lowest price", () => {
    const { input, env, sector } = fixture();
    env.lookups.exchangeRatesByCurrency = new Map([["USD", 1]]);
    const auto = prepareProducerPhysicalSector(input).prepared.plan;
    expect(auto.outputs.every((o) => o.policy.kind === "automatic")).toBe(true);
    expect(auto.unitCostByOutput).toBeUndefined();
    Object.assign(sector, { priceFloorMarkup: 0.1 });
    const [output] = auto.outputs;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: 0,
      capacityUnits: 10,
      inputsConsumed: 600,
      labourPaid: 300,
      otherOperatingPaid: 100,
      products: [{ commodity: output.commodity, book: output.book, producedUnits: 10 }],
    };
    const { plan } = prepareProducerPhysicalSector(input).prepared;
    const produced = plan.outputs.filter((o) => o.unitsPerOutput > 0);
    expect(produced[0]).toMatchObject({
      policy: { kind: "automatic", targetMarkup: 0 },
      floorMarkup: 0.1,
    });
    expect(produced).toHaveLength(1);
    expect(plan.unitCostByOutput).toEqual({
      [`${output.commodity}|${output.book}`]: 100,
    });
  });

  it("carries last turn's posted ask, sales and ask bracket into the plan", () => {
    const { input, sector } = fixture();
    sector.sectorType = "media";
    const bracket = { lowerAsk: 9, rejectedAsk: 11, referenceUnitPrice: 10, turns: 1 };
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: 0,
      soldUnits: 20,
      products: [
        {
          commodity: "advertising",
          book: "world",
          offeredUnits: 20,
          soldUnits: 20,
          askingUnitPrice: 10,
          askBracket: bracket,
        },
        // An older receipt line without a bracket still carries its ask.
        { commodity: "software", book: "world", offeredUnits: 5, soldUnits: 1, askingUnitPrice: 7 },
      ],
    };
    const { plan } = prepareProducerPhysicalSector(input).prepared;
    expect(plan.askBracketByOutput).toEqual({
      "advertising|world": { ask: 10, soldUnits: 20, offeredUnits: 20, bracket },
      "software|world": { ask: 7, soldUnits: 1, offeredUnits: 5 },
    });
  });

  it("funds the extra 2027 Standard retail throughput with proportional input purchases", () => {
    const { input, sector, env } = fixture();
    sector.sectorType = "retail";
    env.currentYear = 2027;
    env.lookups.preset = "2027-default";
    const { prepared } = prepareProducerPhysicalSector(input);
    const { plan, target } = prepared;
    const before = { ...plan, outputMultiplier: plan.outputMultiplier / 1.26 };
    const billedInputBudget = (p: typeof plan) =>
      producerRunBudget([p]).variableNeed.get(p.accountId)! -
      p.labourCost -
      (p.otherOperatingCost - (p.idleOperatingCost ?? p.otherOperatingCost));

    expect(billedInputBudget(plan)).toBeGreaterThan(0);
    expect(billedInputBudget(plan)).toBeCloseTo(billedInputBudget(before) * 1.26, 8);
    // A store makes and offers nothing; households buy through it.
    expect(plan.outputs).toHaveLength(0);
    expect(plan.store?.resaleValuePerRunUnit).toBeGreaterThan(0);
    expect(target.capacity.ownedDailyUnits).toBe(sector.capitalStock);
    expect(target.capacity.paidBookAnchor).toBe(sector.capacityBookAnchor);
  });

  it("reuses era prices without changing regional prices or country-specific plans", () => {
    for (const countryId of ["US", "UK", "JP"] as const) {
      const { input, env } = fixture();
      input.corporation.countryId = countryId;
      input.sector.countryId = countryId;
      env.lookups.eraUnitScale = 3;
      env.lookups.priceRatioByCommodity.set("energy", 1.8);
      const baseline = prepareProducerPhysicalSector(input).prepared.plan;
      const basePrices = Object.freeze(eraScaledBasePrices(env.lookups.eraUnitScale));
      expect(prepareProducerPhysicalSector({ ...input, basePrices }).prepared.plan).toEqual(
        baseline
      );
    }
  });

  it("applies clearing headroom only to buying limits, across countries", () => {
    for (const countryId of ["US", "UK", "JP"] as const) {
      const { input, env } = fixture();
      input.corporation.countryId = countryId;
      input.sector.countryId = countryId;
      const baseline = prepareProducerPhysicalSector(input).prepared.plan;
      const recipe = baseline.inputs.find((i) => i.book === "world")!;
      expect(recipe).toBeDefined();
      const clearing = recipe.maximumUnitPrice * 1.2;
      env.clearingReferenceStage = 1;
      env.lastClearingPriceByCommodity = new Map([[recipe.commodity as CommodityType, clearing]]);
      const prepared = prepareProducerPhysicalSector(input).prepared.plan;
      expect(
        prepared.inputs.find((i) => i.commodity === recipe.commodity)!.maximumUnitPrice
      ).toBeCloseTo(clearing * 1.25);
      expect(prepared.outputs).toEqual(baseline.outputs);
      env.clearingReferenceStage = 0;
      expect(prepareProducerPhysicalSector(input).prepared.plan.inputs).toEqual(baseline.inputs);
    }
  });
  it("carries pricing from the company or its inherited parent policy into the funded plan", () => {
    const { input } = fixture();
    input.corporation.internalSupplyPolicy = {
      priority: "own",
      discount: 0.1,
      transferPricing: "market",
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.internalTransferPricing).toEqual({
      mode: "market",
      discount: 0.1,
    });
    expect(
      prepareProducerPhysicalSector({
        ...input,
        internalSupplyPolicy: {
          priority: "group",
          discount: 0,
          transferPricing: "cost",
        },
      }).prepared.plan.internalTransferPricing
    ).toEqual({ mode: "cost", discount: 0 });
    expect(
      prepareProducerPhysicalSector({
        ...input,
        internalSupplyPolicy: {
          priority: "group",
          discount: 0,
        },
      }).prepared.plan.internalTransferPricing
    ).toBeUndefined();
  });
  it("opts every non-Free plan in to own-site market-value booking", () => {
    const { input } = fixture();
    expect(prepareProducerPhysicalSector(input).prepared.plan.ownSiteMarketValue).toBe(true);
    input.corporation.internalSupplyPolicy = {
      priority: "own",
      discount: 0,
      transferPricing: "market",
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.ownSiteMarketValue).toBe(true);
    input.corporation.internalSupplyPolicy = {
      priority: "own",
      discount: 0,
      transferPricing: "free",
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.ownSiteMarketValue).toBeUndefined();
  });
  it("carries the sell-outside-first flag into the plan only when the sector sets it", () => {
    const { input, sector } = fixture();
    expect(prepareProducerPhysicalSector(input).prepared.plan.sellOutsideFirst).toBeUndefined();
    sector.sellOutsideFirst = false;
    expect(prepareProducerPhysicalSector(input).prepared.plan.sellOutsideFirst).toBeUndefined();
    sector.sellOutsideFirst = true;
    expect(prepareProducerPhysicalSector(input).prepared.plan.sellOutsideFirst).toBe(true);
  });

  it("adds financed throughput for fintech while retaining both products and the input recipe", () => {
    const { input, sector, env } = fixture();
    sector.strategyId = "fintech";
    env.currentYear = 2027;
    env.lookups.preset = "2019-default";
    const prior = prepareProducerPhysicalSector(input).prepared;
    env.lookups.preset = "2027-default";
    const current = prepareProducerPhysicalSector(input).prepared;

    expect(current.plan.outputMultiplier).toBeCloseTo(prior.plan.outputMultiplier * 3, 10);
    expect(current.plan.inputs).toEqual(prior.plan.inputs);
    expect(current.plan.outputs).toEqual(prior.plan.outputs);
    expect(current.plan.outputs.map((output) => output.commodity).sort()).toEqual([
      "financial_services",
      "software",
    ]);
    expect(current.target.capacity).toEqual(prior.target.capacity);
  });

  it("retains sale-only quotes for stored goods outside the current production recipe", () => {
    const { input, sector } = fixture();
    sector.producerInventory!.outputStock = [
      { commodity: "steel", book: "world", units: 5, quoteUnitCost: 2 },
    ];
    sector.producerQuotes = { steel: { kind: "manual", unitPrice: 3 } };
    const prepared = prepareProducerPhysicalSector(input).prepared.plan;
    expect(prepared.outputs.find((output) => output.commodity === "steel")).toMatchObject({
      unitsPerOutput: 0,
      retainedUnitCost: 2,
      policy: { kind: "manual", unitPrice: 3 },
    });
    expect(prepared.outputStock).toEqual(sector.producerInventory!.outputStock);
    expect(
      prepared.outputs.some(
        (output) => output.commodity === "financial_services" && output.unitsPerOutput > 0
      )
    ).toBe(true);
  });

  it("prices at the site's target when the stored quote is the world opening's plain automatic one", () => {
    const { input, sector } = fixture();
    sector.pricingPosture = 0.2;
    sector.producerQuotes = { financial_services: { kind: "automatic", targetMarkup: 0 } };
    const policyOf = () =>
      prepareProducerPhysicalSector(input).prepared.plan.outputs.find(
        (output) => output.commodity === "financial_services"
      )?.policy;
    expect(policyOf()).toEqual({ kind: "automatic", targetMarkup: 0.2 });
    // A good the owner priced on its own wins over both.
    sector.goodPricing = { financial_services: { posture: -0.1 } };
    expect(policyOf()).toEqual({ kind: "automatic", targetMarkup: -0.1 });
  });

  it("does not relocate retained goods into another market book", () => {
    const { input, sector } = fixture();
    sector.producerInventory!.outputStock = [
      { commodity: "steel", book: "different-book", units: 5 },
    ];
    expect(() => prepareProducerPhysicalSector(input)).toThrow("market-scope reconciliation");
  });

  it("keeps staff and capacity independent of quotes, recorded revenue and last turn's fill", () => {
    const { input, sector } = fixture();
    const first = prepareProducerPhysicalSector(input);
    sector.revenue = 0;
    sector.profitMargin = -100;
    sector.soldUnits = 0;
    sector.producerQuotes = { financial_services: { kind: "manual", unitPrice: 9999 } };
    const second = prepareProducerPhysicalSector(input);
    expect(second.prepared.plan.capacityUnits).toBe(first.prepared.plan.capacityUnits);
    expect(second.prepared.plan.outputMultiplier).toBe(first.prepared.plan.outputMultiplier);
    expect(second.prepared.plan.labourCost).toBe(first.prepared.plan.labourCost);
    expect(second.prepared.plan.otherOperatingCost).toBe(first.prepared.plan.otherOperatingCost);
    expect(second.headcount).toEqual(first.headcount);
    expect(
      second.prepared.plan.outputs.find((output) => output.commodity === "financial_services")
        ?.policy
    ).toEqual({ kind: "manual", unitPrice: 9999 });
  });

  it("discounts only the active part of a producer's small-market facility bill", () => {
    const { input, env, sector } = fixture();
    const before = prepareProducerPhysicalSector(input).prepared.plan;
    env.lookups.smallMarketRunningCostDiscountByState = new Map([[sector.stateId, 0.1]]);
    const after = prepareProducerPhysicalSector(input).prepared.plan;
    const runningCosts = before.otherOperatingCost - (before.idleOperatingCost ?? 0);
    expect(after.otherOperatingCost).toBeCloseTo(before.otherOperatingCost - 0.1 * runningCosts);
    expect(after.idleOperatingCost).toBe(before.idleOperatingCost);
    expect(after.labourCost).toBe(before.labourCost);
  });

  it("settles discounted upkeep for a producer with protected operating reserves", () => {
    const { input, env, sector } = fixture();
    input.corporation.operatingReserveBalance = 1_000_000;
    env.lookups.smallMarketRunningCostDiscountByState = new Map([[sector.stateId, 0.1]]);
    const { plan } = prepareProducerPhysicalSector(input).prepared;
    const result = advanceProducerEconomy({
      turn: env.currentTurn,
      producers: [{ ...plan, inputs: [] }],
      accounts: [
        { id: plan.accountId, cash: 0 },
        { id: plan.labourRecipientAccountId, cash: 0 },
        { id: plan.operatingRecipientAccountId, cash: 0 },
        { id: "reserve", cash: input.corporation.operatingReserveBalance },
      ],
      protectedOperatingReserves: [
        { corporationAccountId: plan.accountId, reserveAccountId: "reserve" },
      ],
    });
    expect(plan.reserveEligibleUpkeep).toBe(plan.otherOperatingCost);
    expect(result.producers[0]?.reserveEligibleUpkeepPaid).toBeCloseTo(plan.otherOperatingCost);
  });

  it("keeps discounted disaster charges separate from reserve-eligible upkeep", () => {
    const { input, env, sector } = fixture();
    input.corporation.operatingReserveBalance = 1_000_000;
    env.lookups.activeDisasterEffectsByState.set(sector.stateId, [
      { value: -2, startTurn: 1, durationTurns: 10, sectorType: null, strategyId: null },
    ]);
    const before = prepareProducerPhysicalSector(input).prepared.plan;
    env.lookups.smallMarketRunningCostDiscountByState = new Map([[sector.stateId, 0.1]]);
    const after = prepareProducerPhysicalSector(input).prepared.plan;
    const upkeep = before.reserveEligibleUpkeep!;
    expect(after.reserveEligibleUpkeep).toBeCloseTo(
      0.9 * upkeep + 0.1 * (before.idleOperatingCost ?? 0)
    );
    expect(after.otherOperatingCost - after.reserveEligibleUpkeep!).toBeCloseTo(
      0.9 * (before.otherOperatingCost - upkeep)
    );
  });

  it("prices work on the base value of actual owned output, independently of market quotes", () => {
    const { input, env } = fixture();
    const {
      prepared: { plan },
    } = prepareProducerPhysicalSector(input);
    const outputValue =
      plan.capacityUnits *
      plan.outputs.reduce(
        (sum, output) => sum + output.unitsPerOutput * output.referenceUnitPrice,
        0
      );
    expect(plan.labourCost).toBeCloseTo(outputValue * getSectorLaborShare("financial", 1991), 8);
    expect(plan.otherOperatingCost).toBeCloseTo(outputValue * 0.036, 8);
    // Cold upkeep alone: the floor the site bill keeps when short inputs cut the run.
    expect(plan.idleOperatingCost).toBeCloseTo(
      outputValue * 0.036 * COLD_CAPACITY_UPKEEP_FRACTION,
      8
    );
    env.lookups.priceRatioByCommodity.set("financial_services", 2);
    const changed = prepareProducerPhysicalSector(input).prepared.plan;
    expect(changed.capacityUnits).toBe(plan.capacityUnits);
    expect(changed.labourCost).toBe(plan.labourCost);
    expect(changed.otherOperatingCost).toBe(plan.otherOperatingCost);
    expect(changed.outputs[0].referenceUnitPrice).toBe(plan.outputs[0].referenceUnitPrice * 2);
  });

  it("keeps production and bills independent of sector fit", () => {
    const { input } = fixture();
    input.corporation.type = "financial";
    const own = prepareProducerPhysicalSector(input).prepared.plan;
    input.corporation.type = "media";
    const off = prepareProducerPhysicalSector(input).prepared.plan;
    expect(off.outputMultiplier).toBe(own.outputMultiplier);
    expect(off.labourCost).toBe(own.labourCost);
    expect(off.otherOperatingCost).toBe(own.otherOperatingCost);
  });

  it("runs more after a profitable sell-out and less after selling below input cost", () => {
    const { input, sector } = fixture();
    const base = { activeUnits: 100, producedUnits: 50, offeredUnits: 50, inputsConsumed: 200 };
    const turn = input.env.currentTurn - 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      ...base,
      soldUnits: 50,
      revenue: 500,
      turn,
    };
    const good = prepareProducerPhysicalSector(input).prepared.plan.outputMultiplier;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      ...base,
      soldUnits: 50,
      revenue: 100,
      turn,
    };
    const bad = prepareProducerPhysicalSector(input).prepared.plan.outputMultiplier;
    expect(good / bad).toBeCloseTo((0.5 * 1.18) / (0.5 * 0.9), 10);
  });

  it("plans from the line it makes, not leftover stock of a line it no longer makes", () => {
    const { input, env, sector } = fixture();
    env.demandPlanStage = 1;
    env.lowUseCostStage = 1;
    const turn = env.currentTurn - 1;
    const live = { commodity: "financial_services", book: "world", offeredUnits: 1, soldUnits: 1 };
    const base = { activeUnits: 100, producedUnits: 1, inputsConsumed: 1, turn };
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      ...base,
      offeredUnits: 1,
      soldUnits: 1,
      revenue: 50,
      products: [{ ...live, revenue: 50 }],
    };
    const clean = prepareProducerPhysicalSector(input).prepared.plan;
    // Same sale plus unsold steel the recipe no longer makes.
    sector.producerInventory!.outputStock = [
      { commodity: "steel", book: "world", units: 2, quoteUnitCost: 2 },
    ];
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      ...base,
      offeredUnits: 3,
      soldUnits: 1.2,
      revenue: 54,
      products: [
        { ...live, revenue: 50 },
        { commodity: "steel", book: "world", offeredUnits: 2, soldUnits: 0.2, revenue: 4 },
      ],
    };
    const retooled = prepareProducerPhysicalSector(input).prepared.plan;
    expect(retooled.outputs.find((o) => o.commodity === "steel")?.unitsPerOutput).toBe(0);
    expect(retooled.outputMultiplier).toBeCloseTo(clean.outputMultiplier, 12);
    expect(retooled.plannedRunShare).toBeCloseTo(0.01 * 1.18, 12);
  });

  it("prices the sales advance at last turn's realized price and sell-through", () => {
    const { input, env, sector } = fixture();
    const turn = env.currentTurn - 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.expectedUnitRevenue).toBeUndefined();
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 8,
      revenue: 400,
      inputsConsumed: 1,
      turn,
      products: [
        {
          commodity: "financial_services",
          book: "world",
          offeredUnits: 10,
          soldUnits: 8,
          revenue: 400,
        },
      ],
    };
    const plan = prepareProducerPhysicalSector(input).prepared.plan;
    const made = plan.outputs.find((o) => o.commodity === "financial_services")!;
    // 400 over 10 offered: 40 a unit offered.
    expect(plan.expectedUnitRevenue).toBeCloseTo(made.unitsPerOutput * 40, 12);
  });

  it("prices 100%-captive internal deliveries at lastClearingPriceByLane when realized and captive prices are absent", () => {
    const { input, env, sector } = fixture();
    const turn = env.currentTurn - 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 1,
      turn,
      products: [
        {
          commodity: "financial_services",
          book: "world",
          offeredUnits: 10,
          soldUnits: 0,
          internalDeliveredUnits: 10,
          revenue: 0,
        },
      ],
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.expectedUnitRevenue).toBeUndefined();
    env.lastClearingPriceByLane = { "financial_services|world": 55 };
    const plan = prepareProducerPhysicalSector(input).prepared.plan;
    const made = plan.outputs.find((o) => o.commodity === "financial_services")!;
    expect(plan.expectedUnitRevenue).toBeCloseTo(made.unitsPerOutput * 55, 12);
  });

  it("plans a store's full run whatever share of it last turn's sales used", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "retail";
    env.currentYear = 2027;
    env.lookups.preset = "2027-default";
    env.demandPlanStage = 1;
    env.runPlanStage = 3;
    env.lowUseCostStage = 1;
    env.runPaceDrop = 0.25;
    const full = prepareProducerPhysicalSector(input).prepared.plan;
    // Last turn the store resold a twentieth of its run: the read that, fed to
    // the plant run planner, shrank every store's capacity turn after turn.
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: env.currentTurn - 1,
      activeUnits: 240,
      plannedRunShare: 1,
      producedUnits: 12,
      offeredUnits: 240,
      soldUnits: 12,
      revenue: 400,
      inputsConsumed: 100,
      store: { goodsBoughtWholesale: 1000, markupEarned: 400, wholesaleByCommodity: {} },
    };
    const after = prepareProducerPhysicalSector(input).prepared.plan;
    expect(after.plannedRunShare).toBe(1);
    expect(after.outputMultiplier).toBeCloseTo(full.outputMultiplier, 12);
    // A plant with the same read cuts its run.
    sector.sectorType = "financial";
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBeLessThan(1);
  });

  it("plans from last turn's plan under the run plan stage, and changes nothing while it is off", () => {
    const { input, env, sector } = fixture();
    env.demandPlanStage = 1;
    env.lowUseCostStage = 1;
    env.runPaceDrop = 0.25;
    // Sold out under materials cost, and cash cut the run to half of its 0.4
    // plan: the shape of the iron mine in ticket 1765.
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: env.currentTurn - 1,
      activeUnits: 100,
      plannedRunShare: 0.4,
      producedUnits: 20,
      offeredUnits: 20,
      soldUnits: 20,
      revenue: 400,
      inputsConsumed: 500,
      runCutBy: ["cash"],
    };
    const off = prepareProducerPhysicalSector(input).prepared.plan;
    expect(off.priorGlutTurns).toBeUndefined();
    env.runPlanStage = 0;
    expect(prepareProducerPhysicalSector(input).prepared.plan).toEqual(off);
    env.runPlanStage = 1;
    const on = prepareProducerPhysicalSector(input).prepared.plan;
    // The loss brake steps down a tenth from the plan, not from the cut output.
    expect(on.plannedRunShare).toBeCloseTo(0.36, 12);
    expect(on.priorGlutTurns).toBe(0);
    expect(off.plannedRunShare).toBeCloseTo(0.18, 12);
  });

  it("does not hold a money-losing plant with unsold output at a full run for its own sites (ticket 1884)", () => {
    const { input, env, sector } = fixture();
    sector.strategyId = "fintech";
    env.demandPlanStage = 1;
    env.runPlanStage = 1;
    env.captiveDeliveryStage = 1;
    // A fintech branch whose software all went to its own sites while half
    // its financial services went unsold in a glutted market.
    const receipt = (revenue: number) => ({
      worldEpoch: "world",
      turn: env.currentTurn - 1,
      activeUnits: 100,
      plannedRunShare: 1,
      plannedUnits: 100,
      producedUnits: 100,
      offeredUnits: 100,
      soldUnits: 30,
      revenue,
      inputsConsumed: 80000,
      labourPaid: 20000,
      valuationCredit: 76000,
      valuationCharge: 76000,
      products: [
        {
          commodity: "financial_services",
          producedUnits: 60,
          offeredUnits: 60,
          soldUnits: 30,
          revenue,
          askingUnitPrice: 2000,
        },
        {
          commodity: "software",
          producedUnits: 40,
          offeredUnits: 40,
          soldUnits: 0,
          internalDeliveredUnits: 40,
          ownSiteDemandUnits: 40,
          askingUnitPrice: 1900,
        },
      ],
    });
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = receipt(150000);
    // Profitable: its own sites' demand holds it at a full run.
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(1);
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = receipt(60000);
    // Losing money with output unsold: the output rules cut it.
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBeLessThan(1);
  });

  it("keeps a full plant plan when individual lines cannot raise it", () => {
    const { input, env, sector } = fixture();
    Object.assign(sector, { sectorType: "chemical_industries", strategyId: "standard" });
    env.runPlanStage = 1;
    env.captiveDeliveryStage = 1;
    Object.assign(sector, {
      producerSettlement: {
        turn: env.currentTurn - 1,
        activeUnits: 100,
        producedUnits: 100,
        offeredUnits: 100,
        soldUnits: 100,
        plannedRunShare: 1,
        revenue: 2000,
        inputsConsumed: 100,
        products: ["chemicals", "plastics"].map((commodity) => ({
          commodity,
          book: "world",
          producedUnits: 50,
          offeredUnits: 50,
          soldUnits: 50,
          revenue: 1000,
          ownSiteDemandUnits: 50,
          internalDeliveredUnits: 0,
        })),
      },
    });
    for (const stage of [0, 1, 2] as const) {
      env.jointRunStage = stage;
      expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(1);
    }
  });

  it("runs a two-product plant at its sold-out dear line, not its glutted cheap one, under the joint run stage", () => {
    const { input, env, sector } = fixture();
    Object.assign(sector, { sectorType: "chemical_industries", strategyId: "standard" });
    env.demandPlanStage = 1;
    env.lowUseCostStage = 1;
    // Chemicals: old stock on the book, a fraction sold. Plastics: sold out at a high price.
    const plastics = 0.62;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: env.currentTurn - 1,
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 60 + plastics,
      soldUnits: 9 + plastics,
      revenue: 9 * 170 + plastics * 3000,
      inputsConsumed: 1500,
      plannedRunShare: 0.1,
      products: [
        {
          commodity: "chemicals",
          book: "world",
          producedUnits: 10 - plastics,
          offeredUnits: 60,
          soldUnits: 9,
          revenue: 9 * 170,
        },
        {
          commodity: "plastics",
          book: "world",
          producedUnits: plastics,
          offeredUnits: plastics,
          soldUnits: plastics,
          revenue: plastics * 3000,
        },
      ],
    };
    const summed = prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare;
    expect(summed).toBe(0.01);
    env.jointRunStage = 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBeCloseTo(
      0.1 * 1.18,
      12
    );
  });

  it("lifts a two-product plant for its sold-out line on marginal cost under joint run stage 2", () => {
    const { input, env, sector } = fixture();
    Object.assign(sector, { sectorType: "chemical_industries", strategyId: "standard" });
    env.demandPlanStage = 1;
    env.lowUseCostStage = 1;
    // Shaped like an oil and gas well: the cheap line glutted, the dear one sold out
    // at 50 (32 per unit of output). Marginal cost 30 a unit, average 34.
    const gas = 0.64;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      turn: env.currentTurn - 1,
      activeUnits: 100,
      producedUnits: 1,
      offeredUnits: 20 + gas,
      soldUnits: gas,
      revenue: gas * 50,
      inputsConsumed: 22,
      labourPaid: 5,
      otherOperatingPaid: 7,
      idleOperatingCost: 4,
      plannedRunShare: 0.01,
      products: [
        {
          commodity: "plastics",
          book: "world",
          producedUnits: gas,
          offeredUnits: gas,
          soldUnits: gas,
          revenue: gas * 50,
        },
        {
          commodity: "chemicals",
          book: "world",
          producedUnits: 1 - gas,
          offeredUnits: 20,
          soldUnits: 0,
        },
      ],
    };
    env.jointRunStage = 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(0.01);
    env.jointRunStage = 2;
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBeCloseTo(
      0.01 * 1.18,
      12
    );
  });

  it("raises wages toward the target share of last turn's value added only under the wage share stage", () => {
    const { input, env, sector } = fixture();
    const base = prepareProducerPhysicalSector(input).prepared.plan;
    const units = base.capacityUnits * base.activeFraction * base.outputMultiplier;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: units,
      producedUnits: units,
      offeredUnits: units,
      soldUnits: units,
      revenue: 20 * base.labourCost,
      inputsConsumed: 0,
      inventoryWriteOff: 0,
      otherOperatingPaid: 0,
      otherOperatingArrears: 0,
      turn: env.currentTurn - 1,
    };
    const off = prepareProducerPhysicalSector(input).prepared.plan;
    env.wageShareTarget = 0.5;
    env.wageShareSurplusCap = 0.75;
    const on = prepareProducerPhysicalSector(input).prepared.plan;
    // Target 0.5 of value added binds: 10 base wages a unit on this turn's run.
    const run = on.capacityUnits * on.activeFraction * on.outputMultiplier;
    expect(on.labourCost).toBeCloseTo(((0.5 * 20 * base.labourCost) / units) * run, 6);
    expect(on.labourCost).toBeGreaterThan(off.labourCost);
    expect(on.otherOperatingCost).toBe(off.otherOperatingCost);
  });

  it("takes the wage share target from state unemployment, a step a turn, under the labour stage", () => {
    const { input, env, sector } = fixture();
    const base = prepareProducerPhysicalSector(input).prepared.plan;
    const units = base.capacityUnits * base.activeFraction * base.outputMultiplier;
    const valueAdded = 20 * base.labourCost;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: units,
      producedUnits: units,
      offeredUnits: units,
      soldUnits: units,
      revenue: valueAdded,
      inputsConsumed: 0,
      inventoryWriteOff: 0,
      otherOperatingPaid: 0,
      otherOperatingArrears: 0,
      // Last turn paid 0.4 of value added.
      labourPaid: 0.4 * valueAdded,
      labourArrears: 0,
      turn: env.currentTurn - 1,
    };
    env.wageShareTarget = 0.6;
    env.wageShareSurplusCap = 0.75;
    const constant = prepareProducerPhysicalSector(input).prepared.plan;
    env.labourWage = {
      naturalRate: 4.5,
      slackRate: 12,
      maxShare: 0.65,
      floorShare: 0.3,
      step: 0.03,
    };
    const share = (unemployment?: number) => {
      (input.env.lookups as { stateMetricsByState?: Map<string, unknown> }).stateMetricsByState =
        new Map(
          unemployment == null
            ? []
            : [[sector.stateId, { economic: { unemploymentRate: { value: unemployment } } }]]
        );
      const plan = prepareProducerPhysicalSector(input).prepared.plan;
      const run = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
      return plan.labourCost / ((valueAdded / units) * run);
    };
    // Tight market (target 0.65) and no reading (fallback 0.6) both step up to 0.43;
    // a slack market (target 0.3) steps down to 0.37. The constant stage jumps to 0.6.
    expect(share(3)).toBeCloseTo(0.43, 9);
    expect(share()).toBeCloseTo(0.43, 9);
    expect(share(20)).toBeCloseTo(0.37, 9);
    const run = constant.capacityUnits * constant.activeFraction * constant.outputMultiplier;
    expect(constant.labourCost / ((valueAdded / units) * run)).toBeCloseTo(0.6, 9);
    const linked = prepareProducerPhysicalSector(input).prepared.plan;
    expect(linked.otherOperatingCost).toBe(constant.otherOperatingCost);
  });

  it("records the planned run share only under the demand plan", () => {
    const { input, env } = fixture();
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBeUndefined();
    env.demandPlanStage = 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(1);
  });

  it("low-use cost stage zeroes the bill on a parked plant and cuts the probe run of a dead one", () => {
    const { input, env, sector } = fixture();
    (sector as unknown as { mothballed: boolean }).mothballed = true;
    const off = prepareProducerPhysicalSector(input).prepared.plan.otherOperatingCost;
    env.lowUseCostStage = 1;
    const on = prepareProducerPhysicalSector(input).prepared.plan.otherOperatingCost;
    expect(off).toBeGreaterThan(0);
    expect(on).toBe(0);
    (sector as unknown as { mothballed: boolean }).mothballed = false;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 0,
      turn: env.currentTurn - 1,
    };
    env.lowUseCostStage = 0;
    const slow = prepareProducerPhysicalSector(input).prepared.plan.outputMultiplier;
    env.lowUseCostStage = 1;
    const fast = prepareProducerPhysicalSector(input).prepared.plan.outputMultiplier;
    expect(fast / slow).toBeCloseTo(0.1, 8);
  });

  it("retires capacity that persistently sells nothing only after the transition window", () => {
    const { input, env, sector } = fixture();
    const turn = env.currentTurn - 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 0,
      turn,
    };
    (sector as unknown as { producerZeroSalesTurns: number }).producerZeroSalesTurns = 20;
    const off = prepareProducerPhysicalSector(input).prepared.plan.capacityUnits;
    env.idleRetireStage = 1;
    env.transitionFirstFundedTurn = env.currentTurn - 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBe(off);
    env.transitionFirstFundedTurn = env.currentTurn - 1000;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeLessThan(off);
    // Parked capacity retires too once it has sat idle past the grace.
    (sector as unknown as { mothballed: boolean }).mothballed = true;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeLessThan(off);
    // ...but not inside the transition window.
    env.transitionFirstFundedTurn = env.currentTurn - 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeCloseTo(off, 10);
  });

  it("does not idle-retire a captive supplier with internal deliveries even when its stored zero-sales streak is stale", () => {
    const { input, env, sector } = fixture();
    const turn = env.currentTurn - 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 0,
      products: [{ commodity: "coal", internalDeliveredUnits: 10 }],
      turn,
    };
    (sector as unknown as { producerZeroSalesTurns: number }).producerZeroSalesTurns = 20;
    const off = prepareProducerPhysicalSector(input).prepared.plan.capacityUnits;
    env.idleRetireStage = 1;
    env.transitionFirstFundedTurn = env.currentTurn - 1000;
    env.captiveDeliveryStage = 1;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeCloseTo(off, 10);
    // Turning off captive deliveries falls back to external sales and retires.
    env.captiveDeliveryStage = 0;
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeLessThan(off);
    // With captive deliveries on, zero internal and zero external offtake still retires.
    env.captiveDeliveryStage = 1;
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 10,
      offeredUnits: 10,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 0,
      products: [{ commodity: "coal", internalDeliveredUnits: 0 }],
      turn,
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.capacityUnits).toBeLessThan(off);
  });

  it("pays wages and site running costs for the line it runs, not idle capacity", () => {
    const { input, sector } = fixture();
    const full = prepareProducerPhysicalSector(input);
    // A glut last turn drops the run to the probe floor.
    (sector as unknown as { producerSettlement: unknown }).producerSettlement = {
      activeUnits: 100,
      producedUnits: 50,
      offeredUnits: 50,
      soldUnits: 0,
      revenue: 0,
      inputsConsumed: 200,
      turn: input.env.currentTurn - 1,
    };
    const idle = prepareProducerPhysicalSector(input);
    expect(idle.prepared.plan.labourCost).toBeCloseTo(full.prepared.plan.labourCost * 0.1, 6);
    expect(idle.headcount.workers).toBeLessThan(full.headcount.workers);
    expect(idle.prepared.plan.otherOperatingCost).toBeLessThan(
      full.prepared.plan.otherOperatingCost * 0.2
    );
    expect(idle.prepared.plan.otherOperatingCost).toBeGreaterThan(
      full.prepared.plan.otherOperatingCost * 0.1
    );
  });

  it("retains a smaller cold-site bill while mothballing stops jobs and output", () => {
    const { input, sector } = fixture();
    const running = prepareProducerPhysicalSector(input);
    sector.mothballed = true;
    const parked = prepareProducerPhysicalSector(input);
    expect(parked.prepared.plan.activeFraction).toBe(0);
    expect(parked.prepared.plan.labourCost).toBe(0);
    expect(parked.prepared.plan.otherOperatingCost).toBeGreaterThan(0);
    expect(parked.prepared.plan.otherOperatingCost).toBeLessThan(
      running.prepared.plan.otherOperatingCost
    );
    expect(parked.prepared.target.capacity).toEqual(running.prepared.target.capacity);
  });

  it("charges only the staffed workforce when a state cannot fill all jobs", () => {
    const { input, env, sector } = fixture();
    const full = prepareProducerPhysicalSector(input);
    env.lookups.labourTightnessByState.set(sector.stateId, 2);
    sector.labourStaffingFactor = 0.5;
    const short = prepareProducerPhysicalSector(input);
    expect(short.staffingFactor).toBeCloseTo(0.5);
    expect(short.headcount.workers).toBeCloseTo(full.headcount.workers / 2);
    expect(short.prepared.plan.labourCost).toBeCloseTo(full.prepared.plan.labourCost / 2);
  });

  it("separates a physical halt from the bills an active workforce still incurs", () => {
    const { input, env, sector } = fixture();
    const running = prepareProducerPhysicalSector(input);
    env.lookups.activeDisasterEffectsByState.set(sector.stateId, [
      {
        value: -100,
        startTurn: 1,
        durationTurns: 10,
        sectorType: null,
        strategyId: null,
        physicality: "physical",
      },
    ]);
    const halted = prepareProducerPhysicalSector(input);
    expect(halted.prepared.plan.outputMultiplier).toBe(0);
    expect(halted.prepared.plan.labourCost).toBe(running.prepared.plan.labourCost);
    expect(halted.prepared.plan.otherOperatingCost).toBe(running.prepared.plan.otherOperatingCost);
  });

  it("lets loss-making mines serve recent buyers from held stock", () => {
    const { input, env, sector } = fixture();
    env.currentYear = 2027;
    env.lookups.preset = "2027-default";
    env.runPlanStage = 3;
    env.demandPlanStage = 1;
    sector.sectorType = "extraction";
    sector.strategyId = "iron_mining";
    env.lookups.stateResourceCapacityByState.set(sector.stateId, { iron: 1000 });
    const stock = [{ commodity: "iron", book: "world", units: 15, quoteUnitCost: 10 }];
    sector.producerInventory!.outputStock = stock;
    const line = {
      commodity: "iron",
      book: "world",
      offeredUnits: 30,
      soldUnits: 12,
      internalDeliveredUnits: 0,
      revenue: 200,
    };
    const previous = {
      worldEpoch: "world",
      turn: 0,
      activeUnits: 40,
      producedUnits: 20,
      offeredUnits: 30,
      soldUnits: 12,
      revenue: 200,
      inputsConsumed: 400,
      profit: 1,
      products: [line],
    };
    const record = sector as unknown as { producerSettlement: unknown };
    record.producerSettlement = previous;
    const profitable = prepareProducerPhysicalSector(input).prepared.plan;
    record.producerSettlement = { ...previous, profit: -200 };
    const losing = prepareProducerPhysicalSector(input).prepared.plan;
    expect(losing.plannedRunShare).toBeCloseTo(profitable.plannedRunShare! * 0.7);
    expect(losing.outputMultiplier).toBeCloseTo(profitable.outputMultiplier * 0.7);
    expect(losing.otherOperatingCost).toBeLessThan(profitable.otherOperatingCost);
    expect(losing.outputStock).toEqual(profitable.outputStock);

    record.producerSettlement = {
      ...previous,
      profit: -200,
      products: [{ ...line, internalDeliveredUnits: 1 }],
    };
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(
      profitable.plannedRunShare
    );
    record.producerSettlement = { ...previous, profit: -200 };
    sector.producerInventory!.outputStock = [{ ...stock[0], units: 14 }];
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(
      profitable.plannedRunShare
    );
  });

  it("trims a loss-making mine's run when partial stock can replace the cut", () => {
    const { input, env, sector } = fixture();
    env.currentYear = 2027;
    env.lookups.preset = "2027-default";
    env.runPlanStage = 3;
    env.demandPlanStage = 1;
    sector.sectorType = "extraction";
    sector.strategyId = "iron_mining";
    env.lookups.stateResourceCapacityByState.set(sector.stateId, { iron: 1000 });
    const lot = { commodity: "iron", book: "world", units: 5, quoteUnitCost: 10 };
    sector.producerInventory!.outputStock = [lot];
    const previous = {
      worldEpoch: "world",
      turn: 0,
      activeUnits: 40,
      plannedRunShare: 1,
      producedUnits: 20,
      offeredUnits: 30,
      soldUnits: 12,
      revenue: 200,
      inputsConsumed: 400,
      profit: -200,
      products: [
        {
          commodity: "iron",
          book: "world",
          producedUnits: 20,
          offeredUnits: 30,
          soldUnits: 12,
          internalDeliveredUnits: 0,
          revenue: 200,
        },
      ],
    };
    const record = sector as unknown as { producerSettlement: unknown };
    record.producerSettlement = { ...previous, profit: 1 };
    const normal = prepareProducerPhysicalSector(input).prepared.plan;

    record.producerSettlement = previous;
    const trimmed = prepareProducerPhysicalSector(input).prepared.plan;
    expect(trimmed.plannedRunShare).toBeCloseTo(normal.plannedRunShare! * 0.8);
    expect(trimmed.outputMultiplier).toBeCloseTo(normal.outputMultiplier * 0.8);
    expect(trimmed.labourCost).toBeLessThan(normal.labourCost);
    expect(trimmed.outputStock).toEqual([lot]);

    sector.producerInventory!.outputStock = [{ ...lot, units: 1 }];
    expect(prepareProducerPhysicalSector(input).prepared.plan.plannedRunShare).toBe(
      normal.plannedRunShare
    );
  });

  it("bills extraction materials only for the resource share the state can supply", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "extraction";
    sector.strategyId = "oil_gas";
    env.lookups.stateResourceCapacityByState.set(sector.stateId, {
      oil: 1000,
      natural_gas: 1000,
    });
    const full = prepareProducerPhysicalSector(input).prepared.plan;
    env.lookups.stateResourceCapacityByState.set(sector.stateId, {
      oil: 0,
      natural_gas: 1000,
    });
    const gasOnly = prepareProducerPhysicalSector(input).prepared.plan;
    expect(gasOnly.inputs.length).toBeGreaterThan(0);
    for (const [index, row] of gasOnly.inputs.entries()) {
      const fullRow = full.inputs[index];
      expect(row.commodity).toBe(fullRow.commodity);
      // The divisor sees the full basket even though oil is filtered out, so
      // the per-output material budget matches the fully supplied site. The
      // recipe test pins the resulting bill to the resource share.
      expect(row.unitsPerOutput).toBeCloseTo(fullRow.unitsPerOutput, 12);
    }
  });

  it("caps extraction once on the deposits actually available (ticket 2029)", () => {
    const { input, env, sector } = fixture();
    env.currentYear = 2027;
    env.lookups.preset = "2027-default";
    sector.sectorType = "extraction";
    sector.strategyId = "standard";
    // A state like Tennessee: the broad extraction recipe wants iron, oil,
    // gas and rare earth too, but the state only holds coal and timber.
    env.lookups.stateResourceCapacityByState.set(sector.stateId, {
      coal: 1_000_000,
      timber: 1_000_000,
    });
    const sectorId = sector._id.toString();
    const planFor = (entry: {
      utilization: number;
      bindingResource: string | null;
      grantedShare?: number;
    }) => {
      env.lookups.extractionCapacityUtilBySector.set(sectorId, entry as never);
      return prepareProducerPhysicalSector(input).prepared.plan;
    };
    const unconstrained = planFor({
      utilization: 1,
      bindingResource: null,
      grantedShare: 1,
    });
    const grantedAll = planFor({ utilization: 0.102, bindingResource: "oil", grantedShare: 1 });
    const legacy = planFor({ utilization: 0.102, bindingResource: "oil" });
    // The quantity grant over the resources present is 1: the 0.102 reading is
    // the missing-resource share, so it must not be charged a second time.
    expect(grantedAll.outputMultiplier).toBeCloseTo(unconstrained.outputMultiplier, 6);
    // Without the re-expressed grant the old path charged the same share twice.
    expect(legacy.outputMultiplier).toBeCloseTo(grantedAll.outputMultiplier * 0.102, 3);
    // The available-resource yield share still scales the run once against a
    // state that holds the full recipe.
    env.lookups.stateResourceCapacityByState.set(sector.stateId, {
      iron: 1_000_000,
      coal: 1_000_000,
      oil: 1_000_000,
      rare_earth: 1_000_000,
      natural_gas: 1_000_000,
      timber: 1_000_000,
    });
    const fullState = planFor({
      utilization: 0.102,
      bindingResource: null,
      grantedShare: 1,
    });
    const rates = getEffectiveStrategyRates(
      "extraction",
      "standard",
      undefined,
      undefined,
      1,
      "2027-default"
    ).supply;
    let present = 0;
    let all = 0;
    for (const [commodity, rate] of Object.entries(rates)) {
      const weight = (rate ?? 0) / COMMODITY_BASE_PRICES[commodity as CommodityType];
      all += weight;
      if (commodity === "coal" || commodity === "timber") present += weight;
    }
    expect(grantedAll.outputMultiplier / fullState.outputMultiplier).toBeCloseTo(present / all, 6);
  });

  it("reuses extraction recipes by resource availability and preserves policy quotes", () => {
    const { input, env, sector } = fixture();
    sector.sectorType = "extraction";
    sector.strategyId = "oil_gas";
    env.lookups.reachablePriceRatioByCountry = new Map([
      [
        "US",
        new Map<CommodityType, number>([
          ["oil", 1.37],
          ["freight", 1.61],
        ]),
      ],
    ]);
    env.lookups.statePriceRatioByState = new Map([
      [sector.stateId, new Map<CommodityType, number>([["freight", 1.05]])],
    ]);
    const tech = {
      ...NEUTRAL_TECH_EFFECTS,
      outputRateMult: { oil: 1.13, natural_gas: 0.87 },
      inputRateMult: { freight: 0.79 },
    };
    const scratch = createProducerPhysicalScratch();
    const prepare = (oil: number, gas: number, productionPolicyLevel = 0) => {
      env.lookups.stateResourceCapacityByState.set(sector.stateId, { oil, natural_gas: gas });
      const facts = {
        ...input,
        sector: { ...sector, productionPolicyLevel },
        resolvedTechEffects: tech,
      };
      const cached = prepareProducerPhysicalSector({ ...facts, scratch });
      expect(cached).toStrictEqual(prepareProducerPhysicalSector(facts));
      return cached.prepared.plan;
    };

    const full = prepare(1000, 1000);
    expect(prepare(700, 1500)).toStrictEqual(full);
    expect(scratch.stateMarkets.get("US")?.get("CA")?.quotes.size).toBe(1);

    const gasOnly = prepare(0, 1500);
    expect(gasOnly.outputs.map(({ commodity }) => commodity)).toEqual(["natural_gas"]);
    prepare(0, 1500, 16);
    const noResources = prepare(0, 0);
    expect(noResources.outputMultiplier).toBe(0);
    const recipes = scratch.strategyRatesCache.get("extraction")!.get("oil_gas")!.byAvailability;
    expect(recipes.size).toBe(3);
    const policyVariants = [...recipes.values()].map(
      (rates) => rates.byTech.get(tech)?.byPolicy.size
    );
    expect(policyVariants).toEqual([1, 2, 1]);

    // Same recipe and resource mix. Local prices must still be read in TX.
    const tx = { ...sector, stateId: "TX" };
    env.lookups.stateResourceCapacityByState.set(tx.stateId, { oil: 0, natural_gas: 900 });
    const facts = { ...input, sector: tx, resolvedTechEffects: tech };
    const second = prepareProducerPhysicalSector({ ...facts, scratch });
    expect(second).toStrictEqual(prepareProducerPhysicalSector(facts));
    const original = scratch.stateMarkets.get("US")!.get(sector.stateId)!;
    const additional = scratch.stateMarkets.get("US")!.get("TX")!;
    const [gasVariant] = additional.quotes.keys();
    expect(original.quotes.has(gasVariant)).toBe(true);
    expect(original.quotes.get(gasVariant)).not.toBe(additional.quotes.get(gasVariant));
    expect(recipes.size).toBe(3);
  });

  it("caches budgetCurrencyByCountry on scratch and honors a prebuilt map", () => {
    const { input, env } = fixture();
    env.lookups.federalBudgets = [
      { countryId: "US", currencyCode: "USD" },
      { countryId: "DE", currencyCode: "EUR" },
      { countryId: "NO_CODE" },
    ] as typeof env.lookups.federalBudgets;
    const scratch = createProducerPhysicalScratch();
    prepareProducerPhysicalSector({ ...input, scratch });
    const cached = scratch.budgetCurrencyByCountry;
    expect(cached).toBeDefined();
    expect(cached?.get("US")).toBe("USD");
    expect(cached?.get("DE")).toBe("EUR");
    expect(cached?.has("NO_CODE")).toBe(false);

    // Second call reuses the exact cached map instance without rebuilding.
    prepareProducerPhysicalSector({ ...input, scratch });
    expect(scratch.budgetCurrencyByCountry).toBe(cached);

    // Prebuilt map passed to createProducerPhysicalScratch is preserved as-is.
    const prebuilt = new Map<string, CurrencyCode>([["US", "USD"]]);
    const withPrebuilt = createProducerPhysicalScratch(undefined, undefined, prebuilt);
    expect(withPrebuilt.budgetCurrencyByCountry).toBe(prebuilt);
    prepareProducerPhysicalSector({ ...input, scratch: withPrebuilt });
    expect(withPrebuilt.budgetCurrencyByCountry).toBe(prebuilt);
  });

  it("requires actual resource and unit-basis reconciliation instead of granting output", () => {
    const { input, sector, env } = fixture();
    sector.sectorType = "extraction";
    expect(() => prepareProducerPhysicalSector(input)).toThrow("resource opening");
    env.lookups.stateResourceCapacityByState.set(sector.stateId, {});
    const empty = prepareProducerPhysicalSector(input);
    expect(empty.prepared.plan.outputMultiplier).toBe(0);
    sector.transitionFromStrategyId = "oil_gas";
    expect(() => prepareProducerPhysicalSector(input)).toThrow("owned-unit basis");
  });
});

describe("carried country-book stock", () => {
  it("is read back onto the plant's own state book", () => {
    const sector = {
      stateId: "US_CA",
      producerInventory: {
        worldEpoch: "w",
        turn: 1,
        inputStock: [],
        outputStock: [
          { commodity: "freight", units: 5, book: "country:US" },
          { commodity: "food", units: 1, book: "world" },
        ],
      },
    } as unknown as CorporateSector;
    const out = withStateBooks(sector);
    expect(out.producerInventory!.outputStock.map((r) => r.book)).toEqual(["state:US_CA", "world"]);
    const plain = {
      stateId: "X",
      producerInventory: { worldEpoch: "w", turn: 1, inputStock: [], outputStock: [] },
    } as unknown as CorporateSector;
    expect(withStateBooks(plain)).toBe(plain);
  });
});

it("catches up a receipt-excluded entrant on its real opening without rebasing paid work", () => {
  const { input, env, sector } = fixture();
  sector.capitalStock = 0;
  sector.capacityBookAnchor = 0;
  sector.buildQueue = [
    { startTurn: 0, onlineTurn: 4, unitsOrdered: 40, costPaidAnchor: 1000, smooth: true },
  ];
  env.currentTurn = 2;
  env.producerOpeningTurn = 1;
  expect(() => prepareProducerPhysicalSector(input)).toThrow("reconciled opening generation");
  env.producerOpeningTurnsBySector = new Map([[sector._id.toHexString(), 0]]);
  const { target, plan } = prepareProducerPhysicalSector(input).prepared;
  expect(target.capacity.completedTurn).toBe(0);
  expect(target.capacity.buildQueue).toEqual(sector.buildQueue);
  expect(plan.capacityUnits).toBeGreaterThan(0);
  expect(sector.producerCapacity?.turn).toBe(0);
});
