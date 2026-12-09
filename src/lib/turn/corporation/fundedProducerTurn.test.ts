import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import {
  closeTransferMoves,
  PRODUCER_ACCOUNTS,
  type CloseParty,
} from "@/lib/market/producerMarket/liveFundingRules";
import { prepareProducerSector } from "./producerSectorPlan";
import {
  producerWalletId,
  runCorporationProducerMarket,
  type ProducerWalletScope,
} from "./producerMarketPhase";
import {
  planFundedClose,
  readProducerOpeningTurn,
  runFundedProducerTurn,
} from "./fundedProducerTurn";
import * as demandBuilder from "./producerTurnDemand";
import * as backgroundTraders from "./backgroundTraders";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const RATE = 2;

function world(targetTurn = 1) {
  const memory = createInMemoryDb();
  const corp = makeCorporation({
    liquidCapital: 1000,
    liquidCurrencyCode: "USD",
    ceoType: "npp",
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
      processingTargetTurn: targetTurn,
    },
  ]);
  memory.seed("corporations", [{ ...corp }]);
  memory.seed("corporateSectors", [sector]);
  // Households hold savings, so the plant sells and makes a profit to distribute.
  memory.seed(PRODUCER_ACCOUNTS, [
    { _id: household, worldEpoch: "world", ...scopes[0], cash: 200 },
  ]);
  return { memory, corp, sector, scopes, household, operating, db: memory as unknown as Db };
}

const totalAnchor = (memory: ReturnType<typeof createInMemoryDb>) =>
  memory.collection("corporations").docs.reduce((s, c) => s + (c.liquidCapital as number), 0) /
    RATE +
  memory.collection(PRODUCER_ACCOUNTS).docs.reduce((s, w) => s + (w.cash as number), 0) / RATE;

describe("funded producer turn close", () => {
  it("conserves money through settlement, AI profit distribution and the operating sweep", async () => {
    const { memory, corp, sector, scopes, household, operating, db } = world();
    const before = totalAnchor(memory);
    const settled = await runCorporationProducerMarket(db, {
      worldEpoch: "world",
      turn: 1,
      corporations: [corp],
      walletScopes: scopes,
      rates: new Map([["USD", RATE]]),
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
    });
    expect(totalAnchor(memory)).toBeCloseTo(before);

    const corpId = corp._id.toHexString();
    const profit = settled.operatingByCorporation.get(corpId)!.profit;
    expect(profit).toBeGreaterThan(0);
    const closingCash = new Map(settled.result.accounts.map((a) => [a.id, a.cash]));
    const party = (collection: string, id: string, path: string): CloseParty => ({
      collection,
      filter: { _id: collection === "corporations" ? new ObjectId(id) : id },
      path,
      id,
      currencyCode: "USD",
      localPerAnchor: RATE,
    });
    const transfers = planFundedClose({
      settledProfitByCorp: new Map([[corpId, profit]]),
      closingCash,
      ownerKindByCompany: new Map([[corpId, "ai"]]),
      householdFor: () => household,
      householdForPayee: new Map([[operating, household]]),
      corpParty: (id) => party("corporations", id, "liquidCapital"),
      walletParty: (id) => party(PRODUCER_ACCOUNTS, id, "cash"),
    });
    expect(transfers.map((t) => t.reason).sort()).toEqual(["ai_dividend", "operating_income"]);
    expect(transfers.find((t) => t.reason === "ai_dividend")!.amountAnchor).toBeCloseTo(
      profit * 0.6
    );

    for (const move of closeTransferMoves("world", 1, transfers)) {
      const r = await applyMoneyMove(db, move);
      expect(["applied", "replayed"]).toContain(r.status);
    }
    expect(totalAnchor(memory)).toBeCloseTo(before);
    const payee = memory.collection(PRODUCER_ACCOUNTS).docs.find((w) => w._id === operating);
    expect(payee?.cash ?? 0).toBeCloseTo(0);

    // A retried close changes nothing.
    for (const move of closeTransferMoves("world", 1, transfers)) await applyMoneyMove(db, move);
    expect(totalAnchor(memory)).toBeCloseTo(before);
  });
});

const prepareAt = (
  sector: Parameters<typeof prepareProducerSector>[0]["sector"],
  household: string,
  operating: string,
  turn: number,
  openingTurn?: number
) =>
  prepareProducerSector({
    worldEpoch: "world",
    turn,
    openingTurn,
    sector,
    recipe: { supply: { financial_services: 1 }, demand: {}, eraUnitScale: 1 },
    markets: new Map([
      ["financial_services", { book: "world", referenceUnitPrice: 3, maximumInputUnitPrice: 4 }],
    ]),
    outputMultiplier: 1,
    operatingRecipeRatio: 1,
    recessionCapacityFactor: 1,
    labourCost: 10,
    otherOperatingCost: 5,
    labourRecipientAccountId: household,
    operatingRecipientAccountId: operating,
  });

describe("funded producer turn after a missed economy step", () => {
  // Turn 1's economy step failed before freezing: plants still open at 0, a
  // company founded since was admitted at 1, and turn 2 must run.
  it("settles lagging plants and new entrants together, conserving money across a replay", async () => {
    const { memory, corp, sector, scopes, household, operating, db } = world(2);
    const entrant = {
      ...sector,
      _id: new ObjectId(),
      capitalStock: 0,
      capacityBookAnchor: 0,
      buildQueue: [
        { unitsOrdered: 12, costPaidAnchor: 6, startTurn: 1, onlineTurn: 4, smooth: true },
      ],
      producerCapacity: { worldEpoch: "world", turn: 1 },
      producerInventory: { worldEpoch: "world", turn: 1, inputStock: [], outputStock: [] },
    };
    memory.seed("corporateSectors", [entrant]);
    memory.seed("producerEconomyTurns", [
      { _id: JSON.stringify(["world", 0]), worldEpoch: "world", turn: 0, status: "settled" },
    ]);
    const openingTurn = await readProducerOpeningTurn(db, "world", 2);
    expect(openingTurn).toBe(0);
    // Without the opening turn the lagging plant is refused, as before.
    expect(() => prepareAt(sector, household, operating, 2)).toThrow(
      "reconciled opening generation"
    );
    const before = totalAnchor(memory);
    const run = () =>
      runCorporationProducerMarket(db, {
        worldEpoch: "world",
        turn: 2,
        corporations: [corp],
        walletScopes: scopes,
        rates: new Map([["USD", RATE]]),
        prepare: () => [
          prepareAt(sector, household, operating, 2, openingTurn),
          prepareAt(entrant, household, operating, 2, openingTurn),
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
      });
    const settled = await run();
    expect(settled.operatingByCorporation.get(corp._id.toHexString())!.profit).toBeGreaterThan(0);
    expect(totalAnchor(memory)).toBeCloseTo(before);
    const docs = memory.collection("corporateSectors").docs;
    for (const doc of docs) {
      expect(doc.producerCapacity).toEqual({ worldEpoch: "world", turn: 2 });
      expect((doc.producerInventory as { turn: number }).turn).toBe(2);
      expect((doc.producerSettlement as { turn: number }).turn).toBe(2);
    }
    // Two turns of wear on the lagging plant; the entrant's construction landed.
    const lagging = docs.find((d) => String(d._id) === sector._id.toHexString())!;
    expect(lagging.capitalStock).toBeCloseTo(
      sector.capitalStock * (1 - CAPITAL_DEPRECIATION_PER_TURN) ** 2
    );
    const landed = docs.find((d) => String(d._id) === entrant._id.toHexString())!;
    expect(landed.capitalStock).toBeCloseTo(4 * (1 - CAPITAL_DEPRECIATION_PER_TURN));
    const record = memory
      .collection("producerEconomyTurns")
      .docs.find((d) => d._id === JSON.stringify(["world", 2]));
    expect(record?.status).toBe("settled");

    // A crashed and retried turn replays the frozen settlement and moves nothing.
    const cash = memory.collection("corporations").docs.map((c) => c.liquidCapital);
    await run();
    expect(memory.collection("corporations").docs.map((c) => c.liquidCapital)).toEqual(cash);
    expect(totalAnchor(memory)).toBeCloseTo(before);
  });

  it("fails closed on half-published, future and too-old openings", async () => {
    const { memory, sector, household, operating, db } = world(2);
    // A plant behind the last settled turn missed its publication.
    expect(() => prepareAt(sector, household, operating, 3, 1)).toThrow(
      "reconciled opening generation"
    );
    // A generation from the future.
    expect(() =>
      prepareAt(
        {
          ...sector,
          producerCapacity: { worldEpoch: "world", turn: 2 },
          producerInventory: { worldEpoch: "world", turn: 2, inputStock: [], outputStock: [] },
        },
        household,
        operating,
        2,
        0
      )
    ).toThrow("reconciled opening generation");
    // Capacity and stock from different generations.
    expect(() =>
      prepareAt(
        {
          ...sector,
          producerInventory: { worldEpoch: "world", turn: 1, inputStock: [], outputStock: [] },
        },
        household,
        operating,
        2,
        0
      )
    ).toThrow("reconciled opening generation");
    // Another world's generation.
    expect(() =>
      prepareAt(
        {
          ...sector,
          producerCapacity: { worldEpoch: "old", turn: 0 },
          producerInventory: { worldEpoch: "old", turn: 0, inputStock: [], outputStock: [] },
        },
        household,
        operating,
        2,
        0
      )
    ).toThrow("reconciled opening generation");
    // An opening further back than the catch-up bound.
    expect(() => prepareAt(sector, household, operating, 20, 0)).toThrow(
      "reconciled opening generation"
    );

    // No funded turn yet: the previous turn is the opening.
    expect(await readProducerOpeningTurn(db, "world", 2)).toBe(1);
    memory.seed("producerEconomyTurns", [
      { _id: JSON.stringify(["world", 0]), worldEpoch: "world", turn: 0, status: "frozen" },
      { _id: JSON.stringify(["other", 1]), worldEpoch: "other", turn: 1, status: "settled" },
    ]);
    await expect(readProducerOpeningTurn(db, "world", 2)).rejects.toThrow("never settled");
    memory.seed("producerEconomyTurns", [
      { _id: JSON.stringify(["world", 1]), worldEpoch: "world", turn: 1, status: "settled" },
    ]);
    expect(await readProducerOpeningTurn(db, "world", 2)).toBe(1);
    await expect(readProducerOpeningTurn(db, "world", 9)).rejects.toThrow("more than 6 turns");
  });

  it("resumes from the stored opening when no funded turn has run yet", async () => {
    const { memory, sector, household, operating, db } = world(868);
    const gameState = memory.collection("gameState");
    gameState.docs[0].producerOpening = { worldEpoch: "world", turn: 864, digest: "opening" };
    // Plants and stock still hold the opening generation, 3 turns back.
    const lagging = {
      ...sector,
      producerCapacity: { worldEpoch: "world", turn: 864 },
      producerInventory: { worldEpoch: "world", turn: 864, inputStock: [], outputStock: [] },
    };
    const openingTurn = await readProducerOpeningTurn(db, "world", 868);
    expect(openingTurn).toBe(864);
    // The stored opening reconciles the lagging plant instead of refusing it.
    expect(prepareAt(lagging, household, operating, 868, openingTurn)).toBeDefined();

    // Another world's opening is ignored: the previous turn is the opening.
    gameState.docs[0].producerOpening = { worldEpoch: "old", turn: 864, digest: "opening" };
    expect(await readProducerOpeningTurn(db, "world", 868)).toBe(867);

    // An opening further back than the catch-up bound stops the turn.
    gameState.docs[0].producerOpening = { worldEpoch: "world", turn: 864, digest: "opening" };
    await expect(readProducerOpeningTurn(db, "world", 875)).rejects.toThrow("more than 6 turns");
  });
});

describe("fundedReceiptOf", () => {
  it("carries a store's goods resold beside revenue, never inside it", async () => {
    const { fundedSectorResult } = await import("@/lib/market/producerMarket/fundedSectorRules");
    const { fundedReceiptOf } = await import("./fundedProducerTurn");
    const receipt = fundedReceiptOf(
      {
        revenue: 40,
        profit: 25,
        producedUnits: 3,
        soldUnits: 3,
        store: { goodsBoughtWholesale: 100, markupEarned: 40, wholesaleByCommodity: {} },
      },
      0
    );
    expect(receipt.storeGoodsResold).toBe(100);
    const result = fundedSectorResult(
      { hourlyRevenue: 0, costs: 0, effectiveMargin: 0, hourlyGrowthCost: 0 } as Parameters<
        typeof fundedSectorResult
      >[0],
      receipt
    );
    // Economic revenue stays the markup; the goods ride beside it.
    expect(result.hourlyRevenue).toBe(40);
    expect(result.storeGoodsResold).toBe(100);
  });

  it("carries priced own-site charges and income into the sector accounts", async () => {
    const { fundedSectorOpsAll } = await import("@/lib/market/producerMarket/fundedSectorRules");
    const { fundedReceiptOf } = await import("./fundedProducerTurn");
    const receipt = fundedReceiptOf(
      {
        revenue: 10,
        profit: 4,
        producedUnits: 5,
        soldUnits: 5,
        internalSupplyIncome: 7,
        internalSupplyCharge: 3,
      },
      0
    );
    expect(receipt).toMatchObject({ internalSupplyIncome: 7, internalSupplyCharge: 3 });
    const id = "s1";
    const [op] = fundedSectorOpsAll(
      [{ updateOne: { filter: { _id: id }, update: { $set: { name: "x" } } } }] as never,
      new Map([
        [
          id,
          {
            receipt,
            result: { hourlyRevenue: 10, costs: 6, effectiveMargin: 0 } as never,
            daily: (n) => n,
          },
        ],
      ]),
      1
    );
    const pnl = (op.updateOne.update as { $set: { plantsPnl: Record<string, number> } }).$set
      .plantsPnl;
    expect(pnl.internalSupplyCharge).toBe(3);
    expect(pnl.internalSupplyIncome).toBe(7);
    expect(
      fundedReceiptOf({ revenue: 1, profit: 1, producedUnits: 1, soldUnits: 1 }, 0)
    ).not.toHaveProperty("internalSupplyCharge");
  });

  it("carries inputs, wages and the site bill, arrears included, for the cost record", async () => {
    const { fundedReceiptOf } = await import("./fundedProducerTurn");
    expect(
      fundedReceiptOf(
        {
          revenue: 10,
          profit: 1,
          producedUnits: 5,
          soldUnits: 5,
          inputsConsumed: 4,
          labourPaid: 3,
          labourArrears: 1,
          otherOperatingPaid: 2,
          otherOperatingArrears: 1,
        },
        0
      )
    ).toMatchObject({ inputsConsumed: 4, labour: 4, siteOperating: 3 });
  });
});

describe("store with leftover output stock", () => {
  it("settles the turn and clears the leftover instead of stopping", async () => {
    const { memory, corp, scopes, household, operating, db } = world();
    const doc = memory.collection("corporateSectors").docs[0];
    doc.sectorType = "retail";
    doc.producerQuotes = {};
    doc.producerInventory = {
      worldEpoch: "world",
      turn: 0,
      inputStock: [],
      // Leftover software from the e-commerce recipe a site ran before it became a store.
      outputStock: [{ commodity: "software", book: "world", units: 0.0268, quoteUnitCost: 641.96 }],
    };
    const store = { ...(doc as unknown as Parameters<typeof prepareProducerSector>[0]["sector"]) };
    await runCorporationProducerMarket(db, {
      worldEpoch: "world",
      turn: 1,
      corporations: [corp],
      walletScopes: scopes,
      rates: new Map([["USD", RATE]]),
      prepare: () => [
        prepareProducerSector({
          worldEpoch: "world",
          turn: 1,
          sector: store,
          recipe: { supply: { advertising: 1 }, demand: {}, eraUnitScale: 1 },
          markets: new Map([
            ["advertising", { book: "world", referenceUnitPrice: 3, maximumInputUnitPrice: 4 }],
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
      demand: { households: [] },
    });
    const after = memory.collection("corporateSectors").docs[0];
    expect((after.producerInventory as { outputStock: unknown[] }).outputStock).toEqual([]);
    expect((after.producerSettlement as { turn: number }).turn).toBe(1);
  });
});

describe("captive supplier coalesced zero-sales streak and decommissioning", () => {
  it("resets stale zero-sales streaks and skips decommissioning grants when internal deliveries clear output", async () => {
    const turn = 60;
    const { memory, corp, scopes, household, operating, db } = world(turn);
    corp.ceoType = "character";
    const mine = {
      _id: new ObjectId(),
      corporationId: corp._id,
      countryId: "US",
      stateId: "US_WY",
      sectorType: "extraction" as const,
      capitalStock: (10 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
      capacityBookAnchor: 100,
      buildQueue: [],
      producerZeroSalesTurns: 20,
      producerCapacity: { worldEpoch: "world", turn: turn - 1 },
      producerInventory: { worldEpoch: "world", turn: turn - 1, inputStock: [], outputStock: [] },
      producerQuotes: { coal: { kind: "manual" as const, unitPrice: 2 } },
      producerSettlement: {
        worldEpoch: "world",
        turn: turn - 1,
        activeUnits: 10,
        producedUnits: 10,
        offeredUnits: 10,
        soldUnits: 0,
        revenue: 0,
        inputsConsumed: 0,
        products: [{ commodity: "coal", internalDeliveredUnits: 10 }],
      },
    };
    const mill = {
      _id: new ObjectId(),
      corporationId: corp._id,
      countryId: "US",
      stateId: "US_IN",
      sectorType: "manufacturing" as const,
      capitalStock: (10 * TURNS_PER_DAY) / (1 - CAPITAL_DEPRECIATION_PER_TURN),
      capacityBookAnchor: 100,
      buildQueue: [],
      producerCapacity: { worldEpoch: "world", turn: turn - 1 },
      producerInventory: { worldEpoch: "world", turn: turn - 1, inputStock: [], outputStock: [] },
      producerQuotes: { steel: { kind: "manual" as const, unitPrice: 5 } },
    };
    memory.collection("corporations").docs.splice(0, 1, {
      ...corp,
      producerPayables: { worldEpoch: "world", turn: turn - 1, claims: [] },
    });
    memory.collection("corporateSectors").docs.splice(0, 1, mine, mill);
    memory.collection(PRODUCER_ACCOUNTS).docs.splice(0, 1, {
      _id: household,
      worldEpoch: "world",
      ...scopes[0],
      cash: 500,
    });
    const markets: Parameters<typeof prepareProducerSector>[0]["markets"] = new Map([
      ["coal", { book: "world", referenceUnitPrice: 2, maximumInputUnitPrice: 3 }],
      ["steel", { book: "world", referenceUnitPrice: 5, maximumInputUnitPrice: 6 }],
    ]);
    const preparedSectors = [
      prepareProducerSector({
        worldEpoch: "world",
        turn,
        sector: { ...mine },
        recipe: { supply: { coal: 1 }, demand: {}, eraUnitScale: 1 },
        markets,
        outputMultiplier: 1,
        operatingRecipeRatio: 1,
        recessionCapacityFactor: 1,
        labourCost: 2,
        otherOperatingCost: 1,
        labourRecipientAccountId: household,
        operatingRecipientAccountId: operating,
      }),
      prepareProducerSector({
        worldEpoch: "world",
        turn,
        sector: { ...mill },
        recipe: { supply: { steel: 1 }, demand: { coal: 1 }, eraUnitScale: 1 },
        markets,
        outputMultiplier: 1,
        operatingRecipeRatio: 1,
        recessionCapacityFactor: 1,
        labourCost: 2,
        otherOperatingCost: 1,
        labourRecipientAccountId: household,
        operatingRecipientAccountId: operating,
      }),
    ];
    const traderSpy = vi
      .spyOn(backgroundTraders, "loadBackgroundTraders")
      .mockResolvedValue({ traders: [], warnings: [] });
    const demandSpy = vi.spyOn(demandBuilder, "buildProducerTurnDemand").mockResolvedValue({
      preparedSectors,
      walletScopes: scopes,
      funding: [{ countryId: "US", fundingLocal: 100 }],
      investmentFunding: [],
      skippedSectors: [],
      planSector: new Map([
        [String(mine._id), String(mine._id)],
        [String(mill._id), String(mill._id)],
      ]),
      publicBuyerOrders: [],
      investmentBuyerOrders: [],
      backgroundOrders: [],
      backgroundOffers: [],
      wideEconomyOrders: [],
      householdTransfers: [],
      households: [
        {
          accountId: household,
          spendFraction: 1,
          products: [{ commodity: "steel", book: "world", maximumUnitPrice: 5, weight: 1 }],
        },
      ],
      ownerKindByCompany: new Map([[String(corp._id), "player"]]),
      firstWalletByCorp: new Map([
        [String(corp._id), { sectorId: String(mine._id), wallet: household }],
      ]),
      householdForPayee: new Map([[operating, household]]),
      planCountry: new Map([
        [String(mine._id), "US"],
        [String(mill._id), "US"],
      ]),
      headcountBySectorId: new Map([
        [String(mine._id), { desiredWorkers: 10, workers: 10 }],
        [String(mill._id), { desiredWorkers: 10, workers: 10 }],
      ]),
      householdSource: null,
    } as unknown as Awaited<ReturnType<typeof demandBuilder.buildProducerTurnDemand>>);
    try {
      await runFundedProducerTurn(db, {
        turn,
        worldEpoch: "world",
        firstFundedTurn: 1,
        lookups: {
          corporations: [
            { ...corp, producerPayables: { worldEpoch: "world", turn: turn - 1, claims: [] } },
          ],
          sectorsByCorp: new Map([[String(corp._id), [mine, mill]]]),
          exchangeRatesByCurrency: new Map([["USD", RATE]]),
          federalBudgets: [{ _id: new ObjectId(), countryId: "US", currencyCode: "USD" }],
        },
        env: {
          ownSitesFirst: true,
          captiveDeliveryStage: 1,
          idleRetireStage: 1,
        },
        seedHouseholds: false,
      } as unknown as Parameters<typeof runFundedProducerTurn>[1]);
    } finally {
      demandSpy.mockRestore();
      traderSpy.mockRestore();
    }
    const mineAfter = memory
      .collection("corporateSectors")
      .docs.find((d) => String(d._id) === String(mine._id)) as Record<string, unknown>;
    const settlement = mineAfter.producerSettlement as {
      soldUnits: number;
      products: { internalDeliveredUnits: number }[];
    };
    expect(settlement.soldUnits).toBe(0);
    expect(settlement.products[0].internalDeliveredUnits).toBeGreaterThan(0);
    expect(mineAfter.producerZeroSalesTurns).toBe(0);
    expect(mineAfter.lastDecommission).toBeUndefined();
  });
});
