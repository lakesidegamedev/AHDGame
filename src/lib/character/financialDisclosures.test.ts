import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/currency/corporationCapital", async () => {
  const actual = await vi.importActual<typeof import("@/lib/currency/corporationCapital")>(
    "@/lib/currency/corporationCapital"
  );
  return {
    ...actual,
    loadValuationFxRates: vi.fn(
      async () =>
        new Map([
          ["USD", 1],
          ["GBP", 1.25],
        ])
    ),
  };
});

import { loadPublicFinancialDisclosures } from "./financialDisclosures";

function mockCursor<T>(rows: T[]) {
  return {
    project: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    toArray: vi.fn(async () => rows),
  };
}

describe("loadPublicFinancialDisclosures", () => {
  it("loads disclosed holdings and trades for a politician with optional lag", async () => {
    const db = createMockDb();
    const charId = new ObjectId();
    const corpHeldId = new ObjectId();
    const corpTradedId = new ObjectId();

    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 500 });
    db.collection("gameConfig").findOne.mockResolvedValue({
      _id: "default",
      financialDisclosureDelayTurnsByCountry: { US: 2 },
    });
    db.collection("corporations")
      .find.mockReturnValueOnce(
        mockCursor([
          {
            _id: corpHeldId,
            sequentialId: 42,
            name: "Liberty Energy",
            tickerSymbol: "LBRT",
            type: "energy",
            sharePrice: 25,
            totalShares: 1000,
            isPrivate: false,
            isNationalized: false,
            countryId: "US",
            liquidCurrencyCode: "USD",
            shareholders: [{ characterId: charId, shares: 200 }],
          },
        ])
      )
      .mockReturnValueOnce(
        mockCursor([
          {
            _id: corpTradedId,
            sequentialId: 77,
            name: "Thames Bank",
            tickerSymbol: "THAM",
          },
        ])
      );

    db.collection("shareTradeHistory").find.mockReturnValue(
      mockCursor([
        {
          _id: new ObjectId(),
          corporationId: corpHeldId,
          kind: "market_buy",
          turn: 495,
          createdAt: new Date("2026-12-16T10:00:00Z"),
          shares: 200,
          pricePerShareAnchor: 25,
          totalAnchor: 5000,
          corpCurrencyCode: "USD",
          to: { characterId: charId, name: "Rep. Mercer" },
          from: null,
        },
        {
          _id: new ObjectId(),
          corporationId: corpTradedId,
          kind: "market_sell",
          turn: 500,
          createdAt: new Date("2026-12-18T12:00:00Z"),
          shares: 40,
          pricePerShareAnchor: 12,
          totalAnchor: 480,
          corpCurrencyCode: "GBP",
          from: { characterId: charId, name: "Rep. Mercer" },
          to: null,
        },
      ])
    );

    const result = await loadPublicFinancialDisclosures(db as unknown as Db, {
      subjectKind: "character",
      subjectId: charId,
      countryId: "US",
    });

    expect(result.currentTurn).toBe(500);
    expect(result.disclosureDelayTurns).toBe(2);
    expect(result.disclosedThroughTurn).toBe(498);
    expect(result.pendingDelayedCount).toBe(1);
    expect(result.totalDisclosedHoldingsValueAnchor).toBe(5000);
    expect(result.holdings).toHaveLength(1);
    expect(result.holdings[0]).toMatchObject({
      corporationName: "Liberty Energy",
      sequentialId: 42,
      shares: 200,
      ownershipPercent: 20,
      valueAnchor: 5000,
    });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({
      corporationName: "Liberty Energy",
      direction: "buy",
      turn: 495,
      totalAnchor: 5000,
    });
  });

  it("loads corporate holdings for an NPP without running trade history queries", async () => {
    const db = createMockDb();
    const nppId = new ObjectId();
    const corpId = new ObjectId();

    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 500 });
    db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default" });
    db.collection("corporations").find.mockReturnValue(
      mockCursor([
        {
          _id: corpId,
          sequentialId: 88,
          name: "Pacific Logistics",
          type: "shipping",
          sharePrice: 40,
          totalShares: 500,
          isPrivate: true,
          isNationalized: false,
          countryId: "US",
          liquidCurrencyCode: "USD",
          shareholders: [{ nppId, shares: 100 }],
        },
      ])
    );

    const result = await loadPublicFinancialDisclosures(db as unknown as Db, {
      subjectKind: "npp",
      subjectId: nppId,
      countryId: "US",
    });

    expect(result.tradeHistorySupported).toBe(false);
    expect(result.holdings).toHaveLength(1);
    expect(result.holdings[0]).toMatchObject({
      corporationName: "Pacific Logistics",
      shares: 100,
      ownershipPercent: 20,
      valueAnchor: 4000,
      isPrivate: true,
    });
    expect(result.trades).toEqual([]);
    expect(db.collectionMocks["shareTradeHistory"]).toBeUndefined();
  });
});
