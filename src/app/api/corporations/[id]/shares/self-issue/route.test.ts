vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: (db: unknown, work: (db: unknown) => Promise<Response>) => work(db),
}));
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: vi.fn().mockReturnValue({ ok: true }) }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(false) }));
const mockReferenceValuation = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    minimumPriceAnchor: 0,
    valuationAnchor: 0,
    netDebtAnchor: 0,
    cashAnchor: 0,
    bondHoldingsAnchor: 0,
    sectorNpvAnchor: 0,
    techValueAnchor: 0,
    marketCapAnchor: 0,
  })
);
vi.mock("@/lib/corporations/commands/acquisitions/referenceValuation", () => ({
  referenceValuation: mockReferenceValuation,
}));
vi.mock("@/lib/currency/corporationCapital", () => ({
  anchorToCorpLiquidCapital: vi.fn((amount: number) => amount),
  corpLiquidCapitalToAnchor: vi.fn((amount: number) => amount),
  getCorpFxRate: vi.fn().mockResolvedValue(1),
}));
vi.mock("@/lib/corporations/shareTradeHistory", () => ({ recordShareTrade: vi.fn() }));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(42) }));
vi.mock("@/lib/financialTxLog/emit", () => ({ emitTx: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/financialTxLog/atomicCashGuard", () => ({
  atomicallyDebitCharacterCash: vi.fn().mockResolvedValue({ ok: true, newBalance: 850 }),
  refundCharacterCash: vi.fn().mockResolvedValue(undefined),
  atomicallyDebitImperialCash: vi.fn().mockResolvedValue({ ok: true, newBalance: 850 }),
  refundImperialCash: vi.fn().mockResolvedValue(undefined),
}));
const setSentryTag = vi.hoisted(() => vi.fn());
vi.mock("@sentry/nextjs", () => ({
  withScope: (run: (scope: { setTag: typeof setSentryTag }) => unknown) =>
    run({ setTag: setSentryTag }),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
}));

let db: MockDb;

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as any);
});

describe("POST /api/corporations/[id]/shares/self-issue", () => {
  it("rejects self-issuance while a shareholder vote is open", async () => {
    const userId = new ObjectId();
    const corporationId = new ObjectId();

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as any);

    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corporationId,
        userId,
        sharePrice: 10,
        totalShares: 1000,
        name: "Test Corp",
        liquidCurrencyCode: "USD",
      },
    } as any);

    db.collection("corporationVotes").findOne.mockResolvedValue({
      _id: new ObjectId(),
      corporationId,
      status: "open",
    });

    const { POST } = await import("./route");
    const response = await POST(
      new Request("http://localhost/api/corporations/abc/shares/self-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shares: 10 }),
      }),
      { params: Promise.resolve({ id: "abc" }) }
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Cannot issue shares while a shareholder vote is open",
    });
    expect(db.collectionMocks["corporations"]).toBeUndefined();
  });

  it("restores the issuance cooldown if the corporation write fails after cash debit", async () => {
    const userId = new ObjectId();
    const characterId = new ObjectId();
    const corporationId = new ObjectId();
    const lastShareIssuance = new Date("2026-04-20T12:00:00.000Z");

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as any);

    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corporationId,
        userId,
        ceoId: characterId,
        sharePrice: 10,
        totalShares: 1000,
        lastShareIssuance,
        shareholders: [],
        publicFloat: 0,
        name: "Test Corp",
        liquidCurrencyCode: "USD",
      },
    } as any);

    db.collection("users");
    db.collectionMocks["users"].findOne.mockResolvedValue({
      _id: userId,
      activeCharacterId: characterId,
      activeCharacterType: "character",
    });

    db.collection("characters");
    db.collectionMocks["characters"].findOne.mockResolvedValue({
      _id: characterId,
      userId,
      countryId: "US",
      name: "CEO",
      cashOnHand: 1000,
    });

    db.collection("corporations");
    db.collectionMocks["corporations"].findOneAndUpdate.mockResolvedValue({
      _id: corporationId,
      lastShareIssuance: new Date(),
    });
    db.collectionMocks["corporations"].updateOne
      .mockRejectedValueOnce(new Error("corp write failed"))
      .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });

    const { refundCharacterCash } = await import("@/lib/financialTxLog/atomicCashGuard");

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/corporations/abc/shares/self-issue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shares: 10 }),
    });
    const res = await POST(req, { params: Promise.resolve({ id: "abc" }) });

    expect(res.status).toBe(500);
    expect(refundCharacterCash).toHaveBeenCalledWith(
      expect.anything(),
      characterId,
      "USD",
      expect.any(Number),
      false
    );
    expect(db.collectionMocks["corporations"].updateOne).toHaveBeenCalledWith(
      { _id: corporationId },
      {
        $set: {
          lastShareIssuance,
          updatedAt: expect.any(Date),
        },
      }
    );
  });

  it("floors execution price at per-share referenceValuation when sharePrice lags", async () => {
    const userId = new ObjectId();
    const characterId = new ObjectId();
    const corporationId = new ObjectId();

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as any);

    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corporationId,
        userId,
        ceoId: characterId,
        sharePrice: 10,
        totalShares: 1000,
        shareholders: [{ characterId, shares: 100 }],
        publicFloat: 0,
        name: "Test Corp",
        liquidCurrencyCode: "USD",
      },
    } as any);

    mockReferenceValuation.mockResolvedValueOnce({
      minimumPriceAnchor: 50_000, // 50/share vs sharePrice 10/share
      valuationAnchor: 50_000,
      netDebtAnchor: 0,
      cashAnchor: 50_000,
      bondHoldingsAnchor: 0,
      sectorNpvAnchor: 0,
      techValueAnchor: 0,
      marketCapAnchor: 10_000,
    });

    db.collection("users");
    db.collectionMocks["users"].findOne.mockResolvedValue({
      _id: userId,
      activeCharacterId: characterId,
      activeCharacterType: "character",
    });
    db.collection("characters");
    db.collectionMocks["characters"].findOne.mockResolvedValue({
      _id: characterId,
      userId,
      countryId: "US",
      name: "CEO",
      cashOnHand: 1000,
    });
    db.collection("corporations");
    db.collectionMocks["corporations"].findOneAndUpdate.mockResolvedValue({ _id: corporationId });
    db.collectionMocks["corporations"].updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    db.collectionMocks["corporations"].findOne.mockResolvedValue({
      _id: corporationId,
      totalShares: 1010,
      shareholders: [{ characterId, shares: 110 }],
      publicFloat: 0,
      name: "Test Corp",
      liquidCurrencyCode: "USD",
    });
    db.collection("shareListings");
    db.collectionMocks["shareListings"].find.mockReturnValue({ toArray: async () => [] } as any);
    db.collection("shareOrders");
    const store = createInMemoryDb();
    const orders = store.seed("shareOrders", []);
    db.collectionMocks["shareOrders"].find.mockImplementation(orders.find.bind(orders));

    const { atomicallyDebitCharacterCash } = await import("@/lib/financialTxLog/atomicCashGuard");
    const { POST } = await import("./route");
    const res = await POST(
      new Request("http://localhost/api/corporations/abc/shares/self-issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shares: 10 }),
      }),
      { params: Promise.resolve({ id: "abc" }) }
    );

    expect(res.status).toBe(200);
    // 10 shares * 50 floor * 1.15 CEO premium = 575 (not 10 * 10 * 1.15 = 115)
    expect(atomicallyDebitCharacterCash).toHaveBeenCalledWith(
      expect.anything(),
      characterId,
      "USD",
      expect.closeTo(575, 6),
      false
    );
  });

  it("refuses success and captures the ledger failure once when its receipt fails", async () => {
    const userId = new ObjectId();
    const characterId = new ObjectId();
    const corporationId = new ObjectId();

    const { requireBasicAuth } = await import("@/lib/api/requireAuth");
    vi.mocked(requireBasicAuth).mockResolvedValue({
      ok: true,
      user: { userId: userId.toString() },
    } as any);

    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: {
        _id: corporationId,
        userId,
        ceoId: characterId,
        sharePrice: 10,
        totalShares: 1000,
        shareholders: [{ characterId, shares: 100 }],
        publicFloat: 0,
        name: "Test Corp",
        liquidCurrencyCode: "USD",
      },
    } as any);

    db.collection("users");
    db.collectionMocks["users"].findOne.mockResolvedValue({
      _id: userId,
      activeCharacterId: characterId,
      activeCharacterType: "character",
    });

    db.collection("characters");
    db.collectionMocks["characters"].findOne.mockResolvedValue({
      _id: characterId,
      userId,
      countryId: "US",
      name: "CEO",
      cashOnHand: 1000,
    });

    db.collection("corporations");
    db.collectionMocks["corporations"].findOneAndUpdate.mockResolvedValue({
      _id: corporationId,
    });
    db.collectionMocks["corporations"].updateOne.mockResolvedValue({
      matchedCount: 1,
      modifiedCount: 1,
    });
    db.collectionMocks["corporations"].findOne.mockResolvedValue({
      _id: corporationId,
      totalShares: 1010,
      shareholders: [{ characterId, shares: 110 }],
      publicFloat: 0,
      name: "Test Corp",
      liquidCurrencyCode: "USD",
    });

    db.collection("shareListings");
    db.collectionMocks["shareListings"].find.mockReturnValue({
      toArray: async () => [],
    } as any);
    db.collection("shareOrders");
    const store = createInMemoryDb();
    const orders = store.seed("shareOrders", [
      {
        corporationId,
        type: "sell",
        status: "open",
        sharesDebitedAtCreation: true,
        sharesRemaining: 900,
      },
    ]);
    db.collectionMocks["shareOrders"].find.mockImplementation(orders.find.bind(orders));

    const { emitTx } = await import("@/lib/financialTxLog/emit");
    const Sentry = await import("@sentry/nextjs");
    const error = new Error("ledger offline");
    vi.mocked(emitTx).mockImplementationOnce(async () => {
      Sentry.captureException(error);
      throw error;
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/corporations/abc/shares/self-issue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shares: 10 }),
    });
    const res = await POST(req, { params: Promise.resolve({ id: "abc" }) });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(res.status).toBe(500);
    expect(Sentry.captureMessage).not.toHaveBeenCalledWith(
      "self-issue share invariant drift",
      expect.anything()
    );
    expect(Sentry.captureException).toHaveBeenCalledExactlyOnceWith(error);
    expect(setSentryTag).toHaveBeenCalledWith("module", "corp/self-issue/ledger");
  });
});
