import { ObjectId, type Db } from "mongodb";
import { expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  loadNpcBulkInputs,
  serviceNpcBulkBook,
  settleNpcBulkBookWave,
} from "../npcBulkLoanService";
import { npcBulkInstalment } from "../rules/loans";
import { cashDeltaIsRepresented } from "../rules/representedCashDelta";
import { serviceDeadNpcBulkLoan } from "@/lib/turn/bankingTurn";
import type { Corporation } from "@/lib/db/types/corporation";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it.each([
  { direction: "repayment", loanFundingCapacity: 0, vaultDeltaSign: 1 },
  { direction: "origination", loanFundingCapacity: 1_000_000_000, vaultDeltaSign: -1 },
])(
  "settles $direction against a large household cash pool",
  async ({ loanFundingCapacity, vaultDeltaSign }) => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    const openingVault = 2_500_000_000_000;
    const openingPool = 750_000_000_000_000;
    const outstanding = 60_000_001;
    db.seed("corporations", [
      { _id: bankId, bankCharter: { cashReserves: openingVault, totalLoans: outstanding } },
    ]);
    db.seed("centralBanks", [{ _id: "US", externalBroadMoney: openingPool }]);
    db.seed("bankLoans", [
      {
        _id: loanId,
        bankCorporationId: bankId,
        charteredTurn: 1,
        borrowerType: "npcBulk",
        principal: outstanding,
        outstanding,
        ratePercent: 4,
        status: "current",
      },
    ]);

    const state = {
      cashReserves: openingVault,
      totalLoans: outstanding,
      cbDocId: "US",
      cb: { externalBroadMoney: openingPool },
      bankName: "Test bank",
      primeRatePercent: 4,
      loanFundingCapacity,
      requiredReserves: 0,
    };
    const service = () => serviceNpcBulkBook(db as unknown as Db, 2, bankId, 1, "USD", 4, state);
    const result = await service();
    const pool = await db.collection("centralBanks").findOne({ _id: "US" });
    const loan = await db.collection("bankLoans").findOne({ _id: loanId });
    const bank = await (db as unknown as Db)
      .collection<Corporation>("corporations")
      .findOne({ _id: bankId });
    const debited = openingPool - Number(pool?.externalBroadMoney);
    expect(Math.sign(debited)).toBe(vaultDeltaSign);
    expect(bank?.bankCharter?.cashReserves).toBe(result.cashReserves);
    expect(result.cashReserves - openingVault).toBe(debited);
    expect(state.cb.externalBroadMoney).toBe(pool?.externalBroadMoney);
    expect(loan?.lastProcessedTurn).toBe(2);
    expect((await service()).cashReserves).toBe(result.cashReserves);
    expect((await db.collection("centralBanks").findOne({ _id: "US" }))?.externalBroadMoney).toBe(
      pool?.externalBroadMoney
    );
  }
);

it("settles household tranches against the running pool and replays every bank receipt", async () => {
  const openingPool = 800_000;
  const ids = [new ObjectId(), new ObjectId()];
  const stateFor = (cb: { externalBroadMoney: number }) => ({
    cashReserves: 2_500_000,
    totalLoans: 60_000_001,
    cbDocId: "US",
    cb,
    bankName: "Test bank",
    primeRatePercent: 4,
    loanFundingCapacity: 0,
    requiredReserves: 0,
  });
  const setup = () => {
    const { db, memory } = createTransactionalMemoryDb();
    const cb = { externalBroadMoney: openingPool };
    memory.seed("centralBanks", [{ _id: "US", ...cb }]);
    memory.seed(
      "corporations",
      ids.map((_id) => ({
        _id,
        bankCharter: {
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          cashReserves: 2_500_000,
          totalLoans: 60_000_001,
        },
      }))
    );
    memory.seed(
      "bankLoans",
      ids.map((bankCorporationId) => ({
        _id: new ObjectId(),
        bankCorporationId,
        charteredTurn: 1,
        borrowerType: "npcBulk",
        principal: 60_000_001,
        outstanding: 60_000_001,
        ratePercent: 4,
        status: "current",
      }))
    );
    return { db, memory, cb };
  };
  const expected = setup();
  const sequential = [];
  for (const id of ids)
    sequential.push(
      await serviceNpcBulkBook(
        expected.db,
        2,
        id,
        1,
        "USD",
        4,
        stateFor(expected.cb),
        undefined,
        undefined,
        []
      )
    );
  const wave = setup();
  const requests = ids.map((bankId) => ({
    bankId,
    charteredTurn: 1,
    currency: "USD" as const,
    lendingRatePercent: 4,
    state: stateFor(wave.cb),
    interestEntries: [],
  }));
  const withInputs = async () => {
    const inputs = await loadNpcBulkInputs(wave.db, 2, requests);
    return requests.map((request) => ({
      ...request,
      preloaded: inputs.get(String(request.bankId)),
    }));
  };
  const results = await settleNpcBulkBookWave(wave.db, 2, await withInputs(), true);
  expect(results).toEqual(sequential);
  expect(wave.cb.externalBroadMoney).toBe(expected.cb.externalBroadMoney);
  expect(wave.memory.collection("bankMoneyMoves").docs).toEqual(
    ids.map((id) =>
      expect.objectContaining({
        kind: "npc_book_settlement",
        status: "applied",
        batchKey: expect.any(String),
        _id: expect.stringContaining(String(id)),
      })
    )
  );
  const after = wave.cb.externalBroadMoney;
  await settleNpcBulkBookWave(wave.db, 2, await withInputs(), true);
  expect(wave.cb.externalBroadMoney).toBe(after);
  expect(
    wave.memory
      .collection("bankLoans")
      .docs.every(({ lastProcessedTurn }) => lastProcessedTurn === 2)
  ).toBe(true);
});

it.each([{ path: "batch" }, { path: "per-loan" }])(
  "settles a dead bank's household tranche against a trillions pool and target ($path)",
  async ({ path }) => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    const openingPool = 12_383_351_315_659.174;
    const openingFund = 73_665_598_651_915.27;
    const outstanding = 59_546_669.20188884;
    db.seed("corporations", [
      {
        _id: bankId,
        name: "Dead bank",
        countryId: "US",
        bankCharter: {
          type: "retail",
          status: "failed",
          currency: "USD",
          charteredTurn: 758,
          cashReserves: 0,
          depositorsResolvedTurn: 1000,
        },
      },
    ]);
    db.seed("centralBanks", [{ _id: "US", externalBroadMoney: openingPool }]);
    db.seed("depositInsuranceFunds", [{ _id: "USD", balance: openingFund }]);
    db.seed("bankLoans", [
      {
        _id: loanId,
        bankCorporationId: bankId,
        charteredTurn: 758,
        borrowerType: "npcBulk",
        currency: "USD",
        principal: 294_243_400.9286813,
        outstanding,
        ratePercent: 7.75,
        originatedTurn: 759,
        status: "current",
        lastProcessedTurn: 1051,
      },
    ]);
    const target = {
      collection: "depositInsuranceFunds",
      filter: { _id: "USD" },
      path: "balance",
      note: "insurer recovery",
    };
    if (path === "per-loan") {
      const loan = (await db.collection("bankLoans").findOne({ _id: loanId })) as never;
      const recovered = await serviceDeadNpcBulkLoan(
        db as unknown as Db,
        1052,
        loan,
        "USD",
        target,
        false
      );
      expect(recovered.collected).toBeGreaterThan(0);
    } else {
      const { processDeadBankLoans } = await import("@/lib/banking/deadBankLoans");
      const { serviceDeadNpcBulkLoan } = await import("@/lib/turn/bankingTurn");
      const summary = await processDeadBankLoans(
        db as unknown as Db,
        1052,
        async (loanRow, bank, creditTarget, trackInsuranceRecovery) => {
          const recovered = await serviceDeadNpcBulkLoan(
            db as unknown as Db,
            1052,
            loanRow,
            bank.currency,
            creditTarget,
            trackInsuranceRecovery
          );
          return {
            collected: recovered.collected,
            interestCollected: recovered.interest,
            principalRepaid: recovered.principal,
            writtenOff: recovered.writtenOff,
          };
        }
      );
      expect(summary.loansServiced).toBe(1);
    }
    const poolAfter = Number(
      (await db.collection("centralBanks").findOne({ _id: "US" }))?.externalBroadMoney
    );
    const fundAfter = Number(
      (await db.collection("depositInsuranceFunds").findOne({ _id: "USD" }))?.balance
    );
    expect(openingPool - poolAfter).toBeGreaterThan(0);
    expect(fundAfter - openingFund).toBe(openingPool - poolAfter);
  }
);

it("retires a sub-cent household tranche on the cash grid instead of a rejected move", () => {
  const pool = 11_179_422_602_184.852;
  const instalment = npcBulkInstalment({
    outstanding: 0.017411144927872463,
    ratePercent: 7.75,
    defaultRatePercent: 1,
    currency: "USD",
    householdPool: pool,
    cashUnit: 0,
  });
  expect(instalment.collected).toBeGreaterThanOrEqual(0.005);
  expect(instalment.outstanding).toBe(0);
  expect(cashDeltaIsRepresented(pool, -instalment.collected)).toBe(true);
  const dust = npcBulkInstalment({
    outstanding: 0.003,
    ratePercent: 7.75,
    defaultRatePercent: 1,
    currency: "USD",
    householdPool: pool,
    cashUnit: 0,
  });
  expect(dust.collected).toBe(0);
  expect(dust.outstanding).toBe(0);
});

it.each([{ path: "batch" }, { path: "per-loan" }])(
  "services a dust dead-bank household tranche on a trillions pool ($path)",
  async ({ path }) => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    const openingPool = 11_179_422_602_184.852;
    const openingFund = 25_673_093_308.91191;
    const outstanding = 0.017411144927872463;
    db.seed("corporations", [
      {
        _id: bankId,
        name: "Dead bank",
        countryId: "US",
        bankCharter: {
          type: "retail",
          status: "failed",
          currency: "USD",
          charteredTurn: 77,
          cashReserves: 0,
          depositorsResolvedTurn: 1000,
        },
      },
    ]);
    db.seed("centralBanks", [{ _id: "US", externalBroadMoney: openingPool }]);
    db.seed("depositInsuranceFunds", [{ _id: "USD", balance: openingFund }]);
    db.seed("bankLoans", [
      {
        _id: loanId,
        bankCorporationId: bankId,
        charteredTurn: 77,
        borrowerType: "npcBulk",
        currency: "USD",
        principal: 3_446_204.334,
        outstanding,
        ratePercent: 7.75,
        originatedTurn: 78,
        status: "current",
        lastProcessedTurn: 1071,
      },
    ]);
    const target = {
      collection: "depositInsuranceFunds",
      filter: { _id: "USD" },
      path: "balance",
      note: "insurer recovery",
    };
    if (path === "per-loan") {
      const loan = (await db.collection("bankLoans").findOne({ _id: loanId })) as never;
      const recovered = await serviceDeadNpcBulkLoan(
        db as unknown as Db,
        1072,
        loan,
        "USD",
        target,
        false
      );
      expect(recovered.collected).toBeGreaterThan(0);
    } else {
      const { processDeadBankLoans } = await import("@/lib/banking/deadBankLoans");
      const summary = await processDeadBankLoans(
        db as unknown as Db,
        1072,
        async (loanRow, bank, creditTarget, trackInsuranceRecovery) => {
          const recovered = await serviceDeadNpcBulkLoan(
            db as unknown as Db,
            1072,
            loanRow,
            bank.currency,
            creditTarget,
            trackInsuranceRecovery
          );
          return {
            collected: recovered.collected,
            interestCollected: recovered.interest,
            principalRepaid: recovered.principal,
            writtenOff: recovered.writtenOff,
          };
        }
      );
      expect(summary.loansServiced).toBe(1);
    }
    const poolAfter = Number(
      (await db.collection("centralBanks").findOne({ _id: "US" }))?.externalBroadMoney
    );
    const fundAfter = Number(
      (await db.collection("depositInsuranceFunds").findOne({ _id: "USD" }))?.balance
    );
    expect(openingPool - poolAfter).toBeGreaterThan(0);
    expect(Math.abs(fundAfter - openingFund - (openingPool - poolAfter))).toBeLessThan(0.005);
    const loanAfter = (await db.collection("bankLoans").findOne({ _id: loanId })) as {
      outstanding?: number;
      status?: string;
    } | null;
    expect(loanAfter?.outstanding).toBe(0);
    expect(loanAfter?.status).toBe("repaid");
  }
);

it("truncates sub-grid interest when principal is zero or interest is below the grid", () => {
  const instalment = npcBulkInstalment({
    outstanding: 0.004,
    ratePercent: 1200,
    defaultRatePercent: 0,
    currency: "USD",
    householdPool: 100,
    cashUnit: 0,
  });
  expect(instalment.principal).toBe(0);
  expect(instalment.interest).toBe(0);
  expect(instalment.collected).toBe(0);

  const subGridInterest = npcBulkInstalment({
    outstanding: 100,
    ratePercent: 0.01,
    defaultRatePercent: 0,
    currency: "USD",
    householdPool: 100,
    cashUnit: 0,
  });
  expect(subGridInterest.interest).toBe(0);
});

it("grid-aligns Treasury backstop splits on dead-bank household batches while conserving total credit", async () => {
  const db = createInMemoryDb();
  const bankId = new ObjectId();
  const loanId = new ObjectId();
  const openingPool = 12_383_351_315_659.174;
  const openingFund = 73_665_598_651_915.27;
  const openingTreasury = 10_000_000_000_000;
  const outstanding = 59_546_669.20188884;
  db.seed("corporations", [
    {
      _id: bankId,
      name: "Dead bank",
      countryId: "US",
      bankCharter: {
        type: "retail",
        status: "failed",
        currency: "USD",
        charteredTurn: 758,
        cashReserves: 0,
        depositorsResolvedTurn: 1000,
      },
    },
  ]);
  db.seed("centralBanks", [{ _id: "US", externalBroadMoney: openingPool }]);
  db.seed("depositInsuranceFunds", [
    {
      _id: "USD",
      balance: openingFund,
      treasuryBackstopLifetime: 100.37,
      treasuryBackstopRepaidLifetime: 0,
    },
  ]);
  const { processDeadBankLoans } = await import("@/lib/banking/deadBankLoans");
  const { getNationalBudgetId } = await import("@/lib/bonds/sovereign");
  const budgetId = getNationalBudgetId("US");
  db.seed("federalBudget", [{ _id: budgetId, countryId: "US", treasuryBalance: openingTreasury }]);
  db.seed("bankLoans", [
    {
      _id: loanId,
      bankCorporationId: bankId,
      charteredTurn: 758,
      borrowerType: "npcBulk",
      currency: "USD",
      principal: 294_243_400.9286813,
      outstanding,
      ratePercent: 7.75,
      originatedTurn: 759,
      status: "current",
      lastProcessedTurn: 1051,
    },
  ]);

  const summary = await processDeadBankLoans(db as unknown as Db, 1052, async () => {
    throw new Error("Expected batch path");
  });
  expect(summary.loansServiced).toBe(1);

  const poolAfter = Number(
    (await db.collection("centralBanks").findOne({ _id: "US" }))?.externalBroadMoney
  );
  const fundAfter = Number(
    (await db.collection("depositInsuranceFunds").findOne({ _id: "USD" }))?.balance
  );
  const treasuryAfter = Number(
    (await db.collection("federalBudget").findOne({ _id: budgetId }))?.treasuryBalance
  );
  const poolDebit = openingPool - poolAfter;
  const fundCredit = fundAfter - openingFund;
  const treasuryCredit = treasuryAfter - openingTreasury;
  expect(poolDebit).toBeGreaterThan(0);
  expect(treasuryCredit).toBeGreaterThan(0);
  expect(treasuryCredit).toBeLessThanOrEqual(100.37);
  expect(cashDeltaIsRepresented(openingTreasury, treasuryCredit)).toBe(true);
  expect(cashDeltaIsRepresented(openingFund, fundCredit)).toBe(true);
  expect(fundCredit + treasuryCredit).toBe(poolDebit);
});

it("batches multi-currency NPC household waves per currency so one guard miss does not block another", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const usdBankId = new ObjectId();
  const eurBankId = new ObjectId();
  const makeState = (cbDocId: string, externalBroadMoney: number, totalLoans: number) => ({
    cashReserves: 2_500_000,
    totalLoans,
    cbDocId,
    cb: { externalBroadMoney },
    bankName: "Test bank",
    primeRatePercent: 4,
    loanFundingCapacity: 0,
    requiredReserves: 0,
  });
  memory.seed("centralBanks", [
    { _id: "US", externalBroadMoney: 800_000 },
    { _id: "EU", externalBroadMoney: 800_000 },
  ]);
  memory.seed("corporations", [
    {
      _id: usdBankId,
      bankCharter: {
        status: "active",
        currency: "USD",
        charteredTurn: 1,
        cashReserves: 2_500_000,
        totalLoans: 60_000_001,
      },
    },
    {
      _id: eurBankId,
      bankCharter: {
        status: "active",
        currency: "EUR",
        charteredTurn: 1,
        cashReserves: 2_500_000,
        // Deliberate mismatch against stale request state to force EUR guard miss.
        totalLoans: 50_000_000,
      },
    },
  ]);
  memory.seed("bankLoans", [
    {
      _id: new ObjectId(),
      bankCorporationId: usdBankId,
      charteredTurn: 1,
      borrowerType: "npcBulk",
      currency: "USD",
      principal: 60_000_001,
      outstanding: 60_000_001,
      ratePercent: 4,
      status: "current",
    },
    {
      _id: new ObjectId(),
      bankCorporationId: eurBankId,
      charteredTurn: 1,
      borrowerType: "npcBulk",
      currency: "EUR",
      principal: 60_000_001,
      outstanding: 60_000_001,
      ratePercent: 4,
      status: "current",
    },
  ]);

  const requests = [
    {
      bankId: usdBankId,
      charteredTurn: 1,
      currency: "USD" as const,
      lendingRatePercent: 4,
      state: makeState("US", 800_000, 60_000_001),
      interestEntries: [],
    },
    {
      bankId: eurBankId,
      charteredTurn: 1,
      currency: "EUR" as const,
      lendingRatePercent: 4,
      state: makeState("EU", 800_000, 60_000_001),
      interestEntries: [],
    },
  ];
  const inputs = await loadNpcBulkInputs(db, 2, requests);
  const results = await settleNpcBulkBookWave(
    db,
    2,
    requests.map((request) => ({
      ...request,
      preloaded: inputs.get(request.bankId.toHexString()),
    })),
    true
  );
  expect(results).toHaveLength(2);
  const usdReceipt = memory
    .collection("bankMoneyMoves")
    .docs.find((doc) => String(doc._id).includes(usdBankId.toHexString()));
  expect(usdReceipt).toMatchObject({
    kind: "npc_book_settlement",
    status: "applied",
    batchKey: expect.stringContaining("USD:"),
  });
});
