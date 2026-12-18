import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { ShareTradeHistory } from "@/lib/db/types/shareTradeHistory";
import {
  buildDisclosedShareTrades,
  isTradeDisclosedAtTurn,
  resolveFinancialDisclosureDelayTurns,
  sortDisclosedHoldings,
} from "./financialDisclosures";

describe("financial disclosure rules", () => {
  it("defaults disclosure delay to 0 and prefers country override over global", () => {
    expect(resolveFinancialDisclosureDelayTurns({})).toBe(0);
    expect(
      resolveFinancialDisclosureDelayTurns({
        countryId: "US",
        gameConfig: {
          financialDisclosureDelayTurns: 6,
          financialDisclosureDelayTurnsByCountry: { US: 12 },
        },
      })
    ).toBe(12);
    expect(
      resolveFinancialDisclosureDelayTurns({
        countryId: "CA",
        gameConfig: {
          financialDisclosureDelayTurns: 6,
          financialDisclosureDelayTurnsByCountry: { US: 12 },
        },
      })
    ).toBe(6);
    expect(
      resolveFinancialDisclosureDelayTurns({
        countryId: "US",
        gameConfig: { financialDisclosureDelayTurns: 6 },
        overrideDelayTurns: 24,
      })
    ).toBe(24);
  });

  it("checks turn delay eligibility accurately", () => {
    expect(isTradeDisclosedAtTurn(735, 735, 0)).toBe(true);
    expect(isTradeDisclosedAtTurn(735, 735, 5)).toBe(false);
    expect(isTradeDisclosedAtTurn(730, 735, 5)).toBe(true);
    expect(isTradeDisclosedAtTurn(731, 735, 5)).toBe(false);
  });

  it("filters character trades, enforces disclosure lag, and excludes splits or zero-share rows", () => {
    const charId = new ObjectId();
    const otherId = new ObjectId();
    const corpA = new ObjectId();
    const corpB = new ObjectId();

    const rows: ShareTradeHistory[] = [
      {
        _id: new ObjectId(),
        corporationId: corpA,
        kind: "market_buy",
        turn: 725,
        createdAt: new Date("2026-12-17T10:00:00Z"),
        shares: 100,
        pricePerShareAnchor: 12,
        totalAnchor: 1200,
        corpCurrencyCode: "USD",
        to: { characterId: charId, name: "Sen. Test" },
        from: null,
      },
      {
        _id: new ObjectId(),
        corporationId: corpB,
        kind: "peer_fill",
        turn: 734,
        createdAt: new Date("2026-12-18T09:00:00Z"),
        shares: 50,
        pricePerShareAnchor: 20,
        totalAnchor: 1000,
        corpCurrencyCode: "GBP",
        from: { imperialCharacterId: charId, name: "Sen. Test" },
        to: { characterId: otherId, name: "Buyer" },
      },
      {
        _id: new ObjectId(),
        corporationId: corpA,
        kind: "stock_split",
        turn: 720,
        createdAt: new Date("2026-12-16T00:00:00Z"),
        shares: 0,
        pricePerShareAnchor: 0,
        totalAnchor: 0,
        to: null,
        from: null,
      },
    ];

    const corpMeta = new Map([
      [corpA.toString(), { sequentialId: 10, name: "Acme Steel", tickerSymbol: "ACME" }],
      [corpB.toString(), { sequentialId: 11, name: "Britannia Rail", tickerSymbol: "BRIT" }],
    ]);

    const delayed = buildDisclosedShareTrades({
      rows,
      characterId: charId.toString(),
      currentTurn: 735,
      delayTurns: 3,
      corpMetaById: corpMeta,
    });

    expect(delayed.disclosedThroughTurn).toBe(732);
    expect(delayed.pendingDelayedCount).toBe(1);
    expect(delayed.trades).toHaveLength(1);
    expect(delayed.trades[0]).toMatchObject({
      corporationName: "Acme Steel",
      tickerSymbol: "ACME",
      direction: "buy",
      kind: "market_buy",
      shares: 100,
      totalAnchor: 1200,
      turn: 725,
      counterpartyName: "Public float",
    });

    const immediate = buildDisclosedShareTrades({
      rows,
      characterId: charId.toString(),
      currentTurn: 735,
      delayTurns: 0,
      corpMetaById: corpMeta,
    });
    expect(immediate.pendingDelayedCount).toBe(0);
    expect(immediate.trades.map((t) => [t.turn, t.direction, t.counterpartyName])).toEqual([
      [734, "sell", "Buyer"],
      [725, "buy", "Public float"],
    ]);
  });

  it("sorts holdings by anchor value descending then corporation name", () => {
    const sorted = sortDisclosedHoldings([
      {
        corporationId: "1",
        corporationName: "Zeta Corp",
        shares: 10,
        ownershipPercent: 1,
        sharePriceLocal: 10,
        currencyCode: "USD",
        valueAnchor: 100,
        isPrivate: false,
        isNationalized: false,
      },
      {
        corporationId: "2",
        corporationName: "Alpha Corp",
        shares: 10,
        ownershipPercent: 1,
        sharePriceLocal: 50,
        currencyCode: "USD",
        valueAnchor: 500,
        isPrivate: false,
        isNationalized: false,
      },
    ]);
    expect(sorted.map((h) => h.corporationName)).toEqual(["Alpha Corp", "Zeta Corp"]);
  });
});
