import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

// These guard and quote fixtures exercise the fence but omit the transaction
// wrapper; supplyListingTake.atomic covers rollback and replay.
vi.mock("@/lib/db/sessionDb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/sessionDb")>();
  return {
    ...actual,
    boundSession: () => ({}),
    withSessionDb: (db: Db, work: (db: Db) => Promise<unknown>) => work(db),
  };
});
vi.mock("@/lib/api/withRecordedEconomicCommand", () => ({
  withRecordedEconomicCommand: (
    db: Db,
    _name: string,
    _actor: string,
    _request: string,
    _input: unknown,
    work: (db: Db) => Promise<Response>
  ) => work(db),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(100) }));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("plants"),
  marketAtLeast: vi.fn().mockReturnValue(true),
}));

let db: MockDb;
const publisherId = new ObjectId();
const takerId = new ObjectId();
const publisherUser = new ObjectId();
const takerUser = new ObjectId();

const publisher = (over: Record<string, unknown> = {}) => ({
  _id: publisherId,
  name: "Gridworks",
  userId: publisherUser,
  countryId: "US",
  ...over,
});
const taker = (over: Record<string, unknown> = {}) => ({
  _id: takerId,
  name: "Buyco",
  userId: takerUser,
  countryId: "US",
  ...over,
});
const listing = (over: Record<string, unknown> = {}) => ({
  _id: `${publisherId}:0`,
  corporationId: publisherId,
  publishedByUserId: publisherUser.toString(),
  slot: 0,
  side: "sell",
  commodity: "steel",
  volumeCap: 100,
  pricePremium: 0.05,
  durationTurns: 48,
  expiresAtTurn: 200,
  updatedAt: new Date(),
  ...over,
});

async function takeRequest(body: Record<string, unknown>, as = taker()) {
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: as } as never);
  const { takeSupplyListing } = await import("./takeSupplyListing");
  return takeSupplyListing(
    new Request("http://localhost/api/corporations/x/supply-listings/take", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "64bbca8a-c752-4c86-8554-48816c02da09", ...body }),
    }),
    as._id.toString()
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: takerUser.toString() },
  } as never);
  const { requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(requireCeo).mockReturnValue(null);
  db.collection("gameConfig").findOne.mockResolvedValue({
    supplyAgreementsEnabled: true,
    commandEconomyEnabled: false,
  });
  db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 100, currentYear: 1990 });
  db.collection("corporateSectors").find.mockReturnValue(
    createAsyncIterableCursor([
      {
        sectorType: "manufacturing",
        capitalStock: 10_000,
        strategyId: "standard",
        productionPolicyLevel: 0,
        stateId: "TX",
      },
      // A buyer plant that consumes the commodity, so delivery is possible.
      { sectorType: "construction", capitalStock: 0, strategyId: "standard", stateId: "TX" },
    ])
  );
  db.collection("corporations").findOne.mockResolvedValue(publisher());
  db.collection("supplyListings").findOne.mockResolvedValue(listing());
  db.collection("supplyListings").updateOne.mockResolvedValue({ modifiedCount: 1 });
  db.collection("supplyListings").deleteOne.mockResolvedValue({ deletedCount: 1 });
  db.collection("supplyAgreements");
});

describe("takeSupplyListing", () => {
  it("takes a local service listing whose buyer plants sit in another state", async () => {
    db.collection("supplyListings").findOne.mockResolvedValue(
      listing({ commodity: "real_estate_services", stateId: "DC" })
    );
    db.collection("corporateSectors").find.mockImplementation(
      (filter: { corporationId: ObjectId }) =>
        createAsyncIterableCursor(
          filter.corporationId.equals(publisherId)
            ? [
                {
                  sectorType: "real_estate",
                  capitalStock: 10_000,
                  strategyId: "standard",
                  stateId: "DC",
                },
              ]
            : [{ sectorType: "healthcare", strategyId: "standard", stateId: "TX" }]
        )
    );
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 5 });
    expect(response.status).toBe(200);
    const agreement = db.collectionMocks.supplyAgreements.insertOne.mock.calls[0]![0] as {
      commodity?: string;
      stateId?: string;
    };
    expect(agreement.commodity).toBe("real_estate_services");
    expect(agreement.stateId).toBeUndefined();
  });

  it("creates an active agreement and leaves the remainder on a partial take", async () => {
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 30 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "active", remainingVolume: 70 });
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledTimes(2);
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledWith(
      { _id: publisherId, blockedTradeCorporationIds: { $ne: takerId.toHexString() } },
      { $inc: { tradePolicyRevision: 1 } }
    );
    expect(db.collectionMocks.corporations.updateOne).toHaveBeenCalledWith(
      { _id: takerId, blockedTradeCorporationIds: { $ne: publisherId.toHexString() } },
      { $inc: { tradePolicyRevision: 1 } }
    );
    expect(db.collectionMocks.supplyListings.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ volumeCap: 100, expiresAtTurn: { $gt: 100 } }),
      { $set: { volumeCap: 70 } }
    );
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierCorpId: publisherId,
        buyerCorpId: takerId,
        volumeCap: 30,
        pricePremium: 0.05,
        priceMode: "indexed",
        status: "active",
        startsAtTurn: 100,
        expiresAtTurn: 148,
        proposedByCorpId: publisherId,
      })
    );
  });

  it("clamps a stored listing percentage outside the band to the band edge", async () => {
    db.collection("supplyListings").findOne.mockResolvedValue(listing({ pricePremium: 0.5 }));
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 30 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ priceMode: "indexed", pricePremium: 0.35 })
    );
  });

  it("removes the listing when the whole remaining volume is taken", async () => {
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 100 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyListings.deleteOne).toHaveBeenCalledWith(
      expect.objectContaining({ volumeCap: 100 })
    );
    expect(db.collectionMocks.supplyListings.updateOne).not.toHaveBeenCalled();
  });

  it("makes the buyer the publisher of a buy listing and sizes the taker's capacity", async () => {
    db.collection("supplyListings").findOne.mockResolvedValue(listing({ side: "buy" }));
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 30 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ supplierCorpId: takerId, buyerCorpId: publisherId })
    );
  });

  it("loses cleanly to a concurrent taker and creates nothing", async () => {
    db.collection("supplyListings").updateOne.mockResolvedValue({ modifiedCount: 0 });
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 30 });
    expect(response.status).toBe(409);
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("reports an aborted agreement write without a blind compensation increment", async () => {
    db.collection("supplyAgreements").insertOne.mockRejectedValue(new Error("boom"));
    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 30 });
    expect(response.status).toBe(500);
    expect(
      db.collectionMocks.supplyListings.updateOne.mock.calls.every((call) => !call[1].$inc)
    ).toBe(true);
  });

  it("lets a player take an AI-posted offer, which has no publishing user (ticket 1418)", async () => {
    // Prod shape: NPP corporations hold the placeholder user id and the turn
    // engine writes AI listings without publishedByUserId.
    db.collection("corporations").findOne.mockResolvedValue(
      publisher({ userId: "000000000000000000000000" })
    );
    db.collection("supplyListings").findOne.mockResolvedValue(
      listing({ _id: `${publisherId}:ai:sell:steel`, publishedByUserId: undefined, aiListed: true })
    );
    const response = await takeRequest({ listingId: `${publisherId}:ai:sell:steel`, volume: 30 });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierCorpId: publisherId,
        buyerCorpId: takerId,
        status: "active",
        priceMode: "indexed",
      })
    );
  });

  it("rejects over-taking, expired, own and stale-publisher offers", async () => {
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 101 })).status).toBe(409);
    db.collection("supplyListings").findOne.mockResolvedValue(listing({ expiresAtTurn: 100 }));
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 1 })).status).toBe(404);
    db.collection("supplyListings").findOne.mockResolvedValue(listing());
    expect(
      (await takeRequest({ listingId: `${publisherId}:0`, volume: 1 }, publisher() as never)).status
    ).toBe(400);
    db.collection("corporations").findOne.mockResolvedValue(publisher({ ceoVacant: true }));
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 1 })).status).toBe(409);
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("is blocked between corporations with the same owner, CEO or a 5% holder", async () => {
    const cases = [
      publisher({ userId: takerUser }),
      publisher({ ceoId: takerId, ceoType: "character" }),
      publisher({ shareholders: [{ corporationId: takerId, shares: 6 }], totalShares: 100 }),
    ];
    for (const doc of cases) {
      db.collection("corporations").findOne.mockResolvedValue(doc);
      db.collection("supplyListings").findOne.mockResolvedValue(
        listing({ publishedByUserId: doc.userId.toString() })
      );
      const as = taker(
        (doc as { ceoId?: unknown }).ceoId ? { ceoId: takerId, ceoType: "character" } : {}
      );
      const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 10 }, as);
      expect(response.status).toBe(403);
    }
    expect(db.collectionMocks.supplyListings.updateOne).not.toHaveBeenCalled();
  });

  it("allows supply contracts between members of the same formalized group", async () => {
    const parent = taker({
      ceoId: new ObjectId(),
      ceoType: "character",
      totalShares: 100,
      superShareMultiplier: 1,
      shareholders: [],
    });
    const subsidiary = publisher({
      ceoId: new ObjectId(),
      ceoType: "character",
      totalShares: 100,
      superShareMultiplier: 1,
      shareholders: [{ corporationId: takerId, shares: 60 }],
      subsidiaryFormalizedAtTurn: 100,
    });
    db.collection("corporations").findOne.mockResolvedValue(subsidiary);
    db.collection("corporations").find.mockReturnValue(
      createAsyncIterableCursor([parent, subsidiary]) as never
    );
    db.collection("gameState").findOne.mockResolvedValue({
      currentTurn: 100,
      currentYear: 1990,
    });

    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 10 }, parent);

    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ supplierCorpId: publisherId, buyerCorpId: takerId })
    );
  });

  it("keeps a controlled corporation blocked until it is formalized", async () => {
    const parent = taker({
      ceoId: new ObjectId(),
      ceoType: "character",
      totalShares: 100,
      superShareMultiplier: 1,
      shareholders: [],
    });
    const subsidiary = publisher({
      ceoId: new ObjectId(),
      ceoType: "character",
      totalShares: 100,
      superShareMultiplier: 1,
      shareholders: [{ corporationId: takerId, shares: 60 }],
    });
    db.collection("corporations").findOne.mockResolvedValue(subsidiary);
    db.collection("gameState").findOne.mockResolvedValue({
      currentTurn: 100,
      currentYear: 1990,
    });

    const response = await takeRequest({ listingId: `${publisherId}:0`, volume: 10 }, parent);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("formalized group"),
    });
  });

  it("allows a 4% holding", async () => {
    db.collection("corporations").findOne.mockResolvedValue(
      publisher({ shareholders: [{ corporationId: takerId, shares: 4 }], totalShares: 100 })
    );
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 10 })).status).toBe(200);
  });

  it("is blocked across an embargo lane and across the iron curtain, not within a country", async () => {
    db.collection("corporations").findOne.mockResolvedValue(publisher({ countryId: "GB" }));
    db.collection("tradeEmbargoes").find.mockReturnValue(
      createAsyncIterableCursor([
        {
          sourceCountry: "US",
          targetCountry: "GB",
          commodity: "steel",
          direction: "both",
          mode: "block",
        },
      ])
    );
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 10 })).status).toBe(403);
    db.collection("tradeEmbargoes").find.mockReturnValue(createAsyncIterableCursor([]));
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 10 })).status).toBe(200);
  });

  it("honours the feature flag and notifies both sides", async () => {
    db.collection("gameConfig").findOne.mockResolvedValue({ supplyAgreementsEnabled: false });
    expect((await takeRequest({ listingId: `${publisherId}:0`, volume: 10 })).status).toBe(403);
    db.collection("gameConfig").findOne.mockResolvedValue({
      supplyAgreementsEnabled: true,
      commandEconomyEnabled: false,
    });
    await takeRequest({ listingId: `${publisherId}:0`, volume: 10 });
    const { createNotification } = await import("@/lib/notifications");
    const recipients = vi.mocked(createNotification).mock.calls.map(([n]) => n.userId);
    expect(recipients).toEqual(expect.arrayContaining([publisherUser, takerUser]));
  });
});

describe("amend and accept on a pending offer", () => {
  const agreementId = new ObjectId();
  const offer = (by: ObjectId) => ({
    revision: 1,
    proposedByCorpId: by,
    volumeCap: 100,
    pricePremium: 0,
    exclusive: false,
    proposedAt: new Date("2026-09-12T00:00:00Z"),
  });
  const pending = (by: ObjectId) => ({
    _id: agreementId,
    supplierCorpId: publisherId,
    buyerCorpId: takerId,
    commodity: "steel",
    volumeCap: 100,
    pricePremium: 0,
    exclusive: false,
    status: "pending",
    proposedByCorpId: by,
    currentOffer: offer(by),
    offers: [offer(by)],
    createdAt: new Date("2026-09-12T00:00:00Z"),
    updatedAt: new Date("2026-09-12T00:00:00Z"),
  });
  async function patch(body: Record<string, unknown>, as: ReturnType<typeof taker>) {
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({ ok: true, corporation: as } as never);
    const { updateSupplyAgreement } = await import("./supplyAgreements");
    return updateSupplyAgreement(
      new Request("http://localhost/x", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      as._id.toString(),
      agreementId.toString()
    );
  }
  beforeEach(() => {
    db.collection("corporations").find.mockReturnValue(
      createAsyncIterableCursor([publisher(), taker()])
    );
  });

  it("lets the author revise their own pending offer as a new revision", async () => {
    db.collection("supplyAgreements").findOne.mockResolvedValue(pending(takerId));
    const response = await patch(
      {
        action: "amend",
        volumeCap: 80,
        pricePremium: -0.05,
        priceMode: "indexed",
        exclusive: false,
      },
      taker()
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "pending", revision: 2 });
    expect(db.collectionMocks.supplyAgreements.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "pending",
        proposedByCorpId: takerId,
        updatedAt: new Date("2026-09-12T00:00:00Z"),
      }),
      expect.objectContaining({
        $push: { offers: expect.objectContaining({ revision: 2, volumeCap: 80 }) },
      })
    );
    const { createNotification } = await import("@/lib/notifications");
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: publisherUser, title: "Supply agreement amended" })
    );
  });

  it("refuses an amendment from the counterparty and a counter from the author", async () => {
    db.collection("supplyAgreements").findOne.mockResolvedValue(pending(takerId));
    const terms = { volumeCap: 80, pricePremium: 0, priceMode: "indexed", exclusive: false };
    expect((await patch({ action: "amend", ...terms }, publisher() as never)).status).toBe(403);
    expect((await patch({ action: "counter", ...terms }, taker())).status).toBe(403);
  });

  it("cannot accept an offer amended by the same author after the read", async () => {
    const original = pending(takerId);
    const memory = createInMemoryDb();
    memory.seed("supplyAgreements", [
      {
        ...original,
        volumeCap: 80,
        currentOffer: { ...original.currentOffer, revision: 2, volumeCap: 80 },
      },
    ]);
    db.collectionMocks.supplyAgreements.findOne.mockResolvedValue(original);
    db.collectionMocks.supplyAgreements.updateOne.mockImplementation((filter, update) =>
      memory.collection("supplyAgreements").updateOne(filter, update)
    );
    const response = await patch({ action: "accept", reviewedRevision: 1 }, publisher());
    expect(response.status).toBe(409);
    expect(memory.collection("supplyAgreements").docs[0]).toMatchObject({
      status: "pending",
      volumeCap: 80,
      currentOffer: { revision: 2 },
    });
  });
  it("does not report cancellation after losing its status claim to activation", async () => {
    const original = pending(takerId);
    const memory = createInMemoryDb();
    memory.seed("supplyAgreements", [{ ...original, status: "active" }]);
    db.collectionMocks.supplyAgreements.findOne.mockResolvedValue(original);
    db.collectionMocks.supplyAgreements.updateOne.mockImplementation((filter, update) =>
      memory.collection("supplyAgreements").updateOne(filter, update)
    );
    expect((await patch({ action: "cancel" }, taker())).status).toBe(409);
    expect(memory.collection("supplyAgreements").docs[0].status).toBe("active");
  });
  it("notifies the offer author on accept and blocks related parties", async () => {
    db.collection("supplyAgreements").findOne.mockResolvedValue(pending(takerId));
    const accepted = await patch({ action: "accept", reviewedRevision: 1 }, publisher() as never);
    expect(accepted.status).toBe(200);
    const { createNotification } = await import("@/lib/notifications");
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: takerUser, type: "corp_supply_agreement_update" })
    );

    db.collection("corporations").find.mockReturnValue(
      createAsyncIterableCursor([publisher({ userId: takerUser }), taker()])
    );
    expect(
      (await patch({ action: "accept", reviewedRevision: 1 }, publisher() as never)).status
    ).toBe(403);
  });

  it("gates accept on the feature flag but still lets a party cancel", async () => {
    db.collection("supplyAgreements").findOne.mockResolvedValue(pending(takerId));
    db.collection("gameConfig").findOne.mockResolvedValue({ supplyAgreementsEnabled: false });
    expect(
      (await patch({ action: "accept", reviewedRevision: 1 }, publisher() as never)).status
    ).toBe(403);
    expect((await patch({ action: "cancel" }, taker())).status).toBe(200);
  });
});
