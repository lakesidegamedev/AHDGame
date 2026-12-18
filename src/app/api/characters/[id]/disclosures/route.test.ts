import { describe, expect, it, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

let db: MockDb;

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(async () => db),
}));

vi.mock("@/lib/currency/corporationCapital", async () => {
  const actual = await vi.importActual<typeof import("@/lib/currency/corporationCapital")>(
    "@/lib/currency/corporationCapital"
  );
  return {
    ...actual,
    loadValuationFxRates: vi.fn(async () => new Map([["USD", 1]])),
  };
});

import { GET } from "./route";

function mockCursor<T>(rows: T[]) {
  return {
    project: vi.fn().mockReturnThis(),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    toArray: vi.fn(async () => rows),
  };
}

describe("GET /api/characters/[id]/disclosures", () => {
  beforeEach(() => {
    db = createMockDb();
    vi.clearAllMocks();
  });

  it("returns 400 for invalid character id", async () => {
    const res = await GET(new Request("http://localhost/api/characters/not-an-id/disclosures"), {
      params: Promise.resolve({ id: "not-an-id" }),
    });
    expect(res.status).toBe(400);
  });

  it("returns 404 when character does not exist", async () => {
    db.collection("characters").findOne.mockResolvedValue(null);
    const res = await GET(new Request("http://localhost/api/characters/999999/disclosures"), {
      params: Promise.resolve({ id: "999999" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns holdings and disclosed share trades by sequential id", async () => {
    const charId = new ObjectId();
    const corpId = new ObjectId();

    db.collection("characters").findOne.mockResolvedValue({
      _id: charId,
      sequentialId: 123,
      name: "Sen. Ada Vance",
      countryId: "US",
    });
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 735 });
    db.collection("gameConfig").findOne.mockResolvedValue({ _id: "default" });
    db.collection("corporations").find.mockReturnValue(
      mockCursor([
        {
          _id: corpId,
          sequentialId: 9,
          name: "Civic Motors",
          tickerSymbol: "CIVC",
          type: "manufacturing",
          sharePrice: 50,
          totalShares: 1000,
          isPrivate: false,
          isNationalized: false,
          countryId: "US",
          liquidCurrencyCode: "USD",
          shareholders: [{ characterId: charId, shares: 100 }],
        },
      ])
    );
    db.collection("shareTradeHistory").find.mockReturnValue(
      mockCursor([
        {
          _id: new ObjectId(),
          corporationId: corpId,
          kind: "market_buy",
          turn: 730,
          createdAt: new Date("2026-12-18T10:00:00Z"),
          shares: 100,
          pricePerShareAnchor: 50,
          totalAnchor: 5000,
          corpCurrencyCode: "USD",
          to: { characterId: charId, name: "Sen. Ada Vance" },
          from: null,
        },
      ])
    );

    const res = await GET(new Request("http://localhost/api/characters/123/disclosures"), {
      params: Promise.resolve({ id: "123" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as {
      characterName: string;
      holdings: Array<{ corporationName: string; valueAnchor: number }>;
      trades: Array<{ direction: string; turn: number; totalAnchor: number }>;
    };
    expect(body.characterName).toBe("Sen. Ada Vance");
    expect(body.holdings).toHaveLength(1);
    expect(body.holdings[0]).toMatchObject({ corporationName: "Civic Motors", valueAnchor: 5000 });
    expect(body.trades).toHaveLength(1);
    expect(body.trades[0]).toMatchObject({ direction: "buy", turn: 730, totalAnchor: 5000 });
  });
});
