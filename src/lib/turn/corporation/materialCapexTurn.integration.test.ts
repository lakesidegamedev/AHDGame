import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { makeCorporation } from "@/lib/test-utils/factories";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { CAPITAL_DEPRECIATION_PER_TURN } from "@/lib/market/capital";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import { applyMoneyMove } from "@/lib/banking/moneyMove";
import { PRODUCER_ACCOUNTS } from "@/lib/market/producerMarket/liveFundingRules";
import { publicOrders } from "@/lib/market/producerMarket/shadowRules";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import { basePriceForEra, sectorCapexBomEntries } from "@/lib/corporations/rules/capexBom";
import {
  buildMaterialOrderInit,
  toMaterialBuildOrderFields,
} from "@/lib/corporations/rules/materialCapex";
import { prepareProducerSector } from "./producerSectorPlan";
import {
  producerWalletId,
  runCorporationProducerMarket,
  type ProducerWalletScope,
} from "./producerMarketPhase";
import {
  attachMaterialCapexTailFields,
  buildCapexEscrowRefundMoves,
  buildTurnInvestmentFunding,
  settleMaterialCapexAtClose,
  toMaterialCapexSectorInput,
} from "./materialCapexTurn";

const WORLD = "world-capex-p2";
const FX_RATE = 2;

function shadowBookForTest(book: string, commodity: string, countryId: string): string {
  if (commodity === "construction_services" || commodity === "freight") {
    return `country:${countryId}`;
  }
  return book;
}

function makeOrder(
  unitsOrdered = 240,
  baseMaterialCostAnchor = 10_000,
  nonMaterialFeesAnchor = 500
): SectorBuildOrder {
  const init = buildMaterialOrderInit({
    sectorType: "financial",
    unitsOrdered,
    plantUnits: 100,
    buildTurns: 1,
    baseMaterialCostAnchor,
    nonMaterialFeesAnchor,
  });
  return {
    unitsOrdered,
    strategyId: null,
    startTurn: 0,
    onlineTurn: 1,
    smooth: true,
    deliveryBaseFraction: 0,
    ...toMaterialBuildOrderFields(init),
  };
}

function createFixture(options: { withSuppliers: boolean; includeLegacyOrder?: boolean }) {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;

  const builderCorp = makeCorporation({
    liquidCapital: 10_000,
    liquidCurrencyCode: "USD",
    countryId: "US",
    ceoType: "npp",
    producerPayables: { worldEpoch: WORLD, turn: 0, claims: [] },
  });
  const supplierCorp = makeCorporation({
    liquidCapital: 50_000,
    liquidCurrencyCode: "USD",
    countryId: "US",
    ceoType: "npp",
    producerPayables: { worldEpoch: WORLD, turn: 0, claims: [] },
  });

  const scopes: ProducerWalletScope[] = [
    { kind: "households", countryId: "US", stateId: "US_CA", currency: "USD" },
    { kind: "operatingPayee", countryId: "US", stateId: "US_CA", currency: "USD" },
    { kind: "investmentBuyer", countryId: "US", currency: "USD" },
  ];
  const householdWallet = producerWalletId(WORLD, scopes[0]);
  const operatingWallet = producerWalletId(WORLD, scopes[1]);
  const investmentWalletId = producerWalletId(WORLD, scopes[2]);

  const materialOrder = makeOrder(240, 10_000, 500);
  const legacyOrder: SectorBuildOrder = {
    unitsOrdered: 120,
    strategyId: null,
    costPaidAnchor: 1_200,
    materialBudgetAnchor: 1_200,
    startTurn: 0,
    onlineTurn: 1,
    smooth: true,
    deliveryBaseFraction: 0,
  };

  const builderSector = {
    _id: new ObjectId(),
    corporationId: builderCorp._id,
    countryId: "US",
    stateId: "US_CA",
    sectorType: "financial" as const,
    capitalStock: 0,
    capacityBookAnchor: 0,
    buildQueue: options.includeLegacyOrder ? [legacyOrder, materialOrder] : [materialOrder],
    producerCapacity: { worldEpoch: WORLD, turn: 0 },
    producerInventory: { worldEpoch: WORLD, turn: 0, inputStock: [], outputStock: [] },
    producerQuotes: { financial_services: { kind: "manual" as const, unitPrice: 5 } },
  };

  const bomEntries = sectorCapexBomEntries("financial")!;
  const supplierSectors = options.withSuppliers
    ? bomEntries.map((entry) => ({
        _id: new ObjectId(),
        corporationId: supplierCorp._id,
        countryId: "US",
        stateId: "US_CA",
        sectorType: "manufacturing" as const,
        commodity: entry.commodity,
        capitalStock: 1_000_000,
        capacityBookAnchor: 1_000_000,
        buildQueue: [],
        producerCapacity: { worldEpoch: WORLD, turn: 0 },
        producerInventory: { worldEpoch: WORLD, turn: 0, inputStock: [], outputStock: [] },
        producerQuotes: {
          [entry.commodity]: {
            kind: "manual" as const,
            unitPrice: basePriceForEra(entry.commodity, 1),
          },
        },
      }))
    : [];

  memory.seed("gameState", [
    {
      _id: "current",
      worldEpochId: WORLD,
      isActive: true,
      processingKind: "turn",
      isProcessing: true,
      processingTargetTurn: 1,
    },
  ]);
  memory.seed("corporations", [{ ...builderCorp }, { ...supplierCorp }]);
  memory.seed("corporateSectors", [builderSector, ...supplierSectors]);
  memory.seed(PRODUCER_ACCOUNTS, [
    { _id: householdWallet, worldEpoch: WORLD, ...scopes[0], cash: 5_000 },
  ]);

  return {
    memory,
    db,
    builderCorp,
    supplierCorp,
    builderSector,
    supplierSectors,
    scopes,
    householdWallet,
    operatingWallet,
    investmentWalletId,
    materialOrder,
  };
}

async function runOneTurn(f: ReturnType<typeof createFixture>, turn: number) {
  const {
    memory,
    db,
    builderCorp,
    supplierCorp,
    scopes,
    householdWallet,
    operatingWallet,
    investmentWalletId,
  } = f;
  await memory
    .collection("gameState")
    .updateOne({ _id: "current" }, { $set: { processingTargetTurn: turn } });
  const storedBuilder = memory
    .collection("corporateSectors")
    .docs.find((s) => String(s._id) === String(f.builderSector._id)) as typeof f.builderSector;
  const storedSuppliers = f.supplierSectors.map(
    (sup) =>
      memory
        .collection("corporateSectors")
        .docs.find((s) => String(s._id) === String(sup._id)) as typeof sup
  );
  const storedBuilderCorp = memory
    .collection("corporations")
    .docs.find((c) => String(c._id) === String(builderCorp._id)) as unknown as typeof builderCorp;
  const storedSupplierCorp = memory
    .collection("corporations")
    .docs.find((c) => String(c._id) === String(supplierCorp._id)) as unknown as typeof supplierCorp;

  const buildingSectors = [
    {
      countryId: "US",
      stateId: "US_CA",
      sectorType: "financial" as const,
      buildQueue: storedBuilder.buildQueue ?? [],
    },
  ];
  const materialCapexSectors = [
    toMaterialCapexSectorInput({
      sectorId: String(storedBuilder._id),
      corpId: String(builderCorp._id),
      countryId: "US",
      sector: storedBuilder,
    }),
  ];
  const { investmentFunding, materialCapexTurn } = buildTurnInvestmentFunding({
    overheadByCountry: new Map(),
    projectPayments: [],
    buildingSectors,
    materialCapexSectors,
    corporations: [storedBuilderCorp, storedSupplierCorp],
    turn,
    fallbackBasket: {},
    budgetCountries: new Set(["US"]),
    shadowBook: shadowBookForTest,
    bookRefPrice: (c) => basePriceForEra(c as CommodityType, 1),
  });

  // Fund the investmentBuyer wallet in-memory for this turn (simulating escrow funding).
  const investCashAnchor = investmentFunding.reduce((s, r) => s + r.fundingLocal, 0);
  if (investCashAnchor > 0) {
    const existing = memory
      .collection(PRODUCER_ACCOUNTS)
      .docs.find((a) => a._id === investmentWalletId);
    if (existing) {
      existing.cash = investCashAnchor * FX_RATE;
    } else {
      memory.collection(PRODUCER_ACCOUNTS).docs.push({
        _id: investmentWalletId,
        worldEpoch: WORLD,
        kind: "investmentBuyer",
        countryId: "US",
        currency: "USD",
        cash: investCashAnchor * FX_RATE,
      });
    }
  }

  const investOrders = publicOrders(
    investmentFunding.map((row) => ({
      accountId: investmentWalletId,
      countryId: row.countryId,
      lines: row.lines,
    })),
    (c: string) => basePriceForEra(c as CommodityType, 1),
    1.25
  );

  let refundsByCorp: Record<string, number> | undefined;
  const settled = await runCorporationProducerMarket(db, {
    worldEpoch: WORLD,
    turn,
    corporations: [storedBuilderCorp, storedSupplierCorp],
    walletScopes: scopes,
    rates: new Map([["USD", FX_RATE]]),
    prepare: () => [
      prepareProducerSector({
        worldEpoch: WORLD,
        turn,
        sector: storedBuilder,
        recipe: { supply: { financial_services: 1 }, demand: {}, eraUnitScale: 1 },
        markets: new Map([
          [
            "financial_services",
            { book: "world", referenceUnitPrice: 5, maximumInputUnitPrice: 6 },
          ],
        ]),
        outputMultiplier: 1,
        operatingRecipeRatio: 1,
        recessionCapacityFactor: 1,
        labourCost: 1,
        otherOperatingCost: 1,
        labourRecipientAccountId: householdWallet,
        operatingRecipientAccountId: operatingWallet,
      }),
      ...storedSuppliers.map((sup) => {
        const book = shadowBookForTest(
          isStateScopedCommodity(sup.commodity) ? "state:US_CA" : "world",
          sup.commodity,
          "US"
        );
        const price = basePriceForEra(sup.commodity, 1);
        return prepareProducerSector({
          worldEpoch: WORLD,
          turn,
          sector: sup,
          recipe: { supply: { [sup.commodity]: 1 }, demand: {}, eraUnitScale: 1 },
          markets: new Map([
            [
              sup.commodity,
              { book, referenceUnitPrice: price, maximumInputUnitPrice: price * 1.25 },
            ],
          ]),
          outputMultiplier: 1,
          operatingRecipeRatio: 1,
          recessionCapacityFactor: 1,
          labourCost: 1,
          otherOperatingCost: 1,
          labourRecipientAccountId: householdWallet,
          operatingRecipientAccountId: operatingWallet,
        });
      }),
    ],
    demand: {
      households: [
        {
          accountId: householdWallet,
          spendFraction: 0.5,
          products: [
            { commodity: "financial_services", book: "world", maximumUnitPrice: 6, weight: 1 },
          ],
        },
      ],
      externalOrders: investOrders,
    },
    close: (market) => {
      const capex = settleMaterialCapexAtClose({
        materialCapexTurn,
        turn,
        market,
        investmentWallet: () => investmentWalletId,
      });
      refundsByCorp = capex?.escrowRefundsByCorp;
      return {
        transfers: [],
        meta: capex ? { capexEscrowRefundsByCorp: capex.escrowRefundsByCorp } : {},
      };
    },
    sectorTailFields: (result, sectorsByProducer, _payload, capacities) => {
      const fields: Record<string, Record<string, unknown>> = {};
      const targets = [...sectorsByProducer.entries()].map(([producerId, sector]) => ({
        producerId,
        sectorId: String(sector._id),
      }));
      attachMaterialCapexTailFields({
        fields,
        materialCapexTurn,
        result,
        turn,
        investmentWallet: () => investmentWalletId,
        targets,
        capacities,
      });
      return fields;
    },
  });

  const corpById = new Map([[String(builderCorp._id), storedBuilderCorp]]);
  const refundMoves = buildCapexEscrowRefundMoves({
    worldEpoch: WORLD,
    turn,
    refundsByCorp:
      refundsByCorp ??
      (settled.result.close?.meta?.capexEscrowRefundsByCorp as Record<string, number> | undefined),
    corpById,
    rateOf: () => FX_RATE,
  });
  for (const move of refundMoves) {
    const r = await applyMoneyMove(db, move);
    expect(["applied", "replayed"]).toContain(r.status);
  }
  return { settled, refundMoves };
}

describe("materialCapexTurn integration", () => {
  it("lands zero capacity and burns zero escrow when market supply is absent", async () => {
    const f = createFixture({ withSuppliers: false });
    await runOneTurn(f, 1);

    const sector = f.memory
      .collection("corporateSectors")
      .docs.find((s) => String(s._id) === String(f.builderSector._id)) as Record<string, unknown>;
    expect(sector.capitalStock).toBe(0);
    expect(sector.capacityBookAnchor).toBe(0);
    const queue = sector.buildQueue as SectorBuildOrder[];
    expect(queue).toHaveLength(1);
    expect(queue[0].unitsDelivered).toBe(0);
    expect(queue[0].escrowAnchor).toBeCloseTo(f.materialOrder.escrowAnchor!, 6);
    expect(queue[0].bottleneckCommodity).not.toBeNull();
  });

  it("delivers capacity on Turn 1 from cleared suppliers, refunds unused buffer, produces on Turn 2, and replays idempotently", async () => {
    const f = createFixture({ withSuppliers: true });
    const startCashLocal = f.builderCorp.liquidCapital;

    // Turn 1: suppliers clear all BOM inputs -> capacity lands at close, buffer refunds to corp.
    await runOneTurn(f, 1);

    const afterTurn1 = f.memory
      .collection("corporateSectors")
      .docs.find((s) => String(s._id) === String(f.builderSector._id)) as Record<string, unknown>;
    const corpAfterTurn1 = f.memory
      .collection("corporations")
      .docs.find((c) => String(c._id) === String(f.builderCorp._id)) as Record<string, unknown>;

    expect(afterTurn1.capitalStock).toBeCloseTo(240, 4);
    expect(afterTurn1.capacityBookAnchor).toBeCloseTo(10_500, 2);
    expect(afterTurn1.buildQueue).toEqual([]);
    // Unused 15% buffer (1,500 anchor * FX_RATE 2 = 3,000 local) refunded directly to liquidCapital,
    // net of Turn 1's 2-anchor (4 local) standing labour + operating bill on the builder sector.
    expect(Number(corpAfterTurn1.liquidCapital)).toBeCloseTo(
      startCashLocal - 2 * FX_RATE + 1_500 * FX_RATE,
      4
    );

    // Crash-recovery replay of Turn 1: zero double-delivery and zero double-refund.
    const cashAfterTurn1 = Number(corpAfterTurn1.liquidCapital);
    await runOneTurn(f, 1);
    const afterReplay = f.memory
      .collection("corporateSectors")
      .docs.find((s) => String(s._id) === String(f.builderSector._id)) as Record<string, unknown>;
    const corpAfterReplay = f.memory
      .collection("corporations")
      .docs.find((c) => String(c._id) === String(f.builderCorp._id)) as Record<string, unknown>;
    expect(afterReplay.capitalStock).toBeCloseTo(240, 4);
    expect(Number(corpAfterReplay.liquidCapital)).toBeCloseTo(cashAfterTurn1, 4);

    // Turn 2: newly built capacity now produces and sells on the market (no solver circularity).
    const turn2 = await runOneTurn(f, 2);
    const builderReceipt = turn2.settled.result.producers.find(
      (p) => p.id === String(f.builderSector._id)
    );
    expect(builderReceipt).toBeDefined();
    expect(builderReceipt!.producedUnits).toBeGreaterThan(0);
    expect(builderReceipt!.producedUnits).toBeLessThanOrEqual(240 / TURNS_PER_DAY + 1e-6);
  });

  it("lands legacy orders on calendar while material_v1 orders on the same sector wait for cleared supply", async () => {
    const f = createFixture({ withSuppliers: false, includeLegacyOrder: true });
    await runOneTurn(f, 1);

    const sector = f.memory
      .collection("corporateSectors")
      .docs.find((s) => String(s._id) === String(f.builderSector._id)) as Record<string, unknown>;
    // Legacy order (120 units) landed on calendar (less 1 turn of depreciation);
    // material_v1 order stayed in queue at 0 delivered.
    const retention = 1 - CAPITAL_DEPRECIATION_PER_TURN;
    expect(sector.capitalStock).toBeCloseTo(120 * retention, 4);
    expect(sector.capacityBookAnchor).toBeCloseTo(1_200 * retention, 4);
    const queue = sector.buildQueue as SectorBuildOrder[];
    expect(queue).toHaveLength(1);
    expect(queue[0].capexMode).toBe("material_v1");
    expect(queue[0].unitsDelivered).toBe(0);
    expect(sector.constructionInProgressAnchor).toBeCloseTo(f.materialOrder.costPaidAnchor, 4);
  });
});
