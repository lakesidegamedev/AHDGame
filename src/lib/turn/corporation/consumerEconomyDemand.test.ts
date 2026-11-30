import { describe, expect, it } from "vitest";
import {
  EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES,
  householdTransferFunding,
  type PublicPurchaseLine,
} from "@/lib/market/producerMarket/publicBuyerRules";
import { checkConservation } from "@/lib/market/producerMarket/shadowCarryRules";
import { buildConsumerEconomyOverlay, mergePublicFundingLines } from "./consumerEconomyDemand";
import type { CorporationLookups } from "./types";

function makeLookups(overrides: Partial<CorporationLookups> = {}): CorporationLookups {
  return {
    corporations: [],
    sectorsByCorp: new Map(),
    allSectors: [],
    eraYear: 2027,
    federalBudgets: [
      {
        countryId: "US",
        currencyCode: "USD",
        spending: { byCategory: { healthcare: 1_200_000_000_000, defense: 800_000_000_000 } },
      } as never,
    ],
    stateMetricsByState: new Map([
      [
        "US_CA",
        {
          economic: {
            medianIncome: { value: 80_000 },
            laborParticipation: { value: 64 },
            unemploymentRate: { value: 4.5 },
          },
          healthcare: { uninsuredRate: { value: 12 } },
        } as never,
      ],
      [
        "US_TX",
        {
          economic: {
            medianIncome: { value: 68_000 },
            laborParticipation: { value: 63 },
            unemploymentRate: { value: 4.2 },
          },
          healthcare: { uninsuredRate: { value: 18 } },
        } as never,
      ],
    ]),
    stateHealthcareSpendingByState: new Map([
      ["US_CA", 45_000_000_000],
      ["US_TX", 18_000_000_000],
    ]),
    statePopulationByState: new Map([
      ["US_CA", 39_000_000],
      ["US_TX", 30_000_000],
    ]),
    scheduledFloatBondCouponsByCurrency: new Map([
      ["USD", { corporateLocal: 40_000, sovereignLocal: 60_000 }],
    ]),
    exchangeRatesByCurrency: new Map([["USD", 1]]),
    priceRatioByCommodity: new Map(),
    primeRateByCountry: new Map([["US", 2.8]]),
    ...overrides,
  } as unknown as CorporationLookups;
}

describe("buildConsumerEconomyOverlay", () => {
  const states = [
    { _id: "US_CA", countryId: "US", gdp: 3_800_000, population: 39_000_000 },
    { _id: "US_TX", countryId: "US", gdp: 2_500_000, population: 30_000_000 },
  ];
  const wallets = new Map([
    ["hh:US_CA", { accountId: "hh:US_CA", stateId: "US_CA", countryId: "US" }],
    ["hh:US_TX", { accountId: "hh:US_TX", stateId: "US_TX", countryId: "US" }],
  ]);

  it("keeps float dividends/bond coupons and external consumer orders OFF by default unless explicitly opted in", () => {
    const defaultOverlay = buildConsumerEconomyOverlay({
      consumerShare: 1,
      lookups: makeLookups(),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 1_500_000],
      ]),
      activeConsumerOutputByState: new Map([
        ["US_CA", 1_600_000],
        ["US_TX", 1_200_000],
      ]),
      equityPools: [
        {
          currencyCode: "USD",
          cashLocal: 500_000,
          targetCashLocal: 400_000,
          lifetimeYieldInLocal: 150_000,
        },
      ],
      bondPools: [
        {
          currencyCode: "USD",
          cashLocal: 600_000,
          targetCashLocal: 500_000,
          lifetimeYieldInLocal: 200_000,
        },
      ],
      priorEquityDividendsInByCurrency: { USD: 100_000 },
      priorBondCouponsInByCurrency: { USD: 100_000 },
      wideEconomyAccountId: (c) => `wide:${c}`,
      referencePrice: () => 100,
    });

    expect(defaultOverlay.floatPoolTransfers).toHaveLength(0);
    expect(defaultOverlay.floatPoolHouseholdIncomeAnchor).toBe(0);
    expect(defaultOverlay.externalConsumerOrders).toHaveLength(0);

    // State healthcare coverage still runs when stateBudgets are active.
    const usLines = defaultOverlay.healthcarePublicLinesByCountry.get("US") ?? [];
    expect(
      usLines.some((l) => l.commodity === "healthcare_services" && l.book === "state:US_CA")
    ).toBe(true);
    expect(
      usLines.some((l) => l.commodity === "healthcare_services" && l.book === "state:US_TX")
    ).toBe(true);
    expect(usLines.some((l) => l.commodity === "pharmaceuticals" && l.book === "world")).toBe(true);

    // Explicitly opting into floatIncome and externalConsumer enables both cleanly.
    const optInOverlay = buildConsumerEconomyOverlay({
      consumerShare: 1,
      enableFloatIncome: true,
      enableExternalConsumer: true,
      lookups: makeLookups(),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 1_500_000],
      ]),
      activeConsumerOutputByState: new Map([
        ["US_CA", 1_600_000],
        ["US_TX", 1_200_000],
      ]),
      equityPools: [
        {
          currencyCode: "USD",
          cashLocal: 500_000,
          targetCashLocal: 400_000,
          lifetimeYieldInLocal: 150_000,
        },
      ],
      bondPools: [
        {
          currencyCode: "USD",
          cashLocal: 600_000,
          targetCashLocal: 500_000,
          lifetimeYieldInLocal: 200_000,
        },
      ],
      priorEquityDividendsInByCurrency: { USD: 100_000 },
      priorBondCouponsInByCurrency: { USD: 100_000 },
      wideEconomyAccountId: (c) => `wide:${c}`,
      referencePrice: () => 100,
    });
    expect(optInOverlay.floatPoolTransfers).toHaveLength(2);
    expect(optInOverlay.floatPoolHouseholdIncomeAnchor).toBeGreaterThan(85_000);
    expect(optInOverlay.externalConsumerOrders.length).toBeGreaterThan(0);
  });

  it("boosts a state's healthcare_services demand when its state government increases healthcare spending", () => {
    const base = buildConsumerEconomyOverlay({
      consumerShare: 0,
      enableStateBudgets: true,
      lookups: makeLookups(),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 1_500_000],
      ]),
    });
    const expanded = buildConsumerEconomyOverlay({
      consumerShare: 0,
      enableStateBudgets: true,
      lookups: makeLookups({
        stateHealthcareSpendingByState: new Map([
          ["US_CA", 45_000_000_000],
          ["US_TX", 90_000_000_000],
        ]),
      }),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 1_500_000],
      ]),
    });

    const txBase =
      base.healthcarePublicLinesByCountry
        .get("US")
        ?.find((l) => l.commodity === "healthcare_services" && l.book === "state:US_TX")
        ?.amountLocal ?? 0;
    const txExpanded =
      expanded.healthcarePublicLinesByCountry
        .get("US")
        ?.find((l) => l.commodity === "healthcare_services" && l.book === "state:US_TX")
        ?.amountLocal ?? 0;
    expect(txExpanded).toBeGreaterThan(txBase);
  });

  it("keeps live publicBuyerRules household transfer keys unchanged unless stateBudgets opts in", () => {
    const budgets = [{ countryId: "US", byCategory: { welfare: 100, ubi: 500, social: 400 } }];
    const walletRows = [...wallets.values()];
    const stateWeights = new Map([
      [
        "US",
        new Map([
          ["US_CA", 1],
          ["US_TX", 1],
        ]),
      ],
    ]);
    const plantShare = new Map([["US", 0.5]]);

    const liveDefault = householdTransferFunding(budgets, walletRows, stateWeights, plantShare, 48);
    const liveTotal = liveDefault.reduce((s, r) => s + r.amount, 0);
    // Live default counts ONLY welfare (100), never ubi/social.
    expect(liveTotal).toBeCloseTo((100 / 48) * 0.5, 6);

    const optIn = householdTransferFunding(
      budgets,
      walletRows,
      stateWeights,
      plantShare,
      48,
      EXPANDED_HOUSEHOLD_TRANSFER_CATEGORIES
    );
    const optInTotal = optIn.reduce((s, r) => s + r.amount, 0);
    expect(optInTotal).toBeCloseTo((1000 / 48) * 0.5, 6);
  });

  it("merges healthcare coverage lines into existing public funding without losing other categories", () => {
    const baseFunding: Array<{
      countryId: string;
      fundingLocal: number;
      lines: PublicPurchaseLine[];
    }> = [
      {
        countryId: "US",
        fundingLocal: 100,
        lines: [{ commodity: "ordnance", book: "world", amountLocal: 100 }],
      },
    ];
    const extras = new Map<string, PublicPurchaseLine[]>([
      [
        "US",
        [
          {
            commodity: "healthcare_services",
            book: "state:US_CA",
            amountLocal: 60,
          },
          {
            commodity: "pharmaceuticals",
            book: "world",
            amountLocal: 15,
          },
        ],
      ],
    ]);
    const merged = mergePublicFundingLines(baseFunding, extras);
    expect(merged[0]?.fundingLocal).toBe(175);
    expect(merged[0]?.lines).toHaveLength(3);
  });

  it("routes state welfare locally, emits native HouseholdSpecs, shifts bank deposits by rate, and preserves exact money conservation", () => {
    const highRate = buildConsumerEconomyOverlay({
      consumerShare: 1,
      useDemandCurve: true,
      incomeIndexByState: new Map([
        ["US_CA", 1.2],
        ["US_TX", 0.9],
      ]),
      lookups: makeLookups({
        primeRateByCountry: new Map([["US", 7.5]]),
        climateEnergyDemandByState: new Map([
          ["US_CA", 1.0],
          ["US_TX", 1.35],
        ]),
        stateWelfareSpendingByState: new Map([
          ["US_CA", 90_000_000_000],
          ["US_TX", 10_000_000_000],
        ]),
      }),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 2_000_000],
      ]),
      walletCashByWallet: new Map([
        ["hh:US_CA", 180_000],
        ["hh:US_TX", 180_000],
      ]),
      wageIncomeByWallet: new Map([
        ["hh:US_CA", 80_000],
        ["hh:US_TX", 80_000],
      ]),
      priorHouseholdBankDepositByState: { US_CA: 50_000, US_TX: 50_000 },
      centralBankExternalBroadMoneyByCountry: new Map([["US", 1_000_000]]),
      referencePrice: (c) => (c === "vehicles" ? 35_000 : c === "software" ? 4_000 : 100),
    });

    // High-welfare state receives strictly larger state welfare transfer.
    const caWelfare =
      highRate.stateWelfareTransfers.find((t) => t.walletId === "hh:US_CA")?.amount ?? 0;
    const txWelfare =
      highRate.stateWelfareTransfers.find((t) => t.walletId === "hh:US_TX")?.amount ?? 0;
    expect(caWelfare).toBeGreaterThan(txWelfare * 5);

    // Native HouseholdSpecs preserve demand curve and hot-region climate energy multiplier.
    expect(highRate.tieredHouseholdSpecs).toHaveLength(2);
    const caSpec = highRate.tieredHouseholdSpecs.find((s) => s.stateId === "US_CA")!;
    const txSpec = highRate.tieredHouseholdSpecs.find((s) => s.stateId === "US_TX")!;
    expect(caSpec.demandCurve?.incomeIndex).toBe(1.2);
    expect(txSpec.products.find((p) => p.commodity === "energy")!.weight).toBeGreaterThan(
      caSpec.products.find((p) => p.commodity === "energy")!.weight
    );

    // High prime rate -> positive bank deposits tracked in householdBankDepositsAnchor.
    expect(highRate.householdBankDepositsAnchor).toBeGreaterThan(0);
    expect(highRate.householdBankWithdrawalsAnchor).toBe(0);

    // Shadow conservation check passes with residual === 0 when bank deposits are recorded in sinks.
    const openingTotal = 360_000;
    const welfareIn = caWelfare + txWelfare;
    const closingTotal = openingTotal + welfareIn - highRate.householdBankDepositsAnchor;
    const cons = checkConservation({
      openingTotal,
      closingTotal,
      sources: { householdTransfer: welfareIn },
      sinks: { householdBankDeposits: highRate.householdBankDepositsAnchor },
    });
    expect(cons.pass).toBe(true);
    expect(Math.abs(cons.residual)).toBeLessThan(1e-6);

    // Low prime rate (well below US neutral 2.8%) -> withdraws from bank deposits & spends more!
    const lowRate = buildConsumerEconomyOverlay({
      consumerShare: 1,
      useDemandCurve: true,
      lookups: makeLookups({
        primeRateByCountry: new Map([["US", 0.5]]),
        stateWelfareSpendingByState: new Map([
          ["US_CA", 90_000_000_000],
          ["US_TX", 10_000_000_000],
        ]),
      }),
      states,
      householdWallets: wallets,
      activePlantVaByState: new Map([
        ["US_CA", 2_000_000],
        ["US_TX", 2_000_000],
      ]),
      walletCashByWallet: new Map([
        ["hh:US_CA", 90_000],
        ["hh:US_TX", 90_000],
      ]),
      wageIncomeByWallet: new Map([
        ["hh:US_CA", 80_000],
        ["hh:US_TX", 80_000],
      ]),
      priorHouseholdBankDepositByState: { US_CA: 100_000, US_TX: 100_000 },
      centralBankExternalBroadMoneyByCountry: new Map([["US", 1_000_000]]),
      referencePrice: () => 100,
    });
    expect(lowRate.householdBankWithdrawalsAnchor).toBeGreaterThan(0);
    const lowCaSpec = lowRate.tieredHouseholdSpecs.find((s) => s.stateId === "US_CA")!;
    expect(lowCaSpec.spendFraction).toBeGreaterThan(caSpec.spendFraction);

    // Shadow conservation check passes with residual === 0 when bank withdrawals are recorded in sources.
    const withdrawCons = checkConservation({
      openingTotal: 180_000,
      closingTotal: 180_000 + welfareIn + lowRate.householdBankWithdrawalsAnchor,
      sources: {
        householdTransfer: welfareIn,
        householdBankWithdrawals: lowRate.householdBankWithdrawalsAnchor,
      },
      sinks: {},
    });
    expect(withdrawCons.pass).toBe(true);
    expect(Math.abs(withdrawCons.residual)).toBeLessThan(1e-6);
  });
});
