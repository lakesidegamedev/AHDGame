import { wageTaxRegionKey } from "../rules/householdIncidence";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { processSubsidyBudget, SUBSIDY_COST_MULTIPLIER } from "@/lib/turn/subsidyBudgetTurn";

vi.mock("@/lib/appropriations/config", () => ({
  appropriationsStartTurn: vi.fn(() => 1),
}));
import { effectiveByCategory } from "@/lib/appropriations/rules/programFunding";
import { fundedRegionalSpending } from "@/lib/appropriations/rules/regionalSpending";
import { settleRegionalDebt } from "@/lib/budget/rules/regionalDebt";
import { getSubsidyMarginModifier } from "@/lib/subsidies/subsidyEffects";
import { capSubsidyCostToGdp } from "@/lib/politicalEconomy/rules/subsidyReform";
import {
  applyHouseholdTaxAndPensionWiring,
  buildEffectivePublicDemand,
} from "@/lib/politicalEconomy/producerDemandWiring";
import { scaleSpendingPowerTopUpForTaxes } from "@/lib/politicalEconomy/rules/householdIncidence";
import {
  computeAppropriationsLapseSignal,
  computeConsumerShortageGap,
  computeRetailStressApprovalModifier,
  computeShutdownApprovalModifier,
  computeTaxBurdenApprovalModifier,
} from "@/lib/politicalEconomy/rules/politicalAccountability";
import {
  computeInfrastructureLogisticsMultiplier,
  resolveCompetitionScopePolicy,
} from "@/lib/politicalEconomy/rules/retailPolicyBridge";
import { lawTargets } from "@/lib/politicalLegislation/dynamics";
import { householdTransferFunding } from "@/lib/market/producerMarket/publicBuyerRules";
import { costPassThroughMultiplier } from "@/lib/market/costPassThrough";
import {
  resolveSectorWageCostElasticityMultiplier,
  sectorReferenceWorkers,
} from "@/lib/turn/corporation/sectorLabour";
import { computePolicyCostPassThroughFactor } from "@/lib/politicalEconomy/rules/policyPassThrough";
import { calculateFederalRevenue, calculateStateRevenue } from "@/lib/budget/revenue";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { ObjectId } from "mongodb";
import type { CorporateSector } from "@/lib/db/types";
import { applyStockRetailTurn } from "@/lib/stores/rules/stock/liveAdapter";
import type { StoreGood } from "@/lib/stores/rules/stock/types";
import { channelRowReconciles } from "@/lib/stores/rules/stock/channelLedger";
import { stepLogisticsMarket } from "@/lib/stores/rules/stock/logistics";
import { costOfLivingNode } from "@/lib/metricEngine/registry/economic";
import { tfpBasket } from "@/lib/metricEngine/potentialGrowth";
import { computeNationalAveragesFromMetrics } from "@/lib/utils/governmentApprovalBase";
import { computeEconomicReferendum } from "@/lib/elections/engine/economicReferendum";
import { spendingProvider } from "@/lib/metricEngine/spendingProvider";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { Subsidy } from "@/lib/db/types/subsidy";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";

describe("Political Economy V2 end-to-end cross-system integration scenarios", () => {
  it("Scenario 1: high taxes affect projected demand, subsidy limits and approval", () => {
    const fedBudget = {
      _id: "federal",
      countryId: "US",
      gdp: 57_000_000_000_000,
      currencyCode: "USD",
      taxRates: {
        incomeTax: 60,
        incomeTaxMiddle: 60,
        payrollTax: 15,
        salesTax: 10,
        domesticCorporateTax: 0,
      },
      spending: { byCategory: { healthcare: 1_000_000, defense: 800_000 } },
    } as unknown as FederalBudget;

    const householdWallets = new Map([
      ["hh:CA", { accountId: "hh:CA", stateId: "CA", countryId: "US" }],
    ]);
    const wageBill = new Map([["hh:CA", 10_000]]);
    const openingV2 = new Map([["hh:CA", 10_000]]);
    const incomeV2 = new Map([["hh:CA", 10_000]]);
    const stateWeights = new Map([["US", new Map([["CA", 1]])]]);

    const { effectiveTaxRateByWallet } = applyHouseholdTaxAndPensionWiring({
      politicalEconomyV2Enabled: true,
      federalBudgets: [fedBudget],
      politicalEconomyInputs: {
        stateBudgets: [],
        stateIncomeTaxByState: new Map([[wageTaxRegionKey("US", "CA"), 10]]),
        pensionPayoutByCountryAnchor: new Map(),
      },
      householdWallets,
      wageBillByWallet: wageBill,
      householdOpening: openingV2,
      householdIncome: incomeV2,
      stateWeightsByCountry: stateWeights,
    });

    // Net wages drop by actual statutory withholding (effRate = 46%) on planned spendable cash & income
    // so households hold back their real tax liability for settlement close.
    const effRate = effectiveTaxRateByWallet.get("hh:CA") ?? 0;
    expect(effRate).toBeCloseTo(0.46, 6);
    expect(openingV2.get("hh:CA")).toBeCloseTo(5_400, 6);
    expect(incomeV2.get("hh:CA")).toBeCloseTo(5_400, 6);
    expect(wageBill.get("hh:CA")).toBe(10_000);
    // Synthetic spending-power top-up contracts proportionally relative to the 20% baseline wedge.
    expect(scaleSpendingPowerTopUpForTaxes(4_000, effRate)).toBeLessThan(2_800);

    // Normal-tax country (~20% effective rate) keeps full 1.0x spending-power top-up support while
    // reserving its actual statutory withholding for Treasury sweep at close.
    const normalOpening = new Map([["hh:LON", 10_000]]);
    const normalIncome = new Map([["hh:LON", 10_000]]);
    const normalRes = applyHouseholdTaxAndPensionWiring({
      politicalEconomyV2Enabled: true,
      federalBudgets: [
        {
          _id: "UK",
          countryId: "UK",
          taxRates: { incomeTax: 22, incomeTaxMiddle: 22, payrollTax: 14 },
        } as unknown as FederalBudget,
      ],
      politicalEconomyInputs: {
        stateBudgets: [],
        stateIncomeTaxByState: new Map(),
        stateBudgetIdByState: new Map(),
        pensionPayoutByCountryAnchor: new Map(),
      },
      householdWallets: new Map([
        ["hh:LON", { accountId: "hh:LON", stateId: "LON", countryId: "UK" }],
      ]),
      wageBillByWallet: new Map([["hh:LON", 10_000]]),
      householdOpening: normalOpening,
      householdIncome: normalIncome,
      stateWeightsByCountry: new Map([["UK", new Map([["LON", 1]])]]),
    });
    const ukEff = normalRes.effectiveTaxRateByWallet.get("hh:LON") ?? 0;
    expect(normalOpening.get("hh:LON")!).toBeCloseTo(10_000 * (1 - ukEff), 6);
    expect(scaleSpendingPowerTopUpForTaxes(4_000, ukEff)).toBeCloseTo(
      4_000 * ((1 - ukEff) / 0.8),
      4
    );

    // Stacked subsidies totaling 18.9% of GDP are hard-capped at 4% of GDP with reconciled pro-rata fill ratio.
    const cap = capSubsidyCostToGdp({
      rawAnnualCost: 10_820_000_000_000,
      jurisdictionGdp: 57_000_000_000_000,
    });
    expect(cap.capBound).toBe(true);
    expect(cap.cappedAnnualCost).toBeCloseTo(2_280_000_000_000, 0);
    expect(cap.budgetFillRatio).toBeCloseTo(2_280 / 10_820, 3);

    const activeSubsidies = [
      {
        active: true,
        scope: "national",
        countryId: "US",
        scopeType: "economy_wide",
        domesticOnly: false,
      },
      {
        active: true,
        scope: "national",
        countryId: "US",
        scopeType: "sector",
        targetSectorType: "manufacturing",
        domesticOnly: false,
      },
    ] as unknown as Subsidy[];

    // Active plant receives pro-rata capped relief; idle shell firm receives 0.
    const activeMod = getSubsidyMarginModifier(
      activeSubsidies,
      "CA",
      "manufacturing",
      "CA",
      "standard",
      "US",
      "US",
      { politicalEconomyV2Enabled: true, utilizationRatio: 1, budgetFillRatio: cap.budgetFillRatio }
    );
    const idleMod = getSubsidyMarginModifier(
      activeSubsidies,
      "CA",
      "manufacturing",
      "CA",
      "standard",
      "US",
      "US",
      { politicalEconomyV2Enabled: true, utilizationRatio: 0, budgetFillRatio: cap.budgetFillRatio }
    );
    expect(activeMod).toBeCloseTo(15 * cap.budgetFillRatio, 4);
    expect(idleMod).toBe(0);

    // Household tax burden triggers a real political approval hit.
    const taxApproval = computeTaxBurdenApprovalModifier({
      effectiveHouseholdTaxRate: effRate,
      salesTaxRatePct: 10,
    });
    expect(taxApproval).not.toBeNull();
    expect(taxApproval!.effect).toBeLessThan(-4);
  });

  it("Scenario 2 (Government shutdown cascade): 0% appropriation cuts procurement, law delivery, US metrics, and fires service-lapse crisis signal", async () => {
    const turn = 60;
    const startTurn = 1;
    const shutdownBudget = {
      _id: "federal",
      countryId: "US",
      gdp: 24_000 * 1_000_000,
      spending: {
        byCategory: { education: 4_800_000, defense: 9_600_000, welfare: 2_400_000 },
        supplyPrograms: [
          {
            programId: "us.education.schools",
            category: "education",
            annual: 4_800_000,
            protected: false,
          },
          { programId: "us.defense.ops", category: "defense", annual: 9_600_000, protected: false },
          {
            programId: "us.welfare.benefits",
            category: "welfare",
            annual: 2_400_000,
            protected: true,
          },
        ],
      },
      // No active grant for this fiscal period -> shutdown for unprotected discretionary programs.
      legislativeSupply: { revision: 1, grants: [] },
    } as unknown as FederalBudget;

    const supplied = effectiveByCategory(shutdownBudget, turn, startTurn, "national");
    expect(supplied.education).toBe(0);
    expect(supplied.defense).toBe(0);
    expect(supplied.welfare).toBe(2_400_000);

    // Under V2, spendingProvider enforces supply lapse on annual-appropriation US federal budgets too.
    const db = createMockDb();
    const metricsV2 = await spendingProvider(db as unknown as Db, {
      turn,
      politicalEconomyV2Enabled: true,
      states: [{ _id: "CA", countryId: "US", population: 1_000_000 }],
      federalBudgets: [shutdownBudget as never],
      stateBudgets: [],
      regionalBudgets: [],
    });
    expect(metricsV2.perCapitaByRegion.get("CA")?.education).toBe(0);
    expect(metricsV2.perCapitaByRegion.get("CA")?.defense).toBe(0);
    expect(metricsV2.perCapitaByRegion.get("CA")?.social).toBeGreaterThan(0);

    // Defunded statutory law falls to the 15% floor under V2 instead of retaining 100%.
    const levels = new Map([["uk.health.universalCare.primary", 4]]);
    const fundedPts = lawTargets("UK", levels, new Map([["uk.health.universalCare.primary", 1]]), {
      politicalEconomyV2Enabled: true,
    })["health.universalCare"];
    const defundedPts = lawTargets(
      "UK",
      levels,
      new Map([["uk.health.universalCare.primary", 0]]),
      {
        politicalEconomyV2Enabled: true,
      }
    )["health.universalCare"];
    expect(fundedPts).toBeCloseTo(50, 6);
    expect(defundedPts).toBeCloseTo(7.5, 6);

    // Shutdown approval penalty and service-lapse crisis signal activate cleanly.
    expect(
      computeShutdownApprovalModifier({ supplyStatus: "shutdown", turnsInLapse: 3 })?.effect
    ).toBeLessThanOrEqual(-6);
    expect(computeAppropriationsLapseSignal("shutdown")).toBeGreaterThanOrEqual(1.0);
  });

  it("Scenario 3 (Retail V2 policy loop): taxes, safety shrinkage, infrastructure logistics, antitrust scope, and stockout telemetry reconcile end-to-end", () => {
    const baseSector = {
      sectorId: "ret-1",
      corporationId: "corp-1",
      stateId: "CA",
      strategyId: "standard",
      capacityUnits: 500,
      ownerDistinctSectorTypes: 6, // multi-sector conglomerate
      retailConfig: {
        range: ["food", "consumer_goods", "electronics"] as StoreGood[],
        pricingMode: "manual" as const,
        basis: "replacement_cost" as const,
        blanketMarkup: 0.2,
      },
      retailStockState: {
        worldEpoch: "e1",
        turn: 1,
        shelves: {
          food: { units: 800, averageCost: 10 },
          consumer_goods: { units: 400, averageCost: 20 },
          electronics: { units: 200, averageCost: 50 },
        },
        expectedSales: { food: 400, consumer_goods: 200, electronics: 100 },
        referenceWholesale: { food: 10, consumer_goods: 20, electronics: 50 },
        lastOrder: {},
        memory: {},
      },
    };

    const run = (opts: {
      salesTax: number;
      safety: number;
      infra: number;
      antitrustLevel: number;
      stockUnits?: number;
    }) => {
      const infraMult = computeInfrastructureLogisticsMultiplier(opts.infra);
      const logistics = stepLogisticsMarket({
        state: { capacityUnits: 1_000, price: 1 },
        retailFreightUnits: 900,
        config: { nonRetailDemandUnits: 200, infrastructureMultiplier: infraMult },
      });
      const sector =
        opts.stockUnits !== undefined
          ? {
              ...baseSector,
              retailStockState: {
                ...baseSector.retailStockState,
                shelves: {
                  food: { units: opts.stockUnits, averageCost: 10 },
                  consumer_goods: { units: opts.stockUnits, averageCost: 20 },
                  electronics: { units: opts.stockUnits, averageCost: 50 },
                },
              },
            }
          : baseSector;

      return {
        logistics,
        retail: applyStockRetailTurn({
          worldEpoch: "e1",
          turn: 2,
          stateIds: ["CA"],
          sectors: [sector],
          budgets: { CA: { food: 6_000, consumer_goods: 4_000, electronics: 3_000 } },
          wholesale: { food: 10, consumer_goods: 20, electronics: 50 },
          inputPrices: { freight: logistics.price, energy: 1, real_estate_services: 1 },
          inputAvailability: { freight: logistics.availability },
          suppliers: [
            {
              id: "sup-f",
              name: "Farm",
              ownerId: "p1",
              good: "food",
              outputUnits: 1_000,
              askPrice: 10,
              unitCost: 7,
              sellToRetailPool: true,
            },
            {
              id: "sup-c",
              name: "Factory",
              ownerId: "p2",
              good: "consumer_goods",
              outputUnits: 1_000,
              askPrice: 20,
              unitCost: 14,
              sellToRetailPool: true,
            },
            {
              id: "sup-e",
              name: "Tech",
              ownerId: "p3",
              good: "electronics",
              outputUnits: 1_000,
              askPrice: 50,
              unitCost: 35,
              sellToRetailPool: true,
            },
          ],
          contracts: [],
          config: { retailV2Enabled: true, politicalEconomyV2Enabled: true },
          policy: {
            salesTaxRateByState: { CA: opts.salesTax },
            exciseRateByGood: { electronics: 0.05 },
            safetyScoreByState: { CA: opts.safety },
            scopePolicy: resolveCompetitionScopePolicy(opts.antitrustLevel, 70),
          },
        }),
      };
    };

    const lowTaxSafe = run({ salesTax: 0.0, safety: 85, infra: 85, antitrustLevel: 0 });
    const highTaxUnsafe = run({ salesTax: 0.2, safety: 15, infra: 15, antitrustLevel: 4 });
    const stockoutCrunch = run({
      salesTax: 0.12,
      safety: 40,
      infra: 30,
      antitrustLevel: 2,
      stockUnits: 5,
    });

    // Strict channel-row budget reconciliation holds even with checkout taxes.
    expect(highTaxUnsafe.retail.reconciled).toBe(true);
    for (const ch of highTaxUnsafe.retail.channels) {
      expect(channelRowReconciles(ch)).toBe(true);
    }
    expect(highTaxUnsafe.retail.affordabilityByState.CA.taxCollected).toBeGreaterThan(0);
    // Higher checkout taxes raise consumer weighted price ratio and cut physical units bought.
    expect(highTaxUnsafe.retail.affordabilityByState.CA.weightedPriceRatio).toBeGreaterThan(
      lowTaxSafe.retail.affordabilityByState.CA.weightedPriceRatio
    );
    // Unsafe state suffers higher spoilage/shrinkage write-off; strict antitrust raises conglomerate scope surcharge.
    expect(highTaxUnsafe.retail.ledgerBySectorId["ret-1"].spoilageWriteOff).toBeGreaterThan(
      lowTaxSafe.retail.ledgerBySectorId["ret-1"].spoilageWriteOff
    );
    expect(highTaxUnsafe.retail.ledgerBySectorId["ret-1"].scopeAdjustment).toBeGreaterThan(
      lowTaxSafe.retail.ledgerBySectorId["ret-1"].scopeAdjustment
    );
    // Crumbling infrastructure constrains retail logistics availability.
    expect(highTaxUnsafe.logistics.availability).toBeLessThan(lowTaxSafe.logistics.availability);

    // Stockout crunch propagates into real costOfLiving, retail approval penalty, and crisis detector threshold.
    const crunchAff = stockoutCrunch.retail.affordabilityByState.CA;
    expect(crunchAff.stockoutRate).toBeGreaterThan(0.5);
    const colV2 = costOfLivingNode.compute!({
      countryId: "US",
      current: { "population.urbanizationRate": 55 },
      prev: { "social.housingPressure": 70 },
      prevSimBaseline: {},
      spending: {},
      policyValue: 100,
      providers: {
        fiscalTradeInputs: {
          tariff: 0,
          foreignCorporateTax: 0,
          forexStrength: 0,
          ftaPartnerCount: 0,
          blocMember: false,
          inflationRate: 6,
          politicalEconomyV2Enabled: true,
        },
        retailAffordability: crunchAff,
      },
    });
    expect(colV2).toBeGreaterThan(115);
    expect(
      computeRetailStressApprovalModifier({
        stockoutRate: crunchAff.stockoutRate,
        retailCostOfLivingIndex: crunchAff.retailCostOfLivingIndex,
        shortageKeptShare: crunchAff.shortageKeptShare,
      })?.effect
    ).toBeLessThan(-4);
    expect(
      computeConsumerShortageGap({
        stockoutRate: crunchAff.stockoutRate,
        shortageKeptShare: crunchAff.shortageKeptShare,
        retailCostOfLivingIndex: crunchAff.retailCostOfLivingIndex,
      })
    ).toBeGreaterThanOrEqual(25);
  });

  it("Scenario 4 (State budgets, debt ceilings, and population-weighted approval): state procurement, transfers, debt spreads, and non-US regionalBudgets work end-to-end", () => {
    const fed = {
      _id: "federal",
      countryId: "US",
      currencyCode: "USD",
      spending: { byCategory: { healthcare: 48_000 } },
    } as unknown as FederalBudget;
    const stateBudgets = [
      {
        _id: "CA",
        countryId: "US",
        spending: { byCategory: { healthcare: 24_000, welfare: 4_800 } },
      },
    ];
    const demand = buildEffectivePublicDemand({
      federalBudgets: [fed],
      politicalEconomyInputs: {
        stateBudgets: stateBudgets as never,
        stateIncomeTaxByState: new Map(),
        pensionPayoutByCountryAnchor: new Map(),
      },
      politicalEconomyV2Enabled: true,
      turn: 10,
      turnsPerYear: 48,
      eraYear: 2027,
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      resolveCountryCurrencyCode: () => "USD",
      stateWeightsByCountry: new Map([
        [
          "US",
          new Map([
            ["CA", 1],
            ["WY", 1],
          ]),
        ],
      ]),
      resolvePlantShare: () => 1,
      governmentRows: [
        {
          category: "healthcare",
          commodity: "healthcare_services",
          rate: 0.015,
          plantSliceFraction: 0.5,
        },
      ],
      shadowBook: (book) => book,
    });
    // CA state healthcare procurement lands strictly in state:CA (exceeding WY).
    const caLine = demand.baseFunding[0].lines.find((l) => l.book === "state:CA")!;
    const wyLine = demand.baseFunding[0].lines.find((l) => l.book === "state:WY")!;
    expect(caLine.amountLocal).toBeGreaterThan(wyLine.amountLocal);

    // State welfare transfers route exclusively to CA's household wallet, not WY's.
    const transfers = householdTransferFunding(
      demand.transferBudgets,
      [
        { accountId: "hh:CA", countryId: "US", stateId: "CA" },
        { accountId: "hh:WY", countryId: "US", stateId: "WY" },
      ],
      new Map([
        [
          "US",
          new Map([
            ["CA", 1],
            ["WY", 1],
          ]),
        ],
      ]),
      new Map([["US", 1]]),
      48
    );
    const caTransfer = transfers
      .filter((t) => t.walletId === "hh:CA")
      .reduce((s, t) => s + t.amount, 0);
    const wyTransfer = transfers
      .filter((t) => t.walletId === "hh:WY")
      .reduce((s, t) => s + t.amount, 0);
    expect(caTransfer).toBeCloseTo(100, 6);
    expect(wyTransfer).toBe(0);

    // Pre-appropriations regionalBudgets (DE/UK/CN/JP) are no longer dropped to empty.
    const deRegions = fundedRegionalSpending(
      [],
      [
        {
          _id: "BY",
          countryId: "DE",
          programSettlements: {
            schools: {
              legislationTypeId: "schools",
              policyOptionId: "open",
              authorizedCost: 1_000,
              budgetCategory: "education",
            },
          },
        },
      ],
      10,
      null
    );
    expect(deRegions.get("BY")?.education).toBe(1_000);

    // State debt enforces risk-priced interest rate and statutory 45% GDP borrowing ceiling.
    const stressed = settleRegionalDebt({
      previous: {
        principal: 440,
        cash: 0,
        annualInterest: 22,
        interestRate: 0.05,
        lastSettledTurn: 9,
        borrowed: 0,
        repaid: 0,
        interestPaid: 0,
      },
      openingCash: 0,
      annualRevenue: 100,
      annualPrimarySpending: 1_500,
      turn: 10,
      turnsPerYear: 48,
      stateAnnualGdp: 1_000,
      politicalEconomyV2Enabled: true,
    });
    expect(stressed.interestRate).toBeGreaterThan(0.11);
    expect(stressed.principal).toBeLessThanOrEqual(450 + 1e-6);
    expect(stressed.unfundedShortfall).toBeGreaterThan(0);

    // Population-weighted state approval averages weight CA (39M) over WY (0.6M).
    const weightedAvg = computeNationalAveragesFromMetrics(
      [
        { _id: "CA", economic: { unemploymentRate: { value: 4 } } },
        { _id: "WY", economic: { unemploymentRate: { value: 14 } } },
      ] as unknown as StateMetrics[],
      new Map([
        ["CA", 39_000_000],
        ["WY", 600_000],
      ])
    );
    expect(weightedAvg.economic.unemploymentRate).toBeLessThan(4.5);
  });

  it("Scenario 5 (Circular flow, cost pass-through, labor elasticity & negative institutional TFP): pension recycling and institutional collapse propagate accurately", () => {
    // Private pension payouts recycle back into retiree household wallets.
    const opening = new Map([["hh:NY", 100]]);
    const income = new Map([["hh:NY", 100]]);
    applyHouseholdTaxAndPensionWiring({
      politicalEconomyV2Enabled: true,
      federalBudgets: [
        { countryId: "US", taxRates: { incomeTax: 0, payrollTax: 0 } } as unknown as FederalBudget,
      ],
      politicalEconomyInputs: {
        stateBudgets: [],
        stateIncomeTaxByState: new Map(),
        pensionPayoutByCountryAnchor: new Map([["US", 250]]),
      },
      householdWallets: new Map([
        ["hh:NY", { accountId: "hh:NY", stateId: "NY", countryId: "US" }],
      ]),
      wageBillByWallet: new Map([["hh:NY", 100]]),
      householdOpening: opening,
      householdIncome: income,
      stateWeightsByCountry: new Map([["US", new Map([["NY", 1]])]]),
    });
    expect(opening.get("hh:NY")).toBeCloseTo(350, 6);
    expect(income.get("hh:NY")).toBeCloseTo(350, 6);

    // Policy cost factor passes tariffs/excises into commodity price floors.
    const basePassThrough = costPassThroughMultiplier("food", new Map());
    const tariffPassThrough = costPassThroughMultiplier("food", new Map(), 1.25);
    expect(tariffPassThrough).toBeGreaterThan(basePassThrough);

    // Wage elasticity reduces desired workers under extreme wage cost spikes.
    const baseWorkers = sectorReferenceWorkers({
      revenue: 50_000,
      stateId: "NY",
      rawWorkforceSkillByState: new Map([["NY", 60]]),
      politicalBoard: undefined,
    });
    const elasticWorkers = sectorReferenceWorkers({
      revenue: 50_000,
      stateId: "NY",
      rawWorkforceSkillByState: new Map([["NY", 60]]),
      politicalBoard: undefined,
      wageCostElasticityMultiplier: 0.75,
    });
    expect(elasticWorkers).toBeLessThan(baseWorkers);

    // Institutional collapse produces negative TFP under V2 (floored at -0.8).
    const collapsedTfp = tfpBasket({
      rdIntensity: 0.5,
      workforceSkill: 20,
      transportEfficiency: 15,
      broadbandAccess: 20,
      powerGridReliability: 97,
      urbanizationRate: 25,
      healthScore: 10,
      ruleOfLawScore: 5,
      safetyScore: 10,
      inequalityScore: 10,
      politicalEconomyV2Enabled: true,
    });
    expect(collapsedTfp).toBeLessThan(0);
    expect(collapsedTfp).toBeGreaterThanOrEqual(-0.8);

    // Economic referendum reflects stronger real-income pocketbook salience under V2.
    const refV1 = computeEconomicReferendum(
      { unemploymentRate: 6, povertyRate: 20, inflationRate: 2, realIncomeTrendPct: -8 },
      1
    );
    const refV2 = computeEconomicReferendum(
      {
        unemploymentRate: 6,
        povertyRate: 20,
        inflationRate: 2,
        realIncomeTrendPct: -8,
        politicalEconomyV2Enabled: true,
      },
      1
    );
    expect(refV2.sharePts).toBeLessThan(refV1.sharePts);
  });

  it("Scenario 6 (Strict flag-off parity): politicalEconomyV2Enabled=false preserves exact legacy outputs", () => {
    // 1. Household tax & pension wiring is a strict no-op when flag is off.
    const opening = new Map([["hh:CA", 10_000]]);
    const income = new Map([["hh:CA", 10_000]]);
    const res = applyHouseholdTaxAndPensionWiring({
      politicalEconomyV2Enabled: false,
      federalBudgets: [
        {
          countryId: "US",
          taxRates: { incomeTax: 60, payrollTax: 15 },
        } as unknown as FederalBudget,
      ],
      politicalEconomyInputs: {
        stateBudgets: [],
        stateIncomeTaxByState: new Map([[wageTaxRegionKey("US", "CA"), 10]]),
        pensionPayoutByCountryAnchor: new Map([["US", 500]]),
      },
      householdWallets: new Map([
        ["hh:CA", { accountId: "hh:CA", stateId: "CA", countryId: "US" }],
      ]),
      wageBillByWallet: new Map([["hh:CA", 10_000]]),
      householdOpening: opening,
      householdIncome: income,
      stateWeightsByCountry: new Map([["US", new Map([["CA", 1]])]]),
    });
    expect(opening.get("hh:CA")).toBe(10_000);
    expect(res.effectiveTaxRateByWallet.size).toBe(0);

    // 2. State debt keeps legacy flat 5% unlimited borrowing when flag is off.
    const legacyDebt = settleRegionalDebt({
      openingCash: 0,
      annualRevenue: 0,
      annualPrimarySpending: 48_000,
      turn: 10,
      turnsPerYear: 48,
      stateAnnualGdp: 1_000,
      politicalEconomyV2Enabled: false,
    });
    expect(legacyDebt.interestRate).toBe(0.05);
    expect(legacyDebt.unfundedShortfall).toBeUndefined();

    // 3. costOfLiving keeps pure urbanization formula when flag is off.
    const colV1 = costOfLivingNode.compute!({
      countryId: "US",
      current: { "population.urbanizationRate": 75 },
      prev: {},
      prevSimBaseline: {},
      spending: {},
      policyValue: 100,
      providers: {
        fiscalTradeInputs: {
          tariff: 0,
          foreignCorporateTax: 0,
          forexStrength: 0,
          ftaPartnerCount: 0,
          blocMember: false,
          inflationRate: 15,
          politicalEconomyV2Enabled: false,
        },
        retailAffordability: { retailCostOfLivingIndex: 180 },
      },
    });
    expect(colV1).toBeCloseTo(100 + (75 - 55) * 0.3, 9);

    // 4. TFP keeps legacy 0.2 floor when flag is off.
    const tfpV1 = tfpBasket({
      rdIntensity: 0.5,
      workforceSkill: 20,
      transportEfficiency: 15,
      broadbandAccess: 20,
      powerGridReliability: 97,
      urbanizationRate: 25,
      ruleOfLawScore: 0,
      politicalEconomyV2Enabled: false,
    });
    expect(tfpV1).toBe(0.2);
  });

  it("Scenario 7 (Wiring reconciliation): Retail V2 sales-tax netting, subsidyBudgetFillRatio persistence, policyCostFactor, and wage-cost headcount elasticity", async () => {
    // 1. Retail V2 sales-tax receipts net cleanly against taxableSales with zero double-counting.
    const { db, memory } = createTransactionalMemoryDb();
    const corpId = new ObjectId();
    memory.seed("gameConfig", [{ _id: "default", politicalEconomyV2Enabled: true }]);
    memory.seed("countryGameStates", [{ _id: "US", status: "active" }]);
    memory.seed("exchangeRates", [{ _id: "USD", currencyCode: "USD", rate: 1 }]);
    memory.seed("enactedLaws", []);
    memory.seed("federalBudget", [
      {
        _id: "federal",
        countryId: "US",
        gdp: 10_000,
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 20,
          foreignCorporateTax: 20,
          payrollTax: 10,
          tariffs: 5,
          salesTax: 10,
        },
        taxBases: {
          taxableIncome: 5_000,
          domesticCorporateProfits: 1_000,
          foreignCorporateProfits: 500,
          wagesAndSalaries: 4_000,
          importValue: 1_000,
          taxableSales: 4_800,
        },
        retailSalesTaxReceiptsLocal: {
          receiptsLocal: 12,
          coveredBaseLocal: 100,
          taxableBaseLocal: 100,
          turn: 20,
        },
        revenue: { total: 5_000, other: 0 },
        spending: { byCategory: {}, total: 0 },
        surplus: 5_000,
      },
    ]);
    memory.seed("stateBudgets", [
      {
        _id: "CA",
        stateId: "CA",
        countryId: "US",
        stateGdp: 2_000,
        taxRates: {
          incomeTax: 5,
          salesTax: 6,
          domesticCorporateTax: 5,
          foreignCorporateTax: 5,
          propertyTax: 1,
        },
        taxBases: {
          taxableIncome: 1_000,
          taxableSales: 1_000,
          domesticCorporateProfits: 200,
          foreignCorporateProfits: 100,
          propertyValue: 500,
        },
        retailSalesTaxReceiptsLocal: {
          receiptsLocal: 2,
          coveredBaseLocal: 10,
          taxableBaseLocal: 10,
          turn: 20,
        },
        revenue: { total: 1_000, other: 0 },
        spending: { byCategory: {}, total: 0 },
        surplus: 1_000,
      },
    ]);
    const fedRev = await calculateFederalRevenue(
      db,
      {
        incomeTax: 20,
        domesticCorporateTax: 20,
        foreignCorporateTax: 20,
        payrollTax: 10,
        tariffs: 5,
        salesTax: 10,
      },
      "federal"
    );
    // Annualized covered base = 100 * TURNS_PER_YEAR = 4,800 (entire proxy base covered),
    // so salesTax equals exact annualized real Retail V2 receipts = 12 * TURNS_PER_YEAR.
    expect(fedRev.salesTax).toBeCloseTo(12 * TURNS_PER_YEAR, 6);

    const stateRev = await calculateStateRevenue(
      db,
      "CA",
      "US",
      {
        incomeTax: 5,
        salesTax: 6,
        domesticCorporateTax: 5,
        foreignCorporateTax: 5,
        propertyTax: 1,
      },
      0
    );
    // Annualized state covered base = 10 * 48 = 480; remaining proxy = 520 * 6% = 31.2; real = 2 * 48 = 96.
    expect(stateRev.salesTax).toBeCloseTo(
      (1_000 - 10 * TURNS_PER_YEAR) * 0.06 + 2 * TURNS_PER_YEAR,
      6
    );

    // 2. processSubsidyBudget caps raw subsidy outlays at 4% of GDP AND persists the true
    // pre-cap subsidyBudgetFillRatio so marginStack does not double-cap back to 1.0.
    memory.seed("subsidies", [
      {
        _id: new ObjectId(),
        countryId: "US",
        scope: "national",
        scopeType: "economy_wide",
        domesticOnly: false,
        active: true,
      },
    ]);
    memory.seed("corporations", [{ _id: corpId, countryId: "US", headquartersState: "CA" }]);
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        corporationId: corpId,
        countryId: "US",
        stateId: "CA",
        sectorType: "technology",
        // Raw annual subsidy cost = revenue * TURNS_PER_YEAR * SUBSIDY_COST_MULTIPLIER
        // Set revenue so raw annual cost = 2,000 (20% of 10,000 GDP) -> cap = 400 (4% GDP), fill = 0.2.
        revenue: 2_000 / (TURNS_PER_YEAR * SUBSIDY_COST_MULTIPLIER),
      },
    ]);
    const updatedBudgets = await processSubsidyBudget(db);
    expect(updatedBudgets).toBeGreaterThanOrEqual(1);
    const updatedFed = await db
      .collection<FederalBudget>("federalBudget")
      .findOne({ _id: "federal" });
    expect(updatedFed?.spending?.byCategory?.sectorSubsidies).toBeCloseTo(400, 4);
    expect(updatedFed?.subsidyBudgetFillRatio).toBeCloseTo(0.2, 4);

    // 3. High tariffs/excises raise global policyCostFactor and lift commodity pass-through multiplier.
    const baselinePolicyFactor = computePolicyCostPassThroughFactor([
      { gdpAnchor: 50_000, tariffRatePct: 5, exciseDutyRatePct: 0, carbonTaxRatePct: 0 },
    ]);
    const tariffWallFactor = computePolicyCostPassThroughFactor([
      { gdpAnchor: 50_000, tariffRatePct: 45, exciseDutyRatePct: 12, carbonTaxRatePct: 8 },
    ]);
    expect(baselinePolicyFactor).toBe(1);
    expect(costPassThroughMultiplier("vehicles", new Map(), tariffWallFactor)).toBeGreaterThan(
      costPassThroughMultiplier("vehicles", new Map(), baselinePolicyFactor)
    );

    // 3. Wage-cost elasticity lowers desired headcount under high wage/union cost only when V2 is on.
    const mockSector = {
      _id: new ObjectId(),
      sectorType: "manufacturing",
      stateId: "CA",
      wageLevel: 1.5,
      unionization: 80,
    } as unknown as CorporateSector;
    const labourCtx = {
      wagesEnabled: true,
      unionsEnabled: true,
      fullEnabled: true,
      minWageRatioByCountry: new Map([["US", 0.7]]),
    };
    const v1Mult = resolveSectorWageCostElasticityMultiplier({
      politicalEconomyV2Enabled: false,
      labour: labourCtx,
      sector: mockSector,
      sectorCountryId: "US",
      techLaborCostMultiplier: 1,
      employerWageCostMultiplier: 1,
    });
    const v2Mult = resolveSectorWageCostElasticityMultiplier({
      politicalEconomyV2Enabled: true,
      labour: labourCtx,
      sector: mockSector,
      sectorCountryId: "US",
      techLaborCostMultiplier: 1,
      employerWageCostMultiplier: 1,
    });
    expect(v1Mult).toBe(1);
    expect(v2Mult).toBeLessThan(0.95);
    expect(
      sectorReferenceWorkers({
        revenue: 1_000_000,
        stateId: "CA",
        rawWorkforceSkillByState: new Map([["CA", 60]]),
        politicalBoard: undefined,
        wageCostElasticityMultiplier: v2Mult,
      })
    ).toBeLessThan(
      sectorReferenceWorkers({
        revenue: 1_000_000,
        stateId: "CA",
        rawWorkforceSkillByState: new Map([["CA", 60]]),
        politicalBoard: undefined,
        wageCostElasticityMultiplier: v1Mult,
      })
    );
  });
});
