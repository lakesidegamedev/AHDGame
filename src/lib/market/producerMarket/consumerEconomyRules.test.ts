import { describe, expect, it } from "vitest";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import { CAPITAL_GOODS_BASKET, investmentBuyerFunding } from "./capitalSpendRules";
import { householdDemandSpecs } from "./householdDemandRules";
import { publicBuyerFunding } from "./publicBuyerRules";
import {
  ADMINISTRATION_SHARE_OF_OTHER,
  CAPITAL_GOODS_EXPANSION_BASKET,
  CONSUMER_ECONOMY_BASKET,
  CONSUMER_ECONOMY_RAMP_TURNS,
  EXTERNAL_CONSUMER_BID_RATIO,
  GOVERNMENT_CONSUMER_ECONOMY_DEMAND,
  MAX_PRECURSOR_INPUT_COST_SHARE,
  applyPrecursorRecipePull,
  blendGovernmentRows,
  blendWeights,
  buildExternalConsumerMarketOrders,
  computeMacroConsumerScales,
  consumerAffordabilityFactor,
  consumerEconomyActive,
  consumerEconomyShare,
  macroHouseholdIncomePerTurn,
} from "./consumerEconomyRules";

const total = (w: Record<string, number | undefined>) =>
  Object.values(w).reduce<number>((s, v) => s + (v ?? 0), 0);

describe("consumerEconomyShare", () => {
  it("defaults on when stage is undefined, off when stage is 0", () => {
    expect(consumerEconomyActive(undefined)).toBe(true);
    expect(consumerEconomyActive(1)).toBe(true);
    expect(consumerEconomyActive(0)).toBe(false);
    expect(consumerEconomyShare(undefined, undefined, 1)).toBe(1);
    expect(consumerEconomyShare(0, 1, 10)).toBe(0);
  });

  it("ramps linearly when startTurn is specified", () => {
    expect(consumerEconomyShare(1, 10, 9)).toBe(0);
    expect(consumerEconomyShare(1, 10, 10)).toBeCloseTo(1 / CONSUMER_ECONOMY_RAMP_TURNS);
    expect(consumerEconomyShare(1, 10, 10 + CONSUMER_ECONOMY_RAMP_TURNS - 1)).toBe(1);
    expect(consumerEconomyShare(1, 10, 500)).toBe(1);
  });
});

describe("consumer, capital, and government baskets", () => {
  it("household basket sums to 1 and focuses on consumer goods without raw industrial inputs", () => {
    expect(total(CONSUMER_ECONOMY_BASKET)).toBeCloseTo(1, 10);
    for (const industrial of [
      "iron",
      "coal",
      "oil",
      "steel",
      "fertilizers",
      "freight",
      "consulting_services",
      "building_materials",
      "plastics",
      "chemicals",
    ]) {
      expect(CONSUMER_ECONOMY_BASKET[industrial as never]).toBeUndefined();
    }
    expect(CONSUMER_ECONOMY_BASKET.food).toBeGreaterThan(0.1);
    expect(CONSUMER_ECONOMY_BASKET.real_estate_services).toBeGreaterThan(0.1);
    expect(CONSUMER_ECONOMY_BASKET.energy).toBeGreaterThan(0.05);
    expect(CONSUMER_ECONOMY_BASKET.healthcare_services).toBeGreaterThan(0.05);
  });

  it("capital expansion basket sums to 1 and pulls heavy industry and raw precursors", () => {
    expect(total(CAPITAL_GOODS_EXPANSION_BASKET)).toBeCloseTo(1, 10);
    expect(CAPITAL_GOODS_EXPANSION_BASKET.steel).toBeGreaterThan(0);
    expect(CAPITAL_GOODS_EXPANSION_BASKET.timber).toBeGreaterThan(0);
    expect(CAPITAL_GOODS_EXPANSION_BASKET.iron).toBeGreaterThan(0);
    const funding = investmentBuyerFunding(
      [
        {
          countryId: "US",
          stateId: "NY",
          buildQueue: [{ costPaidAnchor: 100, startTurn: 0, onlineTurn: 1 } as never],
        },
      ],
      1,
      CAPITAL_GOODS_EXPANSION_BASKET
    );
    expect(funding[0]?.lines.some((l) => l.commodity === "timber")).toBe(true);
    expect(funding[0]?.lines.some((l) => l.commodity === "iron")).toBe(true);
  });

  it("government non-healthcare mix leaves healthcare to healthcareCoverageRules", () => {
    const categories = new Set(GOVERNMENT_CONSUMER_ECONOMY_DEMAND.map((r) => r.category));
    expect(categories.has("healthcare")).toBe(false);
    expect(categories.has("defense")).toBe(true);
    expect(categories.has("education")).toBe(true);
    expect(categories.has("administration")).toBe(true);
    expect(categories.has("infrastructure")).toBe(true);
    const adminTotal = GOVERNMENT_CONSUMER_ECONOMY_DEMAND.filter(
      (r) => r.category === "administration"
    ).reduce((s, r) => s + r.plantSliceFraction, 0);
    expect(adminTotal).toBeCloseTo(ADMINISTRATION_SHARE_OF_OTHER, 3);
    const blendedOff = blendGovernmentRows(
      GOVERNMENT_COMMODITY_DEMAND,
      GOVERNMENT_CONSUMER_ECONOMY_DEMAND,
      0
    );
    const budgets = [
      {
        countryId: "US",
        byCategory: { healthcare: 480, defense: 240, education: 100 },
        plannedEconomy: false,
        stateWeights: new Map([["NY", 1]]),
        plantShare: 0.5,
      },
    ];
    expect(publicBuyerFunding(budgets, 48, blendedOff)).toEqual(publicBuyerFunding(budgets, 48));
  });

  it("blends baskets cleanly", () => {
    const mid = blendWeights(CAPITAL_GOODS_BASKET, CAPITAL_GOODS_EXPANSION_BASKET, 0.5);
    expect(total(mid)).toBeCloseTo(1, 10);
    const [spec] = householdDemandSpecs({
      wallets: [{ accountId: "h1", stateId: "NY" }],
      referencePrice: () => 1,
      priceHeadroom: 1.25,
      basket: CONSUMER_ECONOMY_BASKET,
    });
    expect(spec.products.some((p) => p.commodity === "food")).toBe(true);
    expect(spec.products.some((p) => p.commodity === "freight")).toBe(false);
  });
});

describe("applyPrecursorRecipePull", () => {
  it("adds precursors without cannibalizing existing inputs while respecting margin cap", () => {
    const agBase = { fertilizers: 0.15, vehicles: 0.1, energy: 0.1, freight: 0.08, plastics: 0.05 };
    const deepened = applyPrecursorRecipePull("agriculture", agBase, 1);
    expect(deepened.fertilizers).toBeGreaterThan(agBase.fertilizers);
    expect(deepened.oil).toBeGreaterThan(0);
    expect(deepened.energy).toBeCloseTo(agBase.energy, 10);
    expect(total(deepened)).toBeGreaterThan(total(agBase));
    expect(total(deepened)).toBeLessThanOrEqual(MAX_PRECURSOR_INPUT_COST_SHARE + 1e-9);
  });

  it("pulls coal, natural gas, and iron for electricity and timber for real estate", () => {
    const energy = applyPrecursorRecipePull("energy", { steel: 0.16, coal: 0.1 }, 1);
    expect(energy.coal).toBeGreaterThan(0.1);
    expect(energy.natural_gas).toBeGreaterThan(0);
    expect(energy.iron).toBeGreaterThan(0);

    const re = applyPrecursorRecipePull(
      "real_estate",
      { construction_services: 0.2, building_materials: 0.12, steel: 0.08, energy: 0.08 },
      1
    );
    expect(re.timber).toBeGreaterThan(0);
    expect(re.building_materials).toBeGreaterThan(0.12);
  });

  it("caps total input share when a recipe already sits near the ceiling", () => {
    const heavy = { steel: 0.35, electronics: 0.2, energy: 0.15 }; // 0.70 already
    const result = applyPrecursorRecipePull("manufacturing", heavy, 1);
    expect(total(result)).toBeCloseTo(0.7, 9);
    expect(result.iron).toBeGreaterThan(0);
  });
});

describe("real macro consumer scales & external national consumer buyer (zero household minting)", () => {
  it("scales real macro household income directly with population and median wage", () => {
    const base = macroHouseholdIncomePerTurn({
      population: 40_000_000,
      medianIncomeAnchor: 80_000,
      turnsPerYear: 48,
      laborParticipationPct: 64,
      unemploymentRatePct: 4,
    });
    const popUp = macroHouseholdIncomePerTurn({
      population: 48_000_000,
      medianIncomeAnchor: 80_000,
      turnsPerYear: 48,
      laborParticipationPct: 64,
      unemploymentRatePct: 4,
    });
    const wageUp = macroHouseholdIncomePerTurn({
      population: 40_000_000,
      medianIncomeAnchor: 100_000,
      turnsPerYear: 48,
      laborParticipationPct: 64,
      unemploymentRatePct: 4,
    });
    expect(popUp / base).toBeCloseTo(1.2, 6);
    expect(wageUp / base).toBeCloseTo(1.25, 6);
  });

  it("only buys consumer goods in the external national market and tapers smoothly to zero at 100% plant share", () => {
    const smallWorld = computeMacroConsumerScales({
      states: [
        {
          stateId: "US_CA",
          countryId: "US",
          population: 40_000_000,
          medianIncomeAnchor: 80_000,
          activePlantValueAddedAnchor: 500_000_000,
          activeConsumerOutputAnchor: 400_000_000,
        },
      ],
      turnsPerYear: 48,
    });
    const smallScale = smallWorld.byCountry.get("US")!;
    expect(smallScale.effectivePlantShare).toBeLessThan(0.05);
    expect(smallScale.unmodeledNationalShare).toBeGreaterThan(0.95);
    expect(smallScale.externalConsumerBudgetAnchor).toBeGreaterThan(0);

    const orders = buildExternalConsumerMarketOrders({
      scalesByCountry: smallWorld.byCountry,
      states: [{ stateId: "US_CA", countryId: "US", weight: 1 }],
      accountId: (c) => `wide:${c}`,
      referencePrice: () => 100,
      isStateScoped: (c) => c === "healthcare_services" || c === "real_estate_services",
      mapBook: (book) => book,
    });
    expect(orders.length).toBe(Object.keys(CONSUMER_ECONOMY_BASKET).length);
    // Only consumer goods — never raw iron, coal, oil, or steel.
    for (const o of orders) {
      expect(CONSUMER_ECONOMY_BASKET[o.commodity]).toBeGreaterThan(0);
      expect(o.maximumUnitPrice).toBeCloseTo(100 * EXTERNAL_CONSUMER_BID_RATIO, 6);
    }

    // Once modeled corporations reach 100% of national GDP, external buyer tapers to $0.
    const fullWorld = computeMacroConsumerScales({
      states: [
        {
          stateId: "US_CA",
          countryId: "US",
          population: 40_000_000,
          medianIncomeAnchor: 80_000,
          activePlantValueAddedAnchor: smallScale.macroIncomePerTurnAnchor / 0.6,
          activeConsumerOutputAnchor: smallScale.macroIncomePerTurnAnchor,
        },
      ],
      turnsPerYear: 48,
    });
    const fullScale = fullWorld.byCountry.get("US")!;
    expect(fullScale.effectivePlantShare).toBe(1);
    expect(fullScale.unmodeledNationalShare).toBe(0);
    expect(fullScale.externalConsumerBudgetAnchor).toBe(0);
  });

  it("gently damps affordability when consumer prices spike", () => {
    expect(consumerAffordabilityFactor(1)).toBeCloseTo(1, 6);
    expect(consumerAffordabilityFactor(1.8)).toBeLessThan(1);
    expect(consumerAffordabilityFactor(0.7)).toBeGreaterThan(1);
  });
});
