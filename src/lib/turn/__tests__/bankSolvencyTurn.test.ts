import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter, BankLoan, DepositInsuranceFund } from "@/lib/db/types/bank";
import type { Corporation } from "@/lib/db/types";
import {
  CONTAGION_PANIC_TURNS,
  FLIGHT_RATE_BY_BAND,
  processBankSolvencyTurn,
} from "../bankSolvencyTurn";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/crises/bankFailureResponseWindow", () => ({
  ensureBankFailureResponseWindow: vi.fn().mockResolvedValue(new ObjectId()),
}));

const TURN = 200;

function makeCharter(overrides: Partial<BankCharter> = {}): BankCharter {
  return {
    type: "retail",
    status: "active",
    currency: "USD",
    charteredTurn: 1,
    postedCapital: 50_000,
    cashReserves: 50_000,
    depositOffset: 0,
    lendingOffset: 0,
    totalDeposits: 1_000_000,
    totalLoans: 300_000,
    npcDeposits: 1_000_000,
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
    liquidCapital: 40_000,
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

describe("processBankSolvencyTurn", () => {
  let db: MockDb;
  let persisted: ReturnType<typeof createInMemoryDb>;
  let liveCorps: Map<string, Corporation>;
  let cbState: { externalBroadMoney: number };
  let loans: BankLoan[];
  let historyInserts: unknown[];
  let fundState: DepositInsuranceFund;
  let charactersByBank: Map<string, { _id: ObjectId; savings: number; holder: string }[]>;
  let _treasuryBalance: number;

  function seedBanks(corps: Corporation[]) {
    // Shallow-clone charter only; structuredClone breaks BSON ObjectId.
    liveCorps = new Map(
      corps.map((c) => [
        c._id.toString(),
        { ...c, bankCharter: c.bankCharter ? { ...c.bankCharter } : undefined },
      ])
    );
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    db.collection("gameConfig");
    db.collection("gameState");
    db.collection("centralBanks");
    db.collection("corporations");
    db.collection("bankLoans");
    db.collection("bankCharterHistory");
    db.collection("characters");
    db.collection("depositInsuranceFunds");
    db.collection("federalBudget");
    db.collection("interbankLoans");
    db.collection("exchangeRates");
    db.collection("indexFunds");
    db.collection("bonds");

    liveCorps = new Map();
    cbState = { externalBroadMoney: 50_000_000 };
    loans = [];
    historyInserts = [];
    charactersByBank = new Map();
    _treasuryBalance = 100_000_000;
    fundState = {
      _id: "USD",
      balance: 5_000_000,
      insuredCap: 5_000_000,
      premiumsCollectedLifetime: 0,
      payoutsLifetime: 0,
      treasuryBackstopLifetime: 0,
    };

    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
      bankContagionEnabled: true,
    });
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentTurn: TURN,
    });

    db.collectionMocks.centralBanks!.findOne.mockResolvedValue({
      _id: "US",
      bankReserveRequirement: 0.1,
    });
    db.collectionMocks.centralBanks!.updateOne.mockImplementation(async (_f, update) => {
      const inc = (update as { $inc?: { externalBroadMoney?: number } }).$inc;
      if (typeof inc?.externalBroadMoney === "number") {
        cbState.externalBroadMoney += inc.externalBroadMoney;
      }
      return { matchedCount: 1, modifiedCount: 1 };
    });

    db.collectionMocks.characters!.find.mockImplementation((filter: Record<string, unknown>) => {
      const holderKey = Object.keys(filter).find((k) =>
        k.startsWith("currencyBalances.savingsHolder.")
      );
      if (!holderKey) return findCursor([]);
      const bankHex = filter[holderKey] as string;
      const chars = charactersByBank.get(bankHex) ?? [];
      return findCursor(
        chars.map((c) => ({
          _id: c._id,
          currencyBalances: {
            savings: { USD: c.savings },
            savingsHolder: { USD: c.holder },
          },
        }))
      );
    });
    // The deposit-book waterfall flips holders with a single updateMany rather
    // than a per-depositor bulkWrite, because a pointer flip is not a money
    // movement and does not need one write per player.
    db.collectionMocks.characters!.updateMany.mockImplementation(
      async (filter: Record<string, unknown>, update: { $set?: Record<string, unknown> }) => {
        const holderKey = Object.keys(filter).find((k) =>
          k.startsWith("currencyBalances.savingsHolder.")
        );
        if (!holderKey) return { matchedCount: 0, modifiedCount: 0 };
        const bankHex = filter[holderKey] as string;
        const chars = charactersByBank.get(bankHex) ?? [];
        const next = update.$set?.["currencyBalances.savingsHolder.USD"];
        if (typeof next === "string") {
          for (const ch of chars) ch.holder = next;
        }
        return { matchedCount: chars.length, modifiedCount: chars.length };
      }
    );
    db.collectionMocks.characters!.bulkWrite.mockImplementation(async (ops: unknown[]) => {
      for (const op of ops as {
        updateOne: {
          filter: { _id: ObjectId };
          update: { $set?: Record<string, unknown>; $inc?: Record<string, number> };
        };
      }[]) {
        for (const chars of charactersByBank.values()) {
          const ch = chars.find((c) => c._id.equals(op.updateOne.filter._id));
          if (!ch) continue;
          const set = op.updateOne.update.$set ?? {};
          const inc = op.updateOne.update.$inc ?? {};
          if (typeof set["currencyBalances.savingsHolder.USD"] === "string") {
            ch.holder = set["currencyBalances.savingsHolder.USD"] as string;
          }
          if (typeof inc["currencyBalances.savings.USD"] === "number") {
            ch.savings += inc["currencyBalances.savings.USD"];
          }
        }
      }
      return { modifiedCount: ops.length, matchedCount: ops.length };
    });

    db.collectionMocks.depositInsuranceFunds!.updateOne.mockImplementation(async (_f, update) => {
      const u = update as {
        $setOnInsert?: Partial<DepositInsuranceFund>;
        $inc?: Record<string, number>;
      };
      if (u.$inc) {
        for (const [k, v] of Object.entries(u.$inc)) {
          (fundState as unknown as Record<string, number>)[k] =
            ((fundState as unknown as Record<string, number>)[k] ?? 0) + v;
        }
      }
      return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
    });
    db.collectionMocks.depositInsuranceFunds!.findOne.mockImplementation(async () => ({
      ...fundState,
    }));

    db.collectionMocks.federalBudget!.updateOne.mockImplementation(async (_f, update) => {
      const inc = (update as { $inc?: { treasuryBalance?: number } }).$inc;
      if (typeof inc?.treasuryBalance === "number") _treasuryBalance += inc.treasuryBalance;
      return { matchedCount: 1, modifiedCount: 1 };
    });

    db.collectionMocks.bankLoans!.aggregate.mockImplementation((pipeline: unknown[]) => {
      const match = (
        pipeline[0] as {
          $match?: {
            bankCorporationId?: { $in?: ObjectId[] };
            $or?: Array<{ status: string; lastProcessedTurn?: number }>;
          };
        }
      )?.$match;
      const ids = match?.bankCorporationId?.$in ?? [];
      const grouped = new Map<
        string,
        { _id: { bankCorporationId: ObjectId; status: string }; total: number }
      >();
      for (const loan of loans) {
        if (!ids.some((id) => loan.bankCorporationId.equals(id))) continue;
        if (
          !match?.$or?.some(
            (branch) =>
              loan.status === branch.status &&
              (branch.lastProcessedTurn === undefined ||
                loan.lastProcessedTurn === branch.lastProcessedTurn)
          )
        )
          continue;
        const key = `${loan.bankCorporationId}:${loan.status}`;
        const row = grouped.get(key) ?? {
          _id: { bankCorporationId: loan.bankCorporationId, status: loan.status },
          total: 0,
        };
        row.total += loan.outstanding;
        grouped.set(key, row);
      }
      return { toArray: vi.fn().mockResolvedValue([...grouped.values()]) };
    });

    db.collectionMocks.bankCharterHistory!.insertOne.mockImplementation(async (doc) => {
      historyInserts.push(doc);
      return { insertedId: (doc as { _id: ObjectId })._id };
    });

    db.collectionMocks.interbankLoans!.aggregate.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collectionMocks.interbankLoans!.find.mockReturnValue(findCursor([]));
    db.collectionMocks.interbankLoans!.updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    db.collectionMocks.interbankLoans!.updateMany.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });
    db.collectionMocks.exchangeRates!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        { currencyCode: "USD", rate: 1 },
        { currencyCode: "EUR", rate: 1 },
      ]),
    });
    // Preserve the fixture's live balance handles while using the real in-memory
    // filter/update contract for durable projections and their journal receipts.
    persisted = createInMemoryDb();
    Object.defineProperty(persisted.collection("corporations"), "docs", {
      get: () => [...liveCorps.values()],
    });
    Object.defineProperty(persisted.collection("depositInsuranceFunds"), "docs", {
      get: () => [fundState],
    });
    const centralBank = { _id: "US", bankReserveRequirement: 0.1 };
    Object.defineProperty(centralBank, "externalBroadMoney", {
      enumerable: true,
      get: () => cbState.externalBroadMoney,
      set: (value: number) => {
        cbState.externalBroadMoney = value;
      },
    });
    persisted.collection("centralBanks").docs.push(centralBank);
    const budget = { _id: "federal", countryId: "US" };
    Object.defineProperty(budget, "treasuryBalance", {
      enumerable: true,
      get: () => _treasuryBalance,
      set: (value: number) => {
        _treasuryBalance = value;
      },
    });
    persisted.collection("federalBudget").docs.push(budget);
    for (const name of [
      "bankMoneyMoves",
      "corporations",
      "centralBanks",
      "depositInsuranceFunds",
      "federalBudget",
    ]) {
      db.collection(name);
      const backing = persisted.collection(name);
      for (const method of [
        "find",
        "findOne",
        "insertOne",
        "updateOne",
        "findOneAndUpdate",
        "bulkWrite",
      ] as const)
        db.collectionMocks[name]![method].mockImplementation(
          backing[method].bind(backing) as never
        );
    }
  });

  it("publishes healthy banks in one batch and preserves replay stamps", async () => {
    const banks = Array.from({ length: 4 }, () =>
      makeBankCorp(makeCharter({ cashReserves: 2_000_000, panicTurns: 2 }))
    );
    seedBanks(banks);
    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(summary.banksEvaluated).toBe(4);
    expect(summary.failures).toBe(0);
    expect(db.collectionMocks.corporations!.bulkWrite).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
    for (const bank of liveCorps.values()) {
      expect(bank.bankCharter?.lastSolvencyTurn).toBe(TURN);
      expect(bank.bankCharter?.panicTurns).toBe(1);
    }
    expect((await processBankSolvencyTurn(db as unknown as Db, TURN)).banksEvaluated).toBe(0);
    expect(db.collectionMocks.corporations!.bulkWrite).toHaveBeenCalledTimes(1);
  });

  it("reads the feature policy exactly once per turn", async () => {
    await processBankSolvencyTurn(db as unknown as Db, TURN);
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

  it("is a no-op when private banking is disabled", async () => {
    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: false,
    });
    const corp = makeBankCorp(makeCharter());
    seedBanks([corp]);

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(summary).toEqual({
      banksEvaluated: 0,
      fled: 0,
      failures: 0,
      contagionTriggered: 0,
      depositorsResolved: 0,
      insurancePaid: 0,
      haircutsApplied: 0,
      forcedLiquidations: 0,
    });
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("leaves an unfinished flight receipt for recovery without decoding it", async () => {
    // Nothing to fly (the book is already empty), but the prior band still asks
    // the question, and an open receipt means a debit may be half-delivered.
    const corp = makeBankCorp(
      makeCharter({ npcDeposits: 0, cashReserves: 1_000_000, warningBand: "amber" }),
      { liquidCapital: 40_000 }
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;
    const flightKey = `solvency-deposit-flight:${corp._id.toString()}:${TURN}`;
    await persisted
      .collection("bankMoneyMoves")
      .insertOne({ _id: flightKey, status: "partial", legs: [] });

    await processBankSolvencyTurn(db as unknown as Db, TURN);

    expect(db.collectionMocks.bankMoneyMoves!.findOne).toHaveBeenCalledWith(
      { _id: flightKey, status: "partial" },
      { projection: { _id: 1 } }
    );
  });

  it("amber band triggers 10% NPC flight with money conservation", async () => {
    // Flight keys on the PRIOR published band, so the fixture sets it directly.
    // Cash must cover the outflow: deposits carry their cash now, so a bank
    // holding 1,000,000 of deposits on 50,000 of cash is not a state the engine
    // can reach, and a run capped by empty tills would test nothing.
    const npcDeposits = 1_000_000;
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 50_000,
        cashReserves: 1_000_000,
        totalDeposits: 1_000_000,
        totalLoans: 300_000,
        npcDeposits,
        // Flight keys on the PRIOR published band (warn one turn before it bites).
        warningBand: "amber",
      }),
      { liquidCapital: 40_000 }
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;

    const externalBefore = cbState.externalBroadMoney;
    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);

    const live = liveCorps.get(corp._id.toString())!;
    const expectedOutflow = npcDeposits * FLIGHT_RATE_BY_BAND.amber;
    expect(summary.fled).toBe(expectedOutflow);
    expect(live.bankCharter!.npcDeposits).toBe(npcDeposits - expectedOutflow);
    // Conservation: what leaves the bank arrives in the household pool, and the
    // bank's cash falls by the same amount. Depositors take their money.
    expect(cbState.externalBroadMoney).toBe(externalBefore + expectedOutflow);
    expect(live.bankCharter!.cashReserves).toBe(1_000_000 - expectedOutflow);
    expect(summary.failures).toBe(0);
  });

  it("red band with thin capital fails the bank, archives history, and resolves depositors", async () => {
    const npcDeposits = 500_000;
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 10_000,
        cashReserves: 10_000,
        totalDeposits: 1_000_000,
        totalLoans: 500_000,
        npcDeposits,
        warningBand: "red",
      }),
      { liquidCapital: 10_000 }
    );
    const depositor = {
      _id: new ObjectId(),
      savings: 80_000,
      holder: corp._id.toString(),
    };
    charactersByBank.set(corp._id.toString(), [depositor]);
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.2;

    const externalBefore = cbState.externalBroadMoney;
    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    const live = liveCorps.get(corp._id.toString())!;

    expect(live.bankCharter!.warningBand).toBe("red");
    expect(summary.failures).toBe(1);
    expect(live.bankCharter!.status).toBe("failed");
    expect(live.bankCharter!.failedTurn).toBe(TURN);
    expect(historyInserts).toHaveLength(1);
    expect((historyInserts[0] as { reason: string }).reason).toBe("failed");
    expect((historyInserts[0] as { charter: BankCharter }).charter.status).toBe("failed");

    // Resolution: NPC returned (after flight), holders flipped, charter stamped.
    const fledNpc = npcDeposits * FLIGHT_RATE_BY_BAND.red;
    const npcAfterFlight = npcDeposits - fledNpc;
    expect(summary.depositorsResolved).toBe(1);
    expect(live.bankCharter!.npcDeposits).toBe(0);
    expect(live.bankCharter!.depositorsResolvedTurn).toBe(TURN);
    expect(depositor.holder).toBe("centralBank");
    expect(depositor.savings).toBe(80_000);
    expect(cbState.externalBroadMoney).toBe(externalBefore + fledNpc + npcAfterFlight);
    const { ensureBankFailureResponseWindow } =
      await import("@/lib/crises/bankFailureResponseWindow");
    expect(ensureBankFailureResponseWindow).not.toHaveBeenCalled();
  });

  it("warns a liquid green bank with a shallow hole and closes it only at the deadline (ticket 1910)", async () => {
    db.collection("notifications");
    const notices = persisted.collection("notifications");
    for (const method of ["find", "findOne", "insertOne", "updateOne"] as const)
      db.collectionMocks.notifications![method].mockImplementation(
        notices[method].bind(notices) as never
      );
    // Assets 1,300,000 against 1,320,000 owed: a 20,000 hole, 1.5% of the book,
    // with ten times the required reserves in the vault.
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 0,
        cashReserves: 1_000_000,
        totalLoans: 300_000,
        npcDeposits: 1_320_000,
        totalDeposits: 1_320_000,
        warningBand: "green",
      })
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;

    const first = await processBankSolvencyTurn(db as unknown as Db, TURN);
    const live = liveCorps.get(corp._id.toString())!;
    expect(first.failures).toBe(0);
    expect(live.bankCharter!.status).toBe("active");
    expect(live.bankCharter!.insolventSinceTurn).toBe(TURN);
    expect(notices.docs).toHaveLength(1);
    expect(notices.docs[0]).toMatchObject({ type: "bank_supervision_breach", read: false });
    expect(notices.docs[0].message).toContain(`turn ${TURN + 12}`);
    expect(notices.docs[0].message).not.toMatch(/[\u2013\u2014]/);

    // Still short on the next turn: same clock, no second notice.
    await processBankSolvencyTurn(db as unknown as Db, TURN + 1);
    expect(live.bankCharter!.status).toBe("active");
    expect(live.bankCharter!.insolventSinceTurn).toBe(TURN);
    expect(notices.docs).toHaveLength(1);

    const deadline = await processBankSolvencyTurn(db as unknown as Db, TURN + 12);
    expect(deadline.failures).toBe(1);
    expect(live.bankCharter!.status).toBe("failed");
  });

  it("clears the cure window once the owner closes the gap", async () => {
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 0,
        cashReserves: 1_100_000,
        totalLoans: 300_000,
        npcDeposits: 1_320_000,
        totalDeposits: 1_320_000,
        warningBand: "green",
        insolventSinceTurn: TURN - 1,
      })
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    const live = liveCorps.get(corp._id.toString())!;
    expect(summary.failures).toBe(0);
    expect(live.bankCharter!.insolventSinceTurn).toBeUndefined();
  });

  it("opens a country response window for new red stress that has not failed", async () => {
    const corp = makeBankCorp(
      makeCharter({
        cashReserves: 100_000,
        totalDeposits: 1_000_000,
        npcDeposits: 1_000_000,
        totalLoans: 900_000,
        warningBand: "amber",
        panicTurns: 4,
      })
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "1991-default",
      currentYear: 1991,
      currentTurn: TURN,
    });

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    const { ensureBankFailureResponseWindow } =
      await import("@/lib/crises/bankFailureResponseWindow");

    expect(summary.failures).toBe(0);
    expect(liveCorps.get(corp._id.toString())!.bankCharter!.status).toBe("active");
    expect(liveCorps.get(corp._id.toString())!.bankCharter!.warningBand).toBe("red");
    expect(ensureBankFailureResponseWindow).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        bankId: corp._id,
        countryId: "US",
        charteredTurn: 1,
        currentTurn: TURN,
      })
    );
    const riskPublicationOrder =
      db.collectionMocks.corporations!.bulkWrite.mock.invocationCallOrder.find((_order, index) =>
        (
          db.collectionMocks.corporations!.bulkWrite.mock.calls[index]![0] as {
            updateOne: { update: { $set?: Record<string, unknown> } };
          }[]
        ).some((op) => op.updateOne.update.$set?.["bankCharter.warningBand"] === "red")
      );
    expect(riskPublicationOrder).toBeDefined();
    expect(vi.mocked(ensureBankFailureResponseWindow).mock.invocationCallOrder[0]).toBeLessThan(
      riskPublicationOrder!
    );
  });

  it("resolves a prior-turn failed charter that predates this code", async () => {
    const corp = makeBankCorp(
      makeCharter({
        status: "failed",
        failedTurn: TURN - 5,
        postedCapital: 0,
        cashReserves: 0,
        totalDeposits: 40_000,
        npcDeposits: 40_000,
        lastSolvencyTurn: TURN - 5,
      }),
      { liquidCapital: 0 }
    );
    seedBanks([corp]);
    fundState.balance = 40_000;

    const externalBefore = cbState.externalBroadMoney;
    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    const live = liveCorps.get(corp._id.toString())!;

    expect(summary.banksEvaluated).toBe(0);
    expect(summary.depositorsResolved).toBe(1);
    expect(summary.insurancePaid).toBe(40_000);
    expect(live.bankCharter!.depositorsResolvedTurn).toBe(TURN);
    expect(live.bankCharter!.npcDeposits).toBe(0);
    expect(cbState.externalBroadMoney).toBe(externalBefore + 40_000);
  });

  it("contagion sets panicTurns on same-currency peers only", async () => {
    const failing = makeBankCorp(
      makeCharter({
        postedCapital: 10_000,
        cashReserves: 10_000,
        totalDeposits: 1_000_000,
        totalLoans: 500_000,
        npcDeposits: 500_000,
        currency: "USD",
        warningBand: "red",
      }),
      { liquidCapital: 10_000 }
    );
    const usdPeer = makeBankCorp(
      makeCharter({
        postedCapital: 500_000,
        cashReserves: 500_000,
        totalDeposits: 100_000,
        totalLoans: 10_000,
        npcDeposits: 50_000,
        currency: "USD",
        panicTurns: 1,
      }),
      { liquidCapital: 1_000_000 }
    );
    const gbpPeer = makeBankCorp(
      makeCharter({
        postedCapital: 500_000,
        cashReserves: 500_000,
        totalDeposits: 100_000,
        totalLoans: 10_000,
        npcDeposits: 50_000,
        currency: "GBP",
        panicTurns: 0,
      }),
      { liquidCapital: 1_000_000, liquidCurrencyCode: "GBP", countryId: "UK" }
    );
    seedBanks([failing, usdPeer, gbpPeer]);

    db.collectionMocks.centralBanks!.findOne.mockImplementation(
      async (filter: { _id?: string }) => {
        if (filter?._id === "GB" || filter?._id === "UK") {
          return { _id: filter._id, bankReserveRequirement: 0.1 };
        }
        return { _id: "US", bankReserveRequirement: 0.2 };
      }
    );

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(summary.failures).toBe(1);
    expect(summary.contagionTriggered).toBeGreaterThanOrEqual(1);

    const usdLive = liveCorps.get(usdPeer._id.toString())!;
    const gbpLive = liveCorps.get(gbpPeer._id.toString())!;
    expect(usdLive.bankCharter!.panicTurns).toBe(CONTAGION_PANIC_TURNS);
    expect(gbpLive.bankCharter!.panicTurns).toBe(0);
  });

  it("respects the contagion kill switch", async () => {
    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
      bankContagionEnabled: false,
    });

    const failing = makeBankCorp(
      makeCharter({
        postedCapital: 10_000,
        cashReserves: 10_000,
        totalDeposits: 1_000_000,
        totalLoans: 500_000,
        npcDeposits: 500_000,
        warningBand: "red",
      }),
      { liquidCapital: 10_000 }
    );
    const peer = makeBankCorp(
      makeCharter({
        postedCapital: 500_000,
        cashReserves: 500_000,
        totalDeposits: 100_000,
        totalLoans: 10_000,
        npcDeposits: 50_000,
        panicTurns: 2,
      }),
      { liquidCapital: 1_000_000 }
    );
    seedBanks([failing, peer]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.2;

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(summary.failures).toBe(1);
    expect(summary.contagionTriggered).toBe(0);
    // Peer decays instead of receiving contagion.
    expect(liveCorps.get(peer._id.toString())!.bankCharter!.panicTurns).toBe(1);
  });

  it("decays panicTurns by 1 when not newly panicked", async () => {
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 500_000,
        cashReserves: 500_000,
        totalDeposits: 100_000,
        totalLoans: 10_000,
        npcDeposits: 50_000,
        panicTurns: 3,
      }),
      { liquidCapital: 1_000_000 }
    );
    seedBanks([corp]);
    persisted.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;

    await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(liveCorps.get(corp._id.toString())!.bankCharter!.panicTurns).toBe(2);
  });

  it("is idempotent on lastSolvencyTurn", async () => {
    const corp = makeBankCorp(
      makeCharter({
        postedCapital: 50_000,
        cashReserves: 50_000,
        totalDeposits: 1_000_000,
        totalLoans: 300_000,
        npcDeposits: 1_000_000,
        lastSolvencyTurn: TURN,
      }),
      { liquidCapital: 40_000 }
    );
    seedBanks([corp]);

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(summary.banksEvaluated).toBe(0);
    expect(db.collectionMocks.corporations!.updateOne).not.toHaveBeenCalled();
  });

  it("force-liquidates a leverage breach and applies the confidence penalty", async () => {
    const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
    resetCorpFxRateCacheForTests();

    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
      bankPropTradingEnabled: true,
      bankContagionEnabled: true,
    });

    const targetId = new ObjectId();
    // L=50k + P=50k + M=1M - D=850k → equity=250k; ratio=4 → force
    const ib = makeBankCorp(
      makeCharter({
        type: "investment",
        postedCapital: 50_000,
        cashReserves: 50_000,
        totalDeposits: 0,
        totalLoans: 0,
        npcDeposits: 0,
        interbankDebt: 850_000,
        propBook: [
          {
            asset: "equity",
            ref: targetId.toString(),
            units: 100_000,
            costBasis: 1_000_000,
            markValue: 1_000_000,
          },
        ],
        propBookMarkValue: 1_000_000,
      }),
      { liquidCapital: 50_000 }
    );
    const memory = createInMemoryDb();
    memory.seed("gameConfig", [
      {
        _id: "default",
        privateBankingEnabled: true,
        bankPropTradingEnabled: true,
        bankContagionEnabled: true,
      },
    ]);
    memory.seed("gameState", [{ _id: "current", currentTurn: TURN }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", [
      { _id: "US", reserveRequirementRatio: 0.1, externalBroadMoney: 100_000_000 },
    ]);
    memory.seed("corporations", [
      { ...ib },
      {
        _id: targetId,
        sharePrice: 10,
        liquidCurrencyCode: "USD",
        countryId: "US",
      },
    ]);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(memory as unknown as Db);
    const summary = await processBankSolvencyTurn(memory as unknown as Db, TURN);
    expect(summary.banksEvaluated).toBe(1);
    expect(summary.forcedLiquidations).toBe(1);
    const live = (await memory
      .collection("corporations")
      .findOne({ _id: ib._id })) as unknown as Corporation;
    const equity =
      (live.bankCharter!.cashReserves ?? 0) +
      (live.bankCharter!.propBookMarkValue ?? 0) -
      (live.bankCharter!.interbankDebt ?? 0) -
      (live.bankCharter!.cbMarginDebt ?? 0);
    expect(live.bankCharter!.propBookMarkValue ?? 0).toBeLessThanOrEqual(3 * equity + 1e-6);
    expect(live.bankCharter!.confidence).toBeDefined();
    expect(live.bankCharter!.confidence!).toBeLessThan(1);
  });

  it("unwinds prop-book bond holdings back to publicFloat before marking a bank failed", async () => {
    const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
    resetCorpFxRateCacheForTests();

    const bondId = new ObjectId();
    const bank = makeBankCorp(
      makeCharter({
        type: "retail",
        postedCapital: 0,
        cashReserves: 0,
        totalDeposits: 0,
        totalLoans: 0,
        npcDeposits: 0,
        propBook: [
          { asset: "bond", ref: bondId.toString(), units: 25, costBasis: 500, markValue: 500 },
        ],
        propBookMarkValue: 500,
        interbankDebt: 50_000,
        cbMarginDebt: 20_000,
        panicTurns: 4,
      }),
      { liquidCapital: 0 }
    );
    const memory = createInMemoryDb();
    // Disable prop trading so forceLiquidateToLeverageCap does not pre-clear the
    // book — this exercises bankSolvencyTurn's failure-time unwind directly.
    memory.seed("gameConfig", [
      {
        _id: "default",
        privateBankingEnabled: true,
        bankPropTradingEnabled: false,
        bankContagionEnabled: true,
      },
    ]);
    memory.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: TURN }]);
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
    memory.seed("centralBanks", [
      { _id: "US", reserveRequirementRatio: 0.1, externalBroadMoney: 100_000_000 },
    ]);
    memory.seed("corporations", [{ ...bank, bankCharter: { ...bank.bankCharter! } }]);
    memory.seed("bonds", [
      {
        _id: bondId,
        marketPrice: 1,
        faceValue: 20,
        currencyCode: "USD",
        matured: false,
        publicFloat: 75,
        status: "active",
        holders: [
          {
            corporationId: bank._id,
            holderType: "corporation",
            units: 25,
            purchasedAt: new Date(),
            totalInvested: 500,
          },
        ],
      },
    ]);
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(memory as unknown as Db);

    const resolved = await processBankSolvencyTurn(memory as unknown as Db, TURN);
    expect(resolved.failures).toBe(1);

    const updated = (await memory
      .collection("corporations")
      .findOne({ _id: bank._id })) as unknown as Corporation;
    expect(updated.bankCharter!.status).toBe("failed");
    expect(updated.bankCharter!.propBook).toEqual([]);
    expect(updated.bankCharter!.propBookMarkValue).toBe(0);
    // The 500 unwind credit lands in cashReserves and is then drained by the
    // resolution waterfall against the bank's 70,000 of debt.
    expect(
      memory
        .collection("financialTxLog")
        .docs.some(
          (tx) =>
            tx.type === "bank_prop_trade_sell" &&
            tx.amount === 500 &&
            (tx.meta as { reason?: string } | undefined)?.reason === "bank_failure_prop_unwind"
        )
    ).toBe(true);

    const bond = memory.collection("bonds").docs[0] as {
      publicFloat: number;
      holders: Array<{ corporationId: ObjectId; units: number }>;
    };
    expect(bond.publicFloat).toBe(100);
    expect(bond.holders).toHaveLength(0);
  });

  it("fails an insolvent investment bank on red band and writes off funding", async () => {
    const { resetCorpFxRateCacheForTests } = await import("@/lib/currency/corporationCapital");
    resetCorpFxRateCacheForTests();

    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
      bankPropTradingEnabled: true,
      bankContagionEnabled: true,
    });

    const lenderId = new ObjectId();
    const ib = makeBankCorp(
      makeCharter({
        type: "investment",
        postedCapital: 0,
        cashReserves: 0,
        totalDeposits: 0,
        totalLoans: 0,
        npcDeposits: 0,
        propBook: [],
        propBookMarkValue: 0,
        interbankDebt: 50_000,
        cbMarginDebt: 20_000,
        // Heavy defaults + no capital → red confidence
        panicTurns: 4,
      }),
      { liquidCapital: 0 }
    );
    seedBanks([ib]);

    const interbankLoan = {
      _id: new ObjectId(),
      lenderCorporationId: lenderId,
      borrowerCorporationId: ib._id,
      currency: "USD" as const,
      principal: 50_000,
      outstanding: 50_000,
      ratePercent: 5,
      originatedTurn: 1,
      status: "current" as const,
    };
    persisted.seed("interbankLoans", [interbankLoan]);
    const interbank = persisted.collection("interbankLoans");
    for (const method of ["find", "findOne", "updateOne"] as const)
      db.collectionMocks.interbankLoans![method].mockImplementation(
        interbank[method].bind(interbank) as never
      );

    const opened = await processBankSolvencyTurn(db as unknown as Db, TURN);
    expect(opened.failures).toBe(0);
    const live = liveCorps.get(ib._id.toString())!;
    expect(live.bankCharter!.status).toBe("active");
    expect(live.bankCharter!.insolventSinceTurn).toBe(TURN);

    const summary = await processBankSolvencyTurn(db as unknown as Db, TURN + 12);
    expect(summary.failures).toBe(1);
    expect(live.bankCharter!.status).toBe("failed");
    expect(live.bankCharter!.interbankDebt).toBe(0);
    expect(live.bankCharter!.cbMarginDebt).toBe(0);
    expect(interbank.docs[0].status).toBe("defaulted");
  });
});
