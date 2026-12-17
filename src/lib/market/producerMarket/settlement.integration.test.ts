import { describe, expect, it, vi } from "vitest";
import { performance } from "node:perf_hooks";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { loadArrearsView } from "@/lib/corporations/queries/corporationDetail/arrears";
import { producerPayableId } from "./payablesRules";
import { collectBalances } from "@/lib/ledger/balanceSnapshot";
import { reconcileLedger } from "@/lib/ledger/reconcile";
import type { LedgerEntry } from "@/lib/ledger/types";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { compareProducerInventory, settleProducerTurn } from "./settlement";
import type { StageTimings } from "./stageTimings";
import { decodeReceipt, encodeReceipt } from "./receiptStorage";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { prepareProducerSector } from "@/lib/turn/corporation/producerSectorPlan";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
const corporationId = "aaaaaaaaaaaaaaaaaaaaaaaa";
const sectorId = "bbbbbbbbbbbbbbbbbbbbbbbb";
const newOwnerId = "dddddddddddddddddddddddd";
const thirdOwnerId = "eeeeeeeeeeeeeeeeeeeeeeee";
const openingDailyUnits = (10 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN);

function fixture() {
  const memory = createInMemoryDb();
  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: "example",
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: 1,
    },
  ]);
  memory.seed("corporations", [
    {
      _id: new ObjectId(corporationId),
      liquidCapital: 1000,
      producerPayables: { worldEpoch: "example", turn: 0, claims: [] },
      liquidCurrencyCode: "USD",
      countryId: "US",
      userId: new ObjectId("cccccccccccccccccccccccc"),
      bankCharter: { cashReserves: 9000, totalLoans: 6000, totalDeposits: 8000 },
    },
  ]);
  memory.seed("corporateSectors", [
    {
      _id: new ObjectId(sectorId),
      corporationId: new ObjectId(corporationId),
      sectorType: "manufacturing",
      pricingPosture: 0.2,
      capitalStock: openingDailyUnits,
      capacityBookAnchor: 100,
      buildQueue: [],
      producerCapacity: { worldEpoch: "example", turn: 0 },
      producerInventory: { worldEpoch: "example", turn: 0, inputStock: [], outputStock: [] },
    },
  ]);
  memory.seed("producerEconomyAccounts", [
    {
      _id: "households",
      worldEpoch: "example",
      cash: 100,
      currency: "USD",
      kind: "households",
      countryId: "US",
    },
    {
      _id: "operating",
      worldEpoch: "example",
      cash: 0,
      currency: "USD",
      kind: "operatingPayee",
      countryId: "US",
    },
  ]);
  const input: Parameters<typeof settleProducerTurn>[1] = {
    worldEpoch: "example",
    production: {
      turn: 1,
      accounts: [
        { id: "corp", cash: 500 },
        { id: "households", cash: 50 },
        { id: "operating", cash: 0 },
      ],
      producers: [
        {
          id: "plant",
          accountId: "corp",
          activeFraction: 1,
          outputMultiplier: 1,
          inputs: [],
          outputs: [
            {
              commodity: "goods",
              book: "world",
              unitsPerOutput: 1,
              policy: { kind: "manual", unitPrice: 3 },
              referenceUnitPrice: 3,
              storable: true,
            },
          ],
          labourCost: 10,
          otherOperatingCost: 5,
          labourRecipientAccountId: "households",
          operatingRecipientAccountId: "operating",
          inputStock: [],
          outputStock: [],
        },
      ],
      households: [
        {
          accountId: "households",
          spendFraction: 1,
          products: [{ commodity: "goods", book: "world", maximumUnitPrice: 3, weight: 1 }],
        },
      ],
    },
    bindings: [
      {
        kind: "corporation",
        accountId: "corp",
        corporationId,
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: 1000,
      },
      {
        kind: "economyAccount",
        accountId: "households",
        economyAccountId: "households",
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: 100,
      },
      {
        kind: "economyAccount",
        accountId: "operating",
        economyAccountId: "operating",
        currency: "USD",
        localPerAnchor: 2,
        openingCashLocal: 0,
      },
    ],
    targets: [
      {
        producerId: "plant",
        sectorId,
        corporationId,
        capacity: {
          completedTurn: 0,
          ownedDailyUnits: openingDailyUnits,
          paidBookAnchor: 100,
          buildQueue: [],
        },
        operatingRecipeRatio: 1,
        recessionCapacityFactor: 1,
        plantType: { sectorType: "manufacturing" },
      },
    ],
  };
  return { memory, input, db: memory as unknown as Db };
}

/** Add a corporation that settles this turn, so redirected cash has an account. */
function addSecondCorporation(
  memory: ReturnType<typeof createInMemoryDb>,
  input: Parameters<typeof settleProducerTurn>[1],
  id: string
) {
  memory.seed("corporations", [
    {
      _id: new ObjectId(id),
      liquidCapital: 0,
      producerPayables: { worldEpoch: "example", turn: 0, claims: [] },
      liquidCurrencyCode: "USD",
      countryId: "US",
      userId: new ObjectId("ffffffffffffffffffffffff"),
    },
  ]);
  input.production.accounts = [...input.production.accounts, { id, cash: 0 }];
  input.bindings = [
    ...input.bindings,
    {
      kind: "corporation",
      accountId: id,
      corporationId: id,
      currency: "USD",
      localPerAnchor: 2,
      openingCashLocal: 0,
    },
  ];
}

function corporationById(memory: ReturnType<typeof createInMemoryDb>, id: string) {
  return memory
    .collection("corporations")
    .docs.find((corp) => (corp._id as ObjectId).toHexString() === id);
}

describe("frozen producer turn settlement", () => {
  it("replays absolute coalesced sector streaks after a partial publication", async () => {
    const { memory, input, db } = fixture();
    const sector = memory.collection("corporateSectors").docs[0];
    sector.producerZeroSalesTurns = 3;
    sector.fundedLowSaleTurns = 4;
    sector.mothballed = true;
    sector.strategyId = "sample";
    input.sectorTailFields = (result, opening, targets, _capacities, producers) => {
      expect(producers.size).toBe(targets.length);
      for (const producer of result.producers) expect(producers.get(producer.id)).toBe(producer);
      const current = opening.get(sectorId)!;
      expect(current.producerZeroSalesTurns).toBe(3);
      expect(current.fundedLowSaleTurns).toBe(4);
      return {
        [sectorId]: {
          "producerSettlement.zeroSalesCounted": true,
          demandThrottleFactor: 0.5,
          throughputFactor: 0.75,
          throughputBindingInput: "energy",
          producerZeroSalesTurns: current.producerZeroSalesTurns! + 1,
          fundedLowSaleTurns: current.fundedLowSaleTurns! + 1,
          lastDecommission: { turn: 1, retiredBookAnchor: 2, grantAnchor: 0 },
        },
      };
    };
    const faulty = withInjectedCrash(memory, {
      collection: "corporateSectors",
      op: "bulkWrite",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    expect(sector.producerZeroSalesTurns).toBe(4);
    input.sectorTailFields = () => {
      throw new Error("Frozen streaks must be reused");
    };
    const result = await settleProducerTurn(db, input);
    expect(result.sectorTailCoalesced).toBe(true);
    expect(sector.producerZeroSalesTurns).toBe(4);
    expect(sector.fundedLowSaleTurns).toBe(5);
    expect(sector).toMatchObject({ producerSettlement: { zeroSalesCounted: true } });
    expect(sector.lastDecommission).toEqual({ turn: 1, retiredBookAnchor: 2, grantAnchor: 0 });
  });
  it("replays accelerated builds when idle sector publication needs a retry", async () => {
    const { memory, input, db } = fixture();
    const [sector] = memory.collection("corporateSectors").docs;
    const queue = [{ startTurn: 0, onlineTurn: 10, unitsOrdered: 1, costPaidAnchor: 10 }];
    sector.buildQueue = queue;
    input.targets[0].capacity.buildQueue = queue;
    input.production.externalOrders = [
      {
        id: "shortage",
        accountId: "households",
        commodity: "goods",
        book: "world",
        units: 100,
        maximumUnitPrice: 3,
      },
    ];
    const idleId = "dddddddddddddddddddddddd";
    memory.seed("corporateSectors", [
      {
        _id: new ObjectId(idleId),
        producerCapacity: { worldEpoch: "example", turn: 0 },
        producerInventory: { worldEpoch: "example", turn: 0, inputStock: [], outputStock: [] },
      },
    ]);
    input.sectorTailFields = () => ({
      idleSectorPublication: {
        sectorIds: [idleId, sectorId].join(","),
        openingTurn: 0,
        buildFactor: 0.5,
      },
    });
    const faulty = withInjectedCrash(memory, {
      collection: "corporateSectors",
      op: "updateMany",
      onCall: 1,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    expect(sector.buildQueue).toMatchObject([
      { onlineTurn: 6, accelerated: true, acceleratedFromTurn: 10 },
    ]);
    input.sectorTailFields = () => {
      throw new Error("Frozen writes must be reused");
    };
    const result = await settleProducerTurn(db, input);
    expect(result.sectorWritesCoalesced).toBe(true);
    expect(sector.buildQueue).toMatchObject([
      { onlineTurn: 6, accelerated: true, acceleratedFromTurn: 10 },
    ]);
    expect(memory.collection("corporateSectors").docs[1]).toMatchObject({
      producerCapacity: { worldEpoch: "example", turn: 1 },
      producerInventory: { worldEpoch: "example", turn: 1 },
      throughputFactor: 1,
    });
  });
  it("accepts equivalent legacy inventory books while rejecting changed stock", () => {
    const countryInventory = {
      outputStock: [{ commodity: "construction_services", book: "country:US", units: 4 }],
    };
    const legacyInventory = {
      outputStock: [{ commodity: "construction_services", book: "state:OH", units: 4 }],
    };

    expect(compareProducerInventory(countryInventory, countryInventory)).toBe("exact");
    expect(compareProducerInventory(legacyInventory, countryInventory)).toBe("equivalent");
    expect(
      compareProducerInventory(
        { outputStock: [{ ...legacyInventory.outputStock[0], units: 3 }] },
        countryInventory
      )
    ).toBe("different");
    expect(
      compareProducerInventory(
        {
          inputStock: [{ commodity: "software", units: 0, value: 0 }],
          outputStock: [{ commodity: "software", book: "world", units: 0 }],
        },
        { inputStock: [], outputStock: [] }
      )
    ).toBe("equivalent");
    expect(
      compareProducerInventory(
        { inputStock: [{ commodity: "software", units: 0, value: 4 }], outputStock: [] },
        { inputStock: [], outputStock: [] }
      )
    ).toBe("different");
  });

  it("resumes a frozen receipt without a cash-change witness", async () => {
    const { memory, input, db } = fixture();
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    const record = memory.collection("producerEconomyTurns").docs[0] as unknown as {
      payload: string;
      digest: string;
    };
    const frozen = (await decodeReceipt(db, record)) as { result: { cashChanges?: unknown } };
    delete frozen.result.cashChanges;
    const encoded = encodeReceipt(frozen);
    expect(encoded.chunks).toHaveLength(0);
    Object.assign(record, { payload: encoded.payload, digest: encoded.digest });
    const result = await settleProducerTurn(db, input);
    expect(result.cashChanges).toBeUndefined();
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
    await settleProducerTurn(db, input);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it.each(["shadow", "enforced"] as const)(
    "freezes the %s grid report across an interrupted first funded settlement",
    async (mode) => {
      const { memory, input, db } = fixture();
      input.production.electricityNetwork = {
        version: "test",
        year: 2027,
        mode,
        links: [],
        notes: [],
      };
      input.production.producers[0].outputs[0].commodity = "energy";
      input.production.households = [];
      input.production.countryOfProducer = () => "US";
      input.production.externalOrders = [
        {
          id: "overseas",
          accountId: "households",
          commodity: "energy",
          book: "world",
          countryId: "JP",
          units: 10,
          maximumUnitPrice: 3,
        },
      ];
      const faulty = withInjectedCrash(memory, {
        collection: "ledgerEntries",
        op: "insertOne",
        onCall: 1,
        afterWrite: true,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
      const frozen = structuredClone(memory.collection("producerEconomyTurns").docs[0]);
      expect(frozen.electricityNetwork).toMatchObject({ mode });
      expect(frozen.electricityReport).toMatchObject({
        off: { delivered: 10 },
        grid: { delivered: 0 },
      });
      input.production.electricityNetwork = {
        ...input.production.electricityNetwork,
        mode: mode === "shadow" ? "enforced" : "off",
      };
      const first = await settleProducerTurn(db, input);
      const wallets = structuredClone(memory.collection("producerEconomyAccounts").docs);
      expect(await settleProducerTurn(db, input)).toEqual(first);
      expect(memory.collection("producerEconomyAccounts").docs).toEqual(wallets);
      expect(memory.collection("producerEconomyTurns").docs[0].electricityReport).toEqual(
        frozen.electricityReport
      );
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
      expect(first.tradeReceipt.tradeCount).toBe(mode === "shadow" ? 1 : 0);
    }
  );

  it.each(
    [null, false, true].flatMap((afterWrite) => [false, true].map((grid) => ({ afterWrite, grid })))
  )("conserves first-funded mixed-currency cash and retries: %j", async ({ afterWrite, grid }) => {
    const { memory, input, db } = fixture();
    if (grid)
      input.production.electricityNetwork = {
        version: "fx-test",
        year: 2027,
        mode: "enforced",
        notes: [],
        links: [
          {
            id: "US-TR",
            from: "US",
            to: "TR",
            capacity: 20,
            loss: 0.1,
            name: "Synthetic cable",
            source: "test",
          },
        ],
      };
    input.production.countryOfProducer = () => "US";
    if (grid) input.production.producers[0].outputs[0].commodity = "energy";
    const large = 6e12;
    const rate = 33.891;
    memory.seed("producerEconomyAccounts", [
      {
        _id: "public",
        worldEpoch: "example",
        currency: "TRY",
        cash: large * rate,
        kind: "publicBuyer",
        countryId: "TR",
      },
    ]);
    input.production.accounts = [...input.production.accounts, { id: "public", cash: large }];
    input.bindings = [
      ...input.bindings,
      {
        kind: "economyAccount",
        accountId: "public",
        economyAccountId: "public",
        currency: "TRY",
        localPerAnchor: rate,
        openingCashLocal: large * rate,
      },
    ];
    input.production.households = [];
    input.production.producers[0].outputs[0].policy = { kind: "manual", unitPrice: 0.37 };
    input.production.externalOrders = [
      {
        id: "procurement",
        accountId: "public",
        commodity: grid ? "energy" : "goods",
        countryId: "TR",
        book: "world",
        units: grid ? 9 : 10,
        maximumUnitPrice: grid ? 0.37 / 0.9 : 0.37,
      },
    ];
    input.close = () => ({
      transfers: [
        {
          reason: "operating_income",
          fromAccountId: "public",
          toAccountId: "households",
          amountAnchor: 0.11,
        },
      ],
    });
    if (afterWrite != null) {
      const faulty = withInjectedCrash(memory, {
        collection: "ledgerEntries",
        op: "insertOne",
        onCall: 1,
        afterWrite,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    }
    const first = await settleProducerTurn(db, input);
    expect(first.cashChanges).toBeDefined();
    expect(first.producers[0].revenue).toBeCloseTo(3.7, 10);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBeCloseTo(977.4, 10);
    expect(memory.collection("corporations").docs[0].bankCharter).toEqual({
      cashReserves: 9000,
      totalLoans: 6000,
      totalDeposits: 8000,
    });
    expect(
      memory.collection("producerEconomyAccounts").docs.find((w) => w._id === "public")!.cash
    ).toBe(large * rate - 3.81 * rate);
    const beforeRetry = structuredClone(memory.collection("producerEconomyAccounts").docs);
    input.close = () => {
      throw new Error("A frozen close must never be recomputed");
    };
    const repeated = await settleProducerTurn(db, input);
    expect(repeated).toEqual(first);
    expect(memory.collection("producerEconomyAccounts").docs).toEqual(beforeRetry);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
    const entry = memory.collection("ledgerEntries").docs[0] as unknown as LedgerEntry;
    expect(
      Math.abs(entry.legs.reduce((sum, leg) => sum + (leg.anchorAmount ?? 0), 0))
    ).toBeLessThan(1e-7);
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(1);
  });

  it("expires before claiming a receipt or changing money or plant state", async () => {
    const { db, input, memory } = fixture();
    const before = structuredClone(memory.collection("corporations").docs);
    const sites = structuredClone(memory.collection("corporateSectors").docs);
    let elapsed = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (elapsed += 10));
    try {
      await expect(settleProducerTurn(db, { ...input, executionBudgetMs: 1 })).rejects.toThrow(
        "execution deadline"
      );
      expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
      expect(memory.collection("corporations").docs).toEqual(before);
      expect(memory.collection("corporateSectors").docs).toEqual(sites);
    } finally {
      clock.mockRestore();
    }
  });
  it("does not discard a fully computed market when the deadline passes during receipt work", async () => {
    const { db, input, memory } = fixture();
    let elapsed = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (elapsed += 1));
    try {
      // The deadline expires after clearing finishes, while the receipt is encoded and staged.
      const result = await settleProducerTurn(db, {
        ...input,
        executionBudgetMs: 100_000,
        close: () => {
          elapsed += 1_000_000;
          return { transfers: [] };
        },
      });
      expect(result.close).toBeDefined();
      expect(memory.collection("producerEconomyTurns").docs).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });
  it("freezes a runtime cutoff's actual pass count and retains diagnostics and warnings on retry", async () => {
    const { db, input, memory } = fixture();
    input.production.maximumPlanningPasses = 64;
    input.planningBudgetMs = 0;
    input.production.producers = [
      {
        ...input.production.producers[0],
        inputs: [{ commodity: "energy", book: "world", unitsPerOutput: 1, maximumUnitPrice: 1 }],
      },
    ];
    const first = await settleProducerTurn(db, input);
    expect(first.planning).toMatchObject({
      passes: 1,
      maximumPasses: 64,
      stopReason: "runtime_limit",
      converged: false,
    });
    expect(first.turnWarnings?.[0]).toContain("plant");
    const record = await db
      .collection<{ payload: string; digest: string }>("producerEconomyTurns")
      .findOne({});
    if (!record) throw new Error("Missing frozen receipt");
    const frozen = (await decodeReceipt(db, record)) as {
      request: { maximumPlanningPasses: number };
    };
    expect(frozen.request.maximumPlanningPasses).toBe(1);
    expect(frozen.request).not.toHaveProperty("households");
    expect(frozen.request).toHaveProperty("accounts");
    expect(frozen.request).toHaveProperty("producers");
    const settled = JSON.stringify(memory.collection("corporateSectors").docs);
    const repeated = await settleProducerTurn(db, { ...input, planningBudgetMs: 30_000 });
    expect(repeated).toEqual(first);
    expect(JSON.stringify(memory.collection("corporateSectors").docs)).toEqual(settled);
  });

  it("settles a real finance-sector plan with the common quote and a physical branch allocation", async () => {
    const { memory, input, db } = fixture();
    await db.collection<CorporateSector>("corporateSectors").updateOne(
      { _id: new ObjectId(sectorId) },
      {
        $set: {
          sectorType: "financial",
          producerQuotes: { financial_services: { kind: "manual", unitPrice: 3 } },
        },
      }
    );
    const sector = (await db
      .collection<CorporateSector>("corporateSectors")
      .findOne({ _id: new ObjectId(sectorId) }))!;
    const prepared = prepareProducerSector({
      worldEpoch: "example",
      turn: 1,
      sector,
      recipe: { supply: { financial_services: 1 }, demand: {}, eraUnitScale: 1 },
      markets: new Map([
        ["financial_services", { book: "world", referenceUnitPrice: 5, maximumInputUnitPrice: 6 }],
      ]),
      outputMultiplier: 0.4,
      operatingRecipeRatio: 1,
      recessionCapacityFactor: 1,
      labourCost: 10,
      otherOperatingCost: 5,
      labourRecipientAccountId: "households",
      operatingRecipientAccountId: "operating",
    });
    input.production.producers = [prepared.plan];
    input.targets = [prepared.target];
    input.production.accounts = input.production.accounts.map((account) =>
      account.id === "corp" ? { ...account, id: corporationId } : account
    );
    input.bindings = input.bindings.map((binding) =>
      binding.accountId === "corp" ? { ...binding, accountId: corporationId } : binding
    );
    input.production.households = [
      {
        accountId: "households",
        spendFraction: 1,
        products: [
          { commodity: "financial_services", book: "world", maximumUnitPrice: 3, weight: 1 },
        ],
      },
    ];
    const result = await settleProducerTurn(db, input);
    expect(result.producers[0]).toMatchObject({
      capacityUnits: 10,
      producedUnits: 4,
      offeredUnits: 4,
      soldUnits: 4,
      revenue: 12,
      profit: -3,
    });
    expect(memory.collection("corporations").docs[0]).toMatchObject({
      liquidCapital: 994,
      bankCharter: { cashReserves: 9000, totalLoans: 6000, totalDeposits: 8000 },
    });
    expect(memory.collection("corporateSectors").docs[0].producerInventory).toMatchObject({
      worldEpoch: "example",
      turn: 1,
    });
  });

  it("rejects unreconciled physical stock before freezing or moving cash", async () => {
    const { memory, input, db } = fixture();
    memory.collection("corporateSectors").docs[0].capitalStock = openingDailyUnits + 1;
    await expect(settleProducerTurn(db, input)).rejects.toThrow("physical opening");
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it("settles when the stored opening still lists empty rows the plan dropped", async () => {
    // A store plans with no output stock while its stored image still lists a
    // zero-unit row. Retrying cannot clear that, so it must not stop the turn.
    const { memory, input, db } = fixture();
    memory.collection("corporateSectors").docs[0].producerInventory = {
      worldEpoch: "example",
      turn: 0,
      inputStock: [{ commodity: "software", units: 0, value: 0 }],
      outputStock: [{ commodity: "software", book: "world", units: 0 }],
    };
    const result = await settleProducerTurn(db, input);
    expect(result.producers[0]).toMatchObject({ producedUnits: 10, revenue: 30 });
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
    expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
      producerCapacity: { worldEpoch: "example", turn: 1 },
      producerSettlement: { worldEpoch: "example", turn: 1, revenue: 30 },
      producerInventory: { worldEpoch: "example", turn: 1, inputStock: [] },
    });
    expect(memory.collection("producerEconomyTurns").docs[0].status).toBe("settled");
  });

  it("omits an unchanged build queue from the sector update and published image stays exact", async () => {
    const { memory, input, db } = fixture();
    const write = vi.spyOn(memory.collection("corporateSectors"), "bulkWrite");
    const result = await settleProducerTurn(db, input);
    const sectorUpdate = write.mock.calls.flatMap(([ops]) => ops).find((op) => "updateOne" in op);
    expect(sectorUpdate).toBeDefined();
    expect(
      (sectorUpdate as { updateOne: { update: { $set: Record<string, unknown> } } }).updateOne
        .update.$set
    ).not.toHaveProperty("buildQueue");
    expect(memory.collection("corporateSectors").docs[0].buildQueue).toEqual([]);
    expect(result.publishedSectors?.[0].buildQueue).toEqual([]);
  });

  it("returns the acceleration timestamp without rewriting a queue already at its target", async () => {
    const { memory, input, db } = fixture();
    const acceleratedAt = "2026-03-08T01:00:00.000Z";
    const previous = new Date("2026-03-08T02:00:00.000Z");
    const stored = memory.collection("corporateSectors").docs[0];
    stored.updatedAt = previous;
    input.sectorTailFields = () => ({
      [sectorId]: { buildQueue: [], buildAcceleratedAt: acceleratedAt, demandThrottleFactor: 0.75 },
    });
    const result = await settleProducerTurn(db, input);
    expect(stored.updatedAt).toEqual(previous);
    expect(result.publishedSectors?.[0]).toMatchObject({
      buildQueue: [],
      updatedAt: new Date(acceleratedAt),
      demandThrottleFactor: 0.75,
      producerSettlement: { turn: 1, revenue: 30 },
    });
    expect((await settleProducerTurn(db, input)).publishedSectors).toBeUndefined();
  });

  it("still refuses a dropped stored row that holds stock, naming the sector", async () => {
    const { memory, input, db } = fixture();
    memory.collection("corporateSectors").docs[0].producerInventory = {
      worldEpoch: "example",
      turn: 0,
      inputStock: [],
      outputStock: [{ commodity: "software", book: "world", units: 2 }],
    };
    await expect(settleProducerTurn(db, input)).rejects.toThrow(
      `Producer inventory opening changed or was not reconciled: sector ${sectorId}`
    );
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it.each([false, true])(
    "recovers physical delivery and depreciation exactly once, afterWrite=%s",
    async (afterWrite) => {
      const { memory, input, db } = fixture();
      const queue = [
        { unitsOrdered: 24, costPaidAnchor: 12, startTurn: 0, onlineTurn: 1, smooth: true },
      ];
      input.targets = input.targets.map((target) => ({
        ...target,
        capacity: { ...target.capacity, buildQueue: queue },
      }));
      memory.collection("corporateSectors").docs[0].buildQueue = queue;
      const faulty = withInjectedCrash(memory, {
        collection: "corporateSectors",
        op: "bulkWrite",
        onCall: 1,
        afterWrite,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
      const frozenCash = memory.collection("corporations").docs[0].liquidCapital;
      input.targets = [];
      const result = await settleProducerTurn(db, input);
      const expectedDaily = (openingDailyUnits + 24) * (1 - CAPITAL_DEPRECIATION_PER_TURN);
      expect(result.producers[0].capacityUnits).toBe(expectedDaily / TURNS_PER_DAY);
      expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
        capitalStock: expectedDaily,
        capacityBookAnchor: 112 * (1 - CAPITAL_DEPRECIATION_PER_TURN),
        buildQueue: [],
        producerCapacity: { worldEpoch: "example", turn: 1 },
        constructionInProgressAnchor: 0,
        buildDeliverySettledTurn: 1,
      });
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(frozenCash);
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
    }
  );

  it("publishes the same delivered receipt that paid cash and preserves bank and user-command fields", async () => {
    const { memory, input, db } = fixture();
    const result = await settleProducerTurn(db, input);
    expect(result.producers[0]).toMatchObject({
      producedUnits: 10,
      deliveredUnits: 10,
      revenue: 30,
      profit: 15,
      cashFlow: 15,
    });
    expect(memory.collection("corporations").docs[0]).toMatchObject({
      liquidCapital: 1030,
      bankCharter: { cashReserves: 9000, totalLoans: 6000, totalDeposits: 8000 },
    });
    expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
      pricingPosture: 0.2,
      producerSettlement: { worldEpoch: "example", turn: 1, revenue: 30 },
    });
    expect(memory.collection("producerEconomyTurns").docs[0].status).toBe("settled");
    expect(await settleProducerTurn(db, input)).toEqual(result);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
  });

  it("conserves observed money and reconciles every real wallet against one durable primary witness", async () => {
    const { memory, input, db } = fixture();
    memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 2 }]);
    memory.seed("gameConfig", [{ _id: "default", moneySupplyEnabled: true }]);
    memory.seed("centralBanks", [{ _id: "US", countryId: "US", externalBroadMoney: 0 }]);
    memory.collection("producerEconomyAccounts").docs.push({
      _id: "stale",
      worldEpoch: "other",
      cash: 1000000,
      currency: "USD",
      kind: "households",
    });
    const opening = await collectBalances(db);
    expect(opening).not.toHaveProperty("economy_wallet:stale:USD");
    await snapshotMoneySupply(db, 0);
    const before = memory.collection("moneySupplySnapshots").docs[0];
    await settleProducerTurn(db, input);
    const closing = await collectBalances(db);
    await snapshotMoneySupply(db, 1);
    const after = memory.collection("moneySupplySnapshots").docs.find((row) => row.turn === 1)!;
    expect(after.m2).toBe(before.m2);
    expect(after.householdLiquid).toBe(60);
    expect(after.corporateLiquid).toBe(1040);
    const entries = await db.collection<LedgerEntry>("ledgerEntries").find({}).toArray();
    expect(entries).toHaveLength(1);
    expect(entries[0].legs.every((leg) => leg.role === "primary")).toBe(true);
    expect(
      reconcileLedger({ turn: 1, entries, openingBalances: opening, closingBalances: closing })
        .status
    ).toBe("green");
    await settleProducerTurn(db, input);
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it.each([false, true])(
    "recovers the cash witness after interruption, afterWrite=%s",
    async (afterWrite) => {
      const { memory, input, db } = fixture();
      const faulty = withInjectedCrash(memory, {
        collection: "ledgerEntries",
        op: "insertOne",
        onCall: 1,
        afterWrite,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
      await settleProducerTurn(db, input);
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
    }
  );

  it.each([false, true])(
    "recovers publication after cash landed, afterWrite=%s",
    async (afterWrite) => {
      const { memory, input, db } = fixture();
      const faulty = withInjectedCrash(memory, {
        collection: "corporateSectors",
        op: "bulkWrite",
        onCall: 1,
        afterWrite,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
      input.production.producers = input.production.producers.map((p) => ({
        ...p,
        capacityUnits: 1000,
      }));
      const result = await settleProducerTurn(db, input);
      expect(result.producers[0].producedUnits).toBe(10);
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030);
      expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
        producerSettlement: { producedUnits: 10, revenue: 30 },
      });
    }
  );

  it("recovers frozen quotes, close transfers and sector tail fields before cash", async () => {
    const { memory, input, db } = fixture();
    const transfers = Array.from({ length: 129 }, () => ({
      reason: "settlement",
      fromAccountId: "corp",
      toAccountId: "operating",
      amountAnchor: 1 / 128,
    }));
    input.close = () => ({ transfers });
    input.sectorTailFields = () => ({
      ...Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`sector:${i}`, { i }])),
      [sectorId]: { demandThrottleFactor: 0.625, "producerSettlement.zeroSalesCounted": true },
    });
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
    input.production.producers = [];
    input.close = () => {
      throw new Error("Frozen close was recomputed");
    };
    input.sectorTailFields = () => {
      throw new Error("Frozen sector fields were recomputed");
    };
    const result = await settleProducerTurn(db, input);
    expect(result.producers[0].revenue).toBe(30);
    expect(result.close?.transfers).toEqual(transfers);
    expect(result.sectorTailCoalesced).toBe(true);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1030 - 129 / 64);
    expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
      demandThrottleFactor: 0.625,
      producerSettlement: { zeroSalesCounted: true },
    });
  });

  it("does not move cash when a frozen receipt chunk is missing", async () => {
    const { memory, input, db } = fixture();
    input.production.externalOrders = Array.from({ length: 129 }, (_, i) => ({
      id: `unused:${i}`,
      accountId: "households",
      commodity: "unused",
      book: "world",
      units: 0,
      maximumUnitPrice: 0,
    }));
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    expect(memory.collection("producerEconomyTurnChunks").docs.length).toBeGreaterThan(0);
    memory.collection("producerEconomyTurnChunks").docs.splice(0);
    await expect(settleProducerTurn(db, input)).rejects.toThrow("Missing producer receipt chunk");
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it("carries stored invoices across turns and rejects an omitted opening debt", async () => {
    const { memory, input, db } = fixture();
    memory.collection("corporations").docs[0].liquidCapital = 0;
    input.production.accounts = input.production.accounts.map((account) =>
      account.id === "corp" ? { ...account, cash: 0 } : account
    );
    input.bindings = input.bindings.map((binding) =>
      binding.accountId === "corp" ? { ...binding, openingCashLocal: 0 } : binding
    );
    const first = await settleProducerTurn(db, input);
    // No cash: nothing is staffed, so only the fixed site bill becomes a debt.
    expect(first.producers[0]).toMatchObject({ profit: -5, closingArrears: 5 });
    const stored = (await db
      .collection<Corporation>("corporations")
      .findOne({ _id: new ObjectId(corporationId) }))!.producerPayables!;
    expect(
      stored.claims.reduce((sum: number, claim: { amount: number }) => sum + claim.amount, 0)
    ).toBe(5);
    memory.collection("corporations").docs[0].liquidCapital = 30;
    const household = memory
      .collection("producerEconomyAccounts")
      .docs.find((row) => row._id === "households")!;
    household.cash = Number(household.cash) - 30;
    memory.collection("gameState").docs[0].processingTargetTurn = 2;
    input.production = {
      ...input.production,
      turn: 2,
      accounts: input.production.accounts.map((account) =>
        account.id === "corp"
          ? { ...account, cash: 15 }
          : account.id === "households"
            ? { ...account, cash: 35 }
            : account
      ),
    };
    input.bindings = input.bindings.map((binding) => ({
      ...binding,
      openingCashLocal:
        binding.accountId === "corp" ? 30 : binding.accountId === "households" ? 70 : 0,
    }));
    await expect(settleProducerTurn(db, input)).rejects.toThrow("omitted");
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(30);
    input.production.payables = stored.claims;
    input.production.producers = input.production.producers.map((plan) => ({
      ...plan,
      inputStock: first.producers[0].inputStock,
      outputStock: first.producers[0].outputStock,
    }));
    input.targets = input.targets.map((target) => ({
      ...target,
      capacity: {
        completedTurn: 1,
        ownedDailyUnits: openingDailyUnits * (1 - CAPITAL_DEPRECIATION_PER_TURN),
        paidBookAnchor: 100 * (1 - CAPITAL_DEPRECIATION_PER_TURN),
        buildQueue: [],
      },
    }));
    const second = await settleProducerTurn(db, input);
    // The carried site bill is paid first; what is left staffs part of the
    // run, which sells, so the plant recovers instead of only servicing debt.
    expect(second.producers[0]).toMatchObject({ arrearsPaid: 5, closingArrears: 0 });
    expect(second.producers[0].profit).toBeGreaterThan(0);
    expect(second.producers[0].cashFlow).toBeCloseTo(0, 1);
    expect(memory.collection("corporations").docs[0].producerPayables).toMatchObject({ turn: 2 });
  });

  it.each([false, true])(
    "recovers payable publication without another payment, afterWrite=%s",
    async (afterWrite) => {
      const { memory, input, db } = fixture();
      const claim = {
        debtorAccountId: "corp",
        creditorAccountId: "households",
        producerId: "plant",
        kind: "labour" as const,
        amount: 20,
      };
      const payables = [{ ...claim, id: producerPayableId(claim) }];
      memory.collection("corporations").docs[0].producerPayables = {
        worldEpoch: "example",
        turn: 0,
        claims: payables,
      };
      input.production.payables = payables;
      const faulty = withInjectedCrash(memory, {
        collection: "corporations",
        op: "bulkWrite",
        onCall: 1,
        afterWrite,
      });
      await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(990);
      input.production.payables = [];
      const result = await settleProducerTurn(db, input);
      expect(result.producers[0]).toMatchObject({
        profit: 15,
        cashFlow: -5,
        arrearsPaid: 20,
        closingArrears: 0,
      });
      expect(memory.collection("corporations").docs[0].liquidCapital).toBe(990);
      expect(memory.collection("corporations").docs[0].producerPayables).toMatchObject({
        turn: 1,
        claims: [],
      });
      expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
    }
  );

  it("shows the exact native repayment after the outstanding balance is cleared and FX changes", async () => {
    const { memory, input, db } = fixture();
    const claim = {
      debtorAccountId: "corp",
      creditorAccountId: "households",
      producerId: "plant",
      kind: "labour" as const,
      amount: 20,
    };
    const claims = [{ ...claim, id: producerPayableId(claim) }];
    memory.collection("corporations").docs[0].producerPayables = {
      worldEpoch: "example",
      turn: 0,
      claims,
    };
    input.production.payables = claims;
    await settleProducerTurn(db, input);
    const corporation = (await db
      .collection<Corporation>("corporations")
      .findOne({ _id: new ObjectId(corporationId) }))!;
    expect(corporation.producerPayables?.claims).toEqual([]);
    const view = await loadArrearsView({
      db,
      corporation,
      viewerUserId: corporation.userId!.toString(),
      turn: 1,
      rates: new Map([["USD", 3]]),
    });
    expect(view).toEqual({ turn: 1, paidLastTurn: 40, remaining: 0 });
  });

  it("rejects an unsupported native currency before freezing or moving cash", async () => {
    const { memory, input, db } = fixture();
    input.bindings = input.bindings.map((binding) => ({ ...binding, currency: "unvalued" }));
    await expect(settleProducerTurn(db, input)).rejects.toThrow("native ledger currency");
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it("refuses a different turn fence before freezing or moving money", async () => {
    const { memory, input, db } = fixture();
    memory.collection("gameState").docs[0].processingTargetTurn = 2;
    await expect(settleProducerTurn(db, input)).rejects.toThrow("turn fence");
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it("settles with the frozen owner after a mid-turn transfer and records a warning", async () => {
    const { memory, input, db } = fixture();
    addSecondCorporation(memory, input, newOwnerId);
    memory.collection("corporateSectors").docs[0].corporationId = new ObjectId(newOwnerId);
    const result = await settleProducerTurn(db, input);
    // Cash, including revenue, wages and costs, stays with the owner the plan froze.
    expect(corporationById(memory, corporationId)).toMatchObject({ liquidCapital: 1030 });
    expect(corporationById(memory, newOwnerId)).toMatchObject({ liquidCapital: 0 });
    // The physical receipt belongs to the sector itself, whatever owns it now.
    expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
      corporationId: new ObjectId(newOwnerId),
      producerSettlement: { worldEpoch: "example", turn: 1, revenue: 30 },
      producerCapacity: { worldEpoch: "example", turn: 1 },
    });
    expect(result.turnWarnings).toHaveLength(1);
    expect(result.turnWarnings![0]).toContain(sectorId);
    expect(result.turnWarnings![0]).toContain(corporationId);
    expect(result.turnWarnings![0]).toContain(newOwnerId);
  });

  it("replays a settled turn with drifted ownership exactly once", async () => {
    const { memory, input, db } = fixture();
    addSecondCorporation(memory, input, newOwnerId);
    memory.collection("corporateSectors").docs[0].corporationId = new ObjectId(newOwnerId);
    const result = await settleProducerTurn(db, input);
    expect(await settleProducerTurn(db, input)).toEqual(result);
    expect(corporationById(memory, corporationId)).toMatchObject({ liquidCapital: 1030 });
    expect(corporationById(memory, newOwnerId)).toMatchObject({ liquidCapital: 0 });
    expect(memory.collection("ledgerEntries").docs).toHaveLength(1);
  });

  it("still refuses when the sector is gone", async () => {
    const { memory, input, db } = fixture();
    memory.collection("corporateSectors").docs.splice(0);
    await expect(settleProducerTurn(db, input)).rejects.toThrow("is missing");
    expect(memory.collection("producerEconomyTurns").docs).toHaveLength(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(1000);
  });

  it("books a dissolved frozen owner's cash to the sector's current owner", async () => {
    const { memory, input, db } = fixture();
    addSecondCorporation(memory, input, newOwnerId);
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    expect(corporationById(memory, corporationId)).toMatchObject({ liquidCapital: 1000 });
    // The frozen owner disappears after the plan froze and the sector moved on.
    memory.collection("corporations").docs.splice(
      memory
        .collection("corporations")
        .docs.findIndex((corp) => (corp._id as ObjectId).toHexString() === corporationId),
      1
    );
    memory.collection("corporateSectors").docs[0].corporationId = new ObjectId(newOwnerId);
    const result = await settleProducerTurn(db, input);
    expect(corporationById(memory, corporationId)).toBeUndefined();
    expect(corporationById(memory, newOwnerId)).toMatchObject({ liquidCapital: 30 });
    expect(memory.collection("corporateSectors").docs[0]).toMatchObject({
      producerSettlement: { worldEpoch: "example", turn: 1, revenue: 30 },
    });
    expect(result.turnWarnings).toHaveLength(1);
    expect(result.turnWarnings![0]).toContain(corporationId);
    expect(result.turnWarnings![0]).toContain(newOwnerId);
  });

  it("halts before moving cash if a dissolved owner's plants split between successors", async () => {
    const { memory, input, db } = fixture();
    addSecondCorporation(memory, input, newOwnerId);
    addSecondCorporation(memory, input, thirdOwnerId);
    const sectors = memory.collection("corporateSectors").docs;
    const second = new ObjectId();
    sectors.push({ ...sectors[0], _id: second });
    input.production.producers = [
      ...input.production.producers,
      { ...input.production.producers[0], id: "second" },
    ];
    input.targets = [
      ...input.targets,
      { ...input.targets[0], producerId: "second", sectorId: second.toHexString() },
    ];
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    const owners = memory.collection("corporations").docs;
    owners.splice(owners.indexOf(corporationById(memory, corporationId)!), 1);
    sectors[0].corporationId = new ObjectId(newOwnerId);
    sectors[1].corporationId = new ObjectId(thirdOwnerId);
    await expect(settleProducerTurn(db, input)).rejects.toThrow("no single cash target");
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
    expect(owners.map((owner) => owner.liquidCapital)).toEqual([0, 0]);
  });

  it("refuses a dissolved frozen owner whose cash has nowhere to go", async () => {
    const { memory, input, db } = fixture();
    const faulty = withInjectedCrash(memory, {
      collection: "producerEconomyTurns",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(settleProducerTurn(faulty.db, input)).rejects.toThrow("crash");
    memory.collection("corporations").docs.splice(
      memory
        .collection("corporations")
        .docs.findIndex((corp) => (corp._id as ObjectId).toHexString() === corporationId),
      1
    );
    memory.collection("corporateSectors").docs[0].corporationId = new ObjectId(thirdOwnerId);
    await expect(settleProducerTurn(db, input)).rejects.toThrow("nowhere to book its cash");
    expect(memory.collection("ledgerEntries").docs).toHaveLength(0);
  });
});

describe("producer turn stage timings", () => {
  async function settle(sink?: StageTimings) {
    vi.useFakeTimers({ toFake: ["Date"] }); // createdAt is inside the digest
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    try {
      const { db, input } = fixture();
      const result = await settleProducerTurn(db, { ...input, stageTimingsMs: sink });
      const record = await db
        .collection<{ digest: string; stageTimingsMs?: StageTimings }>("producerEconomyTurns")
        .findOne({});
      return { result, record: record! };
    } finally {
      vi.useRealTimers();
    }
  }

  it("records finite whole-millisecond stages without changing the result or digest", async () => {
    const sink: StageTimings = {};
    const timed = await settle(sink);
    const plain = await settle();
    expect(timed.result).toEqual(plain.result);
    expect(timed.record.digest).toBe(plain.record.digest);
    const stored = timed.record.stageTimingsMs!;
    for (const key of [
      "verifyOpeningPayablesMs",
      "advanceEconomyMs",
      "validateTargetsMs",
      "encodeReceiptMs",
      "receiptDirectRowsMs",
      "receiptTablesMs",
      "receiptFillsAndDrainMs",
      "receiptManifestMs",
      "receiptFlushMs",
      "verifyPhysicalAndCashMs",
      "stageChunksMs",
      "insertReceiptMs",
      "settleTransitionMs",
      "publishPayablesMs",
      "sectorBulkWriteMs",
      "economySetupMs",
      "planningTrialMs",
      "planningPassMs",
      "planningPasses",
      "planningTrialRuns",
      "finalClearingMs",
      "finalClearingTrialRuns",
      "settleTotalMs",
    ])
      expect(stored, key).toHaveProperty(key);
    for (const value of Object.values(stored))
      for (const n of Array.isArray(value) ? value : [value]) {
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(0);
      }
    expect(stored.finalClearingTrialRuns).toBeGreaterThanOrEqual(1);
    expect(stored.planningPasses).toBe(timed.result.planning?.passes);
    expect(plain.record.stageTimingsMs).toBeDefined(); // the record always carries its own
  });

  it("skips timings on a replay of a settled turn", async () => {
    const { db, input } = fixture();
    await settleProducerTurn(db, input);
    const turns = db.collection<{ stageTimingsMs?: StageTimings }>("producerEconomyTurns");
    const first = (await turns.findOne({}))!.stageTimingsMs;
    const sink: StageTimings = {};
    await settleProducerTurn(db, { ...input, stageTimingsMs: sink });
    expect((await turns.findOne({}))!.stageTimingsMs).toEqual(first);
  });
});
