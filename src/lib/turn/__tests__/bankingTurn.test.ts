import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter, BankLoan, DepositInsuranceFund } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { MIN_DEPOSIT_RATE_PERCENT, MIN_LENDING_RATE_PERCENT } from "@/lib/banking/rates";
import {
  BASE_PREMIUM_ANNUAL,
  computeInsurancePremium,
  computeReserveRatioActual,
  getInsuredCap,
  sumInsuredPlayerDeposits,
} from "@/lib/banking/insurance";
import {
  ARREARS_DEFAULT_TURNS,
  MAX_NPC_FLOW_PER_TURN_FRACTION,
  processBankingTurn,
} from "../bankingTurn";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const TURN = 100;

function makeCharter(overrides: Partial<BankCharter> = {}): BankCharter {
  return {
    type: "retail",
    status: "active",
    currency: "USD",
    charteredTurn: 1,
    postedCapital: 10_000_000,
    cashReserves: 10_000_000,
    depositOffset: 0,
    lendingOffset: 0,
    totalDeposits: 0,
    totalLoans: 0,
    npcDeposits: 0,
    blacklist: {},
    ...overrides,
  };
}

function makeBankCorp(
  charter: BankCharter,
  overrides: Partial<Corporation> & { _id?: ObjectId } = {}
): Corporation {
  const { _id, ...rest } = overrides;
  return {
    _id: _id ?? new ObjectId(),
    name: "Test Bank",
    type: "financial",
    liquidCapital: 50_000_000,
    liquidCurrencyCode: "USD",
    countryId: "US",
    ceoId: new ObjectId(),
    userId: new ObjectId(),
    headquartersState: "CA",
    bankCharter: charter,
    ...rest,
  } as unknown as Corporation;
}

function findCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    project: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
  };
}

/** True when a Mongo equality selector matches the live value (`{ $exists: false }` means absent). */
function selectorMatches(observed: unknown, live: unknown): boolean {
  if (observed !== null && typeof observed === "object") {
    return "$exists" in observed && observed.$exists === false && live === undefined;
  }
  return observed === live;
}

describe.each([false, true, undefined])("processBankingTurn (batch reads: %s)", bankingScenarios);

function bankingScenarios(batchPerBankReads: boolean | undefined) {
  let db: MockDb;
  let bankId: ObjectId;
  let bankCorp: Corporation;
  let liveCorp: Corporation;
  let cbState: { externalBroadMoney: number; primeRate: number };
  let characterState: {
    _id: ObjectId;
    savings: number;
    personal: number;
    holder: string;
  };
  let loans: BankLoan[];
  let fundState: DepositInsuranceFund;
  let persisted: ReturnType<typeof createInMemoryDb>;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    db.collection("gameConfig");
    db.collection("gameState");
    db.collection("centralBanks");
    db.collection("corporations");
    db.collection("characters");
    db.collection("bankLoans");
    db.collection("states");
    db.collection("depositInsuranceFunds");
    db.collection("interbankLoans");
    db.collection("corporateSectors");

    bankId = new ObjectId();
    bankCorp = makeBankCorp(makeCharter({ npcDeposits: 1_000_000 }), {
      _id: bankId,
      liquidCapital: 0,
    });
    liveCorp = structuredClone(bankCorp);

    cbState = { externalBroadMoney: 100_000_000, primeRate: 4 };
    characterState = {
      _id: new ObjectId(),
      savings: 48_000,
      personal: 100_000,
      holder: bankId.toString(),
    };
    loans = [];
    fundState = {
      _id: "USD",
      balance: 0,
      insuredCap: 5_000_000,
      premiumsCollectedLifetime: 0,
      payoutsLifetime: 0,
      treasuryBackstopLifetime: 0,
    };

    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
    });
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentTurn: TURN,
    });

    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: cbState.primeRate,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: cbState.externalBroadMoney,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    db.collectionMocks.centralBanks!.findOne.mockImplementation(async () => ({
      _id: "US",
      primeRate: cbState.primeRate,
      inflationHistory: [{ turn: 1, rate: 0 }],
      externalBroadMoney: cbState.externalBroadMoney,
      bankReserveRequirement: 0.1,
    }));

    db.collectionMocks.depositInsuranceFunds!.updateOne.mockImplementation(async (_f, update) => {
      const u = update as {
        $setOnInsert?: Partial<DepositInsuranceFund>;
        $inc?: Record<string, number>;
        $min?: Record<string, number>;
      };
      if (u.$inc) {
        for (const [k, v] of Object.entries(u.$inc)) {
          (fundState as unknown as Record<string, number>)[k] =
            ((fundState as unknown as Record<string, number>)[k] ?? 0) + v;
        }
      }
      if (u.$min) {
        for (const [k, v] of Object.entries(u.$min)) {
          const current = (fundState as unknown as Record<string, number>)[k];
          if (current === undefined || v < current) {
            (fundState as unknown as Record<string, number>)[k] = v;
          }
        }
      }
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    });
    db.collectionMocks.depositInsuranceFunds!.findOne.mockImplementation(async () => ({
      ...fundState,
    }));
    db.collectionMocks.centralBanks!.updateOne.mockImplementation(async (_f, update) => {
      const inc = (update as { $inc?: { externalBroadMoney?: number } }).$inc;
      if (typeof inc?.externalBroadMoney === "number") {
        cbState.externalBroadMoney += inc.externalBroadMoney;
      }
      return { matchedCount: 1, modifiedCount: 1 };
    });

    db.collectionMocks.corporations!.find.mockReturnValue(findCursor([bankCorp]));
    db.collectionMocks.corporations!.findOne.mockImplementation(
      async (filter: { _id?: ObjectId }) => {
        if (filter?._id && bankId.equals(filter._id)) {
          return structuredClone(liveCorp);
        }
        return null;
      }
    );
    db.collectionMocks.corporations!.updateOne.mockImplementation(async (filter, update) => {
      const f = filter as { _id?: ObjectId };
      if (f._id && bankId.equals(f._id)) {
        const u = update as {
          $set?: Record<string, unknown>;
          $inc?: Record<string, number>;
        };
        if (u.$set) {
          if (typeof u.$set.liquidCapital === "number") {
            liveCorp.liquidCapital = u.$set.liquidCapital as number;
          }
          if (typeof u.$set["bankCharter.cashReserves"] === "number") {
            liveCorp.bankCharter!.cashReserves = u.$set["bankCharter.cashReserves"] as number;
          }
          if (typeof u.$set["bankCharter.npcDeposits"] === "number") {
            liveCorp.bankCharter!.npcDeposits = u.$set["bankCharter.npcDeposits"] as number;
          }
          if (typeof u.$set["bankCharter.totalDeposits"] === "number") {
            liveCorp.bankCharter!.totalDeposits = u.$set["bankCharter.totalDeposits"] as number;
          }
          if (typeof u.$set["bankCharter.totalLoans"] === "number") {
            liveCorp.bankCharter!.totalLoans = u.$set["bankCharter.totalLoans"] as number;
          }
          if (typeof u.$set["bankCharter.lastBankingTurn"] === "number") {
            liveCorp.bankCharter!.lastBankingTurn = u.$set["bankCharter.lastBankingTurn"] as number;
          }
          if (typeof u.$set["bankCharter.lastBankingIncome"] === "number") {
            liveCorp.bankCharter!.lastBankingIncome = u.$set[
              "bankCharter.lastBankingIncome"
            ] as number;
          }
          if (typeof u.$set["bankCharter.lastBankingIncomeTurn"] === "number") {
            liveCorp.bankCharter!.lastBankingIncomeTurn = u.$set[
              "bankCharter.lastBankingIncomeTurn"
            ] as number;
          }
          // Per-turn earnings split (issue 1748): same stamp, same turn.
          for (const key of [
            "bankCharter.lastBankingDepositInterest",
            "bankCharter.lastBankingLoanInterest",
            "bankCharter.lastBankingInterbankInterestPaid",
            "bankCharter.lastBankingInterbankInterestReceived",
            "bankCharter.lastBankingFacilityInterest",
            "bankCharter.lastBankingInsurancePremium",
            "bankCharter.lastBankingWriteoffs",
          ] as const) {
            if (typeof u.$set[key] === "number") {
              (liveCorp.bankCharter as unknown as Record<string, number>)[key.slice(12)] = u.$set[
                key
              ] as number;
            }
          }
          if (typeof u.$set["bankCharter.depositCeiling"] === "number") {
            liveCorp.bankCharter!.depositCeiling = u.$set["bankCharter.depositCeiling"] as number;
          }
        }
        if (u.$inc?.liquidCapital) {
          liveCorp.liquidCapital = (liveCorp.liquidCapital ?? 0) + u.$inc.liquidCapital;
        }
        if (u.$inc?.["bankCharter.cashReserves"]) {
          liveCorp.bankCharter!.cashReserves =
            (liveCorp.bankCharter!.cashReserves ?? 0) + u.$inc["bankCharter.cashReserves"];
        }
      }
      return { matchedCount: 1, modifiedCount: 1 };
    });

    const aggregateCursor = {
      toArray: vi.fn().mockResolvedValue([{ total: characterState.savings }]),
    };
    db.collectionMocks.characters!.aggregate.mockReturnValue(aggregateCursor);

    db.collectionMocks.characters!.find.mockImplementation((filter: Record<string, unknown>) => {
      const holderKey = `currencyBalances.savingsHolder.USD`;
      if (filter[holderKey] === bankId.toString()) {
        return findCursor([
          {
            _id: characterState._id,
            currencyBalances: {
              savings: { USD: characterState.savings },
              personal: { USD: characterState.personal },
              savingsHolder: { USD: characterState.holder },
            },
          },
        ]);
      }
      return findCursor([]);
    });
    db.collectionMocks.characters!.findOne.mockImplementation(
      async (filter: { _id?: ObjectId }) => {
        if (filter?._id && characterState._id.equals(filter._id)) {
          return {
            _id: characterState._id,
            currencyBalances: {
              savings: { USD: characterState.savings },
              personal: { USD: characterState.personal },
            },
          };
        }
        return null;
      }
    );
    db.collectionMocks.characters!.bulkWrite.mockImplementation(async (ops: unknown[]) => {
      for (const op of ops as {
        updateOne: { filter: { _id: ObjectId }; update: { $inc?: Record<string, number> } };
      }[]) {
        const inc = op.updateOne.update.$inc ?? {};
        if (typeof inc["currencyBalances.savings.USD"] === "number") {
          characterState.savings += inc["currencyBalances.savings.USD"];
        }
        if (typeof inc["currencyBalances.personal.USD"] === "number") {
          characterState.personal += inc["currencyBalances.personal.USD"];
        }
      }
      return { modifiedCount: ops.length, matchedCount: ops.length };
    });
    db.collectionMocks.characters!.updateOne.mockImplementation(async (filter, update) => {
      const f = filter as { _id?: ObjectId };
      if (f._id && characterState._id.equals(f._id)) {
        const inc = (update as { $inc?: Record<string, number> }).$inc ?? {};
        if (typeof inc["currencyBalances.personal.USD"] === "number") {
          characterState.personal += inc["currencyBalances.personal.USD"];
        }
        if (typeof inc["currencyBalances.savings.USD"] === "number") {
          characterState.savings += inc["currencyBalances.savings.USD"];
        }
      }
      return { matchedCount: 1, modifiedCount: 1 };
    });

    // GDP: 1_000_000 millions → $1T face (keeps NPC book non-zero but tests can ignore)
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 1_000_000 }]));

    db.collectionMocks.interbankLoans!.find.mockReturnValue(findCursor([]));
    db.collectionMocks.interbankLoans!.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });

    // Settlement effects need durable document receipts, not write-count stubs.
    // Keep the phase's mutable fixture handles while delegating affected storage.
    persisted = createInMemoryDb();
    liveCorp = bankCorp;
    persisted.collection("corporations").docs.push({ ...liveCorp });
    liveCorp = persisted.collection("corporations").docs[0] as unknown as Corporation;
    bankCorp = liveCorp;
    const savings = {},
      personal = {},
      holder = {};
    Object.defineProperty(savings, "USD", {
      enumerable: true,
      get: () => characterState.savings,
      set: (value: number) => {
        characterState.savings = value;
      },
    });
    Object.defineProperty(personal, "USD", {
      enumerable: true,
      get: () => characterState.personal,
      set: (value: number) => {
        characterState.personal = value;
      },
    });
    Object.defineProperty(holder, "USD", {
      enumerable: true,
      get: () => characterState.holder,
      set: (value: string) => {
        characterState.holder = value;
      },
    });
    persisted.collection("characters").docs.push({
      _id: characterState._id,
      currencyBalances: { savings, personal, savingsHolder: holder },
    });
    // Tests replace the current loan cohort. Keep that handle, but apply real
    // filters, projection receipts and cleanup instead of assuming filter._id.
    Object.defineProperty(persisted.collection("bankLoans"), "docs", { get: () => loans });
    for (const name of ["bankMoneyMoves", "financialTxLog", "bankLoans"]) {
      db.collection(name);
      const backing = persisted.collection(name);
      for (const method of ["find", "findOne", "insertOne", "updateOne", "bulkWrite"] as const)
        db.collectionMocks[name]![method].mockImplementation(
          backing[method].bind(backing) as never
        );
    }
    for (const name of ["characters", "corporations"]) {
      const backing = persisted.collection(name);
      for (const method of ["findOne", "updateOne", "bulkWrite"] as const)
        db.collectionMocks[name]![method].mockImplementation(
          backing[method].bind(backing) as never
        );
    }
    db.collectionMocks.corporations!.find.mockImplementation(
      persisted.collection("corporations").find.bind(persisted.collection("corporations")) as never
    );
    db.collectionMocks.characters!.find.mockImplementation(
      persisted.collection("characters").find.bind(persisted.collection("characters")) as never
    );

    // Default: large financial capacity so ceiling does not bind existing tests
    // (250_000 units × 0.5 × 1.2M = 150B).
    db.collectionMocks.corporateSectors!.find.mockReturnValue(
      findCursor([
        { corporationId: bankId, capitalStock: 250_000, sectorType: "financial", revenue: 0 },
      ])
    );
  });

  if (batchPerBankReads !== false) {
    it("starts cohort reads while the premium receipt read is pending", async () => {
      let releasePremium!: () => void;
      const premiumPending = new Promise<void>((resolve) => {
        releasePremium = resolve;
      });
      const moneyMoves = persisted.collection("bankMoneyMoves");
      const originalFind = moneyMoves.find.bind(moneyMoves);
      db.collectionMocks.bankMoneyMoves!.find.mockImplementation(((
        filter: Record<string, unknown>
      ) => {
        const cursor = originalFind(filter);
        const keys = (filter as { _id?: { $in?: string[] } })._id?.$in;
        if (!keys?.some((key) => key.startsWith("insurance-premium:"))) return cursor;
        return {
          toArray: async () => {
            await premiumPending;
            return cursor.toArray();
          },
        };
      }) as never);

      const turn = processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
      try {
        await vi.waitFor(() => {
          expect(db.collectionMocks.corporateSectors!.find).toHaveBeenCalledOnce();
          expect(db.collectionMocks.bankLoans!.find).toHaveBeenCalled();
        });
      } finally {
        releasePremium();
      }
      expect((await turn).banksProcessed).toBe(1);
    });
  }

  it("recovers paid underwriting receipts without running the bank pass when private banking is disabled", async () => {
    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: false,
    });
    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(summary).toEqual({
      banksProcessed: 0,
      depositInterestPaid: 0,
      depositInterestShortfall: 0,
      loanInterestCollected: 0,
      loanPrincipalRepaid: 0,
      defaultsWrittenOff: 0,
      npcDepositDelta: 0,
      npcBulkShortfall: 0,
      premiumShortfall: 0,
      interbankInterestPaid: 0,
      interbankDefaultsWrittenOff: 0,
      cbMarginInterestPaid: 0,
      cbMarginInterestShortfall: 0,
      deadBankLoansServiced: 0,
      deadBankRecoveredToEstate: 0,
      deadBankRecoveredToInsurer: 0,
      unfinishedSettlements: 0,
      recovery: {
        resumedSettlements: 0,
        stillPartial: 0,
        estatesRecovered: 0,
        estatesStillResolving: 0,
      },
    });
    expect(db.collectionMocks.corporations!.find.mock.calls.map((call) => call[0])).toEqual([
      { "bankUnderwritingFunding.turn": { $lt: TURN } },
      {
        "bankCharter.resolutionClaimedTurn": { $lt: TURN },
        "bankCharter.depositorsResolvedTurn": { $exists: false },
      },
    ]);
    expect(db.collectionMocks.centralBanks!.find).not.toHaveBeenCalled();
  });

  it("reads the feature policy exactly once per turn", async () => {
    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    // Other readers (the ledger shadow flag, tx-log settings) share the
    // document; only the banking policy projection is counted here.
    const policyReads = db.collectionMocks.gameConfig!.findOne.mock.calls.filter(
      (call: unknown[]) =>
        typeof call[1] === "object" &&
        call[1] !== null &&
        "privateBankingEnabled" in
          ((call[1] as { projection?: Record<string, unknown> }).projection ?? {})
    );
    expect(policyReads).toHaveLength(1);
  });

  it("is idempotent: second call same turn is a no-op", async () => {
    const first = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(first.banksProcessed).toBe(1);
    expect(liveCorp.bankCharter!.lastBankingTurn).toBe(TURN);

    const cbBefore = cbState.externalBroadMoney;
    const liqBefore = liveCorp.bankCharter!.cashReserves;
    const savBefore = characterState.savings;

    const second = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(second.banksProcessed).toBe(0);
    expect(cbState.externalBroadMoney).toBe(cbBefore);
    expect(liveCorp.bankCharter!.cashReserves).toBe(liqBefore);
    expect(characterState.savings).toBe(savBefore);
  });

  it("does not publish turn aggregates onto a replacement charter", async () => {
    const originalUpdate = db.collectionMocks.corporations!.updateOne.getMockImplementation();
    expect(originalUpdate).toBeDefined();
    let publicationFilter: Record<string, unknown> | undefined;
    db.collectionMocks.corporations!.updateOne.mockImplementation(async (filter, update) => {
      const selector = filter as Record<string, unknown>;
      const patch = update as { $set?: Record<string, unknown> };
      if (patch.$set?.["bankCharter.lastBankingTurn"] === TURN) {
        publicationFilter = selector;
        liveCorp.bankCharter = makeCharter({
          ...liveCorp.bankCharter,
          charteredTurn: TURN + 1,
          currency: "EUR",
        });
        const current = liveCorp.bankCharter;
        const epochMatches =
          selector["bankCharter.charteredTurn"] === undefined ||
          selector["bankCharter.charteredTurn"] === current.charteredTurn;
        const currencyMatches =
          selector["bankCharter.currency"] === undefined ||
          selector["bankCharter.currency"] === current.currency;
        if (!epochMatches || !currencyMatches) return { matchedCount: 0, modifiedCount: 0 };
      }
      return originalUpdate!(filter, update);
    });

    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    expect(publicationFilter?.["bankCharter.charteredTurn"]).toBe(1);
    expect(publicationFilter?.["bankCharter.currency"]).toBe("USD");
    expect(publicationFilter?.countryId).toBe("US");
    expect(liveCorp.bankCharter?.charteredTurn).toBe(TURN + 1);
    expect(liveCorp.bankCharter?.currency).toBe("EUR");
    expect(liveCorp.bankCharter?.lastBankingTurn).toBeUndefined();
  });

  it("does not overwrite a funded coupon that lands after the banking snapshot", async () => {
    const originalUpdate = db.collectionMocks.corporations!.updateOne.getMockImplementation();
    expect(originalUpdate).toBeDefined();
    const publicationFilters: Array<Record<string, unknown>> = [];
    db.collectionMocks.corporations!.updateOne.mockImplementation(async (filter, update) => {
      const selector = filter as Record<string, unknown>;
      const patch = update as { $set?: Record<string, unknown> };
      if (patch.$set?.["bankCharter.lastBankingTurn"] === TURN) {
        publicationFilters.push(selector);
        liveCorp.bankCharter!.sovereignCouponIncomePaidLifetime = 20;
        liveCorp.bankCharter!.treasuryRealizedGainPaidLifetime = 6;
        const charter = liveCorp.bankCharter!;
        const incomeTurnMatches = selectorMatches(
          selector["bankCharter.lastBankingIncomeTurn"],
          charter.lastBankingIncomeTurn
        );
        const couponMatches = selectorMatches(
          selector["bankCharter.lastBankingSovereignCouponIncome"],
          charter.lastBankingSovereignCouponIncome
        );
        const gainMatches = selectorMatches(
          selector["bankCharter.lastBankingTreasuryRealizedGain"],
          charter.lastBankingTreasuryRealizedGain
        );
        const couponPaidMatches = selectorMatches(
          selector["bankCharter.sovereignCouponIncomePaidLifetime"],
          charter.sovereignCouponIncomePaidLifetime
        );
        const gainPaidMatches = selectorMatches(
          selector["bankCharter.treasuryRealizedGainPaidLifetime"],
          charter.treasuryRealizedGainPaidLifetime
        );
        if (
          !incomeTurnMatches ||
          !couponMatches ||
          !gainMatches ||
          !couponPaidMatches ||
          !gainPaidMatches
        )
          return { matchedCount: 0, modifiedCount: 0 };
      }
      return originalUpdate!(filter, update);
    });

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    expect(publicationFilters).toHaveLength(2);
    expect(publicationFilters[0]["bankCharter.lastBankingIncomeTurn"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[0]["bankCharter.lastBankingSovereignCouponIncome"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[0]["bankCharter.lastBankingTreasuryRealizedGain"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[1]["bankCharter.lastBankingIncomeTurn"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[0]["bankCharter.sovereignCouponIncomePaidLifetime"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[0]["bankCharter.treasuryRealizedGainPaidLifetime"]).toEqual({
      $exists: false,
    });
    expect(publicationFilters[1]["bankCharter.sovereignCouponIncomePaidLifetime"]).toBe(20);
    expect(publicationFilters[1]["bankCharter.treasuryRealizedGainPaidLifetime"]).toBe(6);
    expect(liveCorp.bankCharter?.lastBankingIncome).toBeCloseTo(
      (liveCorp.bankCharter?.lastBankingLoanInterest ?? 0) +
        (liveCorp.bankCharter?.lastBankingLoanOriginationFees ?? 0) -
        (liveCorp.bankCharter?.lastBankingDepositInterest ?? 0) -
        (liveCorp.bankCharter?.lastBankingInsurancePremium ?? 0) -
        (liveCorp.bankCharter?.lastBankingWriteoffs ?? 0) +
        (liveCorp.bankCharter?.lastBankingSovereignCouponIncome ?? 0) +
        (liveCorp.bankCharter?.lastBankingTreasuryRealizedGain ?? 0) +
        (liveCorp.bankCharter?.lastBankingUnderwritingFees ?? 0),
      5
    );
    expect(liveCorp.bankCharter?.lastBankingTurn).toBe(TURN);
    expect(summary.banksProcessed).toBe(1);
    expect(liveCorp.bankCharter?.lastBankingSovereignCouponIncome).toBe(20);
    expect(liveCorp.bankCharter?.lastBankingTreasuryRealizedGain).toBe(6);
    expect(liveCorp.bankCharter?.sovereignCouponIncomeBookedLifetime).toBe(20);
    expect(liveCorp.bankCharter?.treasuryRealizedGainBookedLifetime).toBe(6);
  });

  it.each(["current", "legacy"])(
    "recovers %s household fee funding after cash moves but tranche insertion fails",
    async (format) => {
      db.collectionMocks.bankLoans!.insertOne.mockRejectedValueOnce(
        new Error("tranche write interrupted")
      );
      const first = await processBankingTurn(db as unknown as Db, TURN, {
        batchPerBankReads,
      }).catch(() => undefined);
      expect(first?.banksProcessed ?? 0).toBe(0);
      const vaultAfterInterrupted = liveCorp.bankCharter!.cashReserves;
      const poolAfterInterrupted = cbState.externalBroadMoney;
      expect(loans).toHaveLength(0);
      if (format === "legacy") {
        const read = db.collectionMocks.bankMoneyMoves!.findOne.getMockImplementation()!;
        db.collectionMocks.bankMoneyMoves!.findOne.mockImplementation(async (...args) => {
          const record = await read(...args);
          if (record) delete record.event;
          return record;
        });
      }
      const retry = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
      expect(retry.banksProcessed).toBe(1);
      expect(liveCorp.bankCharter!.cashReserves).toBeCloseTo(vaultAfterInterrupted!, 6);
      expect(cbState.externalBroadMoney).toBeCloseTo(poolAfterInterrupted, 6);
      const fee = liveCorp.bankCharter!.loanOriginationFeesLifetime ?? 0;
      expect(fee).toBeGreaterThan(0);
      expect(liveCorp.bankCharter!.lastBankingLoanOriginationFees).toBe(fee);
      expect(loans.length).toBeGreaterThan(0);
      await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
      expect(liveCorp.bankCharter!.loanOriginationFeesLifetime).toBe(fee);
    }
  );

  it("charges no new household fee when an empty pool cannot repay a winding-down book", async () => {
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: cbState.primeRate,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    liveCorp.bankCharter!.npcDeposits = 0;
    liveCorp.bankCharter!.cashReserves = 0;
    characterState.savings = 0;
    liveCorp.bankCharter!.totalLoans = 20_000;
    loans.push({
      _id: new ObjectId(),
      bankCorporationId: bankId,
      charteredTurn: 1,
      currency: "USD",
      borrowerType: "npcBulk",
      principal: 20_000,
      outstanding: 20_000,
      ratePercent: 5,
      originatedTurn: TURN - 1,
      termTurns: 48,
      status: "current",
    });
    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(liveCorp.bankCharter!.lastBankingLoanOriginationFees).toBe(0);
    expect(liveCorp.bankCharter!.loanOriginationFeesLifetime ?? 0).toBe(0);
    expect(cbState.externalBroadMoney).toBe(0);
  });

  it("conserves deposit interest: character + npc credits == bank cash debit (net of premium)", async () => {
    // Disable NPC flow by setting npcDeposits already at a stable target-ish
    // and give the bank enough cash. Use depositOffset so rate is known.
    liveCorp.bankCharter!.depositOffset = 0;
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    // Zero broad money → no NPC deposit flow; npc interest = 0
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      primeRate: 4,
      inflationHistory: [{ turn: 1, rate: 0 }],
      externalBroadMoney: 0,
      bankReserveRequirement: 0.1,
    });
    // No NPC bulk income either
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    const liqBefore = liveCorp.bankCharter!.cashReserves ?? 0;
    const savBefore = characterState.savings;
    const fundBefore = fundState.balance;
    // Pointer model: the bank pays only the premium over the CB base APY.
    // deposit rate = max(0.05, 4+0) = 4%, base = max(0.5, 4-0)/2 = 2%,
    // premium = 2%. Interest = 48000 * 0.02 / 48 = 20.
    const expectedInterest = (savBefore * 2) / 100 / TURNS_PER_YEAR;

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    const characterCredit = characterState.savings - savBefore;
    const premiumPaid = fundState.balance - fundBefore;
    const liquidDebit = liqBefore - (liveCorp.bankCharter!.cashReserves ?? 0);
    expect(summary.depositInterestPaid).toBeCloseTo(expectedInterest, 5);
    expect(characterCredit).toBeCloseTo(expectedInterest, 5);
    expect(liquidDebit).toBeCloseTo(expectedInterest + premiumPaid, 5);
    expect(liveCorp.bankCharter!.lastBankingIncome).toBeCloseTo(-expectedInterest - premiumPaid, 5);
    expect(liveCorp.bankCharter!.lastBankingIncomeTurn).toBe(TURN);
  });

  it("includes already-paid Treasury coupons in the per-turn earnings split", async () => {
    liveCorp.bankCharter!.depositOffset = 0;
    liveCorp.bankCharter!.npcDeposits = 0;
    liveCorp.bankCharter!.sovereignCouponIncomePaidLifetime = 25;
    liveCorp.bankCharter!.treasuryRealizedGainPaidLifetime = 8;
    bankCorp.bankCharter!.npcDeposits = 0;
    // Zero broad money → no NPC deposit flow; npc interest = 0
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      primeRate: 4,
      inflationHistory: [{ turn: 1, rate: 0 }],
      externalBroadMoney: 0,
      bankReserveRequirement: 0.1,
    });
    // No NPC bulk income either
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    const savBefore = characterState.savings;
    const fundBefore = fundState.balance;
    // Pointer model: the bank pays only the premium over the CB base APY.
    // deposit rate = max(0.05, 4+0) = 4%, base = 2%, premium = 2%.
    // Interest = 48000 * 0.02 / 48 = 20.
    const expectedInterest = (savBefore * 2) / 100 / TURNS_PER_YEAR;

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    const charter = liveCorp.bankCharter!;
    const premiumPaid = fundState.balance - fundBefore;
    expect(charter.lastBankingIncomeTurn).toBe(TURN);
    // The split carries the same ledgered figures the summary reports.
    expect(charter.lastBankingDepositInterest!).toBeCloseTo(expectedInterest, 5);
    expect(charter.lastBankingDepositInterest!).toBeCloseTo(summary.depositInterestPaid, 5);
    expect(charter.lastBankingLoanInterest!).toBeCloseTo(summary.loanInterestCollected, 5);
    expect(charter.lastBankingSovereignCouponIncome).toBe(25);
    expect(charter.lastBankingTreasuryRealizedGain).toBe(8);
    expect(charter.sovereignCouponIncomeBookedLifetime).toBe(25);
    expect(charter.treasuryRealizedGainBookedLifetime).toBe(8);
    expect(charter.lastBankingInsurancePremium!).toBeCloseTo(premiumPaid, 5);
    expect(charter.lastBankingWriteoffs!).toBeCloseTo(summary.defaultsWrittenOff, 5);
    // No interbank or facility legs in this fixture: those lines stay zero.
    expect(charter.lastBankingInterbankInterestPaid ?? -1).toBe(0);
    expect(charter.lastBankingInterbankInterestReceived ?? -1).toBe(0);
    expect(charter.lastBankingFacilityInterest ?? -1).toBe(0);
    // The net reconciles exactly from the split: no hidden lines.
    expect(charter.lastBankingIncome!).toBeCloseTo(
      charter.lastBankingLoanInterest! -
        charter.lastBankingDepositInterest! -
        charter.lastBankingInsurancePremium! -
        charter.lastBankingWriteoffs! +
        charter.lastBankingSovereignCouponIncome! +
        charter.lastBankingTreasuryRealizedGain!,
      5
    );
  });

  it("conserves insurance premium: fund gain == bank cash debit", async () => {
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      primeRate: 4,
      inflationHistory: [{ turn: 1, rate: 0 }],
      externalBroadMoney: 0,
      bankReserveRequirement: 0.1,
    });
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    characterState.savings = 480_000;
    db.collectionMocks.characters!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ total: 480_000 }]),
    });

    const liqBefore = liveCorp.bankCharter!.cashReserves ?? 0;
    const fundBefore = fundState.balance;
    const savBefore = characterState.savings;

    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    const interestPaid = characterState.savings - savBefore;
    const premiumPaid = fundState.balance - fundBefore;
    const liquidDebit = liqBefore - (liveCorp.bankCharter!.cashReserves ?? 0);

    expect(premiumPaid).toBeGreaterThan(0);
    expect(fundState.premiumsCollectedLifetime).toBeCloseTo(premiumPaid, 8);
    expect(liquidDebit).toBeCloseTo(interestPaid + premiumPaid, 5);

    const cap = await getInsuredCap(db as unknown as Db, "USD");
    const insured = sumInsuredPlayerDeposits([characterState.savings], cap);
    expect(fundState.insuredDepositExposureTurnsLifetime).toBeCloseTo(insured, 8);
    expect(fundState.pricingEvidenceStartTurn).toBe(TURN);
    const premiumKey = `insurance-premium:${bankId.toString()}:${liveCorp.bankCharter!.charteredTurn}:${TURN}`;
    const premiumReceipts = persisted.collection("bankMoneyMoves").docs as Array<{ _id: string }>;
    expect(premiumReceipts.filter((receipt) => receipt._id === premiumKey)).toHaveLength(1);
    // Premium was computed on post-interest balances; reverse-check magnitude.
    const liqAfterInterest = liqBefore - interestPaid;
    const actual = computeReserveRatioActual(liqAfterInterest, characterState.savings);
    const expectedPremium = computeInsurancePremium(insured, actual, 0.1);
    expect(premiumPaid).toBeCloseTo(expectedPremium, 5);
    expect(BASE_PREMIUM_ANNUAL).toBe(0.004);

    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(fundState.insuredDepositExposureTurnsLifetime).toBeCloseTo(insured, 8);
    expect(premiumReceipts.filter((receipt) => receipt._id === premiumKey)).toHaveLength(1);
  });

  it("conserves NPC deposit flow: delta == -externalBroadMoney delta", async () => {
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    characterState.savings = 0;
    db.collectionMocks.characters!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ total: 0 }]),
    });
    db.collectionMocks.characters!.find.mockReturnValue(findCursor([]));

    const broadBefore = 100_000_000;
    cbState.externalBroadMoney = broadBefore;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: broadBefore,
        },
      ])
    );

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    const broadAfter = cbState.externalBroadMoney;
    const npcAfter = liveCorp.bankCharter!.npcDeposits ?? 0;

    // Every leg between the bank and the household pool, in one identity:
    //   pool pays  = deposit migration in + loan interest collected
    //   pool receives = loan principal handed out to households
    // Origination is the leg added when deposits started carrying their cash:
    // lending is no longer an asset conjured from nothing, so the money it
    // hands over has to leave the pool's counterparty and land back in it.
    // Principal handed out = what is still outstanding + what defaulted, since
    // the tranche is written down in the same pass it is originated.
    // The household book is one tranche PER CREDIT BAND, so this has to sum
    // them; reading the first band alone understates the principal lent.
    const npcLoanOutstanding = loans
      .filter((loan) => loan.borrowerType === "npcBulk")
      .reduce((sum, loan) => sum + (loan.outstanding ?? 0), 0);
    const principalLent = npcLoanOutstanding + summary.defaultsWrittenOff;
    const fees = liveCorp.bankCharter!.lastBankingLoanOriginationFees ?? 0;
    expect(fees).toBeGreaterThan(0);
    expect(liveCorp.bankCharter!.loanOriginationFeesLifetime).toBe(fees);
    expect(broadBefore - broadAfter).toBeCloseTo(
      summary.npcDepositDelta + summary.loanInterestCollected - principalLent + fees,
      5
    );
    // npcDeposits also receives deposit interest after the flow, so final stock
    // is delta + interest, not delta alone.
    expect(npcAfter).toBeGreaterThanOrEqual(summary.npcDepositDelta);
    expect(npcLoanOutstanding).toBeLessThanOrEqual(npcAfter * 0.9 + 1e-6);
    expect(Math.abs(summary.npcDepositDelta)).toBeLessThanOrEqual(
      MAX_NPC_FLOW_PER_TURN_FRACTION * Math.max(summary.npcDepositDelta, broadBefore) + 1e-6
    );
  });

  it("pays deposit interest pro rata when bank cash is insufficient and never goes negative", async () => {
    liveCorp.bankCharter!.cashReserves = 10;
    bankCorp.bankCharter!.cashReserves = 10;
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
        },
      ])
    );
    // Skip NPC bulk income by zeroing GDP
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    characterState.savings = 480_000; // premium due = 480000*0.02/48 = 200
    db.collectionMocks.characters!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ total: 480_000 }]),
    });

    const savBefore = characterState.savings;
    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    expect(summary.depositInterestShortfall).toBeGreaterThan(0);
    expect(summary.depositInterestPaid).toBeLessThanOrEqual(10 + 1e-9);
    expect(characterState.savings - savBefore).toBeCloseTo(summary.depositInterestPaid, 5);
    expect(liveCorp.bankCharter!.cashReserves ?? 0).toBeGreaterThanOrEqual(0);
  });

  it("pays no player premium when the posted rate sits below the CB base APY", async () => {
    // deposit rate floors at 0.05% while base is 2%: premium is zero, but NPC
    // interest (funded deposits) is still paid.
    liveCorp.bankCharter!.depositOffset = -4;
    bankCorp.bankCharter!.depositOffset = -4;
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
          bankReserveRequirement: 0.1,
        },
      ])
    );
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    const savBefore = characterState.savings;
    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    expect(characterState.savings - savBefore).toBe(0);
    expect(summary.depositInterestPaid).toBe(0);
    expect(summary.depositInterestShortfall).toBe(0);
  });

  it("conserves loan payment: borrower debit == bank credit; outstanding drops by principal", async () => {
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
        },
      ])
    );
    characterState.savings = 0;
    db.collectionMocks.characters!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ total: 0 }]),
    });
    db.collectionMocks.characters!.find.mockReturnValue(findCursor([]));
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    const outstanding = 4_800;
    const ratePercent = 4.8;
    const termTurns = 48;
    const loan: BankLoan = {
      _id: new ObjectId(),
      bankCorporationId: bankId,
      currency: "USD",
      borrowerType: "character",
      borrowerId: characterState._id,
      principal: outstanding,
      outstanding,
      ratePercent,
      originatedTurn: TURN,
      termTurns,
      status: "current",
    };
    loans = [loan];
    liveCorp.bankCharter!.totalLoans = outstanding;
    bankCorp.bankCharter!.totalLoans = outstanding;

    const personalBefore = characterState.personal;
    const liqBefore = liveCorp.bankCharter!.cashReserves ?? 0;

    const interestDue = (outstanding * (ratePercent / 100)) / TURNS_PER_YEAR;
    const principalDue = outstanding / termTurns;
    const paymentDue = interestDue + principalDue;

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });

    expect(summary.loanInterestCollected).toBeCloseTo(interestDue, 5);
    expect(summary.loanPrincipalRepaid).toBeCloseTo(principalDue, 5);
    expect(personalBefore - characterState.personal).toBeCloseTo(paymentDue, 5);
    expect((liveCorp.bankCharter!.cashReserves ?? 0) - liqBefore).toBeCloseTo(paymentDue, 5);
    expect(loans[0].outstanding).toBeCloseTo(outstanding - principalDue, 5);
    expect(loans[0].lastProcessedTurn).toBe(TURN);
  });

  it("defaults after ARREARS_DEFAULT_TURNS shortfalls and writes off exactly outstanding", async () => {
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    cbState.externalBroadMoney = 0;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: 0,
        },
      ])
    );
    characterState.savings = 0;
    characterState.personal = 0; // cannot pay
    db.collectionMocks.characters!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ total: 0 }]),
    });
    db.collectionMocks.characters!.find.mockReturnValue(findCursor([]));
    db.collectionMocks.states!.find.mockReturnValue(findCursor([{ _id: "CA", gdp: 0 }]));

    const outstanding = 10_000;
    const loan: BankLoan = {
      _id: new ObjectId(),
      bankCorporationId: bankId,
      currency: "USD",
      borrowerType: "character",
      borrowerId: characterState._id,
      principal: outstanding,
      outstanding,
      ratePercent: 5,
      originatedTurn: TURN - 10,
      termTurns: 48,
      status: "arrears",
      arrearsTurns: ARREARS_DEFAULT_TURNS - 1,
    };
    loans = [loan];
    liveCorp.bankCharter!.totalLoans = outstanding;

    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(summary.defaultsWrittenOff).toBeCloseTo(outstanding, 5);
    expect(loans[0].status).toBe("defaulted");
    expect(liveCorp.bankCharter!.totalLoans).toBeCloseTo(0, 5);
  });

  it("floors effective rates at the banking module mins", () => {
    expect(MIN_DEPOSIT_RATE_PERCENT).toBeGreaterThan(0);
    expect(MIN_LENDING_RATE_PERCENT).toBeGreaterThan(0);
  });

  it("stops NPC deposit inflow at the capacity ceiling", async () => {
    // Ceiling = 10 units × 0.5 × 1.2M = 6_000_000. Player holds 48k.
    db.collectionMocks.corporateSectors!.find.mockReturnValue(
      findCursor([{ corporationId: bankId, capitalStock: 10, sectorType: "financial", revenue: 0 }])
    );
    liveCorp.bankCharter!.npcDeposits = 0;
    bankCorp.bankCharter!.npcDeposits = 0;
    liveCorp.bankCharter!.branchCapacityShare = 0.5;
    bankCorp.bankCharter!.branchCapacityShare = 0.5;
    cbState.externalBroadMoney = 100_000_000;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([
        {
          _id: "US",
          primeRate: 4,
          inflationHistory: [{ turn: 1, rate: 0 }],
          externalBroadMoney: cbState.externalBroadMoney,
          bankReserveRequirement: 0.1,
        },
      ])
    );

    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    const npc = liveCorp.bankCharter!.npcDeposits ?? 0;
    const player = characterState.savings;
    const ceiling = liveCorp.bankCharter!.depositCeiling ?? 0;
    expect(ceiling).toBe(6_000_000);
    expect(npc + player).toBeLessThanOrEqual(ceiling + 1e-6);
    expect(npc).toBeGreaterThan(0);
  });

  it("withdraws NPC deposits on the cash increment of a large household pool", async () => {
    db.collectionMocks.corporateSectors!.find.mockReturnValue(findCursor([]));
    liveCorp.bankCharter!.npcDeposits = 257_499.6;
    bankCorp.bankCharter!.npcDeposits = 257_499.6;
    const pool = 750_000_000_000_000;
    cbState.externalBroadMoney = pool;
    db.collectionMocks.centralBanks!.find.mockReturnValue(
      findCursor([{ _id: "US", primeRate: 4, inflationHistory: [], externalBroadMoney: pool }])
    );
    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(summary.npcDepositDelta).toBe(-6_437.375);
    expect(
      persisted.collection("bankMoneyMoves").docs.find((row) => row.kind === "npc_deposit_flow")
    ).toMatchObject({
      status: "applied",
      legs: [
        { kind: "credit", amount: 6_437.375, applied: true },
        { kind: "debit", amount: 6_437.375, applied: true },
      ],
    });
  });

  it("allows NPC outflow even when total deposits exceed the ceiling", async () => {
    db.collectionMocks.corporateSectors!.find.mockReturnValue(
      findCursor([{ corporationId: bankId, capitalStock: 10, sectorType: "financial", revenue: 0 }])
    );
    // Ceiling 6M; start NPC well above it so flow must be outward.
    liveCorp.bankCharter!.npcDeposits = 20_000_000;
    bankCorp.bankCharter!.npcDeposits = 20_000_000;
    liveCorp.bankCharter!.branchCapacityShare = 0.5;
    bankCorp.bankCharter!.branchCapacityShare = 0.5;
    cbState.externalBroadMoney = 100_000_000;

    const before = liveCorp.bankCharter!.npcDeposits!;
    const summary = await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    expect(summary.npcDepositDelta).toBeLessThan(0);
    expect(liveCorp.bankCharter!.npcDeposits!).toBeLessThan(before);
  });

  it("grandfathers player deposits above the ceiling: NPC target goes to zero", async () => {
    // Tiny ceiling (1 unit × 0.5 × 1.2M = 600k); player holds 48k normally,
    // bump player savings above the ceiling.
    db.collectionMocks.corporateSectors!.find.mockReturnValue(
      findCursor([{ corporationId: bankId, capitalStock: 1, sectorType: "financial", revenue: 0 }])
    );
    characterState.savings = 2_000_000;
    const aggregateCursor = {
      toArray: vi.fn().mockResolvedValue([{ total: characterState.savings }]),
    };
    db.collectionMocks.characters!.aggregate.mockReturnValue(aggregateCursor);

    liveCorp.bankCharter!.npcDeposits = 500_000;
    bankCorp.bankCharter!.npcDeposits = 500_000;
    liveCorp.bankCharter!.branchCapacityShare = 0.5;
    bankCorp.bankCharter!.branchCapacityShare = 0.5;
    cbState.externalBroadMoney = 100_000_000;

    const before = liveCorp.bankCharter!.npcDeposits!;
    await processBankingTurn(db as unknown as Db, TURN, { batchPerBankReads });
    // NPC target is 0 -> outflow toward zero; player principal is grandfathered
    // (interest may still credit the savings balance).
    expect(liveCorp.bankCharter!.npcDeposits!).toBeLessThan(before);
    expect(characterState.savings).toBeGreaterThanOrEqual(2_000_000);
    expect(liveCorp.bankCharter!.depositCeiling).toBe(600_000);
  });
}

vi.mock("@/lib/budget/incomePayout", async () => {
  const { untaxedIncomePayout } = await import("@/lib/test-utils/untaxedIncomePayout");
  return { creditIncomeAfterTax: vi.fn(untaxedIncomePayout) };
});
