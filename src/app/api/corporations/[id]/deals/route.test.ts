import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn(() => Promise.resolve({ currentTurn: 200 }));
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/corporations/commands/acquisitions/acquisitionOffers", () => ({
  proposeAcquisitionOffer: vi.fn(),
  acceptAcquisitionOffer: vi.fn(),
  resumeStrandedAcceptedOffers: vi.fn(() => Promise.resolve({ resumed: 0, failed: 0 })),
  resolveAcquisitionOfferStatus: vi.fn(),
  listDealsForCorp: vi.fn(() => Promise.resolve({ incoming: [], outgoing: [] })),
}));
vi.mock("@/lib/corporations/commands/acquisitions/subsidiarySaleOffer", () => ({
  proposeSubsidiarySaleOffer: vi.fn(),
  quoteSubsidiarySaleFloor: vi.fn(),
}));

const SELLER_ID = new ObjectId();
const SUB_ID = new ObjectId();
const BUYER_ID = new ObjectId();
const OFFER_ID = new ObjectId();
const USER_ID = new ObjectId();
const CEO_ID = new ObjectId();

let db: MockDb;

beforeAll(async () => {
  await import("./route");
});

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("corporations");
  db.collection("acquisitionOffers");
  db.collection("states");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: USER_ID.toString(), activeCharacterId: CEO_ID.toString() },
  } as never);
});

describe("/api/corporations/[id]/deals subsidiary sales", () => {
  it("includes the minimum acquisition offer in a price rejection", async () => {
    db.collectionMocks
      .corporations!.findOne.mockResolvedValueOnce({
        _id: BUYER_ID,
        name: "Buyer Corp",
        userId: USER_ID,
        ceoId: CEO_ID,
        ceoType: "character",
        countryId: "US",
      })
      .mockResolvedValueOnce({ _id: SUB_ID });
    const { proposeAcquisitionOffer } =
      await import("@/lib/corporations/commands/acquisitions/acquisitionOffers");
    vi.mocked(proposeAcquisitionOffer).mockResolvedValue({
      ok: false,
      status: 400,
      error: "Offer below the minimum price",
      minimumPriceAnchor: 2_501,
    });

    const { POST } = await import("./route");
    const response = await POST(
      new Request(`http://localhost/api/corporations/${BUYER_ID.toHexString()}/deals`, {
        method: "POST",
        body: JSON.stringify({
          action: "propose",
          targetCorporationId: SUB_ID.toHexString(),
          priceAnchor: 1_000,
        }),
      }),
      { params: Promise.resolve({ id: BUYER_ID.toHexString() }) }
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: "Offer below the minimum price",
      details: { minimumPriceAnchor: 2_501 },
    });
  });

  it("quotes the net-asset floor only for the controlling parent of a formalized subsidiary", async () => {
    db.collectionMocks
      .corporations!.findOne.mockResolvedValueOnce({
        _id: SELLER_ID,
        name: "Parent Corp",
        userId: USER_ID,
        ceoId: CEO_ID,
        ceoType: "character",
        countryId: "US",
      })
      .mockResolvedValueOnce({
        _id: SUB_ID,
      });

    const { quoteSubsidiarySaleFloor } =
      await import("@/lib/corporations/commands/acquisitions/subsidiarySaleOffer");
    vi.mocked(quoteSubsidiarySaleFloor).mockResolvedValue({
      ok: true,
      targetId: SUB_ID.toHexString(),
      targetName: "Sub Energy",
      valuationAnchor: 500_000,
      minimumPriceAnchor: 250_000,
    });

    const { GET } = await import("./route");
    const res = await GET(
      new Request(
        `http://localhost/api/corporations/${SELLER_ID.toHexString()}/deals?quoteTarget=${SUB_ID.toHexString()}`
      ),
      { params: Promise.resolve({ id: SELLER_ID.toHexString() }) }
    );
    expect(res.status).toBe(200);
    expect(quoteSubsidiarySaleFloor).toHaveBeenCalledWith(expect.anything(), {
      sellerId: SELLER_ID,
      targetId: SUB_ID,
    });
    await expect(res.json()).resolves.toEqual({
      targetId: SUB_ID.toHexString(),
      targetName: "Sub Energy",
      valuationAnchor: 500_000,
      minimumPriceAnchor: 250_000,
    });
  });

  it("proposes a subsidiary sale via action=sell_subsidiary", async () => {
    db.collectionMocks
      .corporations!.findOne.mockResolvedValueOnce({
        _id: SELLER_ID,
        name: "Parent Corp",
        userId: USER_ID,
        ceoId: CEO_ID,
        ceoType: "character",
        countryId: "US",
      })
      .mockResolvedValueOnce({ _id: SUB_ID })
      .mockResolvedValueOnce({ _id: BUYER_ID });

    const { proposeSubsidiarySaleOffer } =
      await import("@/lib/corporations/commands/acquisitions/subsidiarySaleOffer");
    vi.mocked(proposeSubsidiarySaleOffer).mockResolvedValue({
      ok: true,
      offerId: OFFER_ID,
      targetValuationAnchor: 500_000,
      targetName: "Sub Energy",
      buyerName: "Buyer Holdings",
    });

    const { POST } = await import("./route");
    const res = await POST(
      new Request(`http://localhost/api/corporations/${SELLER_ID.toHexString()}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sell_subsidiary",
          targetCorporationId: SUB_ID.toHexString(),
          buyerCorporationId: BUYER_ID.toHexString(),
          priceAnchor: 600_000,
        }),
      }),
      { params: Promise.resolve({ id: SELLER_ID.toHexString() }) }
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      ok: true,
      offerId: OFFER_ID.toHexString(),
      targetValuationAnchor: 500_000,
      targetName: "Sub Energy",
      buyerName: "Buyer Holdings",
    });
  });

  it("allows only the buyer to accept (with chosen outcome) and only the seller to withdraw", async () => {
    const sellerOffer = {
      _id: OFFER_ID,
      initiatedBy: "seller" as const,
      sellerCorporationId: SELLER_ID,
      targetCorporationId: SUB_ID,
      acquirerCorporationId: BUYER_ID,
      priceAnchor: 600_000,
      status: "pending" as const,
    };

    // Seller cannot accept its own sale offer
    db.collectionMocks.corporations!.findOne.mockResolvedValueOnce({
      _id: SELLER_ID,
      name: "Parent Corp",
      userId: USER_ID,
      ceoId: CEO_ID,
      ceoType: "character",
      countryId: "US",
    });
    db.collectionMocks.acquisitionOffers!.findOne.mockResolvedValueOnce(sellerOffer);

    const { POST } = await import("./route");
    const wrongAccept = await POST(
      new Request(`http://localhost/api/corporations/${SELLER_ID.toHexString()}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept", offerId: OFFER_ID.toHexString() }),
      }),
      { params: Promise.resolve({ id: SELLER_ID.toHexString() }) }
    );
    expect(wrongAccept.status).toBe(403);

    // Buyer accepts and passes chosen outcome "merge"
    db.collectionMocks.corporations!.findOne.mockResolvedValueOnce({
      _id: BUYER_ID,
      name: "Buyer Holdings",
      userId: USER_ID,
      ceoId: CEO_ID,
      ceoType: "character",
      countryId: "US",
    });
    db.collectionMocks.acquisitionOffers!.findOne.mockResolvedValueOnce(sellerOffer);
    const { acceptAcquisitionOffer, resolveAcquisitionOfferStatus } =
      await import("@/lib/corporations/commands/acquisitions/acquisitionOffers");
    vi.mocked(acceptAcquisitionOffer).mockResolvedValue({
      ok: true,
      sectorsMoved: 2,
      priceAnchor: 600_000,
      acquirerName: "Buyer Holdings",
      targetName: "Sub Energy",
      outcome: "merge",
    });

    const buyerAccept = await POST(
      new Request(`http://localhost/api/corporations/${BUYER_ID.toHexString()}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "accept",
          offerId: OFFER_ID.toHexString(),
          outcome: "merge",
        }),
      }),
      { params: Promise.resolve({ id: BUYER_ID.toHexString() }) }
    );
    expect(buyerAccept.status).toBe(200);
    expect(acceptAcquisitionOffer).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ offer: sellerOffer, outcome: "merge" })
    );

    // Seller can withdraw its own subsidiary sale offer
    db.collectionMocks.corporations!.findOne.mockResolvedValueOnce({
      _id: SELLER_ID,
      name: "Parent Corp",
      userId: USER_ID,
      ceoId: CEO_ID,
      ceoType: "character",
      countryId: "US",
    });
    db.collectionMocks.acquisitionOffers!.findOne.mockResolvedValueOnce(sellerOffer);
    vi.mocked(resolveAcquisitionOfferStatus).mockResolvedValue({ ok: true });

    const sellerWithdraw = await POST(
      new Request(`http://localhost/api/corporations/${SELLER_ID.toHexString()}/deals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "withdraw", offerId: OFFER_ID.toHexString() }),
      }),
      { params: Promise.resolve({ id: SELLER_ID.toHexString() }) }
    );
    expect(sellerWithdraw.status).toBe(200);
  });
});
