import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { producerPayableId } from "@/lib/market/producerMarket/payablesRules";
import { prepareProducerSector } from "./producerSectorPlan";
import {
  createProducerWallets,
  producerWalletId,
  LIVE_MARKET_EXECUTION_BUDGET_MS,
  LIVE_PLANNING_PASSES,
  liveMarketExecutionBudgetMs,
  runCorporationProducerMarket,
  type ProducerWalletScope,
} from "./producerMarketPhase";
import { phaseTimeoutMs } from "@/lib/turn/processingLock";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

function fixture() {
  const memory = createInMemoryDb();
  const corp = makeCorporation({
    liquidCapital: 1000,
    liquidCurrencyCode: "USD",
    producerPayables: { worldEpoch: "world", turn: 0, claims: [] },
  });
  const scopes: ProducerWalletScope[] = [
    { kind: "households", countryId: "US", stateId: "US_CA", currency: "USD" },
    { kind: "operatingPayee", countryId: "US", stateId: "US_CA", currency: "USD" },
  ];
  const household = producerWalletId("world", scopes[0]);
  const operating = producerWalletId("world", scopes[1]);
  const sector = {
    _id: new ObjectId(),
    corporationId: corp._id,
    sectorType: "financial" as const,
    capitalStock: (10 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
    capacityBookAnchor: 100,
    buildQueue: [],
    producerCapacity: { worldEpoch: "world", turn: 0 },
    producerInventory: { worldEpoch: "world", turn: 0, inputStock: [], outputStock: [] },
    producerQuotes: { financial_services: { kind: "manual" as const, unitPrice: 3 } },
  };
  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: "world",
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: 1,
    },
  ]);
  memory.seed("corporations", [{ ...corp }]);
  memory.seed("corporateSectors", [sector]);
  const input: Parameters<typeof runCorporationProducerMarket>[1] = {
    worldEpoch: "world",
    turn: 1,
    corporations: [corp],
    walletScopes: scopes,
    rates: new Map([["USD", 2]]),
    prepare: () => [
      prepareProducerSector({
        worldEpoch: "world",
        turn: 1,
        sector,
        recipe: { supply: { financial_services: 1 }, demand: {}, eraUnitScale: 1 },
        markets: new Map([
          [
            "financial_services",
            { book: "world", referenceUnitPrice: 3, maximumInputUnitPrice: 4 },
          ],
        ]),
        outputMultiplier: 1,
        operatingRecipeRatio: 1,
        recessionCapacityFactor: 1,
        labourCost: 10,
        otherOperatingCost: 5,
        labourRecipientAccountId: household,
        operatingRecipientAccountId: operating,
      }),
    ],
    demand: {
      households: [
        {
          accountId: household,
          spendFraction: 1,
          products: [
            { commodity: "financial_services", book: "world", maximumUnitPrice: 3, weight: 1 },
          ],
        },
      ],
    },
  };
  return { memory, corp, sector, household, operating, input, db: memory as unknown as Db };
}

describe("corporation producer market phase", () => {
  it("publishes and recovers a native reserve draw alongside ordinary operating cash", async () => {
    const { db, memory, corp, input } = fixture();
    await db
      .collection("corporations")
      .updateOne({ _id: corp._id }, { $set: { liquidCapital: 5, operatingReserveBalance: 100 } });
    const prepared = input.prepare();
    prepared[0].plan.reserveEligibleUpkeep = 5;
    input.prepare = () => prepared;
    input.demand = undefined;
    const first = await runCorporationProducerMarket(db, input);
    const replay = await runCorporationProducerMarket(db, input);
    expect(first.operatingByCorporation.get(corp._id.toHexString())?.cashFlow).toBe(-15);
    expect(replay.operatingByCorporation).toEqual(first.operatingByCorporation);
    expect(memory.collection("corporations").docs[0]).toMatchObject({
      liquidCapital: 0,
      operatingReserveBalance: 75,
    });
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it("writes only wallets missing from the projected id read", async () => {
    const { db, memory, input } = fixture();
    const accounts = memory.collection("producerEconomyAccounts");
    const writes = vi.spyOn(accounts, "bulkWrite");
    await createProducerWallets(db, "world", input.walletScopes);
    expect(writes).toHaveBeenCalledTimes(1);
    await createProducerWallets(db, "world", input.walletScopes);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(accounts.docs).toHaveLength(2);
  });

  it.each([false, true])(
    "replays a retained-stock sale and its historical quote memo after a crash, afterWrite=%s",
    async (afterWrite) => {
      const { memory, corp, input, db, sector, household } = fixture();
      const stock = { commodity: "steel", book: "world", units: 5, quoteUnitCost: 2 };
      memory.collection("corporateSectors").docs[0].producerInventory = {
        ...sector.producerInventory,
        outputStock: [stock],
      };
      const prepared = input.prepare();
      prepared[0].plan.outputStock = [stock];
      prepared[0].plan.outputs = [
        ...prepared[0].plan.outputs,
        {
          commodity: "steel",
          book: "world",
          unitsPerOutput: 0,
          referenceUnitPrice: 9,
          retainedUnitCost: 2,
          policy: { kind: "costPlus", markup: 0.5 },
          storable: true,
        },
      ];
      input.prepare = () => prepared;
      input.demand = {
        externalOrders: [
          {
            id: "old-goods-customer",
            accountId: household,
            commodity: "steel",
            book: "world",
            units: 2,
            maximumUnitPrice: 3,
          },
        ],
      };
      const faulty = withInjectedCrash(memory, {
        collection: "corporateSectors",
        op: "bulkWrite",
        onCall: 1,
        afterWrite,
      });
      await expect(runCorporationProducerMarket(faulty.db, input)).rejects.toThrow("crash");
      input.prepare = () => {
        throw new Error("Must replay the original stock and quote");
      };
      input.rates = new Map([["USD", 7]]);
      const result = await runCorporationProducerMarket(db, input);
      expect(corp.liquidCapital).toBe(982);
      expect(result.operatingByCorporation.get(corp._id.toHexString())).toMatchObject({
        revenue: 6,
        expenses: 15,
        profit: -9,
        cashFlow: -9,
      });
      const closingStock = result.closingSectors[0].producerInventory?.outputStock.find(
        (row) => row.commodity === "steel"
      );
      expect(closingStock).toMatchObject({ units: expect.closeTo(2.994, 10), quoteUnitCost: 2 });
      await runCorporationProducerMarket(db, input);
      expect(corp.liquidCapital).toBe(982);
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
    }
  );

  it("funds purchases with paid wages and refreshes actual native cash without creating buyer money", async () => {
    const { memory, corp, input, db } = fixture();
    memory.collection("corporateSectors").docs[0].mothballed = true;
    memory.collection("corporateSectors").docs[0].strategyId = "sample";
    const settled = await runCorporationProducerMarket(db, input);
    expect(settled.result.planning).toMatchObject({
      maximumPasses: LIVE_PLANNING_PASSES,
      converged: true,
      stopReason: "converged",
    });
    expect(settled.operatingByCorporation.get(corp._id.toHexString())).toMatchObject({
      revenue: expect.closeTo(10, 10),
      expenses: 15,
      profit: expect.closeTo(-5, 10),
      cashFlow: -5,
    });
    expect(corp.liquidCapital).toBe(990);
    const wallets = memory.collection("producerEconomyAccounts").docs;
    expect(wallets).toHaveLength(2);
    expect(wallets.reduce((sum, wallet) => sum + Number(wallet.cash), 0) + corp.liquidCapital).toBe(
      1000
    );
    expect(settled.closingSectors[0].producerCapacity?.turn).toBe(1);
    expect(settled.closingSectors[0]).toMatchObject({
      sectorType: "financial",
      mothballed: true,
      strategyId: "sample",
    });
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it.each([false, true])(
    "resumes before preparing already-advanced sectors, afterWrite=%s",
    async (afterWrite) => {
      const { memory, corp, input, db } = fixture();
      const faulty = withInjectedCrash(memory, {
        collection: "corporateSectors",
        op: "bulkWrite",
        onCall: 1,
        afterWrite,
      });
      await expect(runCorporationProducerMarket(faulty.db, input)).rejects.toThrow("crash");
      input.prepare = () => {
        throw new Error("Must not prepare a frozen turn");
      };
      input.rates = new Map([["USD", 5]]);
      const settled = await runCorporationProducerMarket(db, input);
      expect(corp.liquidCapital).toBe(990);
      expect(settled.operatingByCorporation.get(corp._id.toHexString())?.cashFlow).toBe(-5);
      await runCorporationProducerMarket(db, input);
      expect(corp.liquidCapital).toBe(990);
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
      expect(memory.collection("producerEconomyAccounts").docs).toHaveLength(2);
    }
  );

  it("retains the cash cost of old creditors after the producing site closed, without repeating the expense", async () => {
    const { memory, corp, input, household, db } = fixture();
    corp.liquidCapital = 20;
    const claim = {
      debtorAccountId: corp._id.toHexString(),
      creditorAccountId: household,
      producerId: "closed-site",
      kind: "labour" as const,
      amount: 15,
    };
    memory.collection("corporations").docs[0].liquidCapital = 20;
    memory.collection("corporations").docs[0].producerPayables = {
      worldEpoch: "world",
      turn: 0,
      claims: [{ ...claim, id: producerPayableId(claim) }],
    };
    input.prepare = () => [];
    input.demand = {};
    const settled = await runCorporationProducerMarket(db, input);
    expect(corp.liquidCapital).toBe(0);
    expect(corp.producerPayables?.claims[0].amount).toBe(5);
    expect(settled.operatingByCorporation.get(corp._id.toHexString())).toEqual({
      revenue: 0,
      expenses: 0,
      profit: 0,
      cashFlow: -10,
    });
  });

  it.each([
    { isProcessing: false },
    { isActive: false },
    { processingKind: "stockTaxMigration" },
    { processingKind: null },
    { processingTargetTurn: 2 },
    { worldEpochId: "replaced-world" },
  ])("refuses to create counterparties outside the active world turn: %j", async (state) => {
    const { memory, input, db } = fixture();
    Object.assign(memory.collection("gameState").docs[0], state);
    await expect(runCorporationProducerMarket(db, input)).rejects.toThrow("turn fence");
    expect(memory.collection("producerEconomyAccounts").docs).toHaveLength(0);
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
  });

  it("refreshes a stale host balance and preserves an opening overdraft as unpaid work accrues", async () => {
    const { memory, corp, input, db } = fixture();
    memory.collection("corporations").docs[0].liquidCapital = -20;
    const settled = await runCorporationProducerMarket(db, input);
    expect(corp.liquidCapital).toBe(-20);
    // An overdrawn company staffs nothing; only its fixed site bill accrues.
    expect(settled.operatingByCorporation.get(corp._id.toHexString())).toEqual({
      revenue: 0,
      expenses: 5,
      profit: -5,
      cashFlow: 0,
    });
    expect(corp.producerPayables?.claims.reduce((sum, claim) => sum + claim.amount, 0)).toBe(5);
    expect(
      memory.collection("producerEconomyAccounts").docs.every((wallet) => wallet.cash === 0)
    ).toBe(true);
  });
});

describe("opening overdraft and a run that pays for itself", () => {
  it.each([0, -11_000])(
    "runs a paying plant in full at opening cash %d and creates no money",
    async (opening) => {
      const { memory, corp, input, db, household, operating } = fixture();
      memory.collection("corporations").docs[0].liquidCapital = opening;
      memory.seed("producerEconomyAccounts", [
        {
          _id: household,
          worldEpoch: "world",
          kind: "households",
          countryId: "US",
          stateId: "US_CA",
          currency: "USD",
          cash: 1000,
        },
      ]);
      // Bills of 15 a full run (wages 10, site 5, all with the run) against
      // sales of 15.015: a 0.1% margin, every unit sold last turn.
      const prepared = input.prepare();
      const plan = prepared[0].plan;
      plan.idleOperatingCost = 0;
      const units = plan.capacityUnits * plan.activeFraction * plan.outputMultiplier;
      const unitPrice = 15.015 / units;
      plan.expectedUnitRevenue = unitPrice;
      plan.outputs = plan.outputs.map((o) => ({
        ...o,
        policy: { kind: "manual" as const, unitPrice },
      }));
      input.demand!.households![0].products[0].maximumUnitPrice = unitPrice;
      input.prepare = () => prepared;
      const moneyBefore = opening + 1000;
      const settled = await runCorporationProducerMarket(db, input);
      const receipt = memory.collection("corporateSectors").docs[0].producerSettlement as {
        producedUnits: number;
        activeUnits: number;
        runCutBy?: string[];
      };
      expect(receipt.producedUnits).toBeGreaterThan(0);
      expect(receipt.producedUnits).toBeCloseTo(receipt.activeUnits, 9);
      expect(receipt.runCutBy).toBeUndefined();
      const flow = settled.operatingByCorporation.get(corp._id.toHexString())!;
      expect(flow.profit).toBeGreaterThan(0);
      // The overdraft is carried, not forgiven: closing cash is opening plus the run's cash flow.
      const stored = await db.collection("corporations").findOne({ _id: corp._id });
      const corpCash = Number(stored?.liquidCapital) + Number(stored?.pendingOperatingCash ?? 0);
      expect(corpCash).toBeCloseTo(opening + flow.cashFlow * 2, 6);
      const wallets = memory.collection("producerEconomyAccounts").docs;
      expect(wallets.find((w) => w._id === operating)).toBeDefined();
      const walletCash = wallets.reduce((sum, wallet) => sum + Number(wallet.cash), 0);
      expect(corpCash + walletCash).toBeCloseTo(moneyBefore, 6);
      expect(
        (stored?.producerPayables?.claims ?? []).reduce(
          (sum: number, claim: { amount: number }) => sum + claim.amount,
          0
        )
      ).toBe(0);
    }
  );
});

it("holds positive operating receipts out of spendable cash and replays the frozen hold", async () => {
  const { memory, corp, input, db, household } = fixture();
  memory.seed("producerEconomyAccounts", [
    {
      _id: household,
      worldEpoch: "world",
      kind: "households",
      countryId: "US",
      stateId: "US_CA",
      currency: "USD",
      cash: 100,
    },
  ]);
  input.deferCorporateCreditsFor = new Set([corp._id.toHexString()]);
  const result = await runCorporationProducerMarket(db, input);
  expect(result.operatingByCorporation.get(corp._id.toHexString())!.cashFlow).toBeGreaterThan(0);
  const stored = await db.collection("corporations").findOne({ _id: corp._id });
  expect(stored?.liquidCapital).toBe(1000);
  expect(stored?.pendingOperatingCash).toBeGreaterThan(0);
  expect(corp.liquidCapital).toBe(
    Number(stored?.liquidCapital) + Number(stored?.pendingOperatingCash)
  );
  input.deferCorporateCreditsFor = new Set();
  await runCorporationProducerMarket(db, input);
  const replayed = await db.collection("corporations").findOne({ _id: corp._id });
  expect(replayed?.pendingOperatingCash).toBe(stored?.pendingOperatingCash);
  expect(replayed?.liquidCapital).toBe(1000);
});

describe("live market execution deadline", () => {
  it("scales with the phase timeout and leaves a quarter of the phase for settlement", () => {
    expect(liveMarketExecutionBudgetMs(20 * 60 * 1000)).toBe(900_000);
    expect(liveMarketExecutionBudgetMs(4 * 60 * 1000)).toBe(180_000);
    expect(LIVE_MARKET_EXECUTION_BUDGET_MS).toBe(675_000);
    expect(LIVE_MARKET_EXECUTION_BUDGET_MS).toBe(
      liveMarketExecutionBudgetMs(phaseTimeoutMs("corporationTurn"))
    );
    expect(LIVE_MARKET_EXECUTION_BUDGET_MS).toBeLessThan(phaseTimeoutMs("corporationTurn"));
  });
});
