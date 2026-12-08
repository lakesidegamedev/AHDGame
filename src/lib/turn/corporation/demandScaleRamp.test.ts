import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { FISCAL_SCALE_STAGE } from "@/lib/budget/rules/fiscalScale";
import { measureFiscalScales } from "@/lib/budget/fiscalScaleTurn";
import { getBankId } from "@/lib/centralBank/helpers";
import { COMMODITY_BASE_PRICES, COMMODITY_TYPES } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { initializeEmployment, type EmploymentState } from "@/lib/labour/rules/employment";
import {
  HOUSEHOLD_SPENDING_POWER_KIND,
  HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND,
  PRODUCER_ACCOUNTS,
  conservedHouseholdSpendingPowerMoves,
  producerMoveLedgerLegs,
} from "@/lib/market/producerMarket/liveFundingRules";
import {
  DEMAND_SCALE_RAMP_STAGE,
  type DemandScaleRampCountryState,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import { RETAINED_PROFIT_SHARE } from "@/lib/market/producerMarket/profitDistributionRules";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  evaluateDemandScaleRampForTurn,
  loadLiveHouseholdWalletCashAnchorByCountry,
  persistRampOpeningWalletCashSnapshot,
  planConservedSpendingPowerMoves,
  rampOpeningWalletSnapshotId,
  resolveRampPlantShare,
  settleConservedSpendingPowerMoves,
} from "./demandScaleRampTurn";
import { producerMoveApplier } from "./producerMoveApplier";
import { runFundedProducerTurn } from "./fundedProducerTurn";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import { producerStageEnv } from "./producerStageEnv";
import { producerWalletId } from "./producerWallets";
import type { CorporationLookups } from "./types";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

interface FixtureOptions {
  turn: number;
  rampStage: number;
  rampPaused?: boolean;
  fiscalScaleStage: number;
  externalBroadMoney?: number;
  openingHouseholdWalletCash?: number;
  corpLiquidCapital?: number;
  priorSectorProfit?: number;
  priorOtherOperatingPaid?: number;
  stateBudgetsStage?: number;
  stateWelfareAnnual?: number;
  priorRampState?: DemandScaleRampCountryState;
  priorShadowRampState?: DemandScaleRampCountryState;
  priceRatio?: number;
  priceRatioByCommodity?: ReadonlyMap<string, number>;
  maxRise?: number;
  maxLead?: number;
  glideShare?: number;
  openingEmployment?: EmploymentState | null;
  failAfterConservedFunding?: boolean;
  failAfterHouseholdFunding?: boolean;
  drainCentralBankBeforeConservedMove?: boolean;
}

async function runRampFixtureTurn(options: FixtureOptions) {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const worldEpoch = "epoch-ramp-test";
  const corpId = new ObjectId();
  const sectorId = new ObjectId();
  const centralBankId = getBankId("US");
  const openingBroadMoney = options.externalBroadMoney ?? 50_000_000_000;

  const corp = makeCorporation({
    _id: corpId,
    name: "Heartland Foods",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: options.corpLiquidCapital ?? 100_000_000,
    totalShares: 1_000_000,
    ceoType: "npp",
    producerPayables: { worldEpoch, turn: options.turn - 1, claims: [] },
  });
  const sector = {
    _id: sectorId,
    corporationId: corpId,
    sectorType: "agriculture" as const,
    strategyId: "standard",
    countryId: "US",
    stateId: "US_CA",
    capitalStock: (2_000_000 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
    capacityBookAnchor: 2_000_000,
    activeCapacityPercent: 100,
    mothballed: false,
    buildQueue: [],
    realizedRevenue: 2_000_000 * TURNS_PER_DAY,
    producerCapacity: {
      worldEpoch,
      turn: options.turn - 1,
    },
    producerInventory: {
      worldEpoch,
      turn: options.turn - 1,
      inputStock: [],
      outputStock: [{ commodity: "food", book: "world", units: 2_000 }],
    },
    producerSettlement: {
      worldEpoch,
      turn: options.turn - 1,
      revenue: 2_000_000,
      inputsConsumed: 500_000,
      profit: options.priorSectorProfit ?? 900_000,
      ...(options.priorOtherOperatingPaid !== undefined
        ? { otherOperatingPaid: options.priorOtherOperatingPaid }
        : {}),
    },
  };

  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: worldEpoch,
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: options.turn,
    },
  ]);
  memory.seed("corporations", [{ ...corp }]);
  memory.seed("corporateSectors", [sector]);
  memory.seed("states", [
    {
      _id: "US_CA",
      countryId: "US",
      gdp: 4_000_000, // $4T in millions
      population: 40_000_000,
      workingAgePopulation: 25_000_000,
    },
  ]);
  memory.seed("federalBudget", [
    {
      _id: "US_FEDERAL",
      countryId: "US",
      currencyCode: "USD",
      gdp: 4_000_000_000_000,
      treasuryCashLocal: 500_000_000,
      fiscalScale: {
        turn: options.turn - 1,
        scale: 0.005,
        rawScale: 0.005,
        capped: false,
        source: "observed",
        fundedOutputLocal: 400_000_000,
        smoothedFundedOutputLocal: 400_000_000,
        bookGdpPerTurnLocal: 4_000_000_000_000 / 48,
        history: [],
      },
      spending: {
        total: 630_000_000_000,
        debtInterest: 0,
        byCategory: {
          healthcare: 300_000_000_000,
          defense: 150_000_000_000,
          socialSecurity: 100_000_000_000,
          infrastructure: 80_000_000_000,
        },
      },
    },
  ]);
  memory.seed(
    "stateBudgets",
    options.stateWelfareAnnual != null
      ? [
          {
            _id: "US_CA_BUDGET",
            stateId: "US_CA",
            countryId: "US",
            spending: { byCategory: { welfare: options.stateWelfareAnnual } },
          },
        ]
      : []
  );
  memory.seed("statePolicies", []);
  memory.seed("macroCountries", []);
  memory.seed("centralBanks", [
    {
      _id: centralBankId,
      countryId: "US",
      externalBroadMoney: openingBroadMoney,
    },
  ]);
  if (options.openingHouseholdWalletCash !== undefined) {
    const seededWalletId = producerWalletId(worldEpoch, {
      kind: "households",
      countryId: "US",
      stateId: "US_CA",
      currency: "USD",
    });
    memory.seed(PRODUCER_ACCOUNTS, [
      {
        _id: seededWalletId,
        worldEpoch,
        kind: "households",
        countryId: "US",
        stateId: "US_CA",
        currency: "USD",
        cash: options.openingHouseholdWalletCash,
      },
    ]);
  }
  if (options.priorRampState || options.priorShadowRampState) {
    memory.seed("producerHouseholdSource", [
      {
        _id: worldEpoch,
        worldEpoch,
        turn: options.turn - 1,
        ...(options.priorRampState
          ? { demandScaleRampByCountry: { US: options.priorRampState } }
          : {}),
        ...(options.priorShadowRampState
          ? { demandScaleRampShadowByCountry: { US: options.priorShadowRampState } }
          : {}),
      },
    ]);
  }
  memory.seed("producerMarketOutcomes", [
    {
      _id: `${worldEpoch}:${options.turn - 1}`,
      worldEpoch,
      turn: options.turn - 1,
      books: [
        {
          countryId: "US",
          commodity: "food",
          supply: 1000,
          demand: 950,
          filled: 950,
          imports: 0,
          exports: 0,
        },
      ],
    },
  ]);

  const ratio = options.priceRatio ?? 1.0;
  const priceRatioByCommodity =
    options.priceRatioByCommodity ?? new Map(COMMODITY_TYPES.map((c) => [c, ratio] as const));
  const lookups = {
    preset: "2027-default",
    eraYear: 2033,
    eraUnitScale: 1,
    gdpAnchorRate: 1,
    corporations: [corp],
    sectorsByCorp: new Map([[corpId.toString(), [sector]]]),
    corpById: new Map([[corpId.toString(), corp]]),
    federalBudgets: memory.collection("federalBudget").docs,
    exchangeRatesByCurrency: new Map([["USD", 1]]),
    priceRatioByCommodity,
    statePriceRatioByState: new Map(),
    stateMetricsByState: new Map([
      [
        "US_CA",
        {
          economic: { medianIncome: { value: 80_000 } },
          labourEmployment:
            options.openingEmployment === undefined
              ? initializeEmployment(1_000, 10, 100, options.turn - 1)
              : options.openingEmployment,
        },
      ],
    ]),
    politicalBoardByState: new Map(),
    stateTransportSpendingByState: new Map(),
    ...(options.stateWelfareAnnual != null
      ? { stateWelfareSpendingByState: new Map([["US_CA", options.stateWelfareAnnual]]) }
      : {}),
    statePopulationByState: new Map([["US_CA", 40_000_000]]),
    stateIncomeSharesByState: new Map(),
    stateGdpByState: new Map([["US_CA", 4_000_000]]),
    countryGdpByCountry: new Map([["US", 4_000_000]]),
    stateCountryMap: new Map([["US_CA", "US"]]),
    primeRateByCountry: new Map([["US", 4.5]]),
    labourTightnessByState: new Map([["US_CA", 0.1]]),
    workforceSkillByState: new Map([["US_CA", 50]]),
    rawWorkforceSkillByState: new Map([["US_CA", 50]]),
    activeDisasterEffectsByState: new Map(),
    stateResourceCapacityByState: new Map(),
    extractionCapacityUtilBySector: new Map(),
    marketShareBySectorId: new Map(),
    stateSectorSpecializationByState: new Map(),
    domesticCorpTaxRateByCountry: new Map(),
    foreignCorpTaxRateByCountry: new Map(),
    domesticStateCorpTaxRateByState: new Map(),
    foreignStateCorpTaxRateByState: new Map(),
    personalTopIncomeTaxRateByState: new Map(),
    activeSubsidies: [],
    subsidiesByKey: new Map(),
    tariffsByKey: new Map(),
    activeFtaPairs: new Set(),
    embargoesByPair: new Map(),
  } as unknown as CorporationLookups;

  const env = {
    lookups,
    currentTurn: options.turn,
    currentYear: 2033,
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
    fiscalScaleStage: options.fiscalScaleStage,
    fundedBookStage: 1,
    householdSpendingPowerStage: 1,
    householdSpendingPowerStartTurn: 1,
    demandScaleRampStage: options.rampStage,
    demandScaleRampPaused: options.rampPaused === true,
    demandScaleRampMax: 0.25,
    demandScaleRampHoldTurns: 12,
    demandScaleRampConserveM2: true,
    ...(options.stateBudgetsStage !== undefined
      ? { stateBudgetsStage: options.stateBudgetsStage }
      : {}),
    ...(options.maxRise !== undefined ? { demandScaleRampMaxRise: options.maxRise } : {}),
    ...(options.maxLead !== undefined ? { demandScaleRampMaxLead: options.maxLead } : {}),
    ...(options.glideShare !== undefined ? { demandScaleRampGlideShare: options.glideShare } : {}),
  } as unknown as ProducerPhysicalEnv;

  const runTurn = () =>
    runFundedProducerTurn(db, {
      turn: options.turn,
      worldEpoch,
      firstFundedTurn: 1,
      seedHouseholds: false,
      lookups,
      env,
    });

  if (options.failAfterConservedFunding || options.failAfterHouseholdFunding) {
    const ledger = memory.collection("ledgerEntries");
    const insert = ledger.insertMany.bind(ledger);
    let crashed = false;
    const spy = vi.spyOn(ledger, "insertMany").mockImplementation(async (...args) => {
      const funded = memory
        .collection("bankMoneyMoves")
        .docs.some(
          (m) =>
            m.status === "applied" &&
            (options.failAfterHouseholdFunding
              ? m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND ||
                m.kind === "producer_household_transfer" ||
                m.kind === "producer_household_bank_deposit"
              : m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND)
        );
      if (!crashed && funded) {
        crashed = true;
        throw new Error("interrupted after conserved spending-power transfer");
      }
      return insert(...args);
    });
    await expect(runTurn()).rejects.toThrow("interrupted after conserved spending-power transfer");
    spy.mockRestore();
  }

  let drainSpy: ReturnType<typeof vi.spyOn> | undefined;
  if (options.drainCentralBankBeforeConservedMove) {
    const movesCol = memory.collection("bankMoneyMoves");
    const origInsertOne = movesCol.insertOne.bind(movesCol);
    drainSpy = vi.spyOn(movesCol, "insertOne").mockImplementation(async (doc, ...rest) => {
      if (doc && (doc as { kind?: string }).kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND) {
        const cb = memory.collection("centralBanks").docs.find((d) => d._id === centralBankId);
        if (cb) cb.externalBroadMoney = 0;
      }
      return origInsertOne(doc, ...rest);
    });
  }

  const result = await runTurn();
  drainSpy?.mockRestore();

  const bankMoves = memory.collection("bankMoneyMoves").docs as Array<{
    _id: string;
    kind: string;
    status?: string;
    legs: Array<{ kind: string; amount: number; collection?: string; path?: string }>;
  }>;
  const centralBank = memory
    .collection("centralBanks")
    .docs.find((d) => d._id === centralBankId) as
    { _id: string; externalBroadMoney?: number } | undefined;
  const sourceDoc = memory
    .collection("producerHouseholdSource")
    .docs.find((d) => d._id === worldEpoch) as
    | {
        demandScaleRampByCountry?: Record<string, DemandScaleRampCountryState>;
        demandScaleRampShadowByCountry?: Record<string, DemandScaleRampCountryState>;
      }
    | undefined;
  const outcomeDoc = memory
    .collection("producerMarketOutcomes")
    .docs.find((d) => d._id === `${worldEpoch}:${options.turn}`) as
    | {
        books?: unknown[];
        householdSpendingPowerTransfers?: { totalAnchor: number };
        demandScaleRamp?: Record<
          string,
          {
            demandScale: number;
            activeCeiling: number;
            plateauIndex?: number;
            leadMultiplier?: number;
            brakeHeat?: number;
            medianPriceRatio?: number;
            medianPriceDrift?: number;
            p90PriceDrift?: number;
            householdWalletTurns?: number;
            laborTightness?: number | null;
            laborCoverage?: number;
            tripwireReason?: string | null;
          }
        >;
      }
    | undefined;
  const hhWalletId = producerWalletId(worldEpoch, {
    kind: "households",
    countryId: "US",
    stateId: "US_CA",
    currency: "USD",
  });
  const hhWallet = memory.collection(PRODUCER_ACCOUNTS).docs.find((d) => d._id === hhWalletId);

  return {
    memory,
    db,
    result,
    bankMoves,
    centralBank,
    openingBroadMoney,
    sourceDoc,
    outcomeDoc,
    hhWallet,
    hhWalletId,
  };
}

describe("demandScaleRamp turn integration, M2 conservation, and kill switches", () => {
  it("uses the last settled labor pool, including jobseekers, for the ramp brake", async () => {
    const openingEmployment = initializeEmployment(1_000, 20, 300, 49);
    const run = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      openingEmployment,
    });

    expect(run.outcomeDoc?.demandScaleRamp?.US).toMatchObject({
      laborTightness: 0.6,
      laborCoverage: 1,
      brakeHeat: 0,
    });
  });

  it.each([null, initializeEmployment(1_000, 20, 300, 48)])(
    "publishes unknown coverage when the prior turn has no employment ledger",
    async (openingEmployment) => {
      const run = await runRampFixtureTurn({
        turn: 50,
        rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
        fiscalScaleStage: 0,
        openingEmployment,
      });

      expect(run.outcomeDoc?.demandScaleRamp?.US).toMatchObject({
        laborTightness: null,
        laborCoverage: 0,
      });
    }
  );

  it("defaults all ramp switches safely to OFF in producerStageEnv", () => {
    const empty = producerStageEnv(null);
    expect(empty.demandScaleRampStage).toBe(0);
    expect(empty.demandScaleRampPaused).toBe(false);
    expect(empty.demandScaleRampMax).toBeUndefined();
    expect(empty.demandScaleRampMaxRise).toBeUndefined();
    expect(empty.demandScaleRampMaxLead).toBeUndefined();
    expect(empty.demandScaleRampGlideShare).toBeUndefined();

    const active = producerStageEnv({
      producerDemandScaleRampStage: 2,
      producerDemandScaleRampPaused: true,
      producerDemandScaleRampMax: 0.1,
      producerDemandScaleRampHoldTurns: 8,
      producerDemandScaleRampPlateaus: [0.01, 0.05, 0.1],
      producerDemandScaleRampConserveM2: true,
      producerDemandScaleRampMaxRise: 0.1,
      producerDemandScaleRampMaxLead: 0.35,
      producerDemandScaleRampGlideShare: 1,
    });
    expect(active.demandScaleRampStage).toBe(2);
    expect(active.demandScaleRampPaused).toBe(true);
    expect(active.demandScaleRampMax).toBe(0.1);
    expect(active.demandScaleRampHoldTurns).toBe(8);
    expect(active.demandScaleRampPlateaus).toEqual([0.01, 0.05, 0.1]);
    expect(active.demandScaleRampConserveM2).toBe(true);
    expect(active.demandScaleRampMaxRise).toBe(0.1);
    expect(active.demandScaleRampMaxLead).toBe(0.35);
    expect(active.demandScaleRampGlideShare).toBe(1);
  });

  it("emits balanced double-entry conserved spending-power moves with zero mint legs and exact ledger legs", () => {
    const moves = conservedHouseholdSpendingPowerMoves("ep-1", 40, [
      {
        countryId: "US",
        centralBankId: getBankId("US"),
        currencyCode: "USD",
        localPerAnchor: 1,
        centralBankCashLocal: 1_000,
        credits: [
          { walletId: "hh:US:CA", amountLocal: 600 },
          { walletId: "hh:US:TX", amountLocal: 600 },
        ],
      },
    ]);
    expect(moves).toHaveLength(1);
    const move = moves[0]!;
    expect(move.kind).toBe(HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND);
    expect(move.legs.some((l) => l.kind === "mint")).toBe(false);
    const debit = move.legs.find((l) => l.kind === "debit");
    const credits = move.legs.filter((l) => l.kind === "credit");
    expect(debit?.amount).toBe(1000); // pro-rata capped strictly at available externalBroadMoney!
    expect(credits.reduce((s, c) => s + c.amount, 0)).toBe(1000);

    const ledgerLegs = producerMoveLedgerLegs(move);
    expect(ledgerLegs).not.toBeNull();
    const sumAnchor = ledgerLegs!.reduce((s, l) => s + l.anchorAmount, 0);
    expect(Math.abs(sumAnchor)).toBeLessThan(1e-6);
    expect(ledgerLegs!.some((l) => l.account.startsWith("external_deposits:"))).toBe(true);
    expect(ledgerLegs!.some((l) => l.account.startsWith("economy_wallet:"))).toBe(true);
  });

  it("only decrements centralBankCashLocalById when confirmed applied and refreshes from DB on rejection", async () => {
    const bankId = getBankId("US");
    const pureCashMap = new Map([[bankId, 500]]);
    const planned = planConservedSpendingPowerMoves({
      worldEpoch: "ep-1",
      turn: 10,
      transfers: [{ walletId: "hh:US:CA", countryId: "US", amount: 300 }],
      countryCurrency: new Map([["US", "USD"]]),
      rateOf: () => 1,
      centralBankCashLocalById: pureCashMap,
    });
    expect(planned).toHaveLength(1);
    // Pure planning never mutates caller snapshot before move settlement.
    expect(pureCashMap.get(bankId)).toBe(500);

    // Confirmed settlement decrements centralBankCashLocalById and reports confirmed credit.
    const okMem = createInMemoryDb();
    okMem.seed("centralBanks", [{ _id: bankId, countryId: "US", externalBroadMoney: 500 }]);
    okMem.seed(PRODUCER_ACCOUNTS, [{ _id: "hh:US:CA", cash: 0 }]);
    const okCashMap = new Map([[bankId, 500]]);
    const ok = await settleConservedSpendingPowerMoves(okMem as unknown as Db, {
      worldEpoch: "ep-1",
      turn: 10,
      transfers: [{ walletId: "hh:US:CA", countryId: "US", amount: 300 }],
      countryCurrency: new Map([["US", "USD"]]),
      rateOf: () => 1,
      centralBankCashLocalById: okCashMap,
      apply: producerMoveApplier(okMem as unknown as Db, 10),
    });
    expect(ok.hadRejectedMove).toBe(false);
    expect(ok.confirmedCreditAnchorByWallet.get("hh:US:CA")).toBeCloseTo(300, 6);
    expect(okCashMap.get(bankId)).toBe(200);
    expect(ok.remainingBroadMoneyAnchorByCountry.get("US")).toBeCloseTo(200, 6);

    // Rejected guarded debit reports zero confirmed credit and refreshes live pool cash from DB.
    const rejMem = createInMemoryDb();
    rejMem.seed("centralBanks", [{ _id: bankId, countryId: "US", externalBroadMoney: 50 }]);
    rejMem.seed(PRODUCER_ACCOUNTS, [{ _id: "hh:US:CA", cash: 0 }]);
    const staleCashMap = new Map([[bankId, 500]]);
    const rej = await settleConservedSpendingPowerMoves(rejMem as unknown as Db, {
      worldEpoch: "ep-1",
      turn: 10,
      transfers: [{ walletId: "hh:US:CA", countryId: "US", amount: 300 }],
      countryCurrency: new Map([["US", "USD"]]),
      rateOf: () => 1,
      centralBankCashLocalById: staleCashMap,
      apply: producerMoveApplier(rejMem as unknown as Db, 10),
    });
    expect(rej.hadRejectedMove).toBe(true);
    expect(rej.confirmedCreditAnchorByWallet.size).toBe(0);
    expect(staleCashMap.get(bankId)).toBe(50);
    expect(rej.remainingBroadMoneyAnchorByCountry.get("US")).toBeCloseTo(50, 6);
  });

  it("Stage 1 MEASURE persists only shadow state and never alters money or active ramp state", async () => {
    const run = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.MEASURE,
      fiscalScaleStage: 0,
    });
    const transferMoves = run.bankMoves.filter(
      (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND
    );
    expect(transferMoves).toHaveLength(0);
    expect(run.sourceDoc?.demandScaleRampShadowByCountry?.US).toBeDefined();
    expect(run.sourceDoc?.demandScaleRampByCountry).toBeUndefined();
    expect(run.outcomeDoc?.demandScaleRamp?.US).toBeDefined();
    expect(run.outcomeDoc?.demandScaleRamp?.US?.activeCeiling).toBe(0.01);
  });

  it("shadow-to-active rollout starts cleanly at plateau 0 (1%) without inheriting shadow plateau state", async () => {
    const activeAfterShadow = await runRampFixtureTurn({
      turn: 51,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      priorShadowRampState: {
        demandScale: 0.08,
        plateauIndex: 2,
        greenStreakAtPlateau: 7,
        turn: 50,
      },
    });
    expect(activeAfterShadow.outcomeDoc?.demandScaleRamp?.US?.activeCeiling).toBe(0.01);
    expect(activeAfterShadow.outcomeDoc?.demandScaleRamp?.US?.plateauIndex).toBe(0);
    expect(activeAfterShadow.sourceDoc?.demandScaleRampByCountry?.US?.plateauIndex).toBe(0);
    expect(
      activeAfterShadow.sourceDoc?.demandScaleRampByCountry?.US?.demandScale
    ).toBeLessThanOrEqual(0.01);
    // Shadow state remains preserved separately.
    expect(activeAfterShadow.sourceDoc?.demandScaleRampShadowByCountry?.US?.plateauIndex).toBe(2);
  });

  it.each([0, FISCAL_SCALE_STAGE.TAX_AND_SPEND])(
    "Stage 2 ACTIVE conserves M2 (zero minted spending power, zero audit warnings) on fiscalScaleStage=%i",
    async (fiscalScaleStage) => {
      const run = await runRampFixtureTurn({
        turn: 50,
        rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
        fiscalScaleStage,
        priorRampState: {
          demandScale: 0.005,
          plateauIndex: 0,
          greenStreakAtPlateau: 0,
          turn: 49,
        },
      });
      const mintedPowerMoves = run.bankMoves.filter(
        (m) => m.kind === HOUSEHOLD_SPENDING_POWER_KIND
      );
      const conservedPowerMoves = run.bankMoves.filter(
        (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND
      );
      expect(mintedPowerMoves).toHaveLength(0);
      expect(conservedPowerMoves).toHaveLength(1);
      expect(conservedPowerMoves[0]?.legs.some((l: { kind: string }) => l.kind === "mint")).toBe(
        false
      );
      expect(run.outcomeDoc?.householdSpendingPowerTransfers?.totalAnchor).toBeGreaterThan(0);
      // Zero audit mismatch warnings in settleFundedProducerTurn!
      const auditWarnings = (run.result.turnWarnings ?? []).filter((w) =>
        w.includes("New household income audit")
      );
      expect(auditWarnings).toEqual([]);
      // Broad money decreased by conserved outflow (net of any bank deposit sweep), never negative.
      expect(run.centralBank?.externalBroadMoney).toBeLessThan(run.openingBroadMoney);
      expect(run.centralBank?.externalBroadMoney).toBeGreaterThanOrEqual(0);
      // Persisted state advanced cleanly and telemetry recorded.
      expect(run.sourceDoc?.demandScaleRampByCountry?.US?.turn).toBe(50);
      expect(run.outcomeDoc?.demandScaleRamp?.US?.demandScale).toBeGreaterThan(0);
    }
  );

  it("reconciles household demand and bank moves when a conserved transfer is rejected mid-turn", async () => {
    const prior = {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    };
    const rejectedRun = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      externalBroadMoney: 50_000_000_000,
      priorRampState: prior,
      drainCentralBankBeforeConservedMove: true,
    });
    const zeroPoolBaseline = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      externalBroadMoney: 0,
      priorRampState: prior,
    });
    const conservedMoves = rejectedRun.bankMoves.filter(
      (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND
    );
    expect(conservedMoves).toHaveLength(1);
    expect(conservedMoves[0]?.status).toBe("rejected");
    // Household wallet and bank deposit moves match the zero-pool baseline — never sized from rejected cash.
    expect((rejectedRun.hhWallet as { cash?: number } | undefined)?.cash ?? 0).toBeCloseTo(
      (zeroPoolBaseline.hhWallet as { cash?: number } | undefined)?.cash ?? 0,
      2
    );
    const rejectedBankDeposits = rejectedRun.bankMoves.filter(
      (m) =>
        m.kind === "producer_household_bank_deposit" ||
        m.kind === "producer_household_bank_withdrawal"
    );
    const baselineBankDeposits = zeroPoolBaseline.bankMoves.filter(
      (m) =>
        m.kind === "producer_household_bank_deposit" ||
        m.kind === "producer_household_bank_withdrawal"
    );
    expect(rejectedBankDeposits.map((m) => ({ kind: m.kind, legs: m.legs }))).toEqual(
      baselineBankDeposits.map((m) => ({ kind: m.kind, legs: m.legs }))
    );
    expect(rejectedRun.centralBank?.externalBroadMoney).toBeCloseTo(
      zeroPoolBaseline.centralBank?.externalBroadMoney ?? 0,
      2
    );
    // Settled market books (household order demand & fills) also match zero-pool baseline exactly.
    expect(rejectedRun.outcomeDoc?.books).toEqual(zeroPoolBaseline.outcomeDoc?.books);
  });

  it("recovers idempotently on retry after conserved funding drained the broad-money pool", async () => {
    const prior = {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    };
    // Constrained pool (100k < full requested spending power) so Attempt #1 drains externalBroadMoney to 0,
    // forcing Attempt #2 to see 0 in DB and reconcile household demand back to the confirmed 100k journaled leg.
    const clean = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      externalBroadMoney: 100_000,
      priorRampState: prior,
    });
    const recovered = await runRampFixtureTurn({
      turn: 50,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      fiscalScaleStage: 0,
      externalBroadMoney: 100_000,
      priorRampState: prior,
      failAfterConservedFunding: true,
    });
    const cleanMoves = clean.bankMoves.filter(
      (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND
    );
    const recoveredMoves = recovered.bankMoves.filter(
      (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND
    );
    expect(recoveredMoves).toHaveLength(1);
    expect(recoveredMoves[0]!.legs).toEqual(cleanMoves[0]!.legs);
    expect((recovered.hhWallet as { cash?: number } | undefined)?.cash ?? 0).toBeCloseTo(
      (clean.hhWallet as { cash?: number } | undefined)?.cash ?? 0,
      2
    );
    expect(recovered.centralBank?.externalBroadMoney).toBeCloseTo(
      clean.centralBank?.externalBroadMoney ?? 0,
      2
    );
    expect(recovered.sourceDoc?.demandScaleRampByCountry?.US).toEqual(
      clean.sourceDoc?.demandScaleRampByCountry?.US
    );
  });

  it("soft freeze kill switch (paused=true) freezes scale & plateau unlocks while hard kill switch (stage=0) disables ramp", async () => {
    const prior: DemandScaleRampCountryState = {
      demandScale: 0.008,
      plateauIndex: 0,
      greenStreakAtPlateau: 11,
      turn: 59,
    };
    const pausedRun = await runRampFixtureTurn({
      turn: 60,
      rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      rampPaused: true,
      fiscalScaleStage: 0,
      priorRampState: prior,
    });
    const nextState = pausedRun.sourceDoc?.demandScaleRampByCountry?.US;
    expect(nextState).toBeDefined();
    expect(nextState!.demandScale).toBeLessThanOrEqual(prior.demandScale);
    expect(nextState!.plateauIndex).toBe(0);
    expect(nextState!.greenStreakAtPlateau).toBe(0);
    expect(pausedRun.outcomeDoc?.demandScaleRamp?.US?.tripwireReason).toBe("operator_paused");

    const killedRun = await runRampFixtureTurn({
      turn: 61,
      rampStage: DEMAND_SCALE_RAMP_STAGE.OFF,
      fiscalScaleStage: 0,
      priorRampState: prior,
    });
    expect(killedRun.outcomeDoc?.demandScaleRamp).toBeUndefined();
    expect(
      killedRun.bankMoves.filter((m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND)
    ).toHaveLength(0);
  });

  it("aligns measureFiscalScales with capacity-backed demandScale when useDemandScaleRampFloor is active", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    const worldEpoch = "epoch-fiscal-sync";
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(),
        countryId: "US",
        // Depressed settled output (0.5% of book GDP per turn = 1000)
        producerSettlement: { turn: 70, revenue: 6, inputsConsumed: 1 },
      },
    ]);
    memory.seed("producerHouseholdSource", [
      {
        _id: worldEpoch,
        worldEpoch,
        turn: 70,
        demandScaleRampByCountry: {
          US: { demandScale: 0.05, plateauIndex: 1, greenStreakAtPlateau: 0, turn: 70 },
        },
      },
    ]);
    const budget = {
      _id: "US_FEDERAL",
      countryId: "US" as const,
      currencyCode: "USD",
      gdp: 48_000, // bookGdpPerTurn = 1,000
      fiscalScale: {
        turn: 69,
        scale: 0.04,
        rawScale: 0.04,
        capped: false,
        source: "observed" as const,
        fundedOutputLocal: 40,
        smoothedFundedOutputLocal: 40,
        bookGdpPerTurnLocal: 1_000,
        history: [],
      },
    };
    memory.seed("federalBudget", [budget]);

    const offMeasured = await measureFiscalScales(db, {
      turn: 70,
      stage: FISCAL_SCALE_STAGE.MEASURE,
      budgets: [budget],
      rateByCurrency: new Map([["USD", 1]]),
      worldEpoch,
      useDemandScaleRampFloor: false,
    });
    // Without ramp floor, smoothed output falls toward settled 5 (scale shrinks below 0.04).
    expect(offMeasured.states.get("US_FEDERAL")!.scale).toBeLessThan(0.04);

    // Reset stored turn stamp so we can measure with ramp floor active on the same turn.
    await db
      .collection<{ _id: string }>("federalBudget")
      .updateOne({ _id: "US_FEDERAL" }, { $set: { fiscalScale: budget.fiscalScale } });
    const onMeasured = await measureFiscalScales(db, {
      turn: 70,
      stage: FISCAL_SCALE_STAGE.MEASURE,
      budgets: [budget],
      rateByCurrency: new Map([["USD", 1]]),
      worldEpoch,
      useDemandScaleRampFloor: true,
    });
    // With ramp floor (0.05 * 1000 = 50 > settled 5), fiscalScale climbs smoothly above 0.04!
    expect(onMeasured.states.get("US_FEDERAL")!.scale).toBeGreaterThan(0.04);
  });

  it("benchmark: turn-cost overhead across 15 countries / 200 states stays well under 5ms per turn", () => {
    const countries = Array.from({ length: 15 }, (_, i) => `C${i}`);
    const states = Array.from({ length: 200 }, (_, i) => ({
      _id: `ST_${i}`,
      countryId: countries[i % countries.length]!,
      gdp: 200_000,
      population: 2_000_000,
    }));
    const activePlantVaByState = new Map(states.map((s) => [s._id, 50_000]));
    const householdWallets = new Map(
      states.map((s) => [
        `hh:${s._id}`,
        { accountId: `hh:${s._id}`, stateId: s._id, countryId: s.countryId },
      ])
    );
    const householdOpening = new Map(states.map((s) => [`hh:${s._id}`, 100_000]));
    const wageBillByWallet = new Map(states.map((s) => [`hh:${s._id}`, 80_000]));
    const priorBooks = countries.flatMap((c) =>
      Object.keys(COMMODITY_BASE_PRICES).map((commodity) => ({
        countryId: c,
        commodity,
        supply: 1000,
        demand: 950,
        filled: 950,
        imports: 0,
        exports: 0,
      }))
    );
    const lookups = {
      preset: "2027-default",
      corporations: [],
      sectorsByCorp: new Map(),
      federalBudgets: countries.map((countryId) => ({ countryId, currencyCode: "USD" })),
      priceRatioByCommodity: new Map(COMMODITY_TYPES.map((c) => [c, 1.05] as const)),
      labourTightnessByState: new Map(states.map((s) => [s._id, 0.25])),
    } as unknown as CorporationLookups;

    const baseInput = {
      turn: 100,
      lookups,
      states,
      activePlantVaByState,
      householdWallets,
      householdOpening,
      wageBillByWallet,
      priorBooks,
    };

    const t0Off = performance.now();
    for (let i = 0; i < 50; i++) {
      evaluateDemandScaleRampForTurn({
        ...baseInput,
        env: { demandScaleRampStage: 0 } as ProducerPhysicalEnv,
      });
    }
    const offMsPerTurn = (performance.now() - t0Off) / 50;

    const t0On = performance.now();
    for (let i = 0; i < 50; i++) {
      evaluateDemandScaleRampForTurn({
        ...baseInput,
        turn: 100 + i,
        env: { demandScaleRampStage: 2, demandScaleRampMax: 0.25 } as ProducerPhysicalEnv,
      });
    }
    const onMsPerTurn = (performance.now() - t0On) / 50;

    expect(offMsPerTurn).toBeLessThan(1);
    expect(onMsPerTurn).toBeLessThan(5);
  });
});

it("preserves the existing consumer procurement share when the active ramp is lower", () => {
  const plan = {
    active: true,
    plantShareByCountry: new Map([["US", 0.002]]),
  };
  expect(resolveRampPlantShare(plan, "US", 0.001, 0.005)).toBe(0.005);
  expect(resolveRampPlantShare(plan, "US", 0.001, 0.0015)).toBe(0.002);
});

it("scales all member-country credits against one shared central bank balance", () => {
  const bankId = getBankId("SCO");
  expect(getBankId("WAL")).toBe(bankId);
  const moves = planConservedSpendingPowerMoves({
    worldEpoch: "ep-1",
    turn: 10,
    transfers: [
      { walletId: "hh:SCO", countryId: "SCO", amount: 300 },
      { walletId: "hh:WAL", countryId: "WAL", amount: 700 },
    ],
    countryCurrency: new Map([
      ["SCO", "GBP"],
      ["WAL", "GBP"],
    ]),
    rateOf: () => 1,
    centralBankCashLocalById: new Map([[bankId, 500]]),
  });
  expect(moves).toHaveLength(1);
  expect(moves[0].legs.map(({ kind, amount }) => [kind, amount])).toEqual([
    ["debit", 500],
    ["credit", 150],
    ["credit", 350],
  ]);
});

it("keeps the represented bank debit equal to multi-wallet credits after cent trimming", () => {
  const [move] = planConservedSpendingPowerMoves({
    worldEpoch: "ep-1",
    turn: 10,
    transfers: [
      { walletId: "hh:US-1", countryId: "US", amount: 1.18 },
      { walletId: "hh:US-2", countryId: "US", amount: 1.18 },
    ],
    countryCurrency: new Map([["US", "USD"]]),
    rateOf: () => 1,
    centralBankCashLocalById: new Map([[getBankId("US"), 1e15]]),
  });
  expect(move?.legs.map(({ kind, amount }) => [kind, amount])).toEqual([
    ["debit", 2.25],
    ["credit", 1.07],
    ["credit", 1.18],
  ]);
});

it("reads live producerEconomyAccounts wallet balances safely, skips missing rates, and reuses exact pre-move opening snapshots on retry", async () => {
  // With gdp = 4T/yr (83.33B/turn) and prior demandScale = 0.005, expected PCE inflow is ~241.7M/turn.
  // Seeding 1.0B live household wallet cash => ~4.14 turns (> 2.3), which must trip wallet_overhang!
  const cleanOverhang = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 1_000_000_000,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  expect(cleanOverhang.outcomeDoc?.demandScaleRamp?.US?.householdWalletTurns).toBeGreaterThan(3);
  expect(cleanOverhang.outcomeDoc?.demandScaleRamp?.US?.tripwireReason).toBe("wallet_overhang");
  expect(cleanOverhang.outcomeDoc?.demandScaleRamp?.US?.brakeHeat).toBe(1);

  // Full crash-retry after household transfers & bank moves mutated wallets:
  // retry must read exact persisted pre-move opening balance, matching the clean run verbatim!
  const crashedOverhang = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 1_000_000_000,
    failAfterHouseholdFunding: true,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  expect(
    crashedOverhang.bankMoves.filter((m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND)
  ).toHaveLength(0);
  expect(crashedOverhang.outcomeDoc?.demandScaleRamp?.US?.householdWalletTurns).toBeCloseTo(
    cleanOverhang.outcomeDoc?.demandScaleRamp?.US?.householdWalletTurns ?? 0,
    6
  );
  expect(crashedOverhang.outcomeDoc?.demandScaleRamp?.US?.tripwireReason).toBe("wallet_overhang");

  // Unobserved/missing currencies and non-budget countries never throw; persisted pre-move snapshot
  // survives arbitrary same-turn household wallet mutations without touching `{ _id: worldEpoch }`.
  const mem = createInMemoryDb();
  const db = mem as unknown as Db;
  const usWalletId = producerWalletId("ep-snap", {
    kind: "households",
    countryId: "US",
    stateId: "US_CA",
    currency: "USD",
  });
  mem.seed(PRODUCER_ACCOUNTS, [
    {
      _id: usWalletId,
      worldEpoch: "ep-snap",
      kind: "households",
      countryId: "US",
      stateId: "US_CA",
      currency: "USD",
      cash: 500,
    },
    {
      _id: "legacy-missing-rate-wallet",
      worldEpoch: "ep-snap",
      kind: "households",
      countryId: "US",
      stateId: "US_NY",
      currency: "ZZZ", // unobserved currency — must skip & warn, never throw!
      cash: 9_999,
    },
    {
      _id: "foreign-non-budget-wallet",
      worldEpoch: "ep-snap",
      kind: "households",
      countryId: "XX",
      stateId: "XX_1",
      currency: "XXX",
      cash: 8_888,
    },
  ]);
  const initial = await loadLiveHouseholdWalletCashAnchorByCountry(db, {
    worldEpoch: "ep-snap",
    turn: 50,
    rates: new Map([["USD", 1]]),
    budgetCountries: new Set(["US"]),
  });
  expect(initial.fromPersistedSnapshot).toBe(false);
  expect(initial.hasWalletBalances).toBe(true);
  expect(initial.cashByCountry.get("US")).toBeCloseTo(500, 6);
  expect(initial.cashByWallet.get(usWalletId)).toBeCloseTo(500, 6);
  expect(initial.cashByCountry.has("XX")).toBe(false);

  await persistRampOpeningWalletCashSnapshot(db, {
    worldEpoch: "ep-snap",
    turn: 50,
    cashByCountry: initial.cashByCountry,
    cashByWallet: initial.cashByWallet,
  });
  // Stored under its own _id so `{ _id: worldEpoch }` is untouched.
  expect(
    mem.collection("producerHouseholdSource").docs.find((d) => d._id === "ep-snap")
  ).toBeUndefined();
  expect(
    mem
      .collection("producerHouseholdSource")
      .docs.find((d) => d._id === rampOpeningWalletSnapshotId("ep-snap"))
  ).toBeDefined();

  // Mutate the live household wallet (simulating transfers, wages, spending, bank sweeps before crash).
  const walletDoc = mem.collection(PRODUCER_ACCOUNTS).docs.find((d) => d._id === usWalletId) as {
    cash: number;
  };
  walletDoc.cash = 1_450;

  // Retry on the same turn reuses exact pre-move opening balance (500, not 1_450), and a second persist is a no-op!
  const retried = await loadLiveHouseholdWalletCashAnchorByCountry(db, {
    worldEpoch: "ep-snap",
    turn: 50,
    rates: new Map([["USD", 1]]),
    budgetCountries: new Set(["US"]),
  });
  expect(retried.fromPersistedSnapshot).toBe(true);
  expect(retried.hasWalletBalances).toBe(true);
  expect(retried.cashByCountry.get("US")).toBeCloseTo(500, 6);
  expect(retried.cashByWallet.get(usWalletId)).toBeCloseTo(500, 6);

  // Attempting to persist again on turn 50 must not overwrite the opening snapshot.
  await persistRampOpeningWalletCashSnapshot(db, {
    worldEpoch: "ep-snap",
    turn: 50,
    cashByCountry: new Map([["US", 1_450]]),
    cashByWallet: new Map([[usWalletId, 1_450]]),
  });
  const stillOriginal = await loadLiveHouseholdWalletCashAnchorByCountry(db, {
    worldEpoch: "ep-snap",
    turn: 50,
    rates: new Map([["USD", 1]]),
    budgetCountries: new Set(["US"]),
  });
  expect(stillOriginal.cashByCountry.get("US")).toBeCloseTo(500, 6);
  expect(stillOriginal.cashByWallet.get(usWalletId)).toBeCloseTo(500, 6);

  // Next turn (51) reads fresh live balances (1_450) instead of stale turn-50 snapshot.
  const nextTurn = await loadLiveHouseholdWalletCashAnchorByCountry(db, {
    worldEpoch: "ep-snap",
    turn: 51,
    rates: new Map([["USD", 1]]),
    budgetCountries: new Set(["US"]),
  });
  expect(nextTurn.fromPersistedSnapshot).toBe(false);
  expect(nextTurn.cashByCountry.get("US")).toBeCloseTo(1_450, 6);
  expect(nextTurn.cashByWallet.get(usWalletId)).toBeCloseTo(1_450, 6);
});

it("keeps full lead multiplier on legacy high flat prices and honors opt-in glide knobs in Stage 2 ACTIVE", async () => {
  const legacyValues = [
    5.9, 5.9, 5.07, 4.47, 4.06, 3.9, 3.63, 3.31, 2.58, 2.37, 2.26, 1.87, 1.77, 1.69, 1.5, 1.31,
    1.27, 1.24, 1.23, 1.2, 1.12, 1.02, 1.02, 0.99, 0.87, 0.84, 0.43,
  ];
  const priceMap = new Map(
    COMMODITY_TYPES.map((c, i) => [c, legacyValues[i % legacyValues.length]!] as const)
  );
  // plateauIndex=1 (5% ceiling) keeps activeCapacityGdpShare (~1.09%) well below ceiling so lead does not taper.
  const run = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    priceRatioByCommodity: priceMap,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 1,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  const telemetry = run.outcomeDoc?.demandScaleRamp?.US;
  expect(telemetry?.brakeHeat).toBe(0);
  expect(telemetry?.tripwireReason).toBeNull();
  expect(telemetry?.leadMultiplier).toBeCloseTo(1.14, 4);
  expect(telemetry?.demandScale).toBeCloseTo(0.005 * 1.035, 6);
  expect(telemetry?.medianPriceDrift).toBeCloseTo(0, 6);
  expect(telemetry?.medianPriceRatio).toBeCloseTo(1.69, 2);

  // Operator-tuned 48-turn glide knobs accelerate demandScale cleanly when momentum brakes are clear.
  const tunedRun = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    priceRatioByCommodity: priceMap,
    maxRise: 0.1,
    maxLead: 0.35,
    glideShare: 1,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 1,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  const tuned = tunedRun.outcomeDoc?.demandScaleRamp?.US;
  expect(tuned?.brakeHeat).toBe(0);
  expect(tuned?.leadMultiplier).toBeCloseTo(1.35, 4);
  expect(tuned?.demandScale).toBeCloseTo(0.005 * 1.1, 6);
});

it("counts settled operating income, cash-capped AI dividends via distributeProfits, transfers, and float income in householdTurnIncomeAnchor", () => {
  const turn = 478;
  const aiCorpId = new ObjectId();
  const cashConstrainedAiCorpId = new ObjectId();
  const nonAiNppCorpId = new ObjectId();
  const multinationalAiCorpId = new ObjectId();
  const playerCorpId = new ObjectId();
  const stateCorpId = new ObjectId();

  const aiCorp = makeCorporation({
    _id: aiCorpId,
    name: "Heartland AI",
    countryId: "US",
    ceoType: "npp",
  });
  const cashConstrainedAiCorp = makeCorporation({
    _id: cashConstrainedAiCorpId,
    name: "TightCash AI",
    countryId: "US",
    ceoType: "npp",
  });
  // Even if ceoType === "npp", a corp classified as non-AI in ownerKindByCompany must not be counted.
  const nonAiNppCorp = makeCorporation({
    _id: nonAiNppCorpId,
    name: "Reclassified Corp",
    countryId: "US",
    ceoType: "npp",
  });
  // Multinational AI corp headquartered in DE whose first operating wallet is in US.
  const multinationalAiCorp = makeCorporation({
    _id: multinationalAiCorpId,
    name: "Transatlantic AI",
    countryId: "DE",
    ceoType: "npp",
  });
  const playerCorp = makeCorporation({
    _id: playerCorpId,
    name: "Player Holdings",
    countryId: "US",
    ceoType: "character",
  });
  const stateCorp = makeCorporation({
    _id: stateCorpId,
    name: "Federal Power",
    countryId: "US",
    ceoType: "npp",
    countryOwnerId: "US",
    ownershipState: "stateOwned",
  });

  const sectorsByCorp = new Map([
    [
      aiCorpId.toString(),
      [
        // Active prior-turn profitable sector (+250, otherOperatingPaid=80) and loss-making sector (-50, otherOperatingPaid=40) => net profit +200, operatingIncome 120.
        {
          _id: new ObjectId(),
          corporationId: aiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 250, otherOperatingPaid: 80 },
        },
        {
          _id: new ObjectId(),
          corporationId: aiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: -50, otherOperatingPaid: 40 },
        },
        // Stale turn and mothballed sectors must be ignored for both profit and otherOperatingPaid.
        {
          _id: new ObjectId(),
          corporationId: aiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 5, profit: 10_000, otherOperatingPaid: 10_000 },
        },
        {
          _id: new ObjectId(),
          corporationId: aiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: true,
          producerSettlement: { turn: turn - 1, profit: 10_000, otherOperatingPaid: 10_000 },
        },
      ],
    ],
    [
      cashConstrainedAiCorpId.toString(),
      [
        // Profit 200 (60% = 120), but opening cash is only 30 => distributeProfits caps payout at 30.
        {
          _id: new ObjectId(),
          corporationId: cashConstrainedAiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 200, otherOperatingPaid: 0 },
        },
      ],
    ],
    [
      nonAiNppCorpId.toString(),
      [
        {
          _id: new ObjectId(),
          corporationId: nonAiNppCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 5_000, otherOperatingPaid: 0 },
        },
      ],
    ],
    [
      multinationalAiCorpId.toString(),
      [
        {
          _id: new ObjectId(),
          corporationId: multinationalAiCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 100, otherOperatingPaid: 0 },
        },
      ],
    ],
    [
      playerCorpId.toString(),
      [
        {
          _id: new ObjectId(),
          corporationId: playerCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 5_000, otherOperatingPaid: 0 },
        },
      ],
    ],
    [
      stateCorpId.toString(),
      [
        {
          _id: new ObjectId(),
          corporationId: stateCorpId,
          countryId: "US",
          stateId: "US_TX",
          mothballed: false,
          producerSettlement: { turn: turn - 1, profit: 5_000, otherOperatingPaid: 0 },
        },
      ],
    ],
  ]);

  const usWallet = "wallet:US_TX";
  const deWallet = "wallet:DE_BY";
  const householdWallets = new Map([
    [usWallet, { accountId: usWallet, stateId: "US_TX", countryId: "US" }],
    [deWallet, { accountId: deWallet, stateId: "DE_BY", countryId: "DE" }],
  ]);

  // US GDP = $4.8M/yr ($100k/turn); priorScale = 0.001 => expectedPceInflow = 0.001 * 0.58 * 100k = 58.
  // Full inflows: wages(100) + settled otherOperatingPaid(120)
  // + aiDiv(aiCorp: 200*0.6=120, cashConstrained: min(30, 120)=30, multinational: 100*0.6=60 => 210)
  // + federalTransfers((480_000 + 240_000) / 48 * 0.001 = 15 with stateBudgetsOn=true)
  // + stateWelfare(35) + floatIncome(50) = 530.
  const lookups = {
    preset: "2027-default",
    corporations: [
      aiCorp,
      cashConstrainedAiCorp,
      nonAiNppCorp,
      multinationalAiCorp,
      playerCorp,
      stateCorp,
    ],
    sectorsByCorp,
    federalBudgets: [
      {
        countryId: "US",
        currencyCode: "USD",
        spending: { byCategory: { socialSecurity: 480_000, ubi: 240_000 } },
      },
      {
        countryId: "DE",
        currencyCode: "EUR",
        spending: { byCategory: { socialSecurity: 0 } },
      },
    ],
    exchangeRatesByCurrency: new Map([
      ["USD", 1],
      ["EUR", 1],
    ]),
    priceRatioByCommodity: new Map([["food", 1]]),
    stateMetricsByState: new Map([
      ["US_TX", { labourEmployment: initializeEmployment(10_000, 5, 100, turn - 1) }],
      ["DE_BY", { labourEmployment: initializeEmployment(10_000, 5, 100, turn - 1) }],
    ]),
  } as unknown as CorporationLookups;

  const states = [
    { _id: "US_TX", countryId: "US", gdp: 4.8, population: 1_000_000 },
    { _id: "DE_BY", countryId: "DE", gdp: 4.8, population: 1_000_000 },
  ];
  const priorState: DemandScaleRampCountryState = {
    demandScale: 0.001,
    plateauIndex: 0,
    greenStreakAtPlateau: 0,
    turn: turn - 1,
    medianPriceEma: 1,
    p90PriceEma: 1,
    maxPriceEma: 1,
    shortageShareEma: 0,
  };
  const ownerKindByCompany = new Map<string, "ai" | "state" | "player">([
    [aiCorpId.toString(), "ai"],
    [cashConstrainedAiCorpId.toString(), "ai"],
    [nonAiNppCorpId.toString(), "player"],
    [multinationalAiCorpId.toString(), "ai"],
    [playerCorpId.toString(), "player"],
    [stateCorpId.toString(), "state"],
  ]);
  const cashByCorp = new Map<string, number>([
    [aiCorpId.toString(), 500],
    [cashConstrainedAiCorpId.toString(), 30],
    [nonAiNppCorpId.toString(), 10_000],
    [multinationalAiCorpId.toString(), 500],
    [playerCorpId.toString(), 10_000],
    [stateCorpId.toString(), 10_000],
  ]);
  const firstWalletByCorp = new Map([
    [aiCorpId.toString(), { wallet: usWallet }],
    [cashConstrainedAiCorpId.toString(), { wallet: usWallet }],
    [nonAiNppCorpId.toString(), { wallet: usWallet }],
    [multinationalAiCorpId.toString(), { wallet: usWallet }],
  ]);

  const baseCall = {
    turn,
    lookups,
    states,
    activePlantVaByState: new Map([
      ["US_TX", 60],
      ["DE_BY", 0],
    ]),
    householdWallets,
    householdOpening: new Map([
      [usWallet, 600],
      [deWallet, 100],
    ]),
    wageBillByWallet: new Map([[usWallet, 100]]),
    ownerKindByCompany,
    cashByCorp,
    firstWalletByCorp,
    consumerOverlay: {
      stateWelfareTransfers: [
        { walletId: usWallet, stateId: "US_TX", countryId: "US", amount: 35 },
      ],
      floatPoolAnchorByWallet: new Map([[usWallet, 50]]),
    },
    priorStateByCountry: { US: priorState, DE: priorState },
    liveHouseholdWalletCashAnchorByCountry: new Map([
      ["US", 600],
      ["DE", 100],
    ]),
  };

  const plan = evaluateDemandScaleRampForTurn({
    ...baseCall,
    env: {
      demandScaleRampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      demandScaleRampMax: 0.01,
      demandScaleRampGlideShare: 1,
      demandScaleRampMaxRise: 0.1,
      stateBudgetsStage: 1,
    } as unknown as ProducerPhysicalEnv,
    stateBudgetsOn: true,
  });

  const expectedUsIncome =
    100 + 120 + (200 + 100) * (1 - RETAINED_PROFIT_SHARE) + 30 + 15 + 35 + 50;
  expect(plan?.telemetryByCountry.US?.householdWalletTurns).toBeCloseTo(600 / expectedUsIncome, 6);
  expect(plan?.telemetryByCountry.US?.brakeHeat).toBe(0);
  expect(plan?.telemetryByCountry.US?.tripwireReason).toBeNull();
  expect(plan?.telemetryByCountry.US?.demandScale).toBeCloseTo(0.001 * 1.1, 6);
  // Multinational AI corp dividend routed to US wallet, NOT DE corp.countryId (DE falls back to expectedPceInflow = 58).
  expect(plan?.telemetryByCountry.DE?.householdWalletTurns).toBeCloseTo(100 / 58, 6);

  // Consumer economy ON + stateBudgetsOn=false must NOT widen federal transfer categories to include `ubi` (10 vs 15).
  const withoutExpandedTransfers = evaluateDemandScaleRampForTurn({
    ...baseCall,
    env: {
      demandScaleRampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      demandScaleRampMax: 0.01,
      demandScaleRampGlideShare: 1,
      demandScaleRampMaxRise: 0.1,
      consumerEconomyStage: 1,
      consumerEconomyStartTurn: 1,
      stateBudgetsStage: 0,
    } as unknown as ProducerPhysicalEnv,
    stateBudgetsOn: false,
  });
  expect(withoutExpandedTransfers?.telemetryByCountry.US?.householdWalletTurns).toBeCloseTo(
    600 / (expectedUsIncome - 5),
    6
  );
});

it("wires settled operating income, cash-capped AI dividends, and pre-transfer opening cash through runFundedProducerTurn", async () => {
  // In runRampFixtureTurn, activeCapShare produces expectedPceInflow ≈ 120.6M/turn.
  // 1) Zero prior profit & operating income with 400M wallet cash => ~3.32 turns (> 3.1, trips wallet_overhang).
  const lowIncome = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 400_000_000,
    corpLiquidCapital: 200_000_000,
    priorSectorProfit: 0,
    priorOtherOperatingPaid: 0,
    maxRise: 0.1,
    glideShare: 1,
    priorRampState: {
      demandScale: 0.0005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  // 2) Same 260M prior AI profit, but cash-constrained corp (only 10M cash): distributeProfits caps the AI dividend at 10M,
  // so total observed income stays below expectedPceInflow (~120.6M) and wallet_overhang STILL trips.
  const cashConstrained = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 400_000_000,
    corpLiquidCapital: 10_000_000,
    priorSectorProfit: 260_000_000,
    priorOtherOperatingPaid: 0,
    maxRise: 0.1,
    glideShare: 1,
    priorRampState: {
      demandScale: 0.0005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  // 3) Liquid AI corp (200M cash) with 200M prior profit (+120M AI dividend) + 50M settled otherOperatingPaid:
  // observed income exceeds expectedPceInflow, drops householdWalletTurns below 2.7, and lets demandScale climb.
  const liquidWithInflows = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 400_000_000,
    corpLiquidCapital: 200_000_000,
    priorSectorProfit: 200_000_000,
    priorOtherOperatingPaid: 50_000_000,
    maxRise: 0.1,
    glideShare: 1,
    priorRampState: {
      demandScale: 0.0005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  // 4) Adding enacted state welfare (stateBudgetsStage=1) increases denominator income strictly BEFORE
  // applyConsumerEconomyHouseholdFlows credits householdOpening, so householdWalletTurns drops further
  // (no numerator/denominator double-count).
  const withStateWelfare = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 400_000_000,
    corpLiquidCapital: 200_000_000,
    priorSectorProfit: 200_000_000,
    priorOtherOperatingPaid: 50_000_000,
    stateBudgetsStage: 1,
    stateWelfareAnnual: 1_000_000_000_000,
    maxRise: 0.1,
    glideShare: 1,
    priorRampState: {
      demandScale: 0.0005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });

  const lowTel = lowIncome.outcomeDoc?.demandScaleRamp?.US;
  const tightTel = cashConstrained.outcomeDoc?.demandScaleRamp?.US;
  const fullTel = liquidWithInflows.outcomeDoc?.demandScaleRamp?.US;
  const welfareTel = withStateWelfare.outcomeDoc?.demandScaleRamp?.US;

  expect(lowTel?.householdWalletTurns).toBeGreaterThan(3.1);
  expect(lowTel?.tripwireReason).toBe("wallet_overhang");

  // Cash-constrained AI corp does not overstate inflow or clear the overhang brake.
  expect(tightTel?.householdWalletTurns).toBeGreaterThan(3.1);
  expect(tightTel?.tripwireReason).toBe("wallet_overhang");

  // Liquid AI corp + settled operating income clears the false wallet_overhang.
  expect(fullTel?.householdWalletTurns).toBeLessThan(lowTel?.householdWalletTurns ?? 0);
  expect(fullTel?.householdWalletTurns).toBeLessThan(2.7);
  expect(fullTel?.tripwireReason).toBeNull();
  expect(fullTel?.demandScale).toBeGreaterThan(0.0005);

  // Enacted state welfare strictly reduces householdWalletTurns further (pre-transfer cash numerator).
  expect(welfareTel?.householdWalletTurns).toBeLessThan(fullTel?.householdWalletTurns ?? 0);
  expect(welfareTel?.tripwireReason).toBeNull();
});

it("uses live household wallet cash instead of phantom 3x wages for bank deposits and spending-power caps", async () => {
  const lowWallet = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 100_000,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  const lowBankDeposits = lowWallet.bankMoves.filter(
    (m) => m.kind === "producer_household_bank_deposit" && m.status === "applied"
  );
  const lowSpendingPower = lowWallet.bankMoves.filter(
    (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND && m.status === "applied"
  );
  expect(lowBankDeposits).toHaveLength(0);
  expect(lowSpendingPower.length).toBeGreaterThan(0);

  const highWallet = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 1_000_000_000,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  const highBankDeposits = highWallet.bankMoves.filter(
    (m) => m.kind === "producer_household_bank_deposit" && m.status === "applied"
  );
  const highSpendingPower = highWallet.bankMoves.filter(
    (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND && m.status === "applied"
  );
  expect(highBankDeposits.length).toBeGreaterThan(0);
  expect(highSpendingPower).toHaveLength(0);

  // Explicit 0 live balance uses real 0 (no phantom 3x wage bank sweep);
  // absent wallet (e.g. skipped for missing FX rate) falls back to the 3x wage seed.
  const zeroLiveWallet = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    openingHouseholdWalletCash: 0,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  expect(
    zeroLiveWallet.bankMoves.filter(
      (m) => m.kind === "producer_household_bank_deposit" && m.status === "applied"
    )
  ).toHaveLength(0);
  expect(
    zeroLiveWallet.bankMoves.filter(
      (m) => m.kind === HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND && m.status === "applied"
    ).length
  ).toBeGreaterThan(0);

  const absentFromLiveMap = await runRampFixtureTurn({
    turn: 50,
    rampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
    fiscalScaleStage: 0,
    priorRampState: {
      demandScale: 0.005,
      plateauIndex: 0,
      greenStreakAtPlateau: 0,
      turn: 49,
    },
  });
  expect(
    absentFromLiveMap.bankMoves.filter(
      (m) => m.kind === "producer_household_bank_deposit" && m.status === "applied"
    ).length
  ).toBeGreaterThan(0);
});

it("weights extractionCeilingBySector by active value added in evaluateDemandScaleRampForTurn", () => {
  const corpId = new ObjectId();
  const bigMineId = new ObjectId();
  const smallMineIds = Array.from({ length: 12 }, () => new ObjectId());
  const sectors = [
    { _id: bigMineId, countryId: "US", producerSettlement: { profit: 5_000_000, turn: 49 } },
    ...smallMineIds.map((_id) => ({
      _id,
      countryId: "US",
      producerSettlement: { profit: 5_000, turn: 49 },
    })),
  ];
  const lookups = {
    preset: "2027-default",
    corporations: [{ _id: corpId, countryId: "US" }],
    sectorsByCorp: new Map([[corpId.toString(), sectors]]),
    federalBudgets: [{ countryId: "US", currencyCode: "USD", spending: { byCategory: {} } }],
    exchangeRatesByCurrency: new Map([["USD", 1]]),
    priceRatioByCommodity: new Map([["food", 1.0]]),
    stateMetricsByState: new Map([
      ["US_CA", { labourEmployment: initializeEmployment(100_000, 5, 1_000, 49) }],
    ]),
  } as unknown as CorporationLookups;

  const weighted = evaluateDemandScaleRampForTurn({
    turn: 50,
    env: {
      demandScaleRampStage: DEMAND_SCALE_RAMP_STAGE.ACTIVE,
      demandScaleRampMax: 0.01,
      demandScaleRampGlideShare: 1,
      demandScaleRampMaxRise: 0.1,
    } as unknown as ProducerPhysicalEnv,
    lookups,
    states: [{ _id: "US_CA", countryId: "US", gdp: 4_000_000, population: 40_000_000 }],
    activePlantVaByState: new Map([["US_CA", 100_000_000]]),
    extractionCeilingBySector: new Map([
      [bigMineId.toString(), { utilization: 0.99, weight: 5_000_000 }],
      ...smallMineIds.map((id) => [id.toString(), { utilization: 0.3, weight: 4_000 }] as const),
    ]),
    householdWallets: new Map([["w-ca", { accountId: "w-ca", stateId: "US_CA", countryId: "US" }]]),
    householdOpening: new Map([["w-ca", 20_000_000]]),
    wageBillByWallet: new Map([["w-ca", 50_000_000]]),
    priorStateByCountry: {
      US: { demandScale: 0.001, plateauIndex: 0, greenStreakAtPlateau: 0, turn: 49 },
    },
    liveHouseholdWalletCashAnchorByCountry: new Map([["US", 20_000_000]]),
  });

  const usTel = weighted?.telemetryByCountry.US;
  expect(usTel?.extractionCeilingFactor).toBeGreaterThan(0.95);
  expect(usTel?.tripwireReason).toBeNull();
  expect(usTel?.demandScale).toBeCloseTo(0.0011, 8);
});
