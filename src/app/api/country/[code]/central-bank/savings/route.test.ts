import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn(),
}));
vi.mock("@/lib/db/characterLookup", () => ({
  getCharacterByUserId: vi.fn(),
}));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/savings/nationalTotals", () => ({
  sumSavingsInCurrency: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/savings/ledger", () => ({
  fetchSavingsLedgerForCharacter: vi.fn().mockResolvedValue([]),
}));

let db: MockDb;

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  db.collection("centralBanks");
  db.collection("portfolioHistory");
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as any);
});

describe("GET /api/country/[code]/central-bank/savings", () => {
  it("returns the most recent 500 savings history points (not the oldest) for long-lived characters", async () => {
    const userId = new ObjectId().toString();
    const charId = new ObjectId();

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId },
    } as never);

    const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
    vi.mocked(getCharacterByUserId).mockResolvedValue({
      _id: charId,
      countryId: "US",
      currencyBalances: { personal: { USD: 1000 }, savings: { USD: 500 } },
      savingsAccountsOpened: { USD: true },
    } as any);

    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 600 } as any);

    db.collectionMocks.centralBanks.findOne.mockResolvedValue({ primeRate: 3.0 });

    // 600 turns of history; chart query (sort: -1, limit 500) should return
    // turns 101-600 reversed back to ascending.
    const allRecords = Array.from({ length: 600 }, (_, i) => ({
      turn: i + 1,
      savingsCashValue: 500 + i,
    }));
    db.collectionMocks.portfolioHistory.find.mockReturnValue({
      sort: (sortArgs: { turn: 1 | -1 }) => {
        const sorted = [...allRecords].sort((a, b) =>
          sortArgs.turn === 1 ? a.turn - b.turn : b.turn - a.turn
        );
        return {
          limit: (n: number) => ({
            project: () => ({
              toArray: async () => sorted.slice(0, n),
            }),
          }),
        };
      },
    });

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/country/us/central-bank/savings"), {
      params: Promise.resolve({ code: "us" }),
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(data.savingsHistory).toHaveLength(500);
    expect(data.savingsHistory[0].turn).toBe(101);
    expect(data.savingsHistory[data.savingsHistory.length - 1].turn).toBe(600);
  });

  it("reports the selected private bank rate for a bank-held savings account", async () => {
    const userId = new ObjectId().toString();
    const charId = new ObjectId();
    const bankId = new ObjectId("6ac3cb72f6b04c52a0086c01");

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({ ok: true, user: { userId } } as never);

    const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
    vi.mocked(getCharacterByUserId).mockResolvedValue({
      _id: charId,
      countryId: "BR",
      currencyBalances: {
        personal: { BRL: 0 },
        savings: { BRL: 248_848 },
        savingsHolder: { BRL: bankId.toHexString() },
      },
      savingsAccountsOpened: { BRL: true },
    } as any);

    const { getGameState } = await import("@/lib/gameState");
    vi.mocked(getGameState).mockResolvedValue({ currentTurn: 72, preset: "1991" } as any);

    db.collectionMocks.centralBanks.findOne.mockResolvedValue({
      _id: "BR",
      primeRate: 23,
      inflationHistory: [{ turn: 72, rate: 9.31 }],
    });
    db.collection("gameConfig");
    db.collectionMocks.gameConfig.findOne.mockResolvedValue({
      privateBankingEnabled: true,
      savingsAccountsMode: "authoritative",
      savingsAccountsReadCurrencies: ["BRL"],
      centralBankPricingPhaseIn: { startedTurn: 2 },
    });
    db.collection("corporations");
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: bankId,
      name: "Example Bank",
      bankCharter: {
        status: "active",
        type: "retail",
        currency: "BRL",
        depositOffset: -2.875,
      },
    });

    const { GET } = await import("./route");
    const res = await GET(new Request("http://localhost/api/country/br/central-bank/savings"), {
      params: Promise.resolve({ code: "br" }),
    });
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.savingsHolderType).toBe("private-bank");
    expect(data.savingsHolderName).toBe("Example Bank");
    expect(data.apyPercent).toBe(20.13);
    expect(data.creditIntervalTurns).toBe(1);
    expect(data.turnsUntilCredit).toBe(1);
    expect(data.interestEligibleBalance).toBe(248_848);

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: bankId,
      name: "Low rate bank",
      bankCharter: { status: "active", type: "retail", currency: "BRL", depositOffset: -22.95 },
    });
    const low = await GET(new Request("http://localhost/api/savings"), {
      params: Promise.resolve({ code: "br" }),
    });
    const lowData = await low.json();
    expect(lowData.apyPercent).toBe(0.05);
    expect(lowData.estimatedAccrualThisTurn).toBe(2.59);

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: bankId,
      name: "Example Bank",
      bankCharter: { status: "revoked", type: "retail", currency: "BRL", depositOffset: -2.875 },
    });
    const staleHolderResponse = await GET(
      new Request("http://localhost/api/country/br/central-bank/savings"),
      { params: Promise.resolve({ code: "br" }) }
    );
    const staleHolderData = await staleHolderResponse.json();
    expect(staleHolderData.savingsHolderType).toBe("unknown");
    expect(staleHolderData.apyPercent).toBe(0);
    expect(staleHolderData.estimatedAccrualThisTurn).toBe(0);
  });
});

it("quotes the central-bank pool eligibility cap and zero-prime rule used by the turn", async () => {
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: new ObjectId().toString() },
  } as never);
  const { getCharacterByUserId } = await import("@/lib/db/characterLookup");
  vi.mocked(getCharacterByUserId).mockResolvedValue({
    _id: new ObjectId(),
    countryId: "US",
    currencyBalances: { personal: { USD: 0 }, savings: { USD: 10000 } },
  } as never);
  const { getGameState } = await import("@/lib/gameState");
  vi.mocked(getGameState).mockResolvedValue({ currentTurn: 100 } as never);
  db.collectionMocks.centralBanks.findOne.mockResolvedValue({
    primeRate: 10,
    nationalSavingsBalance: 10000,
  });
  const { GET } = await import("./route");
  const run = () =>
    GET(new Request("http://localhost/api/savings"), { params: Promise.resolve({ code: "us" }) });
  const capped = await (await run()).json();
  expect(capped.interestEligibleBalance).toBe(2500);
  expect(capped.estimatedAccrualThisTurn).toBeCloseTo((2500 * 0.05) / 48, 12);
  expect(capped.creditIntervalTurns).toBe(12);
  db.collectionMocks.centralBanks.findOne.mockResolvedValue({
    primeRate: 0,
    nationalSavingsBalance: 10000,
  });
  const zero = await (await run()).json();
  expect(zero.apyPercent).toBe(0);
  expect(zero.estimatedAccrualThisTurn).toBe(0);
});
