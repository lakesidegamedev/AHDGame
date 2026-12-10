import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { FISCAL_SCALE_STAGE } from "@/lib/budget/rules/fiscalScale";
import { COMMODITY_BASE_PRICES } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import { CONSUMER_ECONOMY_BASKET } from "@/lib/market/producerMarket/consumerEconomyRules";
import {
  PRODUCER_ACCOUNTS,
  producerMoveLedgerLegs,
  statePublicFundingMoves,
  statePublicReturnMoves,
  type StateBudgetCashSource,
} from "@/lib/market/producerMarket/liveFundingRules";
import { publicBuyerFunding } from "@/lib/market/producerMarket/publicBuyerRules";
import {
  applyMobilityWeightsToProducts,
  extractTransportFundingIndexes,
} from "@/lib/market/producerMarket/rules/mobilityDemand";
import { shadowBook } from "@/lib/market/producerMarket/shadowCarryRules";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { runFundedProducerTurn } from "./fundedProducerTurn";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import { producerStageEnv } from "./producerStageEnv";
import { producerWalletId } from "./producerWallets";
import {
  PRIMARY_TRANSPORT_LAW_IDS,
  buildPublicTransitOverlay,
  loadEnactedTransportPolicyLevels,
  loadPublicTransitOverlay,
  planStatePublicFundingMoves,
  prefetchPublicTransitReads,
  loadStatePublicFundingBudgets,
  stateBudgetKey,
} from "./publicTransitDemand";
import type { CorporationLookups } from "./types";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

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

  it("uses prefetched policies and claims while still reading live budget cash", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("statePolicies", [
      {
        scope: "national",
        countryId: "US",
        stateId: "federal",
        legislationTypeId: "us.infrastructure.transit.primary",
        policyOptionIndex: 3,
      },
    ]);
    const budgets = memory.seed("stateBudgets", [
      { _id: "US_CA", countryId: "US", balance: 500 },
      { _id: "US_NY", countryId: "US", balance: 700 },
    ]);
    const input = {
      worldEpoch: "world",
      turn: 8,
      funding: [],
      lookups: stubLookups({
        stateTransportSpendingByState: new Map([
          ["US_CA", 1_000_000_000],
          ["US_NY", 1_000_000_000],
        ]),
      }),
      states: [
        { _id: "US_CA", countryId: "US", gdp: 1000, population: 100 },
        { _id: "US_NY", countryId: "US", gdp: 1000, population: 100 },
      ],
      plantShareByCountry: new Map([["US", 1]]),
    };
    const overlay = await loadPublicTransitOverlay(db, input);
    const { moves } = planStatePublicFundingMoves({
      ...input,
      stateTransportFunding: overlay.stateTransportFunding,
      statePublicBudgets: overlay.statePublicBudgets,
      countryCurrency: new Map([["US", "USD"]]),
      rateOf: () => 1,
      statePublicWallet: (country, state) => `wallet:${country}:${state}`,
    });
    const [claimedMove] = moves;
    expect(claimedMove).toBeDefined();
    memory.seed("bankMoneyMoves", [
      {
        _id: claimedMove.key,
        kind: claimedMove.kind,
        legs: claimedMove.legs,
        ...claimedMove.record,
      },
    ]);

    const prefetched = await prefetchPublicTransitReads(db, "world", 8);
    await budgets.updateOne({ _id: "US_CA" }, { $set: { balance: 0 } });
    await budgets.updateOne({ _id: "US_NY" }, { $set: { balance: 300 } });
    const direct = await loadPublicTransitOverlay(db, input);
    const policyRead = vi.spyOn(memory.collection("statePolicies"), "find");
    const journalRead = vi.spyOn(memory.collection("bankMoneyMoves"), "find");
    const cached = await loadPublicTransitOverlay(db, { ...input, prefetched });

    expect(cached).toEqual(direct);
    expect(cached.claimedStatePublicFunding).toHaveLength(1);
    expect(cached.claimedStatePublicFunding[0].replay?.key).toBe(claimedMove.key);
    expect(cached.statePublicBudgets.get("US:US_CA")?.cashLocal).toBe(500);
    expect(cached.statePublicBudgets.get("US:US_NY")?.cashLocal).toBe(300);
    expect(policyRead).not.toHaveBeenCalled();
    expect(journalRead).not.toHaveBeenCalled();
  });

  it("resolves canonical regionalBudgets.financing.cash before stateBudgets.balance per (countryId, stateId)", async () => {
    const memory = createInMemoryDb();
    memory.seed("regionalBudgets", [
      { _id: "HB", countryId: "DE", financing: { cash: 420 } },
      { _id: "US_TX", countryId: "US", financing: { cash: 900 } },
    ]);
    memory.seed("stateBudgets", [
      { _id: "HB_DE", stateId: "HB", countryId: "DE", balance: 9_999 }, // superseded by regionalBudgets
      { _id: "HB_CN", stateId: "HB", countryId: "CN", balance: 150 },
      { _id: "US_NY", stateId: "US_NY", countryId: "US", balance: 750 },
      { _id: "US_TX", stateId: "US_TX", countryId: "US", balance: 8_888 }, // superseded by regionalBudgets
    ]);

    const loaded = await loadStatePublicFundingBudgets(memory as unknown as Db, [
      { countryId: "DE", stateId: "HB" },
      { countryId: "CN", stateId: "HB" },
      { countryId: "US", stateId: "US_NY" },
      { countryId: "US", stateId: "US_TX" },
    ]);

    expect(loaded.get(stateBudgetKey("DE", "HB"))).toEqual({
      collection: "regionalBudgets",
      budgetId: "HB",
      path: "financing.cash",
      countryId: "DE",
      stateId: "HB",
      cashLocal: 420,
    });
    expect(loaded.get(stateBudgetKey("CN", "HB"))).toEqual({
      collection: "stateBudgets",
      budgetId: "HB_CN",
      path: "balance",
      countryId: "CN",
      stateId: "HB",
      cashLocal: 150,
    });
    expect(loaded.get(stateBudgetKey("US", "US_NY"))).toEqual({
      collection: "stateBudgets",
      budgetId: "US_NY",
      path: "balance",
      countryId: "US",
      stateId: "US_NY",
      cashLocal: 750,
    });
    expect(loaded.get(stateBudgetKey("US", "US_TX"))).toEqual({
      collection: "regionalBudgets",
      budgetId: "US_TX",
      path: "financing.cash",
      countryId: "US",
      stateId: "US_TX",
      cashLocal: 900,
    });
  });

  it("reads politicalBoardByState for v2 countries, falls back to stateMetricsByState, and separates state transport budgets from federal funding", () => {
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

    const stateBudgets = new Map<string, StateBudgetCashSource>([
      [
        stateBudgetKey("US", "US_NY"),
        {
          collection: "stateBudgets",
          budgetId: "US_NY",
          path: "balance",
          countryId: "US",
          stateId: "US_NY",
          cashLocal: 50_000_000,
        },
      ],
      // US_TX is broke -> omitted from stateTransportFunding.
      [
        stateBudgetKey("US", "US_TX"),
        {
          collection: "stateBudgets",
          budgetId: "US_TX",
          path: "balance",
          countryId: "US",
          stateId: "US_TX",
          cashLocal: 0,
        },
      ],
    ]);

    const overlay = buildPublicTransitOverlay({
      funding: base,
      lookups,
      states: [
        { _id: "US_NY", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
        { _id: "US_TX", countryId: "US", gdp: 2_000_000, population: 20_000_000 },
      ],
      plantShareByCountry: new Map([["US", 0.01]]),
      enactedPolicies: extractTransportFundingIndexes([]),
      statePublicBudgets: stateBudgets,
    });

    const nyW = overlay.householdWeightsByState.get("US_NY")!;
    const txW = overlay.householdWeightsByState.get("US_TX")!;
    expect(nyW.freightWeight).toBeGreaterThan(txW.freightWeight * 3);
    expect(txW.vehiclesWeight).toBeGreaterThan(nyW.vehiclesWeight * 1.8);
    // State transport lines use state funding, preserving the federal total.
    expect(overlay.funding[0].fundingLocal).toBeCloseTo(base[0].fundingLocal, 6);
    expect(overlay.funding[0].byBudgetLine.some((row) => row.category.startsWith("state_"))).toBe(
      false
    );
    // Only funded state US_NY appears in stateTransportFunding; broke US_TX is omitted.
    expect(overlay.stateTransportFunding.map((s) => s.stateId)).toEqual(["US_NY"]);
    expect(overlay.stateTransportFunding[0].fundingAnchor).toBeCloseTo(
      (40_000_000_000 / 48) * 0.01,
      4
    );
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

  it("leaves a sub-half-cent state transport residue in the buyer wallet", () => {
    const remainder = 3.391178324818611e-7;
    const returned = {
      countryId: "US",
      stateId: "MO",
      walletId: "state-public-wallet",
      collection: "stateBudgets" as const,
      budgetId: "MO",
      path: "balance" as const,
      currencyCode: "USD" as const,
      localPerAnchor: 1,
    };
    expect(statePublicReturnMoves("world", 538, [{ ...returned, amountLocal: remainder }])).toEqual(
      []
    );
    const [later] = statePublicReturnMoves("world", 539, [
      { ...returned, amountLocal: 20 + remainder },
    ]);
    expect(later.legs.map((leg) => leg.amount)).toEqual([20 + remainder, 20 + remainder]);
  });

  it("emits balanced shadow-ledger legs for stateBudgets and regionalBudgets funding and return moves", () => {
    const wallet = producerWalletId("world", {
      kind: "publicBuyer",
      countryId: "US",
      stateId: "US_NY",
      currency: "USD",
    });
    const [fundMove] = statePublicFundingMoves("world", 5, [
      {
        countryId: "US",
        stateId: "US_NY",
        walletId: wallet,
        collection: "stateBudgets",
        budgetId: "US_NY",
        path: "balance",
        amountLocal: 1000,
        currencyCode: "USD",
        localPerAnchor: 2,
      },
    ]);
    const [returnMove] = statePublicReturnMoves("world", 5, [
      {
        countryId: "US",
        stateId: "US_TX",
        walletId: wallet,
        collection: "regionalBudgets",
        budgetId: "US_TX",
        path: "financing.cash",
        amountLocal: 400,
        currencyCode: "USD",
        localPerAnchor: 2,
      },
    ]);
    const fundLegs = producerMoveLedgerLegs(fundMove)!;
    const returnLegs = producerMoveLedgerLegs(returnMove)!;
    expect(fundLegs).toHaveLength(2);
    expect(returnLegs).toHaveLength(2);
    expect(fundLegs.reduce((s, l) => s + l.anchorAmount, 0)).toBeCloseTo(0, 9);
    expect(returnLegs.reduce((s, l) => s + l.anchorAmount, 0)).toBeCloseTo(0, 9);
    expect(fundLegs.find((l) => l.role === "primary")?.amount).toBe(1000);
    expect(returnLegs.find((l) => l.role === "primary")?.amount).toBe(-400);
  });
});

describe("funded producer turn state transport budget isolation", () => {
  const WORLD_EPOCH = "transit-funding-world";
  const TURN = 1;
  const FX_RATE = 2; // 2 USD local per 1 anchor

  async function runScenario(options: {
    fiscalScaleStage: number;
    stateTransportSpending: Record<string, number>;
    nyBalanceLocal: number;
    txRegionalCashLocal: number;
    caBalanceLocal: number;
    failAfterFunding?: boolean;
  }) {
    const memory = createInMemoryDb();
    const logisticsCorp = makeCorporation({
      countryId: "US",
      liquidCapital: 10_000_000,
      liquidCurrencyCode: "USD",
      ceoType: "npp",
      producerPayables: { worldEpoch: WORLD_EPOCH, turn: 0, claims: [] },
    });
    const freightSector = {
      _id: new ObjectId(),
      corporationId: logisticsCorp._id,
      countryId: "US",
      stateId: "US_NY",
      sectorType: "logistics" as const,
      strategyId: "freight_only",
      capitalStock: (500_000 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
      capacityBookAnchor: 500_000,
      buildQueue: [],
      producerCapacity: { worldEpoch: WORLD_EPOCH, turn: 0 },
      producerInventory: {
        worldEpoch: WORLD_EPOCH,
        turn: 0,
        inputStock: [],
        outputStock: [{ commodity: "freight", book: "country:US", units: 20 }],
      },
      producerSettlement: {
        worldEpoch: WORLD_EPOCH,
        turn: 0,
        revenue: 500_000,
        inputsConsumed: 0,
      },
      producerQuotes: { freight: { kind: "manual" as const, unitPrice: 100 } },
    };

    const federalTreasuryOpening = 500_000_000;
    memory.seed("gameState", [
      {
        _id: "current",
        worldEpochId: WORLD_EPOCH,
        isActive: true,
        processingKind: "turn",
        isProcessing: true,
        processingTargetTurn: TURN,
      },
    ]);
    memory.seed("corporations", [{ ...logisticsCorp }]);
    memory.seed("corporateSectors", [freightSector]);
    memory.seed("states", [
      { _id: "US_NY", countryId: "US", gdp: 1_000_000, population: 20_000_000 },
      { _id: "US_TX", countryId: "US", gdp: 1_000_000, population: 20_000_000 },
      { _id: "US_CA", countryId: "US", gdp: 1_000_000, population: 20_000_000 },
    ]);
    memory.seed("federalBudget", [
      {
        _id: "US",
        countryId: "US",
        currencyCode: "USD",
        gdp: 100_000_000,
        treasuryCashLocal: federalTreasuryOpening,
        fiscalScale: { scale: 1 },
        spending: {
          total: 48_000_000,
          debtInterest: 0,
          byCategory: { infrastructure: 24_000_000 },
        },
      },
    ]);
    memory.seed("stateBudgets", [
      { _id: "US_NY", stateId: "US_NY", countryId: "US", balance: options.nyBalanceLocal },
      // US_TX also has a stateBudgets row, but regionalBudgets is canonical and must take precedence.
      { _id: "US_TX", stateId: "US_TX", countryId: "US", balance: 999_999 },
      { _id: "US_CA", stateId: "US_CA", countryId: "US", balance: options.caBalanceLocal },
    ]);
    memory.seed("regionalBudgets", [
      { _id: "US_TX", countryId: "US", financing: { cash: options.txRegionalCashLocal } },
    ]);
    memory.seed("statePolicies", []);
    memory.seed("macroCountries", []);

    const lookups = {
      corporations: [logisticsCorp],
      sectorsByCorp: new Map([[logisticsCorp._id.toString(), [freightSector]]]),
      federalBudgets: memory.collection("federalBudget").docs,
      exchangeRatesByCurrency: new Map([["USD", FX_RATE]]),
      priceRatioByCommodity: new Map(),
      statePriceRatioByState: new Map(),
      stateMetricsByState: new Map(),
      politicalBoardByState: new Map([
        ["US_NY", { "infrastructure.transit": 85, "infrastructure.highways": 30 }],
        ["US_TX", { "infrastructure.transit": 80, "infrastructure.highways": 35 }],
        ["US_CA", { "infrastructure.transit": 80, "infrastructure.highways": 35 }],
      ]),
      stateTransportSpendingByState: new Map(Object.entries(options.stateTransportSpending)),
      statePopulationByState: new Map([
        ["US_NY", 20_000_000],
        ["US_TX", 20_000_000],
        ["US_CA", 20_000_000],
      ]),
      stateIncomeSharesByState: new Map(),
      stateGdpByState: new Map([
        ["US_NY", 1_000_000],
        ["US_TX", 1_000_000],
        ["US_CA", 1_000_000],
      ]),
      countryGdpByCountry: new Map([["US", 3_000_000]]),
      gdpAnchorRate: 1,
      eraUnitScale: 1,
      eraYear: 2027,
      preset: "2027-default",
      domesticCorpTaxRateByCountry: new Map(),
      foreignCorpTaxRateByCountry: new Map(),
      domesticStateCorpTaxRateByState: new Map(),
      foreignStateCorpTaxRateByState: new Map(),
      personalTopIncomeTaxRateByState: new Map(),
      primeRateByCountry: new Map(),
      labourTightnessByState: new Map(),
      rawWorkforceSkillByState: new Map(),
      activeDisasterEffectsByState: new Map(),
      stateResourceCapacityByState: new Map(),
      extractionCapacityUtilBySector: new Map(),
      marketShareBySectorId: new Map(),
      stateSectorSpecializationByState: new Map(),
      stateCountryMap: new Map([
        ["US_NY", "US"],
        ["US_TX", "US"],
        ["US_CA", "US"],
      ]),
      activeSubsidies: [],
      subsidiesByKey: new Map(),
      tariffsByKey: new Map(),
      activeFtaPairs: new Set(),
      embargoesByPair: new Map(),
    } as unknown as CorporationLookups;

    const env = {
      lookups,
      currentTurn: TURN,
      currentYear: 2027,
      techTreesEnabled: false,
      labour: {
        wagesEnabled: false,
        unionsEnabled: false,
        fullEnabled: false,
        noStrikeProtectedSectorIds: new Set<string>(),
        wageFloorBySectorId: new Map<string, number>(),
      },
      wageIndexByState: new Map(),
      automationIndexByState: new Map(),
      labourDemandByState: new Map(),
      labourDemandWageIndexByState: new Map(),
      pendingStrikeEvents: [],
      publicTransitStage: 1,
      fiscalScaleStage: options.fiscalScaleStage,
      demandFloorPlantShare: 0.1,
    } as unknown as ProducerPhysicalEnv;

    const runTurn = () =>
      runFundedProducerTurn(memory as unknown as Db, {
        turn: TURN,
        worldEpoch: WORLD_EPOCH,
        lookups,
        env,
        seedHouseholds: false,
      });
    if (options.failAfterFunding) {
      const ledger = memory.collection("ledgerEntries");
      const insert = ledger.insertMany.bind(ledger);
      let crashed = false;
      const writer = vi.spyOn(ledger, "insertMany").mockImplementation(async (...args) => {
        const fundingApplied = memory
          .collection("bankMoneyMoves")
          .docs.some(
            (move) => move.kind === "producer_state_public_funding" && move.status === "applied"
          );
        if (!crashed && fundingApplied) {
          crashed = true;
          throw new Error("interrupted after state funding");
        }
        return insert(...args);
      });
      await expect(runTurn()).rejects.toThrow("interrupted after state funding");
      writer.mockRestore();
      expect(memory.collection("stateBudgets").docs.find((d) => d._id === "US_NY")?.balance).toBe(
        0
      );
    }
    await runTurn();

    const fedAfter = Number(
      memory.collection("federalBudget").docs.find((d) => d._id === "US")?.treasuryCashLocal ?? 0
    );
    const nyAfter = Number(
      memory.collection("stateBudgets").docs.find((d) => d._id === "US_NY")?.balance ?? 0
    );
    const txMirrorAfter = Number(
      memory.collection("stateBudgets").docs.find((d) => d._id === "US_TX")?.balance ?? 0
    );
    const txRegionalAfter = Number(
      (
        memory.collection("regionalBudgets").docs.find((d) => d._id === "US_TX") as
          { financing?: { cash?: number } } | undefined
      )?.financing?.cash ?? 0
    );
    const caAfter = Number(
      memory.collection("stateBudgets").docs.find((d) => d._id === "US_CA")?.balance ?? 0
    );
    const moves = memory.collection("bankMoneyMoves").docs as Array<{
      _id: string;
      kind: string;
      legs: Array<{ kind: string; amount: number; collection?: string; path?: string }>;
    }>;
    const nyWallet = producerWalletId(WORLD_EPOCH, {
      kind: "publicBuyer",
      countryId: "US",
      stateId: "US_NY",
      currency: "USD",
    });
    const txWallet = producerWalletId(WORLD_EPOCH, {
      kind: "publicBuyer",
      countryId: "US",
      stateId: "US_TX",
      currency: "USD",
    });
    const caWallet = producerWalletId(WORLD_EPOCH, {
      kind: "publicBuyer",
      countryId: "US",
      stateId: "US_CA",
      currency: "USD",
    });
    const accounts = new Map(
      memory.collection(PRODUCER_ACCOUNTS).docs.map((w) => [String(w._id), Number(w.cash ?? 0)])
    );
    return {
      fedDelta: fedAfter - federalTreasuryOpening,
      nyDelta: nyAfter - options.nyBalanceLocal,
      txMirrorDelta: txMirrorAfter - 999_999,
      txRegionalDelta: txRegionalAfter - options.txRegionalCashLocal,
      caDelta: caAfter - options.caBalanceLocal,
      nyWalletClosing: accounts.get(nyWallet) ?? 0,
      txWalletClosing: accounts.get(txWallet) ?? 0,
      caWalletExists: accounts.has(caWallet),
      moves,
    };
  }

  it("funds state transport strictly from stateBudgets/regionalBudgets without minting on older fiscal settings (fiscalScaleStage = 0)", async () => {
    const baseline = await runScenario({
      fiscalScaleStage: 0,
      stateTransportSpending: {},
      nyBalanceLocal: 100_000,
      txRegionalCashLocal: 100_000,
      caBalanceLocal: 0,
    });
    const withStateBudgets = await runScenario({
      fiscalScaleStage: 0,
      stateTransportSpending: {
        US_NY: 4_800_000, // perTurn * 0.1 = 10_000 local (5_000 anchor)
        US_TX: 4_800_000,
        US_CA: 4_800_000, // broke -> must emit zero orders and mint nothing
      },
      nyBalanceLocal: 100_000,
      txRegionalCashLocal: 100_000,
      caBalanceLocal: 0,
    });

    // Federal cash is never touched; state transport moves NEVER mint or burn money.
    expect(withStateBudgets.fedDelta).toBe(0);
    const mintedMoves = (moves: typeof withStateBudgets.moves) =>
      moves
        .filter((m) => m.legs.some((l) => l.kind === "mint"))
        .reduce(
          (sum, m) =>
            sum + m.legs.filter((l) => l.kind === "mint").reduce((s, l) => s + l.amount, 0),
          0
        );
    expect(mintedMoves(withStateBudgets.moves)).toBeCloseTo(mintedMoves(baseline.moves), 6);

    const stateMoves = withStateBudgets.moves.filter(
      (m) => m.kind === "producer_state_public_funding" || m.kind === "producer_state_public_return"
    );
    expect(stateMoves.length).toBeGreaterThanOrEqual(2);
    expect(stateMoves.some((m) => m.legs.some((l) => l.kind === "mint" || l.kind === "burn"))).toBe(
      false
    );

    // US_NY paid from stateBudgets.balance; US_TX paid from regionalBudgets.financing.cash (obsolete mirror untouched); broke US_CA spent 0.
    expect(withStateBudgets.nyDelta).toBeLessThan(0);
    expect(withStateBudgets.txRegionalDelta).toBeLessThan(0);
    expect(withStateBudgets.txMirrorDelta).toBe(0);
    expect(withStateBudgets.caDelta).toBe(0);
    expect(withStateBudgets.caWalletExists).toBe(false);
    // Unspent cash returned directly to the state/regional budgets so state wallets close at 0.
    expect(withStateBudgets.nyWalletClosing).toBeCloseTo(0, 6);
    expect(withStateBudgets.txWalletClosing).toBeCloseTo(0, 6);
  });

  it("funds state transport strictly from stateBudgets/regionalBudgets without drawing federal Treasury cash on TAX_AND_SPEND", async () => {
    const baseline = await runScenario({
      fiscalScaleStage: FISCAL_SCALE_STAGE.TAX_AND_SPEND,
      stateTransportSpending: {},
      nyBalanceLocal: 100_000,
      txRegionalCashLocal: 100_000,
      caBalanceLocal: 0,
    });
    const withStateBudgets = await runScenario({
      fiscalScaleStage: FISCAL_SCALE_STAGE.TAX_AND_SPEND,
      stateTransportSpending: {
        US_NY: 4_800_000,
        US_TX: 4_800_000,
        US_CA: 4_800_000,
      },
      nyBalanceLocal: 100_000,
      txRegionalCashLocal: 100_000,
      caBalanceLocal: 0,
    });

    // Federal Treasury outflow does NOT absorb state transport spending.
    expect(withStateBudgets.fedDelta).toBeGreaterThanOrEqual(baseline.fedDelta - 1e-6);
    // State transport orders are still funded from their real state/regional budgets!
    expect(withStateBudgets.nyDelta).toBeLessThan(0);
    expect(withStateBudgets.txRegionalDelta).toBeLessThan(0);
    expect(withStateBudgets.txMirrorDelta).toBe(0);
    expect(withStateBudgets.caDelta).toBe(0);
    expect(withStateBudgets.caWalletExists).toBe(false);
    expect(withStateBudgets.nyWalletClosing).toBeCloseTo(0, 6);
    expect(withStateBudgets.txWalletClosing).toBeCloseTo(0, 6);
  });

  it("replays the claimed funding and refund after the state balance reaches zero", async () => {
    const options = {
      fiscalScaleStage: 0,
      stateTransportSpending: { US_NY: 48_000_000 },
      nyBalanceLocal: 5,
      txRegionalCashLocal: 0,
      caBalanceLocal: 0,
    };
    const baseline = await runScenario(options);
    const retried = await runScenario({ ...options, failAfterFunding: true });
    expect(retried.nyDelta).toBe(baseline.nyDelta);
    expect(retried.nyWalletClosing).toBe(0);
    expect(
      retried.moves.filter((move) => move.kind === "producer_state_public_funding")
    ).toHaveLength(1);
  });

  it("caps a low-cash state to its available balance without overdrawing, touching federal cash, or minting", async () => {
    const tightCash = await runScenario({
      fiscalScaleStage: 0,
      stateTransportSpending: { US_NY: 48_000_000 }, // requests ~100_000 local, far above 500 local cash
      nyBalanceLocal: 500,
      txRegionalCashLocal: 0,
      caBalanceLocal: 0,
    });
    expect(tightCash.fedDelta).toBe(0);
    expect(tightCash.nyDelta).toBeLessThan(0);
    expect(tightCash.nyDelta).toBeGreaterThanOrEqual(-500);
    expect(tightCash.nyWalletClosing).toBeCloseTo(0, 6);
  });
});
