import { describe, expect, it } from "vitest";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { getStrategy } from "@/lib/corporations/rules/sectorStrategies";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { releaseCarriedLines, withHeldCarry } from "@/lib/market/rules/publicCarryRelease";
import { CONSUMER_ECONOMY_BASKET } from "../consumerEconomyRules";
import { fundedFreightDispatchMultiplier } from "../fundedFreightDispatchRules";
import { incomeBaseShares } from "@/lib/budget/rules/incomeTaxTiers";
import { HOUSEHOLD_CONSUMER_BASKET, householdPurchaseOrders } from "../householdRules";
import {
  BASE_MOBILITY_POOL,
  HIGHWAY_PUBLIC_MIX,
  INFRA_MOBILITY_SLICE,
  TRANSIT_PUBLIC_MIX,
  applyMobilityWeightsToProducts,
  applyPublicMobilityFunding,
  clampStateTransportFunding,
  computeStateMobilityProfile,
  extractTransportFundingIndexes,
  householdMobilityWeightsForBasket,
  resolveBuiltMobilityScoresFromMetrics,
  resolveStateTransportFundingIndexes,
  sumStateTransportSpending,
  type StateMobilityInput,
} from "./mobilityDemand";
import { publicBuyerFunding } from "../publicBuyerRules";
import { carryLineKey, nextLineCarry, publicOrderId, withCarriedLines } from "../publicCarryRules";
import { markPublicFairShare } from "../publicFairShareRules";
import { advanceProducerEconomy, type ProductionPlan } from "../production";
import { producerRecipe } from "../recipeRules";
import { producerFillSpend, producerTrades, settleProducerMarket } from "../rules";
import {
  checkConservation,
  closeShadowTurn,
  shadowBook,
  type ShadowAccountRole,
} from "../shadowCarryRules";
import { publicOrders } from "../shadowRules";
import { planTieredHouseholdDemand } from "../tieredHouseholdDemandRules";

const TURNS_PER_YEAR = 48;

describe("mobilityDemandRules", () => {
  it("keeps public transit and highway procurement mixes summing to 1.0", () => {
    const sum = (m: Readonly<Partial<Record<CommodityType, number>>>) =>
      Object.values(m).reduce((s, v) => s + (v ?? 0), 0);
    expect(sum(TRANSIT_PUBLIC_MIX)).toBeCloseTo(1, 10);
    expect(sum(HIGHWAY_PUBLIC_MIX)).toBeCloseTo(1, 10);
    // Transit budgets do not directly double-buy vehicles because logistics already pulls vehicles as an input.
    expect(TRANSIT_PUBLIC_MIX.vehicles ?? 0).toBe(0);
    expect(HIGHWAY_PUBLIC_MIX.vehicles).toBeGreaterThan(0);
  });

  it("preserves exact baseline household weights at neutral parity (T=50, H=50)", () => {
    const profile = computeStateMobilityProfile({
      stateId: "US_OH",
      countryId: "US",
      population: 11_000_000,
      gdpWeight: 800_000,
      transitScore: 50,
      highwayScore: 50,
      transitFundingIndex: 50,
      highwayFundingIndex: 50,
      stateTransportAnnualAnchor: 0,
    });
    expect(profile.effectiveTransit).toBe(50);
    expect(profile.effectiveHighways).toBe(50);
    expect(profile.freightWeight).toBeCloseTo(HOUSEHOLD_CONSUMER_BASKET.freight!, 8);
    expect(profile.vehiclesWeight).toBeCloseTo(HOUSEHOLD_CONSUMER_BASKET.vehicles!, 8);
    expect(profile.stateTransitBudgetShare).toBeCloseTo(0.25, 8);
  });

  it("contrasts pro-transit vs. cut-transit/pro-highway states cleanly", () => {
    const proTransit = computeStateMobilityProfile({
      stateId: "US_NY",
      countryId: "US",
      population: 20_000_000,
      gdpWeight: 2_000_000,
      transitScore: 85,
      highwayScore: 30,
      transitFundingIndex: 100,
      highwayFundingIndex: 25,
      stateTransportAnnualAnchor: 40_000_000_000,
    });
    const proHighway = computeStateMobilityProfile({
      stateId: "US_TX",
      countryId: "US",
      population: 20_000_000,
      gdpWeight: 2_000_000,
      transitScore: 15,
      highwayScore: 85,
      transitFundingIndex: 0,
      highwayFundingIndex: 100,
      stateTransportAnnualAnchor: 40_000_000_000,
    });

    expect(proTransit.freightWeight).toBeGreaterThan(HOUSEHOLD_CONSUMER_BASKET.freight! * 1.8);
    expect(proTransit.vehiclesWeight).toBeLessThan(HOUSEHOLD_CONSUMER_BASKET.vehicles! * 0.65);
    expect(proHighway.freightWeight).toBeLessThan(HOUSEHOLD_CONSUMER_BASKET.freight! * 0.35);
    expect(proHighway.vehiclesWeight).toBeGreaterThan(HOUSEHOLD_CONSUMER_BASKET.vehicles! * 1.5);
    expect(proTransit.stateTransitBudgetShare).toBeGreaterThan(0.55);
    expect(proHighway.stateTransitBudgetShare).toBeLessThan(0.1);
  });

  it("supports CONSUMER_ECONOMY_BASKET even when baseline freight weight is 0", () => {
    const profile = computeStateMobilityProfile({
      stateId: "US_NY",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 80,
      highwayScore: 40,
      stateTransportAnnualAnchor: 0,
    });
    const w = householdMobilityWeightsForBasket(CONSUMER_ECONOMY_BASKET, profile);
    expect(CONSUMER_ECONOMY_BASKET.freight ?? 0).toBe(0);
    expect(w.freightWeight).toBeGreaterThan(0.03);
    expect(w.vehiclesWeight).toBeGreaterThan(0);
    expect(w.freightWeight + w.vehiclesWeight).toBeGreaterThan(BASE_MOBILITY_POOL * 0.5);
  });

  it("counts dedicated mobility lines in full and only the mobility slice of infrastructure lines", () => {
    expect(
      sumStateTransportSpending({
        transportation: 100,
        infrastructure: 25,
        transport: 0,
        publicTransit: 40,
        healthcare: 500,
        highways: -10,
      })
    ).toBeCloseTo(40 + INFRA_MOBILITY_SLICE * 125, 10);
    // A utilities-heavy infrastructure line no longer buys transport goods in full.
    expect(sumStateTransportSpending({ infrastructure: 1_000 })).toBeCloseTo(
      INFRA_MOBILITY_SLICE * 1_000,
      10
    );
    expect(sumStateTransportSpending(null)).toBe(0);
  });

  it("extracts national + regional primary transit and highway policy levels with 0.5x regional supplement", () => {
    const extracted = extractTransportFundingIndexes([
      {
        scope: "national",
        countryId: "US",
        stateId: "federal",
        legislationTypeId: "us.infrastructure.transit.primary",
        policyOptionIndex: 1, // 25
      },
      {
        scope: "national",
        countryId: "US",
        stateId: "federal",
        legislationTypeId: "us.infrastructure.highways.primary",
        policyOptionIndex: 4, // 100
      },
      {
        scope: "state",
        countryId: "US",
        stateId: "US_NY",
        legislationTypeId: "us.infrastructure.transit.primary",
        policyOptionIndex: 4, // +0.5 * 100 = +50 -> 75
      },
    ]);
    const ny = resolveStateTransportFundingIndexes("US", "US_NY", extracted);
    const tx = resolveStateTransportFundingIndexes("US", "US_TX", extracted);
    expect(ny.transitFundingIndex).toBe(75);
    expect(ny.highwayFundingIndex).toBe(100);
    expect(tx.transitFundingIndex).toBe(25);
    expect(tx.highwayFundingIndex).toBe(100);
  });

  it("keeps the built score when a country has regional law rows but no national row", () => {
    const extracted = extractTransportFundingIndexes([
      {
        scope: "state",
        countryId: "RU",
        stateId: "RU_MOW",
        legislationTypeId: "ru.infrastructure.transit.primary",
        policyOptionIndex: 0,
      },
      {
        scope: "state",
        countryId: "RU",
        stateId: "RU_SPE",
        legislationTypeId: "ru.infrastructure.transit.primary",
        policyOptionIndex: 4,
      },
    ]);
    const defaultRow = resolveStateTransportFundingIndexes("RU", "RU_MOW", extracted);
    const maxRegional = resolveStateTransportFundingIndexes("RU", "RU_SPE", extracted);
    expect(defaultRow.transitFundingIndex).toBeUndefined();
    expect(maxRegional.transitFundingIndex).toBeUndefined();

    const noRows = computeStateMobilityProfile({
      stateId: "RU_X",
      countryId: "RU",
      population: 1_000_000,
      gdpWeight: 1,
      transitScore: 80,
      stateTransportAnnualAnchor: 0,
    });
    const withRegionalLaw = computeStateMobilityProfile({
      stateId: "RU_SPE",
      countryId: "RU",
      population: 1_000_000,
      gdpWeight: 1,
      transitScore: 80,
      ...maxRegional,
      stateTransportAnnualAnchor: 0,
    });
    // Enacting a regional transit law must never lower the state's transit score.
    expect(withRegionalLaw.effectiveTransit).toBe(noRows.effectiveTransit);
  });

  it("reallocates federal infrastructure with zero double-counting when state transport budgets are 0", () => {
    const base = publicBuyerFunding(
      [
        {
          countryId: "US",
          byCategory: { infrastructure: 120_000_000_000, defense: 100_000_000_000 },
          plannedEconomy: false,
          stateWeights: new Map([
            ["US_NY", 2_000_000],
            ["US_TX", 2_000_000],
          ]),
          plantShare: 0.01,
        },
      ],
      TURNS_PER_YEAR,
      GOVERNMENT_COMMODITY_DEMAND
    ).map((f) => ({
      ...f,
      lines: f.lines.map((l) => ({ ...l, book: shadowBook(l.book, l.commodity, f.countryId) })),
    }));

    const out = applyPublicMobilityFunding({
      funding: base,
      states: [
        {
          stateId: "US_NY",
          countryId: "US",
          population: 20_000_000,
          gdpWeight: 2_000_000,
          transitScore: 85,
          highwayScore: 30,
          stateTransportAnnualAnchor: 0,
        },
        {
          stateId: "US_TX",
          countryId: "US",
          population: 20_000_000,
          gdpWeight: 2_000_000,
          transitScore: 15,
          highwayScore: 85,
          stateTransportAnnualAnchor: 0,
        },
      ],
      plantShareByCountry: new Map([["US", 0.01]]),
      turnsPerYear: TURNS_PER_YEAR,
    });

    // Total federal funding must be conserved to machine precision (zero double-counting).
    expect(out.funding[0].fundingLocal).toBeCloseTo(base[0].fundingLocal, 6);
    expect(out.stateTransportFunding).toEqual([]);
    // Freight lines must be state-tagged on country:US for fillStateFreight.
    const freightLines = out.funding[0].lines.filter((l) => l.commodity === "freight");
    expect(freightLines.map((l) => l.stateId).sort()).toEqual(["US_NY", "US_TX"]);
    expect(freightLines.every((l) => l.book === "country:US")).toBe(true);
    const nyFreight = freightLines.find((l) => l.stateId === "US_NY")!.amountLocal;
    const txFreight = freightLines.find((l) => l.stateId === "US_TX")!.amountLocal;
    expect(nyFreight).toBeGreaterThan(txFreight);
  });

  it("isolates state transport procurement from federal funding and caps each state to available cash", () => {
    const base = publicBuyerFunding(
      [
        {
          countryId: "US",
          byCategory: { infrastructure: 120_000_000_000 },
          plannedEconomy: false,
          stateWeights: new Map([
            ["US_NY", 2_000_000],
            ["US_TX", 2_000_000],
            ["US_CA", 2_000_000],
          ]),
          plantShare: 0.01,
        },
      ],
      TURNS_PER_YEAR,
      GOVERNMENT_COMMODITY_DEMAND
    ).map((f) => ({
      ...f,
      lines: f.lines.map((l) => ({ ...l, book: shadowBook(l.book, l.commodity, f.countryId) })),
    }));

    const out = applyPublicMobilityFunding({
      funding: base,
      states: [
        {
          stateId: "US_NY",
          countryId: "US",
          population: 20_000_000,
          gdpWeight: 2_000_000,
          transitScore: 85,
          highwayScore: 30,
          stateTransportAnnualAnchor: 48_000_000_000, // perTurn * 0.01 = 10_000_000
          stateTransportCashAnchor: 50_000_000,
        },
        {
          stateId: "US_TX",
          countryId: "US",
          population: 20_000_000,
          gdpWeight: 2_000_000,
          transitScore: 15,
          highwayScore: 85,
          stateTransportAnnualAnchor: 48_000_000_000, // perTurn * 0.01 = 10_000_000
          stateTransportCashAnchor: 3_000_000, // capped to cash
        },
        {
          stateId: "US_CA",
          countryId: "US",
          population: 20_000_000,
          gdpWeight: 2_000_000,
          transitScore: 60,
          highwayScore: 60,
          stateTransportAnnualAnchor: 48_000_000_000,
          stateTransportCashAnchor: 0, // broke -> omitted
        },
      ],
      plantShareByCountry: new Map([["US", 0.01]]),
      turnsPerYear: TURNS_PER_YEAR,
    });

    // Federal funding stays strictly zero-sum with zero state lines mixed in.
    expect(out.funding[0].fundingLocal).toBeCloseTo(base[0].fundingLocal, 6);
    expect(out.funding[0].byBudgetLine.some((row) => row.category.startsWith("state_"))).toBe(
      false
    );

    // State transport entries are emitted separately per state and capped to cash.
    expect(out.stateTransportFunding.map((s) => s.stateId)).toEqual(["US_NY", "US_TX"]);
    const ny = out.stateTransportFunding.find((s) => s.stateId === "US_NY")!;
    const tx = out.stateTransportFunding.find((s) => s.stateId === "US_TX")!;
    expect(ny.fundingAnchor).toBeCloseTo(10_000_000, 4);
    expect(tx.fundingAnchor).toBeCloseTo(3_000_000, 4);
    expect(clampStateTransportFunding(100, 40)).toBe(40);
    expect(clampStateTransportFunding(100, -5)).toBe(0);
    expect(clampStateTransportFunding(NaN, 100)).toBe(0);
    expect(
      resolveBuiltMobilityScoresFromMetrics({
        politicalBoard: {
          "infrastructure.transit": 80,
          "infrastructure.highways": 40,
          "infrastructure.condition": 60,
        },
      })
    ).toEqual({ transitScore: 80, highwayScore: 46 });
    expect(
      applyMobilityWeightsToProducts({
        products: [{ commodity: "vehicles", book: "world", maximumUnitPrice: 100, weight: 0.06 }],
        mobilityWeights: { freightWeight: 0.05, vehiclesWeight: 0.04 },
        stateId: "US_NY",
        countryId: "US",
        referencePrice: () => 50,
        priceHeadroom: 1.25,
      })
    ).toEqual([
      { commodity: "vehicles", book: "world", maximumUnitPrice: 100, weight: 0.04 },
      { commodity: "freight", book: "country:US", maximumUnitPrice: 62.5, weight: 0.05 },
    ]);
  });

  it("round-trips state-tagged freight lines cleanly through publicOrders, fairShare, and publicCarryRules", () => {
    const lines = [
      { commodity: "freight" as const, book: "country:US", stateId: "US_NY", amountLocal: 1000 },
      { commodity: "freight" as const, book: "country:US", stateId: "US_TX", amountLocal: 400 },
      { commodity: "vehicles" as const, book: "world", amountLocal: 500 },
    ];
    const carryIn = {
      [carryLineKey("freight", "country:US", "US_NY")]: 200,
      [carryLineKey("freight", "country:US", "US_TX")]: 80,
    };
    const released = releaseCarriedLines(lines, carryIn, 0.5);
    expect(released.lines.find((l) => l.stateId === "US_NY")!.amountLocal).toBe(1200);
    expect(released.lines.find((l) => l.stateId === "US_TX")!.amountLocal).toBe(480);

    const carried = withCarriedLines(lines, carryIn);
    expect(carried.find((l) => l.stateId === "US_NY")!.amountLocal).toBe(1200);
    expect(carried.find((l) => l.stateId === "US_TX")!.amountLocal).toBe(480);

    const orders = publicOrders(
      [{ accountId: "public:US", countryId: "US", lines: carried }],
      () => 100,
      1.25
    );
    markPublicFairShare(orders);
    expect(orders).toHaveLength(3);
    expect(orders.find((o) => o.stateId === "US_NY")!.id).toBe(
      publicOrderId("public:US", "freight", "country:US", "US_NY")
    );
    expect(orders.every((o) => o.fairShare === true)).toBe(true);

    const nextCarry = nextLineCarry(
      carried.map((l) => ({
        id: publicOrderId("public:US", l.commodity, l.book, l.stateId),
        commodity: l.commodity,
        book: l.book,
        stateId: l.stateId,
        budget: l.amountLocal,
        fresh: lines.find((x) => x.stateId === l.stateId && x.commodity === l.commodity)!
          .amountLocal,
      })),
      [
        {
          id: publicOrderId("public:US", "freight", "country:US", "US_NY"),
          requestedUnits: 12,
          deliveredUnits: 6,
        },
        {
          id: publicOrderId("public:US", "freight", "country:US", "US_TX"),
          requestedUnits: 4.8,
          deliveredUnits: 4.8,
        },
      ],
      0.5
    );
    expect(nextCarry[carryLineKey("freight", "country:US", "US_NY")]).toBeCloseTo(300, 6);
    expect(nextCarry[carryLineKey("freight", "country:US", "US_TX")]).toBeUndefined();

    const withHeld = withHeldCarry(
      nextCarry,
      released.held,
      new Map(lines.map((l) => [carryLineKey(l.commodity, l.book, l.stateId), l.amountLocal]))
    );
    expect(withHeld[carryLineKey("freight", "country:US", "US_NY")]).toBeCloseTo(300, 6);
  });

  it("integrates with planTieredHouseholdDemand without breaking conservation or store/demand-curve specs", () => {
    const proTransit = computeStateMobilityProfile({
      stateId: "US_NY",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 90,
      highwayScore: 25,
      stateTransportAnnualAnchor: 0,
    });
    const proHighway = computeStateMobilityProfile({
      stateId: "US_TX",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 15,
      highwayScore: 90,
      stateTransportAnnualAnchor: 0,
    });
    const runPlan = (mobilityWeights: { freightWeight: number; vehiclesWeight: number }) =>
      planTieredHouseholdDemand({
        accountId: "hh:test",
        stateId: "US_NY",
        countryId: "US",
        walletCashAnchor: 500_000,
        wageIncomeAnchor: 400_000,
        welfareIncomeAnchor: 50_000,
        capitalIncomeAnchor: 50_000,
        bankDepositBalanceAnchor: 100_000,
        primeRatePct: 2.5,
        eraYear: 2027,
        basket: CONSUMER_ECONOMY_BASKET,
        mobilityWeights,
        marketUnitPrice: (c) => COMMODITY_BASE_PRICES[c],
        bookForCommodity: (c) =>
          isStateScopedCommodity(c) ? shadowBook("state:US_NY", c, "US") : "world",
        useDemandCurve: true,
        demandCurveIncomeIndex: 1,
      });

    const transitPlan = runPlan(
      householdMobilityWeightsForBasket(CONSUMER_ECONOMY_BASKET, proTransit)
    );
    const highwayPlan = runPlan(
      householdMobilityWeightsForBasket(CONSUMER_ECONOMY_BASKET, proHighway)
    );
    const wOf = (plan: ReturnType<typeof runPlan>, c: CommodityType) =>
      plan.householdSpec.products.find((p) => p.commodity === c)?.weight ?? 0;

    expect(wOf(transitPlan, "freight")).toBeGreaterThan(wOf(highwayPlan, "freight") * 4);
    expect(wOf(highwayPlan, "vehicles")).toBeGreaterThan(wOf(transitPlan, "vehicles") * 2);
  });

  it("tilts lower-income / higher-poverty populations toward public transit and wealthier groups toward vehicles", () => {
    const neutral = computeStateMobilityProfile({
      stateId: "US_NEUTRAL",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 50,
      highwayScore: 50,
      // StateBudget.incomeTaxShares stores income-weighted fractions, not population percentages.
      incomeShares: incomeBaseShares({ low: 30, middle: 50, high: 20 }),
      stateTransportAnnualAnchor: 0,
    });
    const poorer = computeStateMobilityProfile({
      stateId: "US_POOR",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 50,
      highwayScore: 50,
      incomeShares: incomeBaseShares({ low: 55, middle: 35, high: 10 }),
      stateTransportAnnualAnchor: 0,
    });
    const wealthier = computeStateMobilityProfile({
      stateId: "US_RICH",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 50,
      highwayScore: 50,
      incomeShares: incomeBaseShares({ low: 15, middle: 45, high: 40 }),
      stateTransportAnnualAnchor: 0,
    });
    const highPovertyFallback = computeStateMobilityProfile({
      stateId: "US_POV",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 50,
      highwayScore: 50,
      povertyRatePct: 35,
      stateTransportAnnualAnchor: 0,
    });

    expect(neutral.freightWeight).toBeCloseTo(HOUSEHOLD_CONSUMER_BASKET.freight!, 8);
    expect(neutral.vehiclesWeight).toBeCloseTo(HOUSEHOLD_CONSUMER_BASKET.vehicles!, 8);
    // A moderately poor state still leans toward transit once units match.
    const somewhatPoorer = computeStateMobilityProfile({
      stateId: "US_SOMEWHAT_POOR",
      countryId: "US",
      population: 10_000_000,
      gdpWeight: 1_000_000,
      transitScore: 50,
      highwayScore: 50,
      incomeShares: incomeBaseShares({ low: 45, middle: 40, high: 15 }),
      stateTransportAnnualAnchor: 0,
    });
    expect(somewhatPoorer.transitShare).toBeGreaterThan(neutral.transitShare);
    expect(poorer.freightWeight).toBeGreaterThan(neutral.freightWeight);
    expect(poorer.vehiclesWeight).toBeLessThan(neutral.vehiclesWeight);
    expect(wealthier.freightWeight).toBeLessThan(neutral.freightWeight);
    expect(wealthier.vehiclesWeight).toBeGreaterThan(neutral.vehiclesWeight);
    expect(highPovertyFallback.freightWeight).toBeGreaterThan(neutral.freightWeight);

    // Within tiered households, freight behaves as an essential commute good while vehicles stay discretionary.
    const sameMobility = { freightWeight: 0.03, vehiclesWeight: 0.06 };
    const lowHeavyTierPlan = planTieredHouseholdDemand({
      accountId: "hh:poor",
      stateId: "US_POOR",
      countryId: "US",
      walletCashAnchor: 500_000,
      wageIncomeAnchor: 300_000,
      welfareIncomeAnchor: 150_000,
      capitalIncomeAnchor: 50_000,
      bankDepositBalanceAnchor: 50_000,
      primeRatePct: 2.5,
      eraYear: 2027,
      incomePopulationShares: { low: 60, middle: 30, high: 10 },
      basket: HOUSEHOLD_CONSUMER_BASKET,
      mobilityWeights: sameMobility,
      marketUnitPrice: (c) => COMMODITY_BASE_PRICES[c],
      bookForCommodity: (c) =>
        isStateScopedCommodity(c) ? shadowBook("state:US_POOR", c, "US") : "world",
    });
    const highHeavyTierPlan = planTieredHouseholdDemand({
      accountId: "hh:rich",
      stateId: "US_RICH",
      countryId: "US",
      walletCashAnchor: 500_000,
      wageIncomeAnchor: 300_000,
      welfareIncomeAnchor: 20_000,
      capitalIncomeAnchor: 180_000,
      bankDepositBalanceAnchor: 200_000,
      primeRatePct: 2.5,
      eraYear: 2027,
      incomePopulationShares: { low: 10, middle: 40, high: 50 },
      basket: HOUSEHOLD_CONSUMER_BASKET,
      mobilityWeights: sameMobility,
      marketUnitPrice: (c) => COMMODITY_BASE_PRICES[c],
      bookForCommodity: (c) =>
        isStateScopedCommodity(c) ? shadowBook("state:US_RICH", c, "US") : "world",
    });

    const shareOf = (plan: ReturnType<typeof planTieredHouseholdDemand>, c: CommodityType) => {
      const total = plan.householdSpec.products.reduce((s, p) => s + p.weight, 0);
      return (plan.householdSpec.products.find((p) => p.commodity === c)?.weight ?? 0) / total;
    };
    expect(shareOf(lowHeavyTierPlan, "freight")).toBeGreaterThan(
      shareOf(highHeavyTierPlan, "freight") * 1.4
    );
    expect(shareOf(highHeavyTierPlan, "vehicles")).toBeGreaterThan(
      shareOf(lowHeavyTierPlan, "vehicles") * 1.4
    );
  });

  describe("multi-turn advanceProducerEconomy clearing verification", () => {
    function runMiniEconomy(input: {
      states: StateMobilityInput[];
      federalInfraAnnualAnchor: number;
      logCapPerState: number;
      turns: number;
    }) {
      const plantShare = 0.002;
      const logStrat = getStrategy("logistics", "freight_only", "2027-default");
      const vehStrat = getStrategy("manufacturing", "vehicle_assembly", "2027-default");
      const mfgStrat = getStrategy("manufacturing", "standard", "2027-default");
      const conStrat = getStrategy("construction", "standard", "2027-default");
      const [s0, s1] = input.states;

      const capAnchor: Record<string, number> = {
        [`log:${s0.stateId}`]: input.logCapPerState,
        [`log:${s1.stateId}`]: input.logCapPerState,
        [`veh:${s0.stateId}`]: 6_000_000,
        [`mfg:${s0.stateId}`]: 900_000,
        [`con:${s0.stateId}`]: 2_500_000,
        [`con:${s1.stateId}`]: 2_500_000,
      };
      const corpCash = new Map<string, number>([
        [`corp:log_${s0.stateId}`, 60_000_000],
        [`corp:log_${s1.stateId}`, 60_000_000],
        ["corp:veh", 80_000_000],
        ["corp:mfg", 40_000_000],
        [`corp:con_${s0.stateId}`, 40_000_000],
        [`corp:con_${s1.stateId}`, 40_000_000],
      ]);
      const hhCash = new Map<string, number>([
        [`hh:${s0.stateId}`, 3_500_000],
        [`hh:${s1.stateId}`, 3_500_000],
      ]);

      const makePlan = (
        id: string,
        accountId: string,
        stateId: string,
        nominalAnchor: number,
        strat: ReturnType<typeof getStrategy>,
        dispatchMult = 1
      ): ProductionPlan => {
        const recipe = producerRecipe({
          supply: strat.supply,
          demand: strat.demand,
          eraUnitScale: 1,
        });
        return {
          id,
          accountId,
          stateId,
          capacityUnits: nominalAnchor * recipe.unitsPerNominalAnchor,
          activeFraction: 1,
          outputMultiplier: dispatchMult,
          labourCost: nominalAnchor * dispatchMult * 0.18,
          otherOperatingCost: nominalAnchor * dispatchMult * 0.04,
          idleOperatingCost: nominalAnchor * 0.002,
          labourRecipientAccountId: `hh:${stateId}`,
          operatingRecipientAccountId: `op:${stateId}`,
          inputs: recipe.inputs.map((inp) => ({
            commodity: inp.commodity,
            book:
              inp.commodity === "freight" || inp.commodity === "construction_services"
                ? "country:US"
                : "world",
            unitsPerOutput: inp.unitsPerOutput,
            maximumUnitPrice: COMMODITY_BASE_PRICES[inp.commodity as CommodityType] * 1.25,
          })),
          outputs: recipe.outputs.map((out) => {
            const ref = COMMODITY_BASE_PRICES[out.commodity as CommodityType];
            return {
              commodity: out.commodity,
              book:
                out.commodity === "freight" || out.commodity === "construction_services"
                  ? "country:US"
                  : "world",
              unitsPerOutput: out.unitsPerOutput,
              referenceUnitPrice: ref,
              policy: { kind: "manual" as const, unitPrice: ref },
              storable: false,
            };
          }),
          inputStock: [],
          outputStock: [],
        };
      };

      const externalOffers = (
        [
          "food",
          "consumer_goods",
          "energy",
          "oil",
          "software",
          "real_estate_services",
          "iron",
          "coal",
          "natural_gas",
          "timber",
          "rare_earth",
          "electronics",
          "chemicals",
          "plastics",
          "advertising",
          "financial_services",
          "network_services",
          "consulting_services",
          "steel",
          "building_materials",
          "healthcare_services",
          "pharmaceuticals",
        ] as CommodityType[]
      ).map((c) => ({
        id: `ext:${c}`,
        accountId: "ext:mkt",
        commodity: c,
        book: "world",
        units: 500_000,
        unitPrice: COMMODITY_BASE_PRICES[c],
      }));

      let lastFreightGap = 0;
      let minFactoryFreightFill = 1;
      let maxConservationResidual = 0;
      let lastLog0Rev = 0;
      let lastLog1Rev = 0;
      let lastVehRev = 0;
      let lastHhVehSpend = 0;
      let lastHh0FrSpend = 0;
      let lastHh1FrSpend = 0;
      let lastConRev = 0;
      let maxDispatch = 1;

      for (let turn = 1; turn <= input.turns; turn++) {
        const logRecipe = producerRecipe({
          supply: logStrat.supply,
          demand: logStrat.demand,
          eraUnitScale: 1,
        });
        const freightOutPerUnit = logRecipe.outputs.find(
          (o) => o.commodity === "freight"
        )!.unitsPerOutput;
        const plannedFreightUnits =
          (capAnchor[`log:${s0.stateId}`] + capAnchor[`log:${s1.stateId}`]) *
          logRecipe.unitsPerNominalAnchor *
          freightOutPerUnit;
        const dispatchMult =
          lastFreightGap > 0
            ? fundedFreightDispatchMultiplier(lastFreightGap, plannedFreightUnits)
            : 1;
        maxDispatch = Math.max(maxDispatch, dispatchMult);

        const baseFunding = publicBuyerFunding(
          [
            {
              countryId: "US",
              byCategory: { infrastructure: input.federalInfraAnnualAnchor },
              plannedEconomy: false,
              stateWeights: new Map(input.states.map((st) => [st.stateId, st.gdpWeight])),
              plantShare,
            },
          ],
          TURNS_PER_YEAR,
          GOVERNMENT_COMMODITY_DEMAND
        ).map((f) => ({
          ...f,
          lines: f.lines.map((l) => ({ ...l, book: shadowBook(l.book, l.commodity, f.countryId) })),
        }));

        const mobility = applyPublicMobilityFunding({
          funding: baseFunding,
          states: input.states,
          plantShareByCountry: new Map([["US", plantShare]]),
          turnsPerYear: TURNS_PER_YEAR,
        });
        const pubFunding = mobility.funding[0].fundingLocal;
        const statePubFunding = mobility.stateTransportFunding.reduce(
          (sum, s) => sum + s.fundingAnchor,
          0
        );
        const pubOrdersList = publicOrders(
          [
            { accountId: "public:US", countryId: "US", lines: mobility.funding[0].lines },
            ...mobility.stateTransportFunding.map((s) => ({
              accountId: `public:${s.countryId}:${s.stateId}`,
              countryId: s.countryId,
              lines: s.lines,
            })),
          ],
          (c) => COMMODITY_BASE_PRICES[c as CommodityType],
          1.25
        );
        markPublicFairShare(pubOrdersList);

        const households = input.states.map((st) => {
          const mob = mobility.householdWeightsByState.get(st.stateId)!;
          return {
            accountId: `hh:${st.stateId}`,
            stateId: st.stateId,
            countryId: "US",
            spendFraction: 0.9,
            demandCurve: { incomeIndex: 1 },
            products: [
              {
                commodity: "food",
                book: "world",
                maximumUnitPrice: COMMODITY_BASE_PRICES.food * 1.25,
                weight: 0.25,
              },
              {
                commodity: "consumer_goods",
                book: "world",
                maximumUnitPrice: COMMODITY_BASE_PRICES.consumer_goods * 1.25,
                weight: 0.4,
              },
              {
                commodity: "energy",
                book: "world",
                maximumUnitPrice: COMMODITY_BASE_PRICES.energy * 1.25,
                weight: 0.16,
              },
              {
                commodity: "freight",
                book: "country:US",
                maximumUnitPrice: COMMODITY_BASE_PRICES.freight * 1.25,
                weight: mob.freightWeight,
              },
              {
                commodity: "vehicles",
                book: "world",
                maximumUnitPrice: COMMODITY_BASE_PRICES.vehicles * 1.25,
                weight: mob.vehiclesWeight,
              },
            ],
          };
        });

        const openingAccounts = [
          ...[...corpCash].map(([id, cash]) => ({ id, cash })),
          ...[...hhCash].map(([id, cash]) => ({ id, cash })),
          { id: `op:${s0.stateId}`, cash: 0 },
          { id: `op:${s1.stateId}`, cash: 0 },
          { id: "public:US", cash: pubFunding },
          ...mobility.stateTransportFunding.map((s) => ({
            id: `public:${s.countryId}:${s.stateId}`,
            cash: s.fundingAnchor,
          })),
          { id: "ext:mkt", cash: 500_000_000 },
        ];
        const roles: ShadowAccountRole[] = [
          ...[...corpCash.keys()].map((id) => ({ id, kind: "company" as const, countryId: "US" })),
          ...[...hhCash.keys()].map((id) => ({ id, kind: "household" as const, countryId: "US" })),
          { id: `op:${s0.stateId}`, kind: "operatingPayee" as const, countryId: "US" },
          { id: `op:${s1.stateId}`, kind: "operatingPayee" as const, countryId: "US" },
          { id: "public:US", kind: "public" as const, countryId: "US" },
          ...mobility.stateTransportFunding.map((s) => ({
            id: `public:${s.countryId}:${s.stateId}`,
            kind: "public" as const,
            countryId: s.countryId,
          })),
          { id: "ext:mkt", kind: "company" as const, countryId: "US" },
        ];
        const openingNonPublic = openingAccounts
          .filter((a) => !a.id.startsWith("public:"))
          .reduce((s, a) => s + a.cash, 0);

        const result = advanceProducerEconomy({
          turn,
          accounts: openingAccounts,
          producers: [
            makePlan(
              `log:${s0.stateId}`,
              `corp:log_${s0.stateId}`,
              s0.stateId,
              capAnchor[`log:${s0.stateId}`],
              logStrat,
              dispatchMult
            ),
            makePlan(
              `log:${s1.stateId}`,
              `corp:log_${s1.stateId}`,
              s1.stateId,
              capAnchor[`log:${s1.stateId}`],
              logStrat,
              dispatchMult
            ),
            makePlan(
              `veh:${s0.stateId}`,
              "corp:veh",
              s0.stateId,
              capAnchor[`veh:${s0.stateId}`],
              vehStrat
            ),
            makePlan(
              `mfg:${s0.stateId}`,
              "corp:mfg",
              s0.stateId,
              capAnchor[`mfg:${s0.stateId}`],
              mfgStrat
            ),
            makePlan(
              `con:${s0.stateId}`,
              `corp:con_${s0.stateId}`,
              s0.stateId,
              capAnchor[`con:${s0.stateId}`],
              conStrat
            ),
            makePlan(
              `con:${s1.stateId}`,
              `corp:con_${s1.stateId}`,
              s1.stateId,
              capAnchor[`con:${s1.stateId}`],
              conStrat
            ),
          ],
          households,
          externalOffers,
          externalOrders: pubOrdersList,
          countryOfProducer: () => "US",
          trackCountryBooks: true,
        });

        const close = closeShadowTurn({
          closingAccounts: result.accounts,
          roles,
          profitByCompany: new Map(),
          ownerKindByCompany: new Map(),
          householdFor: (id) => (id.startsWith("op:") ? `hh:${id.slice(3)}` : null),
        });
        const cons = checkConservation({
          openingTotal: openingNonPublic,
          closingTotal: Object.values(close.accounts).reduce((s, v) => s + v, 0),
          sources: { publicFunding: pubFunding + statePubFunding },
          sinks: { publicReturned: close.publicReturned, stateRemitted: close.stateRemitted },
        });
        expect(cons.pass).toBe(true);
        maxConservationResidual = Math.max(maxConservationResidual, Math.abs(cons.residual));

        for (const id of corpCash.keys()) corpCash.set(id, close.accounts[id] ?? 0);
        hhCash.set(
          `hh:${s0.stateId}`,
          Math.max(3_500_000, close.accounts[`hh:${s0.stateId}`] ?? 0)
        );
        hhCash.set(
          `hh:${s1.stateId}`,
          Math.max(3_500_000, close.accounts[`hh:${s1.stateId}`] ?? 0)
        );

        const orderById = new Map(result.tradeReceipt.orders.map((o) => [o.id, o]));
        let hhVeh = 0;
        let hh0Fr = 0;
        let hh1Fr = 0;
        for (const fill of producerFillSpend(result.tradeReceipt)) {
          const ord = orderById.get(fill.orderId);
          if (!ord) continue;
          if (ord.commodity === "vehicles" && ord.accountId.startsWith("hh:")) hhVeh += fill.amount;
          if (ord.commodity === "freight" && ord.accountId === `hh:${s0.stateId}`)
            hh0Fr += fill.amount;
          if (ord.commodity === "freight" && ord.accountId === `hh:${s1.stateId}`)
            hh1Fr += fill.amount;
        }
        let facReq = 0;
        let facDel = 0;
        for (const o of result.orderOutcomes) {
          if (o.commodity === "freight" && o.accountId.startsWith("corp:")) {
            facReq += o.requestedUnits;
            facDel += o.deliveredUnits;
          }
        }
        if (facReq > 0) minFactoryFreightFill = Math.min(minFactoryFreightFill, facDel / facReq);

        const fBook = result.countryBooks?.find((b) => b.commodity === "freight");
        lastFreightGap = Math.max(0, (fBook?.funded ?? 0) - (fBook?.filled ?? 0));

        lastLog0Rev = result.producers.find((p) => p.id === `log:${s0.stateId}`)!.revenue;
        lastLog1Rev = result.producers.find((p) => p.id === `log:${s1.stateId}`)!.revenue;
        lastVehRev = result.producers.find((p) => p.id === `veh:${s0.stateId}`)!.revenue;
        lastConRev =
          result.producers.find((p) => p.id === `con:${s0.stateId}`)!.revenue +
          result.producers.find((p) => p.id === `con:${s1.stateId}`)!.revenue;
        lastHhVehSpend = hhVeh;
        lastHh0FrSpend = hh0Fr;
        lastHh1FrSpend = hh1Fr;
      }

      return {
        minFactoryFreightFill,
        maxConservationResidual,
        lastLog0Rev,
        lastLog1Rev,
        lastVehRev,
        lastHhVehSpend,
        lastHh0FrSpend,
        lastHh1FrSpend,
        lastConRev,
        maxDispatch,
      };
    }

    it("drives opposite logistics vs. vehicle/highway revenue under Pro-Transit vs. Highway Boom", () => {
      const transit = runMiniEconomy({
        states: [
          {
            stateId: "US_NY",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 85,
            highwayScore: 30,
            transitFundingIndex: 100,
            highwayFundingIndex: 25,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
          {
            stateId: "US_NJ",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 85,
            highwayScore: 30,
            transitFundingIndex: 100,
            highwayFundingIndex: 25,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
        ],
        federalInfraAnnualAnchor: 180_000_000_000,
        logCapPerState: 3_500_000,
        turns: 6,
      });

      const highways = runMiniEconomy({
        states: [
          {
            stateId: "US_NY",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 15,
            highwayScore: 85,
            transitFundingIndex: 0,
            highwayFundingIndex: 100,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
          {
            stateId: "US_NJ",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 15,
            highwayScore: 85,
            transitFundingIndex: 0,
            highwayFundingIndex: 100,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
        ],
        federalInfraAnnualAnchor: 180_000_000_000,
        logCapPerState: 3_500_000,
        turns: 6,
      });

      expect(transit.lastLog0Rev + transit.lastLog1Rev).toBeGreaterThan(
        (highways.lastLog0Rev + highways.lastLog1Rev) * 2
      );
      expect(highways.lastHhVehSpend).toBeGreaterThan(transit.lastHhVehSpend * 2.5);
      expect(highways.lastVehRev).toBeGreaterThan(transit.lastVehRev * 1.3);
      expect(highways.lastConRev).toBeGreaterThan(transit.lastConRev * 1.25);
      expect(transit.maxConservationResidual).toBeLessThan(1e-6);
      expect(highways.maxConservationResidual).toBeLessThan(1e-6);
    });

    it("routes local transit demand to local logistics operators first in an asymmetric 2-state country", () => {
      const asym = runMiniEconomy({
        states: [
          {
            stateId: "US_NY",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 85,
            highwayScore: 30,
            transitFundingIndex: 100,
            highwayFundingIndex: 25,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
          {
            stateId: "US_TX",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 15,
            highwayScore: 85,
            transitFundingIndex: 0,
            highwayFundingIndex: 100,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
        ],
        federalInfraAnnualAnchor: 180_000_000_000,
        logCapPerState: 3_500_000,
        turns: 4,
      });
      // Pro-transit NY local logistics clears NY transit orders first via fillStateFreight.
      expect(asym.lastLog0Rev).toBeGreaterThan(asym.lastLog1Rev * 2.5);
      expect(asym.lastHh0FrSpend).toBeGreaterThan(asym.lastHh1FrSpend * 8);
    });

    it("never starves factory freight inputs during an acute freight shortage while activating dispatch", () => {
      const crunch = runMiniEconomy({
        states: [
          {
            stateId: "US_NY",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 85,
            highwayScore: 30,
            transitFundingIndex: 100,
            highwayFundingIndex: 25,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
          {
            stateId: "US_TX",
            countryId: "US",
            population: 15_000_000,
            gdpWeight: 1_500_000,
            transitScore: 85,
            highwayScore: 30,
            transitFundingIndex: 100,
            highwayFundingIndex: 25,
            stateTransportAnnualAnchor: 45_000_000_000,
          },
        ],
        federalInfraAnnualAnchor: 180_000_000_000,
        logCapPerState: 400_000,
        turns: 4,
      });
      expect(crunch.minFactoryFreightFill).toBeCloseTo(1, 6);
      expect(crunch.maxDispatch).toBeGreaterThan(1.4);
      expect(crunch.maxConservationResidual).toBeLessThan(1e-6);
    });

    it("replays stateFirstAfterHigherPriority fills cleanly via producerTrades and tags only public freight orderOutcomes", () => {
      const settled = settleProducerMarket({
        turn: 1,
        accounts: [
          { id: "factory_ny", cash: 10_000 },
          { id: "public:US", cash: 10_000 },
          { id: "log_tx", cash: 0 },
        ],
        offers: [
          {
            id: "offer_tx",
            accountId: "log_tx",
            commodity: "freight",
            book: "country:US",
            units: 100,
            unitPrice: 10,
            stateId: "US_TX",
          },
        ],
        orders: [
          {
            id: "factory_input_ny",
            accountId: "factory_ny",
            commodity: "freight",
            book: "country:US",
            units: 60,
            maximumUnitPrice: 12,
            priority: 1,
            stateId: "US_NY",
          },
          {
            id: publicOrderId("public:US", "freight", "country:US", "US_TX"),
            accountId: "public:US",
            commodity: "freight",
            book: "country:US",
            units: 100,
            maximumUnitPrice: 12,
            priority: 0,
            stateId: "US_TX",
            stateFirstAfterHigherPriority: true,
          },
        ],
      });
      const byId = new Map(settled.orders.map((o) => [o.id, o]));
      // Priority-1 factory in NY gets all 60 units from TX before priority-0 public transit in TX takes the remaining 40.
      expect(byId.get("factory_input_ny")!.deliveredUnits).toBeCloseTo(60, 9);
      expect(
        byId.get(publicOrderId("public:US", "freight", "country:US", "US_TX"))!.deliveredUnits
      ).toBeCloseTo(40, 9);
      const tradeTotal = [...producerTrades(settled.tradeReceipt)].reduce(
        (s, t) => s + t.amount,
        0
      );
      expect(tradeTotal).toBeCloseTo(1000, 9);
    });

    it("defers flagged household transit freight behind priority-1 factory inputs", () => {
      const settle = (defer: boolean) => {
        const householdOrders = householdPurchaseOrders({
          accountId: "hh:US_TX",
          stateId: "US_TX",
          countryId: "US",
          cash: 1_000,
          spendFraction: 1,
          products: [
            { commodity: "freight", book: "country:US", maximumUnitPrice: 12, weight: 1 },
            { commodity: "food", book: "world", maximumUnitPrice: 12, weight: 1 },
          ],
          ...(defer ? { stateFirstAfterHigherPriority: true } : {}),
        });
        const freightOrder = householdOrders.find((o) => o.commodity === "freight")!;
        const foodOrder = householdOrders.find((o) => o.commodity === "food")!;
        expect(freightOrder.stateFirstAfterHigherPriority).toBe(defer ? true : undefined);
        expect(foodOrder.stateFirstAfterHigherPriority).toBeUndefined();
        const settled = settleProducerMarket({
          turn: 1,
          accounts: [
            { id: "factory_ny", cash: 10_000 },
            { id: "hh:US_TX", cash: 1_000 },
            { id: "log_tx", cash: 0 },
          ],
          offers: [
            {
              id: "offer_tx",
              accountId: "log_tx",
              commodity: "freight",
              book: "country:US",
              units: 100,
              unitPrice: 10,
              stateId: "US_TX",
            },
          ],
          orders: [
            {
              id: "factory_input_ny",
              accountId: "factory_ny",
              commodity: "freight",
              book: "country:US",
              units: 60,
              maximumUnitPrice: 12,
              priority: 1,
              stateId: "US_NY",
            },
            ...householdOrders,
          ],
        });
        const byId = new Map(settled.orders.map((o) => [o.id, o]));
        return {
          factory: byId.get("factory_input_ny")!.deliveredUnits,
          household: byId.get(freightOrder.id)!.deliveredUnits,
        };
      };

      // Unflagged, the household's state-first pass empties TX before the factory input clears.
      const unflagged = settle(false);
      expect(unflagged.factory).toBeLessThan(60);
      const flagged = settle(true);
      expect(flagged.factory).toBeCloseTo(60, 9);
      expect(flagged.household).toBeCloseTo(40, 9);
    });

    it("flags every demand-curve step of a deferred household freight order", () => {
      const orders = householdPurchaseOrders({
        accountId: "hh:US_TX",
        stateId: "US_TX",
        countryId: "US",
        cash: 1_000,
        spendFraction: 1,
        products: [
          { commodity: "freight", book: "country:US", maximumUnitPrice: 12, weight: 1 },
          { commodity: "food", book: "world", maximumUnitPrice: 12, weight: 1 },
        ],
        demandCurve: { incomeIndex: 1 },
        stateFirstAfterHigherPriority: true,
      });
      const freightSteps = orders.filter((o) => o.commodity === "freight");
      expect(freightSteps.length).toBeGreaterThan(1);
      expect(freightSteps.every((o) => o.stateFirstAfterHigherPriority === true)).toBe(true);
      expect(
        orders.filter((o) => o.commodity === "food").some((o) => o.stateFirstAfterHigherPriority)
      ).toBe(false);
    });
  });
});
