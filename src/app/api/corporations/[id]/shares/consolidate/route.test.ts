vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({
  withAtomicEconomicCommand: vi.fn((db: unknown, work: (db: unknown) => unknown) => work(db)),
}));
vi.mock("@/lib/db/runRequiredTransaction", () => ({
  runRequiredTransaction: vi.fn(),
  RequiredTransactionCleanupError: class extends Error {},
}));
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn();
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/corporations/shareTradeHistory", () => ({ recordShareTrade: vi.fn() }));
vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCorporationTargets: vi.fn().mockResolvedValue({
    ordersCancelled: 0,
    listingsCancelled: 0,
    offersCancelled: 0,
  }),
}));
vi.mock("@/lib/turn/stockExchangeSnapshot", () => ({
  generateStockExchangeSnapshots: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/currency/featureFlag", () => ({
  isForexEnabled: vi.fn().mockResolvedValue(true),
}));

let db: MockDb;

beforeEach(async () => {
  db = createMockDb();
  vi.clearAllMocks();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

async function runConsolidate(opts: {
  corp: Record<string, unknown>;
  targetTotalShares: number;
  currentTurn?: number;
}): Promise<Response> {
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: new ObjectId().toString() },
  } as never);

  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: opts.corp,
  } as never);

  const { getGameState } = await import("@/lib/gameState");
  vi.mocked(getGameState).mockResolvedValue({ currentTurn: opts.currentTurn ?? 100 } as never);

  const { POST } = await import("./route");
  return POST(
    new Request("http://localhost/api/corporations/x/shares/consolidate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetTotalShares: opts.targetTotalShares }),
    }),
    { params: Promise.resolve({ id: "x" }) }
  );
}

function baseCorp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: new ObjectId(),
    name: "Test Corp",
    countryId: "US",
    liquidCurrencyCode: "USD",
    ceoId: new ObjectId(),
    sharePrice: 100,
    fundamentalSharePrice: 80,
    totalShares: 1_200_000,
    publicFloat: 1_200_000,
    shareholders: [],
    lastShareStructureTurn: null,
    ...overrides,
  };
}

describe("POST /api/corporations/[id]/shares/consolidate", () => {
  it.each(["ipo", "vote"])(
    "rejects restructuring during a pending %s issuance before cleanup",
    async (source) => {
      const corp = baseCorp({
        pendingShareIssuance: { remainingShares: 200_000, source, issuedUpfront: true },
      });
      const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/pending share issuance/i);
      const { cleanupShareMarketActivityForCorporationTargets } =
        await import("@/lib/corporations/cleanupShareMarketActivity");
      expect(cleanupShareMarketActivityForCorporationTargets).not.toHaveBeenCalled();
      expect(db.collection("corporations").updateOne).not.toHaveBeenCalled();
    }
  );

  it("rejects a newly opened issuance after market cleanup", async () => {
    const corp = baseCorp();
    db.collection("corporations").findOne.mockResolvedValue({
      ...corp,
      pendingShareIssuance: { remainingShares: 1, source: "ipo" },
    });
    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });
    expect(response.status).toBe(409);
    expect(db.collection("corporations").updateOne).not.toHaveBeenCalled();
  });

  it("does not publish history when the atomic restructure guard loses a race", async () => {
    const corp = baseCorp();
    db.collection("corporations").updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
    });
    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });
    expect(response.status).toBe(409);
    expect(db.collection("corporations").updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        totalShares: corp.totalShares,
        "pendingShareIssuance.remainingShares": { $not: { $gt: 0 } },
      }),
      expect.anything()
    );
    expect(db.collectionMocks["corporationHistory"]).toBeUndefined();
  });

  it("rejects a split while a shareholder vote is open", async () => {
    const corp = baseCorp();
    db.collection("corporationVotes").findOne.mockResolvedValue({
      _id: new ObjectId(),
      corporationId: corp._id,
      status: "open",
    });

    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Cannot restructure shares while a shareholder vote is open",
    });
    expect(db.collectionMocks["corporations"]).toBeUndefined();
  });

  it("rescales completed IPO metadata while active issuances remain blocked", async () => {
    // Active issuances are rejected above. Finished issuance metadata still
    // keeps its price and requested count in the post-split share units.
    const holderId = new ObjectId();
    const corp = baseCorp({
      sharePrice: 2_000,
      fundamentalSharePrice: 2_000,
      totalShares: 12_500_000,
      publicFloat: 2_500_000,
      shareholders: [{ characterId: holderId, shares: 10_000_000 }],
      pendingShareIssuance: {
        remainingShares: 0,
        requestedShares: 2_500_000,
        source: "ipo",
        issuedUpfront: true,
        createdAtTurn: 90,
        initialPriceLocal: 2_000,
      },
    });

    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });

    expect(response.status).toBe(200);
    const update = db.collectionMocks["corporations"].updateOne.mock.calls.find(
      (call) => (call[0] as Record<string, unknown>)._id === corp._id
    )?.[1] as { $set: Record<string, unknown> };
    const set = update.$set as {
      totalShares: number;
      publicFloat: number;
      pendingShareIssuance: {
        remainingShares: number;
        requestedShares: number;
        initialPriceLocal: number;
      };
    };
    expect(set.totalShares).toBe(1_000_000);
    expect(set.publicFloat).toBe(200_000);
    expect(set.pendingShareIssuance.remainingShares).toBe(0);
    expect(set.pendingShareIssuance.remainingShares).toBeLessThanOrEqual(set.publicFloat);
    expect(set.publicFloat).toBeLessThanOrEqual(set.totalShares);
    expect(set.pendingShareIssuance.requestedShares).toBe(200_000);
    expect(set.pendingShareIssuance.initialPriceLocal).toBe(25_000);
  });

  it("scales fundamentalSharePrice alongside sharePrice on a reverse split (regression: bug #0449)", async () => {
    // Setup: corp where sharePrice and fundamentalSharePrice differ — i.e.,
    // sentiment/orderFlow multipliers have moved the live price off the
    // fundamental. This is the AURORA-Group shape from bug #0449. If we only
    // scale sharePrice, the next applyPriceMultipliers cron tick recomputes
    // sharePrice = fundamentalSharePrice × multipliers and clobbers the
    // post-split price back to the pre-split level.
    const corp = baseCorp();
    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });

    expect(response.status).toBe(200);

    // Factor = 1,200,000 / 1,000,000 = 1.2
    // sharePrice            : 100 × 1.2 = 120
    // fundamentalSharePrice : 80  × 1.2 = 96
    expect(db.collectionMocks["corporations"].updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: corp._id, totalShares: corp.totalShares }),
      expect.objectContaining({
        $set: expect.objectContaining({
          totalShares: 1_000_000,
          sharePrice: 120,
          fundamentalSharePrice: 96,
          lastShareStructureTurn: 100,
        }),
      })
    );

    const { recordShareTrade } = await import("@/lib/corporations/shareTradeHistory");
    expect(recordShareTrade).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        kind: "reverse_split",
        shares: 0,
        pricePerShareAnchor: 0,
      })
    );
  });

  it("rescales this turn's history price so the between-turn tick keeps market cap (ticket #1500)", async () => {
    const corp = baseCorp({ totalShares: 1_300_000, publicFloat: 1_300_000 });
    const histId = new ObjectId();
    db.collection("corporationHistory").findOne.mockResolvedValue({ _id: histId, sharePrice: 100 });

    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000, currentTurn: 100 });

    expect(response.status).toBe(200);
    expect(db.collectionMocks["corporationHistory"].findOne).toHaveBeenCalledWith(
      { corporationId: corp._id, turn: 100 },
      expect.anything()
    );
    expect(db.collectionMocks["corporationHistory"].updateOne).toHaveBeenCalledWith(
      { _id: histId },
      { $set: { sharePrice: 130, totalShares: 1_000_000 } }
    );
  });

  it("skips the history rescale when this turn has no history row yet", async () => {
    const corp = baseCorp();
    db.collection("corporationHistory").findOne.mockResolvedValue(null);

    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });

    expect(response.status).toBe(200);
    expect(db.collectionMocks["corporationHistory"].updateOne).not.toHaveBeenCalled();
  });

  it("scales fundamentalSharePrice down on a forward stock split", async () => {
    // 100 → 200 shares: factor = 0.5
    // sharePrice            : 50 × 0.5 = 25
    // fundamentalSharePrice : 40 × 0.5 = 20
    const corp = baseCorp({
      sharePrice: 50,
      fundamentalSharePrice: 40,
      totalShares: 1_000_000,
      publicFloat: 1_000_000,
    });
    const response = await runConsolidate({ corp, targetTotalShares: 2_000_000 });

    expect(response.status).toBe(200);
    expect(db.collectionMocks["corporations"].updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: corp._id, totalShares: corp.totalShares }),
      expect.objectContaining({
        $set: expect.objectContaining({
          totalShares: 2_000_000,
          sharePrice: 25,
          fundamentalSharePrice: 20,
        }),
      })
    );
  });

  it("falls back to scaling sharePrice when fundamentalSharePrice is missing (legacy corp)", async () => {
    // Legacy corps (founded before the fundamental/sentiment/order-flow split)
    // have no `fundamentalSharePrice` field. Type allows it as optional. The
    // route must seed the new field by scaling sharePrice — otherwise the
    // applyPriceMultipliers cron skips the corp (fundamentalPrice <= 0 guard)
    // and the live sharePrice never gets re-multipliered.
    const corp = baseCorp({
      sharePrice: 100,
      fundamentalSharePrice: undefined,
      totalShares: 1_200_000,
      publicFloat: 1_200_000,
    });
    delete corp.fundamentalSharePrice;
    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });

    expect(response.status).toBe(200);
    expect(db.collectionMocks["corporations"].updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ _id: corp._id, totalShares: corp.totalShares }),
      expect.objectContaining({
        $set: expect.objectContaining({
          sharePrice: 120,
          fundamentalSharePrice: 120,
        }),
      })
    );
  });

  it("clears orders/listings/offers then rebuilds exchange snapshots (ticket #1154)", async () => {
    const corp = baseCorp();
    const response = await runConsolidate({ corp, targetTotalShares: 1_000_000 });
    expect(response.status).toBe(200);

    const { cleanupShareMarketActivityForCorporationTargets } =
      await import("@/lib/corporations/cleanupShareMarketActivity");
    expect(cleanupShareMarketActivityForCorporationTargets).toHaveBeenCalledWith(
      expect.anything(),
      [corp._id],
      expect.any(Date),
      true
    );

    const { generateStockExchangeSnapshots } = await import("@/lib/turn/stockExchangeSnapshot");
    expect(generateStockExchangeSnapshots).toHaveBeenCalledWith(100, expect.anything());

    const body = await response.json();
    expect(body.newMarketCap).toBe(Math.round(120 * 1_000_000));
    expect(body.newSharePrice).toBe(120);
    expect(body.newTotalShares).toBe(1_000_000);
  });

  it("refreshes the exchange only after the split commits, using the unbound database", async () => {
    const { withAtomicEconomicCommand } = await import("@/lib/api/withAtomicEconomicCommand");
    const { withSessionDb } = await import("@/lib/db/sessionDb");
    const { runRequiredTransaction } = await import("@/lib/db/runRequiredTransaction");
    const { generateStockExchangeSnapshots } = await import("@/lib/turn/stockExchangeSnapshot");
    Object.assign(db, { client: {} });
    vi.mocked(withAtomicEconomicCommand).mockImplementationOnce(
      withSessionDb as typeof withAtomicEconomicCommand
    );
    vi.mocked(runRequiredTransaction).mockImplementationOnce(async (work) => {
      const response = await work({} as Parameters<typeof work>[0]);
      expect(generateStockExchangeSnapshots).not.toHaveBeenCalled();
      return response;
    });

    const response = await runConsolidate({ corp: baseCorp(), targetTotalShares: 1_000_000 });

    expect(response.status).toBe(200);
    expect(generateStockExchangeSnapshots).toHaveBeenCalledExactlyOnceWith(100, db);
  });
});
