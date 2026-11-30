/**
 * Multi-turn headless simulation validating the consumer-driven economy rebuild
 * against `advanceProducerEconomy`: demographic/wage growth, precursor pull,
 * federal+state healthcare coverage, sustained corporate expansion, and
 * shortage margin resilience without destroying downstream firms.
 */
import { describe, expect, it } from "vitest";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { householdDemandSpecs } from "./householdDemandRules";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import {
  CAPITAL_GOODS_EXPANSION_BASKET,
  CONSUMER_ECONOMY_BASKET,
  applyPrecursorRecipePull,
  buildExternalConsumerMarketOrders,
  computeMacroConsumerScales,
} from "./consumerEconomyRules";
import { planFloatIncomeToHouseholds } from "./floatIncomeDistributionRules";
import { computeHealthcareCoverageDemand } from "./healthcareCoverageRules";
import { producerRecipe } from "./recipeRules";
import { publicOrders } from "./shadowRules";
import { investmentBuyerFunding } from "./capitalSpendRules";

interface SimSector {
  id: string;
  accountId: string;
  sectorType: string;
  supply: Partial<Record<CommodityType, number>>;
  demand: Partial<Record<CommodityType, number>>;
  capacityAnchorPerTurn: number;
}

const BASE_SECTORS: SimSector[] = [
  {
    id: "extraction",
    accountId: "corp:extraction",
    sectorType: "extraction",
    supply: { iron: 0.24, coal: 0.2, oil: 0.2, natural_gas: 0.18, timber: 0.12, rare_earth: 0.06 },
    demand: { energy: 0.16, vehicles: 0.1, freight: 0.08, chemicals: 0.06 },
    capacityAnchorPerTurn: 180_000,
  },
  {
    id: "chemicals",
    accountId: "corp:chemicals",
    sectorType: "chemical_industries",
    supply: { chemicals: 0.3, fertilizers: 0.25, plastics: 0.2, pharmaceuticals: 0.25 },
    demand: { energy: 0.14, oil: 0.14, freight: 0.06, vehicles: 0.05 },
    capacityAnchorPerTurn: 160_000,
  },
  {
    id: "manufacturing",
    accountId: "corp:manufacturing",
    sectorType: "manufacturing",
    supply: { steel: 0.3, building_materials: 0.2, vehicles: 0.5 },
    demand: {
      energy: 0.15,
      iron: 0.12,
      coal: 0.08,
      electronics: 0.08,
      freight: 0.06,
      plastics: 0.06,
    },
    capacityAnchorPerTurn: 200_000,
  },
  {
    id: "construction",
    accountId: "corp:construction",
    sectorType: "construction",
    supply: { construction_services: 0.85, building_materials: 0.15 },
    demand: { building_materials: 0.14, steel: 0.12, energy: 0.1, timber: 0.08, vehicles: 0.06 },
    capacityAnchorPerTurn: 150_000,
  },
  {
    id: "energy",
    accountId: "corp:energy",
    sectorType: "energy",
    supply: { energy: 1.0 },
    demand: { steel: 0.1, coal: 0.12, natural_gas: 0.1, oil: 0.06, construction_services: 0.04 },
    capacityAnchorPerTurn: 190_000,
  },
  {
    id: "agriculture",
    accountId: "corp:agriculture",
    sectorType: "agriculture",
    supply: { food: 1.0 },
    demand: { fertilizers: 0.15, energy: 0.1, vehicles: 0.08, freight: 0.06, plastics: 0.04 },
    capacityAnchorPerTurn: 170_000,
  },
  {
    id: "real_estate",
    accountId: "corp:real_estate",
    sectorType: "real_estate",
    supply: { real_estate_services: 1.0 },
    demand: {
      construction_services: 0.18,
      building_materials: 0.1,
      steel: 0.06,
      energy: 0.08,
      financial_services: 0.06,
    },
    capacityAnchorPerTurn: 190_000,
  },
  {
    id: "retail",
    accountId: "corp:retail",
    sectorType: "retail",
    supply: { consumer_goods: 1.0 },
    demand: {
      food: 0.09,
      electronics: 0.06,
      energy: 0.05,
      freight: 0.06,
      advertising: 0.05,
      real_estate_services: 0.05,
    },
    capacityAnchorPerTurn: 160_000,
  },
  {
    id: "healthcare",
    accountId: "corp:healthcare",
    sectorType: "healthcare",
    supply: { healthcare_services: 1.0 },
    demand: {
      pharmaceuticals: 0.12,
      electronics: 0.09,
      software: 0.08,
      energy: 0.05,
      real_estate_services: 0.04,
      plastics: 0.05,
    },
    capacityAnchorPerTurn: 165_000,
  },
  {
    id: "tech_services",
    accountId: "corp:tech_services",
    sectorType: "technology",
    supply: {
      electronics: 0.35,
      software: 0.2,
      network_services: 0.2,
      financial_services: 0.15,
      advertising: 0.1,
    },
    demand: { energy: 0.12, rare_earth: 0.06, steel: 0.04, real_estate_services: 0.04 },
    capacityAnchorPerTurn: 240_000,
  },
  {
    id: "logistics",
    accountId: "corp:logistics",
    sectorType: "logistics",
    supply: { freight: 0.85, consulting_services: 0.15 },
    demand: { energy: 0.14, vehicles: 0.12, software: 0.07, food: 0.04 },
    capacityAnchorPerTurn: 120_000,
  },
];

interface SimWorldOptions {
  turns: number;
  populationStart?: number;
  populationGrowthPerTurn?: number;
  medianIncomeStart?: number;
  medianIncomeGrowthPerTurn?: number;
  uninsuredRatePct?: number;
  federalHealthcareAnnual?: number;
  stateHealthcareAnnual?: number;
  capacityGrowthPerTurn?: number;
  /** Optional turn range where extraction output is cut by 50% to test shortage resilience. */
  extractionShortageTurns?: { from: number; to: number; factor: number };
  /** Extra capacity multiplier on consumer goods (food, energy, real_estate). */
  consumerCapacityBoost?: number;
  /** Extra capacity multiplier on upstream suppliers (extraction, chemicals, construction, manufacturing). */
  upstreamCapacityMultiplier?: number;
  /** Initial capacity scale across all sectors (e.g. >1 to leave room for pop/wage demand surges). */
  initialCapacityMultiplier?: number;
  /** Optional toggle to disable float dividend & bond coupon payouts to households. */
  disableFloatPayouts?: boolean;
}

function runHeadlessEconomySim(options: SimWorldOptions) {
  const stateId = "US_CA";
  const countryId = "US";
  const householdWallet = "hh:US_CA";
  const operatingWallet = "op:US_CA";
  const publicWallet = "pub:US";
  const investWallet = "inv:US";

  const sectors = BASE_SECTORS.map((s) => {
    let cap = s.capacityAnchorPerTurn * (options.initialCapacityMultiplier ?? 1);
    if (
      options.consumerCapacityBoost &&
      ["agriculture", "energy", "real_estate"].includes(s.sectorType)
    ) {
      cap *= options.consumerCapacityBoost;
    }
    if (
      options.upstreamCapacityMultiplier &&
      [
        "extraction",
        "chemical_industries",
        "manufacturing",
        "construction",
        "logistics",
        "technology",
      ].includes(s.sectorType)
    ) {
      cap *= options.upstreamCapacityMultiplier;
    }
    return { ...s, capacityAnchorPerTurn: cap };
  });

  const corpCash = new Map<string, number>(
    sectors.map((s) => [s.accountId, s.capacityAnchorPerTurn * 6])
  );
  let householdCash = 600_000;
  let equityPoolCash = 400_000;
  let bondPoolCash = 400_000;
  let lastTurnFloatDividends = 0;
  let lastTurnCorpCoupons = 0;
  let lastTurnSovCoupons = 0;
  const prices = new Map<CommodityType, number>(
    Object.entries(COMMODITY_BASE_PRICES) as [CommodityType, number][]
  );
  let openingCapture: number | undefined;

  const history: Array<{
    turn: number;
    totalRevenue: number;
    totalProfit: number;
    profitableCorpCount: number;
    corpCount: number;
    consumerRevenue: number;
    householdRequestedValue: number;
    precursorDemandByGood: Record<string, number>;
    healthcareServicesDemand: number;
    pharmaDemand: number;
    minCorpCash: number;
  }> = [];

  for (let turn = 1; turn <= options.turns; turn++) {
    const pop =
      (options.populationStart ?? 40_000_000) *
      Math.pow(1 + (options.populationGrowthPerTurn ?? 0.002), turn - 1);
    const medianIncome =
      (options.medianIncomeStart ?? 75_000) *
      Math.pow(1 + (options.medianIncomeGrowthPerTurn ?? 0.004), turn - 1);
    const capGrowth = options.capacityGrowthPerTurn ?? 0.025;

    if (turn > 1 && capGrowth > 0) {
      for (const s of sectors) {
        s.capacityAnchorPerTurn *= 1 + capGrowth;
      }
    }

    const plans: ProductionPlan[] = [];
    let activeVaTotal = 0;
    let activeConsumerOutTotal = 0;

    for (const s of sectors) {
      const deepenedDemand = applyPrecursorRecipePull(s.sectorType, s.demand, 1);
      const recipe = producerRecipe({
        supply: s.supply,
        demand: deepenedDemand,
        eraUnitScale: 1,
      });
      const inputShare = Object.values(deepenedDemand).reduce<number>(
        (sum, v) => sum + (v ?? 0),
        0
      );
      const activeVa = s.capacityAnchorPerTurn * Math.max(0.25, 1 - inputShare);
      activeVaTotal += activeVa;
      for (const [c, w] of Object.entries(s.supply) as [CommodityType, number][]) {
        if ((CONSUMER_ECONOMY_BASKET[c] ?? 0) > 0 && w > 0) {
          activeConsumerOutTotal += s.capacityAnchorPerTurn * w;
        }
      }

      const shortageFactor =
        options.extractionShortageTurns &&
        s.sectorType === "extraction" &&
        turn >= options.extractionShortageTurns.from &&
        turn <= options.extractionShortageTurns.to
          ? options.extractionShortageTurns.factor
          : 1;

      const wageIndex = medianIncome / (options.medianIncomeStart ?? 75_000);
      const labourCost = s.capacityAnchorPerTurn * 0.18 * wageIndex;
      const otherOperatingCost = s.capacityAnchorPerTurn * 0.04;

      const capacityUnits = s.capacityAnchorPerTurn * recipe.unitsPerNominalAnchor;
      plans.push({
        id: s.id,
        accountId: s.accountId,
        stateId,
        capacityUnits,
        activeFraction: 1,
        outputMultiplier: shortageFactor,
        labourCost,
        otherOperatingCost,
        idleOperatingCost: otherOperatingCost * 0.05,
        labourRecipientAccountId: householdWallet,
        operatingRecipientAccountId: operatingWallet,
        inputs: recipe.inputs.map((inp) => {
          const ref =
            prices.get(inp.commodity as CommodityType) ??
            COMMODITY_BASE_PRICES[inp.commodity as CommodityType];
          return {
            commodity: inp.commodity,
            unitsPerOutput: inp.unitsPerOutput,
            book: isStateScopedCommodity(inp.commodity as CommodityType)
              ? `state:${stateId}`
              : "world",
            maximumUnitPrice: ref * 1.35,
          };
        }),
        outputs: recipe.outputs.map((out) => {
          const ref =
            prices.get(out.commodity as CommodityType) ??
            COMMODITY_BASE_PRICES[out.commodity as CommodityType];
          return {
            commodity: out.commodity,
            unitsPerOutput: out.unitsPerOutput,
            book: isStateScopedCommodity(out.commodity as CommodityType)
              ? `state:${stateId}`
              : "world",
            policy: { kind: "automatic" as const, targetMarkup: 0 },
            referenceUnitPrice: ref,
            storable: !isStateScopedCommodity(out.commodity as CommodityType),
          };
        }),
        inputStock: [],
        outputStock: [],
      });
    }

    const macroScales = computeMacroConsumerScales({
      states: [
        {
          stateId,
          countryId,
          population: pop,
          medianIncomeAnchor: medianIncome,
          laborParticipationPct: 63,
          unemploymentRatePct: 4.5,
          activePlantValueAddedAnchor: activeVaTotal,
          activeConsumerOutputAnchor: activeConsumerOutTotal,
          consumerPriceRatio: 1,
        },
      ],
      turnsPerYear: TURNS_PER_YEAR,
      ...(openingCapture != null
        ? { openingCaptureByCountry: new Map([[countryId, openingCapture]]) }
        : {}),
    });

    const countryScale = macroScales.byCountry.get(countryId)!;
    if (openingCapture == null) openingCapture = countryScale.effectivePlantShare;

    // Real closed-loop float pool transfers (stock float dividends + corporate & sovereign bond float coupons).
    // Zero money creation into household wallets.
    const floatPlan = planFloatIncomeToHouseholds({
      equityPools: [
        {
          currencyCode: "USD",
          cashLocal: equityPoolCash,
          targetCashLocal: 350_000,
          newDividendsLocal: lastTurnFloatDividends,
        },
      ],
      bondPools: [
        {
          currencyCode: "USD",
          cashLocal: bondPoolCash,
          targetCashLocal: 350_000,
          newCorporateCouponsLocal: lastTurnCorpCoupons,
          newSovereignCouponsLocal: lastTurnSovCoupons,
          sovereignPlantShare: countryScale.effectivePlantShare,
        },
      ],
      recipients: [
        { walletId: householdWallet, stateId, countryId, currencyCode: "USD", weight: 1 },
      ],
      share: options.disableFloatPayouts ? 0 : 1,
    });
    for (const tr of floatPlan.transfers) {
      if (tr.poolKind === "equity") equityPoolCash -= tr.totalDebitLocal;
      else bondPoolCash -= tr.totalDebitLocal;
      householdCash += tr.totalDebitLocal;
    }

    // Federal + state healthcare coverage demand (single-state 40M pop slice).
    const healthcare = computeHealthcareCoverageDemand({
      federalBudgets: [
        {
          countryId,
          federalHealthcareAnnualAnchor: options.federalHealthcareAnnual ?? 150_000_000_000,
          effectiveScale: countryScale.effectivePlantShare,
        },
      ],
      states: [
        {
          stateId,
          countryId,
          population: pop,
          uninsuredRatePct: options.uninsuredRatePct ?? 10,
          stateHealthcareAnnualAnchor: options.stateHealthcareAnnual ?? 40_000_000_000,
        },
      ],
      turnsPerYear: TURNS_PER_YEAR,
    });
    const hcLines = healthcare.publicLinesByCountry.get(countryId) ?? [];
    const publicBudgetTotal = hcLines.reduce((sum, l) => sum + l.amountLocal, 0);

    // Government transfers scaled by real plant share (matching live AHD).
    const govTransferPerTurn =
      (450_000_000_000 / TURNS_PER_YEAR) * countryScale.effectivePlantShare;
    householdCash += govTransferPerTurn;

    // Capital goods demand from capacity growth builds.
    const buildSpendThisTurn =
      capGrowth > 0
        ? sectors.reduce((sum, s) => sum + s.capacityAnchorPerTurn * capGrowth * 2.5, 0)
        : 0;
    const invFunding =
      buildSpendThisTurn > 0
        ? investmentBuyerFunding(
            [
              {
                countryId,
                stateId,
                buildQueue: [
                  {
                    costPaidAnchor: buildSpendThisTurn,
                    startTurn: turn - 1,
                    onlineTurn: turn,
                  } as never,
                ],
              },
            ],
            turn,
            CAPITAL_GOODS_EXPANSION_BASKET
          )
        : [];
    const invLines = invFunding[0]?.lines ?? [];
    const invBudgetTotal = invFunding[0]?.fundingLocal ?? 0;

    const refPrice = (c: CommodityType) => prices.get(c) ?? COMMODITY_BASE_PRICES[c];
    const hcAccess = healthcare.privateAccessFactorByState.get(stateId) ?? 1;
    const households = householdDemandSpecs({
      wallets: [{ accountId: householdWallet, stateId }],
      referencePrice: (c) => refPrice(c),
      priceHeadroom: 1.25,
      basket: CONSUMER_ECONOMY_BASKET,
      demandCurve: {
        incomeIndexByState: new Map([[stateId, medianIncome / 75_000]]),
        primeRatePctByState: new Map([[stateId, 4.5]]),
      },
    }).map((h) => ({
      ...h,
      countryId,
      products: h.products.map((p) => ({
        ...p,
        book: isStateScopedCommodity(p.commodity as CommodityType) ? `state:${stateId}` : "world",
        weight: p.commodity === "healthcare_services" ? p.weight * hcAccess : p.weight,
      })),
    }));

    const pubOrders = publicOrders(
      [{ accountId: publicWallet, countryId, lines: hcLines }],
      (c) => refPrice(c as CommodityType),
      1.25
    );
    const invOrders = publicOrders(
      [
        {
          accountId: investWallet,
          countryId,
          lines: invLines.map((l) => ({
            ...l,
            book: isStateScopedCommodity(l.commodity as CommodityType)
              ? `state:${stateId}`
              : "world",
          })),
        },
      ],
      (c) => refPrice(c as CommodityType),
      1.25
    );

    const wideWallet = "wide:US";
    const externalConsumerOrders = buildExternalConsumerMarketOrders({
      scalesByCountry: macroScales.byCountry,
      states: [{ stateId, countryId, weight: 1 }],
      accountId: () => wideWallet,
      referencePrice: (c) => refPrice(c),
      isStateScoped: isStateScopedCommodity,
      mapBook: (book) => book,
      privateHealthcareAccessByState: healthcare.privateAccessFactorByState,
    });
    const wideBudget = externalConsumerOrders.reduce((s, o) => s + o.maximumSpend, 0);

    const accounts = [
      ...[...corpCash].map(([id, cash]) => ({ id, cash })),
      { id: householdWallet, cash: householdCash },
      { id: operatingWallet, cash: 0 },
      { id: publicWallet, cash: publicBudgetTotal },
      { id: investWallet, cash: invBudgetTotal },
      { id: wideWallet, cash: wideBudget },
    ];

    const result = advanceProducerEconomy({
      turn,
      accounts,
      producers: plans,
      households,
      externalOrders: [...pubOrders, ...invOrders],
      residualOrders: externalConsumerOrders,
      householdIncomeSpend: { savingsDrawShare: 0.3 },
      resilientProfitability: true,
      clearingPriceByLane: Object.fromEntries(
        [...prices].map(([c, p]) => [
          `${c}|${isStateScopedCommodity(c) ? `state:${stateId}` : "world"}`,
          p,
        ])
      ),
    });

    // Update cash, pay real corporate float dividends & corporate/sovereign bond coupons into pools.
    const closingById = new Map(result.accounts.map((a) => [a.id, a.cash]));
    lastTurnFloatDividends = 0;
    lastTurnCorpCoupons = 0;
    for (const r of result.producers) {
      const s = sectors.find((x) => x.id === r.id)!;
      let cash = closingById.get(s.accountId) ?? 0;
      // Realistic corporate bond float coupon (~1.5% of revenue) + 35% dividend on 50% public float
      const corpCoupon = Math.min(cash * 0.2, Math.max(0, r.revenue * 0.02));
      cash -= corpCoupon;
      bondPoolCash += corpCoupon;
      lastTurnCorpCoupons += corpCoupon;
      const floatDiv = Math.min(cash * 0.4, Math.max(0, r.profit) * 0.35 * 0.5);
      cash -= floatDiv;
      equityPoolCash += floatDiv;
      lastTurnFloatDividends += floatDiv;
      corpCash.set(s.accountId, cash);
    }
    // Real Treasury sovereign bond public-float coupons (e.g. ~$180B/yr national float coupons -> bondPool).
    lastTurnSovCoupons = 180_000_000_000 / TURNS_PER_YEAR;
    bondPoolCash += lastTurnSovCoupons * countryScale.effectivePlantShare;

    householdCash =
      (closingById.get(householdWallet) ?? 0) + (closingById.get(operatingWallet) ?? 0);

    // Gently update reference prices toward clearing prices (bounded).
    for (const p of result.prices) {
      const c = p.commodity as CommodityType;
      const base = COMMODITY_BASE_PRICES[c];
      if (!base || !(p.unitPrice > 0)) continue;
      const cur = prices.get(c) ?? base;
      const next = cur * 0.8 + p.unitPrice * 0.2;
      prices.set(c, Math.max(base * 0.65, Math.min(base * 2.2, next)));
    }

    const totalRevenue = result.producers.reduce((sum, r) => sum + r.revenue, 0);
    const totalProfit = result.producers.reduce((sum, r) => sum + r.profit, 0);
    const profitableCorpCount = result.producers.filter((r) => r.profit > 0).length;
    const consumerRevenue = result.producers
      .filter((r) =>
        ["agriculture", "energy", "real_estate", "retail", "healthcare"].includes(r.id)
      )
      .reduce((sum, r) => sum + r.revenue, 0);

    const precursorDemandByGood: Record<string, number> = {};
    let healthcareServicesDemand = 0;
    let pharmaDemand = 0;
    let householdRequestedValue = 0;
    for (const o of result.orderOutcomes) {
      if (o.accountId === householdWallet) {
        householdRequestedValue += o.requestedUnits * refPrice(o.commodity as CommodityType);
      }
      if (["fertilizers", "coal", "iron", "timber", "oil", "natural_gas"].includes(o.commodity)) {
        precursorDemandByGood[o.commodity] =
          (precursorDemandByGood[o.commodity] ?? 0) + o.requestedUnits;
      }
      if (o.commodity === "healthcare_services") healthcareServicesDemand += o.requestedUnits;
      if (o.commodity === "pharmaceuticals") pharmaDemand += o.requestedUnits;
    }

    history.push({
      turn,
      totalRevenue,
      totalProfit,
      profitableCorpCount,
      corpCount: result.producers.length,
      consumerRevenue,
      householdRequestedValue,
      precursorDemandByGood,
      healthcareServicesDemand,
      pharmaDemand,
      minCorpCash: Math.min(...corpCash.values()),
    });
  }

  return history;
}

describe("50-turn consumer-driven economy simulation", () => {
  it("achieves indefinite growth over 50 turns with prevalent corporate profitability", () => {
    const history = runHeadlessEconomySim({
      turns: 50,
      capacityGrowthPerTurn: 0.025,
      populationGrowthPerTurn: 0.002,
      medianIncomeGrowthPerTurn: 0.004,
    });

    const t1 = history[0];
    const t15 = history[14];
    const t30 = history[29];
    const t50 = history[49];

    // Continuous non-plateauing expansion across the entire 50-turn horizon.
    expect(t15.totalRevenue).toBeGreaterThan(t1.totalRevenue * 1.25);
    expect(t30.totalRevenue).toBeGreaterThan(t15.totalRevenue * 1.3);
    expect(t50.totalRevenue).toBeGreaterThan(t30.totalRevenue * 1.4);
    expect(t50.totalRevenue).toBeGreaterThan(t1.totalRevenue * 2.8);

    // Profitability stays broadly prevalent (>70% of sectors profitable on average).
    const avgProfitableShare =
      history.reduce((sum, h) => sum + h.profitableCorpCount / h.corpCount, 0) / history.length;
    expect(avgProfitableShare).toBeGreaterThanOrEqual(0.7);
    expect(t50.totalProfit).toBeGreaterThan(0);
    expect(t50.minCorpCash).toBeGreaterThan(0);
  });

  it("grows consumer demand directly from population growth and median-wage growth", () => {
    const stagnant = runHeadlessEconomySim({
      turns: 10,
      capacityGrowthPerTurn: 0,
      populationGrowthPerTurn: 0,
      medianIncomeGrowthPerTurn: 0,
    });
    const growingPeople = runHeadlessEconomySim({
      turns: 10,
      capacityGrowthPerTurn: 0,
      populationGrowthPerTurn: 0.02,
      medianIncomeGrowthPerTurn: 0.03,
    });

    // Higher wages directly lift real closed-loop household demand even with
    // zero capacity growth and zero minted money.
    expect(growingPeople[9].householdRequestedValue).toBeGreaterThan(
      stagnant[9].householdRequestedValue * 1.05
    );
  });

  it("recycles real public-float dividends and corporate/sovereign bond coupons into household demand", () => {
    const poolsHoard = runHeadlessEconomySim({
      turns: 16,
      capacityGrowthPerTurn: 0.015,
      initialCapacityMultiplier: 2.5,
      disableFloatPayouts: true,
    });
    const poolsPayHouseholds = runHeadlessEconomySim({
      turns: 16,
      capacityGrowthPerTurn: 0.015,
      initialCapacityMultiplier: 2.5,
      disableFloatPayouts: false,
    });
    expect(poolsPayHouseholds[15].householdRequestedValue).toBeGreaterThan(
      poolsHoard[15].householdRequestedValue * 1.1
    );
    expect(poolsPayHouseholds[15].consumerRevenue).toBeGreaterThan(poolsHoard[15].consumerRevenue);
  });

  it("pulls precursor demand (fertilizers, coal, iron, timber, natural gas) when consumer sectors grow", () => {
    const base = runHeadlessEconomySim({
      turns: 4,
      capacityGrowthPerTurn: 0,
      consumerCapacityBoost: 1,
      upstreamCapacityMultiplier: 2.5,
    });
    const expanded = runHeadlessEconomySim({
      turns: 4,
      capacityGrowthPerTurn: 0,
      consumerCapacityBoost: 1.5,
      upstreamCapacityMultiplier: 2.5,
    });

    const b = base[3].precursorDemandByGood;
    const e = expanded[3].precursorDemandByGood;
    expect(e.fertilizers).toBeGreaterThan(b.fertilizers * 1.2);
    expect(e.coal).toBeGreaterThan(b.coal * 1.15);
    expect(e.iron).toBeGreaterThan(b.iron * 1.05);
    expect(e.timber).toBeGreaterThan(b.timber * 1.15);
    expect(e.natural_gas).toBeGreaterThan(b.natural_gas * 1.2);
  });

  it("raises healthcare_services and pharma demand when federal & state healthcare coverage expands", () => {
    const lowCoverage = runHeadlessEconomySim({
      turns: 4,
      capacityGrowthPerTurn: 0,
      uninsuredRatePct: 22,
      federalHealthcareAnnual: 400_000_000_000,
      stateHealthcareAnnual: 50_000_000_000,
    });
    const highCoverage = runHeadlessEconomySim({
      turns: 4,
      capacityGrowthPerTurn: 0,
      uninsuredRatePct: 4,
      federalHealthcareAnnual: 1_800_000_000_000,
      stateHealthcareAnnual: 500_000_000_000,
    });

    expect(highCoverage[3].healthcareServicesDemand).toBeGreaterThan(
      lowCoverage[3].healthcareServicesDemand * 1.25
    );
    expect(highCoverage[3].pharmaDemand).toBeGreaterThan(lowCoverage[3].pharmaDemand * 1.15);
  });

  it("survives an acute upstream shortage with compressed margins instead of destroying corps", () => {
    const shocked = runHeadlessEconomySim({
      turns: 20,
      capacityGrowthPerTurn: 0.01,
      extractionShortageTurns: { from: 6, to: 10, factor: 0.5 },
    });
    const normal = runHeadlessEconomySim({
      turns: 20,
      capacityGrowthPerTurn: 0.01,
    });

    // During the shortage window, total profit dips (margins compress),
    // yet no corporation goes bankrupt (cash stays positive) and recovery follows.
    expect(shocked[8].totalProfit).toBeLessThan(normal[8].totalProfit);
    expect(shocked[9].minCorpCash).toBeGreaterThan(0);
    expect(shocked[19].totalProfit).toBeGreaterThan(0);
    expect(shocked[19].totalRevenue).toBeGreaterThan(shocked[8].totalRevenue);
  });
});
