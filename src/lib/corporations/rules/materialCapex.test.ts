import { describe, expect, it } from "vitest";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import { computeBuildCost } from "@/lib/constants/capacityEconomy";
import { basePriceForEra, sectorCapexBomEntries } from "./capexBom";
import {
  CAPEX_ESCROW_BUFFER_RATE,
  applyMaterialCapexToClosingState,
  buildMaterialOrderInit,
  isMaterialBuildOrder,
  materialBuildOrderFromCost,
  materialCapexLaneKey,
  materialOrderCancelRefundAnchor,
  materialOrderDeliveredFraction,
  materialOrderUndeliveredCost,
  planMaterialCapexDemand,
  settleMaterialCapexOrders,
  toMaterialBuildOrderFields,
  topUpMaterialBuildOrder,
} from "./materialCapex";
import { buildWorkThisTurn } from "@/lib/market/producerMarket/capitalSpendRules";
import {
  advanceProducerCapacity,
  validateProducerCapacityState,
} from "@/lib/market/producerMarket/capacityRules";
import { capexTreasuryEscrowRefundMoves } from "@/lib/market/producerMarket/liveFundingRules";
import {
  deliveredFraction,
  firstDeliveryTurn,
  nextArrivalTurn,
  steadyUnitsPerTurn,
  undeliveredCost,
} from "@/lib/corporations/buildDelivery";

function makeMaterialOrder(
  overrides: Partial<SectorBuildOrder> & {
    sectorType?: "manufacturing" | "construction" | "financial";
    baseMaterialCostAnchor?: number;
    nonMaterialFeesAnchor?: number;
    livePrices?: Partial<Record<CommodityType, number>>;
    unitsOrdered?: number;
    plantUnits?: number;
    buildTurns?: number;
    startTurn?: number;
  } = {}
): SectorBuildOrder {
  const sectorType = overrides.sectorType ?? "manufacturing";
  const unitsOrdered = overrides.unitsOrdered ?? 1000;
  const plantUnits = overrides.plantUnits ?? 100;
  const buildTurns = overrides.buildTurns ?? 10;
  const startTurn = overrides.startTurn ?? 100;
  const init = buildMaterialOrderInit({
    sectorType,
    unitsOrdered,
    plantUnits,
    buildTurns,
    baseMaterialCostAnchor: overrides.baseMaterialCostAnchor ?? 10_000,
    nonMaterialFeesAnchor: overrides.nonMaterialFeesAnchor ?? 1_500,
    livePrices: overrides.livePrices,
  });
  return {
    unitsOrdered,
    strategyId: null,
    startTurn,
    onlineTurn: startTurn + buildTurns,
    smooth: true,
    deliveryBaseFraction: 0,
    plantUnits,
    ...toMaterialBuildOrderFields(init),
    ...overrides,
  };
}

describe("materialCapex rules", () => {
  it("freezes physical BOM units regardless of live price levels and escrows 15% buffer", () => {
    const atBase = buildMaterialOrderInit({
      sectorType: "manufacturing",
      unitsOrdered: 1000,
      plantUnits: 100,
      buildTurns: 10,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 2_000,
      livePrices: {},
    });
    const entries = sectorCapexBomEntries("manufacturing")!;
    const tripledPrices: Partial<Record<CommodityType, number>> = {};
    for (const e of entries) {
      tripledPrices[e.commodity] = basePriceForEra(e.commodity, 1) * 3;
    }
    const atTripled = buildMaterialOrderInit({
      sectorType: "manufacturing",
      unitsOrdered: 1000,
      plantUnits: 100,
      buildTurns: 10,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 2_000,
      livePrices: tripledPrices,
    });

    // Physical BOM quantities are invariant to live market prices.
    expect(atTripled.bomTotal).toEqual(atBase.bomTotal);
    expect(atBase.quotedLiveBomCostAnchor).toBeCloseTo(10_000, 6);
    expect(atTripled.quotedLiveBomCostAnchor).toBeCloseTo(30_000, 6);
    expect(atTripled.escrowBufferAnchor).toBeCloseTo(30_000 * CAPEX_ESCROW_BUFFER_RATE, 6);
    expect(atTripled.initialEscrowAnchor).toBeCloseTo(30_000 * (1 + CAPEX_ESCROW_BUFFER_RATE), 6);
    expect(atTripled.costPaidAnchor).toBeCloseTo(30_000 * 1.15 + 2_000, 6);
    expect(atTripled.maxUnitsPerTurn).toBeCloseTo(100, 6);
  });

  it("reconciles materialBuildOrderFromCost with computeBuildCost and strips helper-only fields", () => {
    const livePrices: Partial<Record<CommodityType, number>> = {};
    for (const e of sectorCapexBomEntries("energy")!) {
      livePrices[e.commodity] = basePriceForEra(e.commodity, 1) * 2;
    }
    const cost = computeBuildCost({
      sectorType: "energy",
      strategyId: null,
      units: 500,
      year: 2027,
      preset: "2027-default",
      eraUnitScale: 1,
      marketSharePercent: 45,
      primeRate: 5,
      liveBomPriceIndex: 2,
      liveBomShare: 1,
    });
    const init = materialBuildOrderFromCost({
      sectorType: "energy",
      unitsOrdered: 500,
      plantUnits: 100,
      buildTurns: 20,
      cost,
      livePrices,
      eraUnitScale: 1,
    });
    expect(init.quotedLiveBomCostAnchor).toBeCloseTo(cost.materialCostAnchor, 5);
    expect(init.initialEscrowAnchor).toBeCloseTo(cost.materialCostAnchor * 1.15, 5);
    expect(init.costPaidAnchor).toBeCloseTo(
      cost.materialCostAnchor * 1.15 + cost.nonMaterialFeesAnchor,
      5
    );
    const persisted = toMaterialBuildOrderFields(init);
    expect(persisted).not.toHaveProperty("quotedLiveBomCostAnchor");
    expect(persisted).not.toHaveProperty("escrowBufferAnchor");
    expect(persisted.capexMode).toBe("material_v1");
  });

  it("keeps construction sector free of construction_services self-dependency", () => {
    const init = buildMaterialOrderInit({
      sectorType: "construction",
      unitsOrdered: 500,
      plantUnits: 50,
      buildTurns: 12,
      baseMaterialCostAnchor: 12_000,
      nonMaterialFeesAnchor: 0,
    });
    expect(init.bomTotal.construction_services).toBeUndefined();
    expect(Object.keys(init.bomTotal).length).toBeGreaterThanOrEqual(4);
  });

  it("stalls with zero capacity landed and zero escrow burned when market supply is zero", () => {
    const order = makeMaterialOrder({ unitsOrdered: 1000, buildTurns: 10 });
    const plan = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "sec-1",
          corpId: "corp-1",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [order],
        },
      ],
      bookFor: (c, _s, cid) =>
        c === "construction_services" || c === "freight" ? `country:${cid}` : "world",
      refPrice: (c) => basePriceForEra(c, 1),
    });
    expect(plan.orderPlans).toHaveLength(1);
    expect(plan.fundingByCountry).toHaveLength(1);

    const settled = settleMaterialCapexOrders({
      plan,
      turn: 101,
      clearedByLane: new Map(),
      totalBudgetByLane: plan.materialBudgetByLane,
    });
    const update = settled.sectorUpdates.get("sec-1")!;
    expect(update.deltaDailyUnits).toBe(0);
    expect(update.deltaBookAnchor).toBe(0);
    const nextOrder = update.materialOrdersByIndex.get(0)!;
    expect(nextOrder).not.toBeNull();
    expect(nextOrder.unitsDelivered).toBe(0);
    expect(nextOrder.escrowAnchor).toBeCloseTo(order.escrowAnchor!, 6);
    expect(nextOrder.spentOnMaterialsAnchor).toBe(0);
    expect(nextOrder.bottleneckCommodity).not.toBeNull();
    expect(materialOrderUndeliveredCost(nextOrder)).toBeCloseTo(order.costPaidAnchor, 6);
  });

  it("delivers full capacity over turns and conserves every cent via book release + contingency refund", () => {
    let order: SectorBuildOrder | null = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 1000,
      plantUnits: 100,
      buildTurns: 5,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 2_500,
    });
    const initialPaid = order.costPaidAnchor;
    const initialEscrow = order.initialEscrowAnchor!;
    let totalUnits = 0;
    let totalBook = 0;
    let totalRefund = 0;
    let totalSpent = 0;

    for (let turn = 101; turn <= 110 && order !== null; turn++) {
      const plan = planMaterialCapexDemand({
        sectors: [
          {
            sectorId: "sec-1",
            corpId: "corp-1",
            countryId: "US",
            stateId: "US-CA",
            sectorType: "manufacturing",
            plantUnits: 100,
            buildQueue: [order],
          },
        ],
        bookFor: (c, _s, cid) =>
          c === "construction_services" || c === "freight" ? `country:${cid}` : "world",
        refPrice: (c) => basePriceForEra(c, 1),
      });
      // Market fills 100% of requested units at base price (below 1.25 headroom).
      const cleared = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
      for (const req of plan.orderPlans[0].requests) {
        const price = basePriceForEra(req.commodity, 1);
        cleared.set(req.laneKey, {
          deliveredUnits: req.units,
          spentAnchor: req.units * price,
        });
      }
      const settled = settleMaterialCapexOrders({
        plan,
        turn,
        clearedByLane: cleared,
        totalBudgetByLane: plan.materialBudgetByLane,
      });
      const update = settled.sectorUpdates.get("sec-1")!;
      totalUnits += update.deltaDailyUnits;
      totalBook += update.deltaBookAnchor;
      totalRefund += settled.escrowRefundsByCorp["corp-1"] ?? 0;
      totalSpent += settled.summary.totalSpentAnchor;
      order = update.materialOrdersByIndex.get(0) ?? null;
    }

    expect(order).toBeNull();
    expect(totalUnits).toBeCloseTo(1000, 6);
    expect(totalSpent).toBeCloseTo(10_000, 4);
    expect(totalRefund).toBeCloseTo(initialEscrow - 10_000, 4);
    expect(totalBook).toBeCloseTo(10_000 + 2_500, 4);
    // Exact lifetime conservation: capitalized book basis + refunded buffer === total cash paid.
    expect(totalBook + totalRefund).toBeCloseTo(initialPaid, 4);
  });

  it("enforces two-tier BOM gating: core blocks at 0%, missing ancillary paces at 80% and converges without zombie stall", () => {
    const order = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 1000,
      plantUnits: 100,
      buildTurns: 1,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 0,
    });
    const entries = sectorCapexBomEntries("manufacturing")!;
    const coreCommodities = new Set(
      entries.filter((e) => e.tier === "core").map((e) => e.commodity)
    );

    // Case A: only ancillary commodities delivered -> 0 capacity delivered.
    const planA = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "sec-a",
          corpId: "corp-a",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [order],
        },
      ],
      bookFor: () => "world",
      refPrice: (c) => basePriceForEra(c, 1),
    });
    const onlyAncillary = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
    for (const req of planA.orderPlans[0].requests) {
      if (!coreCommodities.has(req.commodity)) {
        onlyAncillary.set(req.laneKey, {
          deliveredUnits: req.units,
          spentAnchor: req.units * basePriceForEra(req.commodity, 1),
        });
      }
    }
    const settledA = settleMaterialCapexOrders({
      plan: planA,
      turn: 101,
      clearedByLane: onlyAncillary,
      totalBudgetByLane: planA.materialBudgetByLane,
    });
    expect(settledA.sectorUpdates.get("sec-a")!.deltaDailyUnits).toBe(0);

    // Case B: all core delivered, ZERO ancillary delivered -> progresses at 80% per turn and converges to completion.
    let active: SectorBuildOrder | null = order;
    let firstTurnDelta = 0;
    let turns = 0;
    while (active !== null && turns < 20) {
      turns++;
      const planB = planMaterialCapexDemand({
        sectors: [
          {
            sectorId: "sec-b",
            corpId: "corp-b",
            countryId: "US",
            stateId: "US-CA",
            sectorType: "manufacturing",
            plantUnits: 100,
            buildQueue: [active],
          },
        ],
        bookFor: () => "world",
        refPrice: (c) => basePriceForEra(c, 1),
      });
      const onlyCore = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
      for (const req of planB.orderPlans[0].requests) {
        if (coreCommodities.has(req.commodity)) {
          onlyCore.set(req.laneKey, {
            deliveredUnits: req.units,
            spentAnchor: req.units * basePriceForEra(req.commodity, 1),
          });
        }
      }
      const settledB = settleMaterialCapexOrders({
        plan: planB,
        turn: 100 + turns,
        clearedByLane: onlyCore,
        totalBudgetByLane: planB.materialBudgetByLane,
      });
      const updateB = settledB.sectorUpdates.get("sec-b")!;
      if (turns === 1) firstTurnDelta = updateB.deltaDailyUnits;
      active = updateB.materialOrdersByIndex.get(0) ?? null;
    }
    expect(firstTurnDelta).toBeCloseTo(800, 4);
    expect(active).toBeNull();
    expect(turns).toBeLessThan(12);
  });

  it("allocates scarce lane supply via max-min fair water-filling so small builds are not starved", () => {
    const smallOrder = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 100,
      plantUnits: 100,
      buildTurns: 1,
      baseMaterialCostAnchor: 1_000,
      nonMaterialFeesAnchor: 0,
    });
    const megaOrder = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 1_000,
      plantUnits: 100,
      buildTurns: 1,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 0,
    });
    const plan = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "small",
          corpId: "c-small",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [smallOrder],
        },
        {
          sectorId: "mega",
          corpId: "c-mega",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [megaOrder],
        },
      ],
      bookFor: () => "world",
      refPrice: (c) => basePriceForEra(c, 1),
    });
    // Supply 30% of combined demand on every lane (3x the small order's need).
    const cleared = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
    const totalsByLane = new Map<string, { commodity: CommodityType; units: number }>();
    for (const op of plan.orderPlans) {
      for (const req of op.requests) {
        const prev = totalsByLane.get(req.laneKey) ?? { commodity: req.commodity, units: 0 };
        prev.units += req.units;
        totalsByLane.set(req.laneKey, prev);
      }
    }
    for (const [laneKey, { commodity, units }] of totalsByLane) {
      const supply = units * 0.3;
      cleared.set(laneKey, {
        deliveredUnits: supply,
        spentAnchor: supply * basePriceForEra(commodity, 1),
      });
    }
    const settled = settleMaterialCapexOrders({
      plan,
      turn: 101,
      clearedByLane: cleared,
      totalBudgetByLane: plan.materialBudgetByLane,
    });
    // Small order fills 100% first; mega order gets the remaining pool (~23% of its own demand).
    expect(settled.sectorUpdates.get("small")!.deltaDailyUnits).toBeCloseTo(100, 4);
    expect(settled.sectorUpdates.get("small")!.materialOrdersByIndex.get(0)).toBeNull();
    const megaDelta = settled.sectorUpdates.get("mega")!.deltaDailyUnits;
    expect(megaDelta).toBeGreaterThan(200);
    expect(megaDelta).toBeLessThan(260);
  });

  it("pauses for awaitingFunding on escrow exhaustion and resumes cleanly after topUpMaterialBuildOrder", () => {
    const order = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 1000,
      plantUnits: 100,
      buildTurns: 2,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 1_000,
    });
    // Simulate a 4x price spike so the initial 1.15x escrow is insufficient.
    const plan = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "sec-1",
          corpId: "corp-1",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [order],
        },
      ],
      bookFor: () => "world",
      refPrice: (c) => basePriceForEra(c, 1) * 4,
    });
    expect(plan.orderPlans[0].fundingShort).toBe(true);
    const cleared = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
    for (const req of plan.orderPlans[0].requests) {
      cleared.set(req.laneKey, {
        deliveredUnits: req.units,
        spentAnchor: req.budgetAnchor,
      });
    }
    const settled = settleMaterialCapexOrders({
      plan,
      turn: 101,
      clearedByLane: cleared,
      totalBudgetByLane: plan.materialBudgetByLane,
    });
    const paused = settled.sectorUpdates.get("sec-1")!.materialOrdersByIndex.get(0)!;
    expect(paused.awaitingFunding).toBe(true);
    expect(paused.escrowAnchor).toBeCloseTo(0, 6);

    const topped = topUpMaterialBuildOrder(paused, 30_000);
    expect(topped.awaitingFunding).toBe(false);
    expect(topped.escrowAnchor).toBeCloseTo(30_000, 6);
    expect(topped.costPaidAnchor).toBeCloseTo(order.costPaidAnchor + 30_000, 6);
    expect(materialOrderUndeliveredCost(topped)).toBeGreaterThan(30_000);
  });

  it("computes exact cancellation refunds: 100% unspent escrow + 75% undelivered fees", () => {
    const order = makeMaterialOrder({
      unitsOrdered: 1000,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 2_000,
    });
    const halfDelivered: SectorBuildOrder = {
      ...order,
      unitsDelivered: 500,
      escrowAnchor: 6_500,
      spentOnMaterialsAnchor: 5_000,
      bookReleasedAnchor: 3_500,
    };
    const refund = materialOrderCancelRefundAnchor(halfDelivered, 0.75);
    // 6,500 unspent escrow + 0.75 * (2,000 * 0.5 undelivered fees) = 7,250.
    expect(refund).toBeCloseTo(7_250, 6);
  });

  it("defers book basis release on zero-plant wholePlants sectors until the first whole plant completes", () => {
    const order = makeMaterialOrder({
      unitsOrdered: 100,
      plantUnits: 100,
      buildTurns: 2,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 0,
    });
    const partialOrder: SectorBuildOrder = {
      ...order,
      unitsDelivered: 40,
      escrowAnchor: 7_500,
      spentOnMaterialsAnchor: 4_000,
      bookReleasedAnchor: 1_600,
    };
    const closingPartial = applyMaterialCapexToClosingState(
      {
        ownedDailyUnits: 0,
        paidBookAnchor: 0,
        buildQueue: [order],
        wholePlants: { plantUnits: 100, creditUnits: 0, wearUnits: 0 },
      },
      {
        sectorId: "sec-1",
        deltaDailyUnits: 40,
        deltaBookAnchor: 1_600,
        materialOrdersByIndex: new Map([[0, partialOrder]]),
        prevBookReleasedByIndex: new Map([[0, 0]]),
      }
    );
    expect(closingPartial.ownedDailyUnits).toBe(0);
    expect(closingPartial.paidBookAnchor).toBe(0);
    expect(closingPartial.wholePlants?.creditUnits).toBeCloseTo(40, 6);
    expect(closingPartial.buildQueue[0].bookReleasedAnchor).toBe(0);
    // Validate passes strict producer capacity invariants (owned === 0 => book === 0).
    expect(() =>
      validateProducerCapacityState({
        completedTurn: 100,
        ownedDailyUnits: closingPartial.ownedDailyUnits,
        paidBookAnchor: closingPartial.paidBookAnchor,
        buildQueue: closingPartial.buildQueue,
        wholePlants: closingPartial.wholePlants,
      })
    ).not.toThrow();

    // Remaining 60 units land -> 1 whole plant (100 units) completes and books full cost.
    const closingComplete = applyMaterialCapexToClosingState(closingPartial, {
      sectorId: "sec-1",
      deltaDailyUnits: 60,
      deltaBookAnchor: 10_000,
      materialOrdersByIndex: new Map([[0, null]]),
      prevBookReleasedByIndex: new Map([[0, 0]]),
    });
    expect(closingComplete.ownedDailyUnits).toBeCloseTo(100, 6);
    expect(closingComplete.paidBookAnchor).toBeCloseTo(10_000, 6);
    expect(closingComplete.buildQueue).toHaveLength(0);
  });

  it("isolates material_v1 orders from legacy calendar work and pre-clearing advanceProducerCapacity", () => {
    const materialOrder = makeMaterialOrder({
      startTurn: 90,
      onlineTurn: 95,
      unitsOrdered: 1000,
      unitsDelivered: 250,
    });
    const legacyOrder: SectorBuildOrder = {
      unitsOrdered: 200,
      strategyId: null,
      costPaidAnchor: 2_000,
      startTurn: 95,
      onlineTurn: 100,
      smooth: true,
      deliveryBaseFraction: 0,
    };
    expect(isMaterialBuildOrder(materialOrder)).toBe(true);
    expect(materialOrderDeliveredFraction(materialOrder)).toBeCloseTo(0.25, 6);
    expect(deliveredFraction(materialOrder, 100)).toBeCloseTo(0.25, 6);
    expect(buildWorkThisTurn(materialOrder, 100)).toBe(0);
    expect(steadyUnitsPerTurn(materialOrder, 100)).toBe(materialOrder.maxUnitsPerTurn);
    expect(firstDeliveryTurn(materialOrder)).toBe(91);
    expect(nextArrivalTurn(materialOrder, 100)).toBe(101);
    expect(undeliveredCost(materialOrder, 100)).toBeCloseTo(
      materialOrderUndeliveredCost(materialOrder),
      6
    );

    // Pre-clearing advanceProducerCapacity lands legacyOrder (onlineTurn === 100)
    // while leaving overdue materialOrder intact in buildQueue with zero calendar delivery.
    const advanced = advanceProducerCapacity({
      state: {
        completedTurn: 99,
        ownedDailyUnits: 0,
        paidBookAnchor: 0,
        buildQueue: [materialOrder, legacyOrder],
      },
      turn: 100,
      activeFraction: 1,
      operatingRecipeRatio: 1,
      recessionCapacityFactor: 1,
    });
    expect(advanced.state.buildQueue).toHaveLength(1);
    expect(advanced.state.buildQueue[0].capexMode).toBe("material_v1");
    expect(advanced.state.ownedDailyUnits).toBeGreaterThan(0);
    expect(advanced.state.ownedDailyUnits).toBeLessThanOrEqual(40);
  });

  it("lifts effectiveMaxUnitsPerTurn by 1.5x when accelerated=true without a flat 25-plant linear wall", () => {
    const order = makeMaterialOrder({
      unitsOrdered: 100_000,
      plantUnits: 100,
      buildTurns: 10,
      accelerated: true,
    });
    expect(order.maxUnitsPerTurn).toBeCloseTo(10_000, 6);
    const plan = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "sec-fast",
          corpId: "corp-1",
          countryId: "US",
          stateId: "US-CA",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [order],
        },
      ],
      bookFor: () => "world",
      refPrice: (c) => basePriceForEra(c, 1),
    });
    expect(plan.orderPlans[0].effectiveMaxUnitsPerTurn).toBeCloseTo(15_000, 6);
    expect(materialCapexLaneKey("US", "steel", "world")).toBe("US|steel|world");
  });

  it("keeps materialBuildOrderFromCost invariant across partial liveBomShare and COL proxy without affecting financed builds", () => {
    const livePrices: Partial<Record<CommodityType, number>> = {};
    for (const e of sectorCapexBomEntries("energy")!) {
      livePrices[e.commodity] = basePriceForEra(e.commodity, 1) * 3;
    }
    const midRampCost = computeBuildCost({
      sectorType: "energy",
      strategyId: null,
      units: 500,
      year: 2027,
      preset: "2027-default",
      eraUnitScale: 1,
      hostCostOfLivingIndex: 130,
      liveBomPriceIndex: 3,
      liveBomShare: 1 / 24,
    });
    const fullRampCost = computeBuildCost({
      sectorType: "energy",
      strategyId: null,
      units: 500,
      year: 2027,
      preset: "2027-default",
      eraUnitScale: 1,
      hostCostOfLivingIndex: 130,
      liveBomPriceIndex: 3,
      liveBomShare: 1,
    });
    // Non-material / financed build quote stays on the 1/24 ramp (much lower than 100% live BOM).
    expect(midRampCost.totalAnchor).toBeLessThan(fullRampCost.totalAnchor);
    // Cash-funded material_v1 init strips both liveBomMultiplier and hostPriceMultiplier to stay invariant.
    const fromMidRamp = materialBuildOrderFromCost({
      sectorType: "energy",
      unitsOrdered: 500,
      plantUnits: 100,
      buildTurns: 20,
      cost: midRampCost,
      livePrices,
      eraUnitScale: 1,
    });
    const fromFullRamp = materialBuildOrderFromCost({
      sectorType: "energy",
      unitsOrdered: 500,
      plantUnits: 100,
      buildTurns: 20,
      cost: fullRampCost,
      livePrices,
      eraUnitScale: 1,
    });
    expect(Object.keys(fromMidRamp.bomTotal)).toEqual(Object.keys(fromFullRamp.bomTotal));
    for (const [commodity, units] of Object.entries(fromFullRamp.bomTotal)) {
      expect(fromMidRamp.bomTotal[commodity as CommodityType]).toBeCloseTo(units ?? 0, 6);
    }
    expect(fromMidRamp.initialEscrowAnchor).toBeCloseTo(fromFullRamp.initialEscrowAnchor, 4);
  });

  it("routes leftover SOE Treasury grant escrow refunds back to the owning Treasury instead of corp cash", () => {
    const soeOrder = makeMaterialOrder({
      sectorType: "manufacturing",
      unitsOrdered: 100,
      plantUnits: 100,
      buildTurns: 1,
      baseMaterialCostAnchor: 10_000,
      nonMaterialFeesAnchor: 0,
      escrowRefundTreasuryCountryId: "DE",
    });
    const plan = planMaterialCapexDemand({
      sectors: [
        {
          sectorId: "sec-soe",
          corpId: "corp-soe",
          countryId: "DE",
          stateId: "DE-BY",
          sectorType: "manufacturing",
          plantUnits: 100,
          buildQueue: [soeOrder],
        },
      ],
      bookFor: () => "world",
      refPrice: (c) => basePriceForEra(c, 1),
    });
    const cleared = new Map<string, { deliveredUnits: number; spentAnchor: number }>();
    for (const req of plan.orderPlans[0].requests) {
      cleared.set(req.laneKey, {
        deliveredUnits: req.units,
        spentAnchor: req.units * basePriceForEra(req.commodity, 1),
      });
    }
    const settled = settleMaterialCapexOrders({
      plan,
      turn: 101,
      clearedByLane: cleared,
      totalBudgetByLane: plan.materialBudgetByLane,
    });
    expect(settled.escrowRefundsByCorp["corp-soe"]).toBeUndefined();
    expect(settled.escrowRefundsByTreasuryCountry["DE"]).toBeCloseTo(1_500, 4);

    const moves = capexTreasuryEscrowRefundMoves("world", 101, [
      {
        countryId: "DE",
        budgetId: "budget-de",
        amountLocal: 1_500,
        currencyCode: "EUR",
        localPerAnchor: 1,
      },
    ]);
    expect(moves).toHaveLength(1);
    expect(moves[0].key).toBe("producer-capex-treasury-refund:world:101:DE");
    expect(moves[0].legs[1]).toMatchObject({
      kind: "credit",
      collection: "federalBudget",
      filter: { _id: "budget-de" },
      path: "treasuryCashLocal",
      amount: 1_500,
    });
  });
});
