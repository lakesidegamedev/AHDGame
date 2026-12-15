import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { logger } from "@/lib/observability/logger";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { outputOfferId } from "@/lib/market/producerMarket/productionInputOrders";
import { runStockRetailTurn } from "./stockRetailTurn";
import type { RetailSectorStockState } from "./rules/stock/sectorConfig";

function fixture() {
  const memory = createInMemoryDb();
  const id = new ObjectId();
  const supplierId = new ObjectId();
  memory.seed("corporateSectors", [
    {
      _id: id,
      corporationId: new ObjectId(),
      countryId: "US",
      stateId: "CA",
      sectorType: "retail",
      strategyId: "brick_mortar",
      capitalStock: 100,
      retailConfig: { range: ["electronics"] },
      retailStockState: {
        turn: 8,
        worldEpoch: "a",
        shelves: { food: { units: 300, averageCost: 2 } },
        expectedSales: { food: 50 },
        lastOrder: { food: 50 },
        referenceWholesale: { food: 2 },
        memory: {},
      },
    },
    {
      _id: supplierId,
      corporationId: new ObjectId(),
      countryId: "US",
      stateId: "CA",
      sectorType: "technology",
    },
  ]);
  const run = (turn: number, worldEpoch = "a", retailV2Enabled = true) =>
    runStockRetailTurn({
      db: memory as unknown as Db,
      worldEpoch,
      turn,
      config: { retailV2Enabled },
      deliveriesByCountry: new Map([
        [
          "US",
          {
            storeUnitsByOffer: new Map([
              [outputOfferId(supplierId.toString(), "electronics"), 500],
            ]),
            directUnits: {},
          },
        ],
      ]),
      budgetsByCountry: { US: { CA: { electronics: 200 } } },
      wholesaleByCountry: { US: { food: 2, electronics: 1, consumer_goods: 1 } },
      inputPricesByCountry: {},
      inputAvailabilityByCountry: {},
    });
  const state = () =>
    memory.collection("corporateSectors").docs[0].retailStockState as RetailSectorStockState;
  return { run, state, memory };
}

describe("stock retail settlement", () => {
  it("preserves discontinued stock at cost across turns and uses only free space for new orders", async () => {
    const { run, state } = fixture();
    for (const turn of [9, 10, 11]) {
      const opening = state();
      const result = await run(turn);
      expect(result.byCountry.US.reconciled).toBe(true);
      const next = state();
      const ledger = next.lastLedger!;
      expect(ledger.openingUnits.food).toBe(opening.shelves.food!.units);
      expect(ledger.openingStockValue).toBeCloseTo(opening.lastLedger?.closingStockValue ?? 600);
      expect(ledger.unitsSpoiled.food).toBeGreaterThan(0);
      expect(ledger.unitsBought.food ?? 0).toBe(0);
      expect(next.shelves.food?.averageCost).toBe(2);
      expect(next.shelves.food!.units + (next.shelves.electronics?.units ?? 0)).toBeLessThanOrEqual(
        300.000001
      );
      expect(ledger.scopeAdjustment).toBe(0);
    }
    expect(state().shelves.electronics?.units).toBeGreaterThan(0);
  });

  it("does not settle shelves twice or roll them back on an older retry", async () => {
    const { run, state } = fixture();
    await run(9);
    const first = structuredClone(state());
    for (const t of [9, 8]) {
      expect((await run(t)).updatedSectors).toBe(0);
      expect(state()).toEqual(first);
    }
  });

  it("stops a partial replay before allocating the budget again", async () => {
    const { run, state, memory } = fixture();
    const before = structuredClone(state());
    const sites = memory.collection("corporateSectors").docs;
    sites.push({ ...sites[0], _id: new ObjectId(), retailStockState: { ...before, turn: 9 } });
    const log = vi.spyOn(logger, "error").mockImplementation(() => {});
    try {
      expect(await run(9)).toEqual({ byCountry: {}, updatedSectors: 0 });
      expect(log).toHaveBeenCalledWith(
        "stockRetailTurn",
        "Skipped a partially settled retail preview",
        undefined,
        { countryId: "US", turn: 9 }
      );
      expect(state()).toEqual(before);
    } finally {
      log.mockRestore();
    }
  });

  it("opens a new shop without an existing stock record and restocks on auto", async () => {
    const { run, state, memory } = fixture();
    delete memory.collection("corporateSectors").docs[0].retailStockState;
    await run(9);
    expect(state().lastLedger?.openingStockValue).toBe(0);
    expect(state().shelves.electronics?.units).toBeGreaterThan(0);
    await run(10);
    expect(state().lastLedger?.salesRevenue).toBeGreaterThan(0);
  });

  it("ignores another world's stock and turn stamp", async () => {
    const { run, state } = fixture();
    expect((await run(1, "b")).updatedSectors).toBe(1);
    expect(state().lastLedger?.openingStockValue).toBe(0);
    expect(state().shelves.food).toBeUndefined();
  });

  it("leaves stored inventory unchanged with stores disabled", async () => {
    const { run, state } = fixture();
    const before = structuredClone(state());
    expect(await run(9, "a", false)).toEqual({ byCountry: {}, updatedSectors: 0 });
    expect(state()).toEqual(before);
  });
});
