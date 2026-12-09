import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import * as corporateCredit from "@/lib/bonds/corporateCredit";
import { readCorpEconomicAnchor, writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { buildProductionTurnWorld } from "./__fixtures__/productionTurnWorld";
import { processSectors } from "./sectorCalculations";
import * as sharePriceFormula from "../../corporations/sharePriceFormula";
import { allocateAdvertisingSellerAnchors } from "./settleCorporationAccounts";

describe("advertising seller allocation", () => {
  it("conserves the funded buyer book with the remainder on the last seller", () => {
    const sellers = [
      ["one", 2],
      ["two", 3],
      ["three", 7],
    ] as const;
    const spend = 10.37;
    const allocations = allocateAdvertisingSellerAnchors(spend, sellers, 12);
    expect(allocations.get("one")).toBe(spend * (2 / 12));
    expect(allocations.get("two")).toBe(spend * (3 / 12));
    expect(allocations.get("three")).toBe(
      spend - ((allocations.get("one") ?? 0) + (allocations.get("two") ?? 0))
    );
    expect([...allocations.values()].reduce((sum, amount) => sum + amount, 0)).toBe(spend);
  });

  it("keeps pooled seller receipts within floating precision of buyer by seller settlement", () => {
    const buyers = Array.from({ length: 60 }, (_, index) => 1000 + index / 7);
    const sellers = [
      ["one", 50_000],
      ["two", 25_000],
    ] as const;
    const reference = new Map<string, number>();
    for (const spend of buyers) {
      let allocated = 0;
      for (let index = 0; index < sellers.length; index++) {
        const [id, delivered] = sellers[index];
        const amount =
          index === sellers.length - 1 ? spend - allocated : spend * (delivered / 75_000);
        allocated += amount;
        reference.set(id, (reference.get(id) ?? 0) + amount);
      }
    }
    const pooled = allocateAdvertisingSellerAnchors(
      buyers.reduce((sum, spend) => sum + spend, 0),
      sellers,
      75_000
    );
    for (const [id, amount] of pooled) {
      expect(Math.abs(amount - (reference.get(id) ?? 0))).toBeLessThan(1e-8);
    }
  });
});

describe("corporation settlement metadata", () => {
  it("shares ownership and FX inputs and values only outstanding queued construction", () => {
    const world = buildProductionTurnWorld({ corporations: 2, sectorsPerCorp: 2 });
    const [corp] = world.corporations;
    const [settled, building] = world.sectors.filter(
      (s) => String(s.corporationId) === String(corp._id)
    );
    const ceoId = new ObjectId();
    corp.ceoId = ceoId;
    corp.ceoType = "character";
    corp.totalShares = 1_000;
    corp.shareholders = [
      { characterId: ceoId, shares: 670 },
      { fundId: new ObjectId(), shares: 160 },
      { fundId: new ObjectId(), shares: 100, passiveIndexEligible: false },
    ];
    const fxRate = 2.5;
    world.lookups.exchangeRatesByCurrency.set("USD", fxRate);
    settled.buildQueue = [
      { unitsOrdered: 10, costPaidAnchor: 123, startTurn: world.turn - 8, onlineTurn: world.turn },
    ];
    building.buildQueue = [
      {
        unitsOrdered: 20,
        costPaidAnchor: 601.25,
        startTurn: world.turn - 2,
        onlineTurn: world.turn + 6,
        smooth: true,
      },
    ];
    building.constructionInProgressAnchor = 9999;

    const expectedCip = corporateCredit.sumCorporateSectorConstructionInProgress(
      world.sectors,
      corp._id,
      world.turn
    );
    const credit = vi.spyOn(corporateCredit, "computeCorporateCreditAtTurn");
    const sharePrices = vi.spyOn(sharePriceFormula, "computeSharePrices");
    try {
      const result = processSectors(
        world.lookups,
        world.turn,
        world.now,
        true,
        1991,
        world.labour,
        world.market
      );

      expect(expectedCip).toBeGreaterThan(0);
      expect(credit.mock.calls[0][0]).toMatchObject({
        ceoOwnershipFraction: 0.67,
        indexFundOwnershipFraction: 0.16,
        constructionInProgressAnchor: expectedCip,
      });
      const [priceInput] = sharePrices.mock.calls[0][0];
      expect(priceInput).toMatchObject({
        ceoOwnershipFraction: 0.67,
        indexFundOwnershipFraction: 0.16,
        previousSharePrice: readCorpEconomicAnchor(corp.sharePrice ?? 0.1, "USD", fxRate),
      });
      const prices = sharePrices.mock.results[0].value as Map<string, number>;
      expect(result.corpSnapshots[0].actualSharePrice).toBe(
        writeCorpEconomicLocal(prices.get(corp._id.toString())!, "USD", fxRate)
      );
    } finally {
      credit.mockRestore();
      sharePrices.mockRestore();
    }
  });
});
