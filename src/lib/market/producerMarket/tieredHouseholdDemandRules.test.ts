import { describe, expect, it } from "vitest";
import { CONSUMER_ECONOMY_BASKET } from "./consumerEconomyRules";
import { householdPurchaseOrders } from "./householdRules";
import {
  DEFAULT_HOUSEHOLD_PRICE_HEADROOM,
  effectivePolicyRateGap,
  planTieredHouseholdDemand,
  resolveCountryNeutralRatePct,
  tierSpendFractionForRate,
} from "./tieredHouseholdDemandRules";

describe("tieredHouseholdDemandRules", () => {
  const prices: Record<string, number> = {
    food: 200,
    real_estate_services: 2200,
    energy: 60,
    natural_gas: 25,
    healthcare_services: 150,
    pharmaceuticals: 300,
    consumer_goods: 400,
    vehicles: 25_000,
    electronics: 500,
    network_services: 120,
    financial_services: 250,
    advertising: 80,
    software: 400,
    construction_services: 1000,
  };

  it("anchors rate sensitivity to each country's own canonical neutral rate (US 2.5%, JP 0.75%, DE 0.75%, TR 20%, RU 16%)", () => {
    const usNeutral = resolveCountryNeutralRatePct({ countryId: "US", eraYear: 2027 });
    const jpNeutral = resolveCountryNeutralRatePct({ countryId: "JP", eraYear: 2027 });
    const trNeutral = resolveCountryNeutralRatePct({ countryId: "TR", eraYear: 2027 });
    const ruNeutral = resolveCountryNeutralRatePct({ countryId: "RU", eraYear: 2027 });

    // Live rates sit at or near each country's own equilibrium: zero bank drain in US/JP, zero freeze in TR/RU.
    expect(effectivePolicyRateGap(2.5, usNeutral)).toBe(0);
    expect(effectivePolicyRateGap(0.75, jpNeutral)).toBe(0);
    expect(effectivePolicyRateGap(20, trNeutral)).toBe(0);
    expect(effectivePolicyRateGap(16, ruNeutral)).toBe(0);

    // Rate moves relative to each country's OWN neutral still drive symmetrical responses.
    expect(effectivePolicyRateGap(24, trNeutral)).toBeGreaterThan(0);
    expect(effectivePolicyRateGap(15, trNeutral)).toBeLessThan(0);
    expect(effectivePolicyRateGap(5.5, usNeutral)).toBeGreaterThan(0);
    expect(effectivePolicyRateGap(0.5, usNeutral)).toBeLessThan(0);

    // Turkey at 20% and Russia at 16% spend normally rather than freezing demand.
    const turkeyPlan = planTieredHouseholdDemand({
      accountId: "hh:TR_IST",
      stateId: "TR_IST",
      countryId: "TR",
      eraYear: 2027,
      walletCashAnchor: 200_000,
      wageIncomeAnchor: 150_000,
      welfareIncomeAnchor: 10_000,
      capitalIncomeAnchor: 10_000,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 20,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    expect(turkeyPlan.effectiveRateGapPct).toBe(0);
    expect(turkeyPlan.effectiveSpendFraction).toBeGreaterThan(0.8);

    // US at 2.5% does not forcibly drain bank savings.
    const usPlan = planTieredHouseholdDemand({
      accountId: "hh:US_CA",
      stateId: "US_CA",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 200_000,
      wageIncomeAnchor: 150_000,
      welfareIncomeAnchor: 10_000,
      capitalIncomeAnchor: 10_000,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 2.5,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    expect(usPlan.effectiveRateGapPct).toBe(0);
    expect(usPlan.netBankDepositTransferAnchor).toBeGreaterThanOrEqual(0);
  });

  it("emits native HouseholdSpec preserving live demand curve, PRICE_HEADROOM, climate energy, store routing, and opt-in wholeUnits", () => {
    const plan = planTieredHouseholdDemand({
      accountId: "hh:US_AZ",
      stateId: "US_AZ",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 80_000,
      wageIncomeAnchor: 50_000,
      welfareIncomeAnchor: 5_000,
      capitalIncomeAnchor: 5_000,
      bankDepositBalanceAnchor: 40_000,
      primeRatePct: 3.0,
      climateEnergyDemand: 1.4,
      useDemandCurve: true,
      demandCurveIncomeIndex: 1.15,
      priceHeadroom: DEFAULT_HOUSEHOLD_PRICE_HEADROOM,
      wholeUnits: true,
      tagCountryId: "US",
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: (c) => (c === "real_estate_services" ? "state:US_AZ" : "world"),
    });

    const spec = plan.householdSpec;
    expect(spec.countryId).toBe("US");
    expect(spec.demandCurve?.incomeIndex).toBe(1.15);
    const foodProduct = spec.products.find((p) => p.commodity === "food")!;
    expect(foodProduct.maximumUnitPrice).toBeCloseTo(200 * DEFAULT_HOUSEHOLD_PRICE_HEADROOM, 5);

    // Hot state climate multiplier lifts energy basket weight compared to baseline.
    const coolPlan = planTieredHouseholdDemand({
      accountId: "hh:US_VT",
      stateId: "US_VT",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 80_000,
      wageIncomeAnchor: 50_000,
      welfareIncomeAnchor: 5_000,
      capitalIncomeAnchor: 5_000,
      bankDepositBalanceAnchor: 40_000,
      primeRatePct: 3.0,
      climateEnergyDemand: 1.0,
      useDemandCurve: true,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    const hotEnergyWeight = spec.products.find((p) => p.commodity === "energy")!.weight;
    const coolEnergyWeight = coolPlan.householdSpec.products.find(
      (p) => p.commodity === "energy"
    )!.weight;
    expect(hotEnergyWeight).toBeGreaterThan(coolEnergyWeight);

    // Routed natively through householdPurchaseOrders: demand curve ladder, store routing, AND wholeUnits all work together!
    const orders = householdPurchaseOrders({
      ...spec,
      cash: 80_000,
      stores: { markup: 0.15, coverage: 0.8 },
    });
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.some((o) => o.storeRouted === true)).toBe(true);
    expect(orders.some((o) => (o.demandStep ?? 0) > 0)).toBe(true);
    expect(orders.every((o) => o.wholeUnits === true && o.units > 0)).toBe(true);
  });

  it("moves cash into bank deposits when rates rise above country neutral and withdraws when rates fall below neutral", () => {
    // High income is more rate-sensitive than low income around country neutral (3%).
    expect(tierSpendFractionForRate("high", 7, 3)).toBeLessThan(
      tierSpendFractionForRate("high", 0.5, 3)
    );
    expect(
      tierSpendFractionForRate("high", 0.5, 3) - tierSpendFractionForRate("high", 7, 3)
    ).toBeGreaterThan(
      tierSpendFractionForRate("low", 0.5, 3) - tierSpendFractionForRate("low", 7, 3)
    );

    const baseInput = {
      accountId: "hh:US_CA",
      stateId: "US_CA",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 400_000,
      wageIncomeAnchor: 150_000,
      welfareIncomeAnchor: 20_000,
      capitalIncomeAnchor: 50_000,
      bankDepositBalanceAnchor: 300_000,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c: string) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    };

    const cutRate = planTieredHouseholdDemand({ ...baseInput, primeRatePct: 0.5 });
    const hikeRate = planTieredHouseholdDemand({ ...baseInput, primeRatePct: 7.5 });

    expect(hikeRate.netBankDepositTransferAnchor).toBeGreaterThan(
      cutRate.netBankDepositTransferAnchor
    );
    expect(cutRate.effectiveSpendFraction).toBeGreaterThan(hikeRate.effectiveSpendFraction);
  });

  it("supports bank deposits and income tiers independently as separate opt-in toggles", () => {
    const bankOnly = planTieredHouseholdDemand({
      accountId: "hh:US_TX",
      stateId: "US_TX",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 350_000,
      wageIncomeAnchor: 100_000,
      welfareIncomeAnchor: 10_000,
      capitalIncomeAnchor: 0,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 7.0,
      enableIncomeTiers: false,
      enableBankDeposits: true,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    expect(bankOnly.tiers).toHaveLength(1);
    expect(bankOnly.netBankDepositTransferAnchor).toBeGreaterThan(0);

    const tiersOnly = planTieredHouseholdDemand({
      accountId: "hh:US_TX",
      stateId: "US_TX",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 350_000,
      wageIncomeAnchor: 100_000,
      welfareIncomeAnchor: 40_000,
      capitalIncomeAnchor: 0,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 7.0,
      enableIncomeTiers: true,
      enableBankDeposits: false,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    expect(tiersOnly.tiers).toHaveLength(3);
    expect(tiersOnly.netBankDepositTransferAnchor).toBe(0);
  });

  it("routes welfare primarily to low-income households and draws bank savings before recording hardship", () => {
    const noWelfare = planTieredHouseholdDemand({
      accountId: "hh:US_NY",
      stateId: "US_NY",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 200_000,
      wageIncomeAnchor: 120_000,
      welfareIncomeAnchor: 0,
      capitalIncomeAnchor: 20_000,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 2.8,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    const withWelfare = planTieredHouseholdDemand({
      accountId: "hh:US_NY",
      stateId: "US_NY",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 240_000,
      wageIncomeAnchor: 120_000,
      welfareIncomeAnchor: 40_000,
      capitalIncomeAnchor: 20_000,
      bankDepositBalanceAnchor: 100_000,
      primeRatePct: 2.8,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    const lowBase = noWelfare.tiers.find((t) => t.tier === "low")!;
    const lowWelfare = withWelfare.tiers.find((t) => t.tier === "low")!;
    expect(lowWelfare.turnIncomeAnchor - lowBase.turnIncomeAnchor).toBeCloseTo(30_000, 1);
    expect(lowWelfare.essentialBudgetAnchor).toBeGreaterThan(lowBase.essentialBudgetAnchor);

    // Severe wallet cash squeeze draws bank savings first, then records essential hardship.
    const strained = planTieredHouseholdDemand({
      accountId: "hh:US_MS",
      stateId: "US_MS",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 3_000,
      wageIncomeAnchor: 10_000,
      welfareIncomeAnchor: 1_000,
      capitalIncomeAnchor: 0,
      bankDepositBalanceAnchor: 2_000,
      primeRatePct: 2.8,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    });
    const lowStrained = strained.tiers.find((t) => t.tier === "low")!;
    expect(lowStrained.netBankDepositDeltaAnchor).toBeLessThanOrEqual(0);
    expect(strained.totalUnmetEssentialAnchor).toBeGreaterThan(0);
    expect(strained.hardshipRatio).toBeGreaterThan(0);
  });

  it("transmits active ZLB rate cuts through refinancing during mild deflation and tilts discretionary spend toward durables", () => {
    const common = {
      accountId: "hh:US_TX",
      stateId: "US_TX",
      countryId: "US",
      eraYear: 2027,
      walletCashAnchor: 300_000,
      wageIncomeAnchor: 150_000,
      welfareIncomeAnchor: 10_000,
      capitalIncomeAnchor: 20_000,
      bankDepositBalanceAnchor: 200_000,
      consumerExpectationsEnabled: true,
      expectedInflationPct: -0.46,
      targetInflationPct: 2.0,
      basket: CONSUMER_ECONOMY_BASKET,
      marketUnitPrice: (c: string) => prices[c] ?? 100,
      bookForCommodity: () => "world",
    };

    const zlbCut = planTieredHouseholdDemand({ ...common, primeRatePct: 0.25 });
    const passiveHold = planTieredHouseholdDemand({ ...common, primeRatePct: 3.0 });

    // ZLB nominal cut flips effective rate gap negative even with slightly negative expected CPI.
    expect(zlbCut.effectiveRateGapPct).toBeLessThan(0);
    expect(passiveHold.effectiveRateGapPct).toBeGreaterThan(0);
    expect(zlbCut.effectiveSpendFraction).toBeGreaterThan(passiveHold.effectiveSpendFraction);
    expect(zlbCut.netBankDepositTransferAnchor).toBeLessThan(
      passiveHold.netBankDepositTransferAnchor
    );

    // At calm positive inflation, low rates tilt discretionary budget share toward durables while keeping weights normalized.
    const lowRateCalm = planTieredHouseholdDemand({
      ...common,
      expectedInflationPct: 1.5,
      primeRatePct: 0.25,
    });
    const neutralCalm = planTieredHouseholdDemand({
      ...common,
      expectedInflationPct: 1.5,
      primeRatePct: 2.5,
    });
    const sumWeights = lowRateCalm.householdSpec.products.reduce((s, p) => s + p.weight, 0);
    expect(sumWeights).toBeCloseTo(1, 9);
    const lowVeh = lowRateCalm.householdSpec.products.find(
      (p) => p.commodity === "vehicles"
    )!.weight;
    const neutVeh = neutralCalm.householdSpec.products.find(
      (p) => p.commodity === "vehicles"
    )!.weight;
    expect(lowVeh).toBeGreaterThan(neutVeh);
  });
});
