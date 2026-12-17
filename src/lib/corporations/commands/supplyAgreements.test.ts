import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/db/sessionDb", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db/sessionDb")>();
  return {
    ...original,
    withSessionDb: async (db: unknown, work: (db: unknown) => Promise<unknown>) => work(db),
    boundSession: () => ({}),
  };
});
import { ObjectId, type Db } from "mongodb";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireBasicAuth: vi.fn() }));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: vi.fn(),
  requireCeo: vi.fn(),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn().mockReturnValue({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("plants"),
  marketAtLeast: vi.fn().mockReturnValue(true),
}));

let db: MockDb;
const supplierId = new ObjectId();
const buyerId = new ObjectId();

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("supplyAgreements");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

  const { requireBasicAuth } = await import("@/lib/api/requireAuth");
  vi.mocked(requireBasicAuth).mockResolvedValue({
    ok: true,
    user: { userId: "user1" },
  } as never);

  const { resolveCorporation, requireCeo } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: { _id: supplierId, userId: "user1" },
  } as never);
  vi.mocked(requireCeo).mockReturnValue(null);
});

describe("proposeSupplyAgreement", () => {
  function propose(body: Record<string, unknown>) {
    return import("./supplyAgreements").then(({ proposeSupplyAgreement }) =>
      proposeSupplyAgreement(
        new Request("http://localhost/api/corporations/supplier/supply-agreements", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ priceMode: "indexed", ...body }),
        }),
        supplierId.toString()
      )
    );
  }

  function seedFreightSupplier() {
    db.collection("states").findOne.mockImplementation(async (filter: { _id: string }) =>
      filter._id === "TX" || filter._id === "NY" ? { _id: filter._id } : null
    );
    db.collection("corporateSectors").find.mockReturnValue(
      createAsyncIterableCursor([
        {
          sectorType: "logistics",
          capitalStock: 10_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          stateId: "TX",
        },
        // A buyer plant that consumes the commodity, so delivery is possible.
        { sectorType: "manufacturing", capitalStock: 0, strategyId: "standard", stateId: "TX" },
      ])
    );
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 10, currentYear: 1953 });
    db.collection("gameConfig").findOne.mockResolvedValue({
      commandEconomyEnabled: false,
      supplyAgreementsEnabled: true,
    });
    db.collection("corporations").findOne.mockResolvedValue({ _id: new ObjectId() });
  }

  it("rejects a freight proposal that does not name the state it is fulfilled from", async () => {
    seedFreightSupplier();
    const response = await propose({
      buyerCorpId: new ObjectId().toString(),
      commodity: "freight",
      volumeCap: 100,
      pricePremium: 0,
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("state");
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("rejects a freight proposal for a state with no freight plants", async () => {
    seedFreightSupplier();
    const response = await propose({
      buyerCorpId: new ObjectId().toString(),
      commodity: "freight",
      stateId: "NY",
      volumeCap: 100,
      pricePremium: 0,
    });
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("NY");
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("rejects an unknown state", async () => {
    seedFreightSupplier();
    const response = await propose({
      buyerCorpId: new ObjectId().toString(),
      commodity: "freight",
      stateId: "ZZ",
      volumeCap: 100,
      pricePremium: 0,
    });
    expect(response.status).toBe(400);
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("stores the state on a freight proposal sized against that state's plants", async () => {
    seedFreightSupplier();
    const response = await propose({
      buyerCorpId: new ObjectId().toString(),
      commodity: "freight",
      stateId: "TX",
      volumeCap: 1,
      pricePremium: 0,
    });
    expect(response.status).toBe(200);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        commodity: "freight",
        stateId: "TX",
        volumeCapBasis: "scaledCapacity",
        status: "pending",
        proposedByCorpId: supplierId,
        currentOffer: expect.objectContaining({
          revision: 1,
          proposedByCorpId: supplierId,
          volumeCap: 1,
          pricePremium: 0,
          exclusive: false,
        }),
        offers: [
          expect.objectContaining({
            revision: 1,
            proposedByCorpId: supplierId,
            volumeCap: 1,
            pricePremium: 0,
            exclusive: false,
          }),
        ],
      })
    );
  });

  it("lets the buyer initiate a proposal and notifies the supplier", async () => {
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: buyerId, userId: new ObjectId() },
    } as never);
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
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 12, currentYear: 1953 });
    db.collection("gameConfig").findOne.mockResolvedValue({
      commandEconomyEnabled: false,
      supplyAgreementsEnabled: true,
    });
    const supplierUserId = new ObjectId();
    db.collection("corporations").findOne.mockResolvedValue({
      _id: supplierId,
      name: "Gridworks",
      userId: supplierUserId,
    });

    const { proposeSupplyAgreement } = await import("./supplyAgreements");
    const response = await proposeSupplyAgreement(
      new Request("http://localhost/api/corporations/buyer/supply-agreements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          priceMode: "indexed",
          supplierCorpId: supplierId.toString(),
          commodity: "steel",
          volumeCap: 100,
          pricePremium: -0.1,
          durationTurns: 48,
        }),
      }),
      buyerId.toString()
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.success).toBe(true);
    expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        supplierCorpId: supplierId,
        buyerCorpId: buyerId,
        proposedByCorpId: buyerId,
        durationTurns: 48,
        currentOffer: expect.objectContaining({
          proposedByCorpId: buyerId,
          pricePremium: -0.1,
          durationTurns: 48,
        }),
      })
    );
    const { createNotification } = await import("@/lib/notifications");
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: supplierUserId,
        type: "corp_supply_agreement_offer",
      })
    );
  });

  describe("price options", () => {
    async function proposeBuyerSide(body: Record<string, unknown>, market: number | null) {
      const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
      vi.mocked(resolveCorporation).mockResolvedValue({
        ok: true,
        corporation: { _id: buyerId, userId: new ObjectId() },
      } as never);
      db.collection("corporateSectors").find.mockReturnValue(
        createAsyncIterableCursor([
          {
            sectorType: "manufacturing",
            capitalStock: 10_000,
            strategyId: "standard",
            productionPolicyLevel: 0,
            stateId: "TX",
          },
          { sectorType: "construction", capitalStock: 0, strategyId: "standard", stateId: "TX" },
        ])
      );
      db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 12, currentYear: 1953 });
      db.collection("gameConfig").findOne.mockResolvedValue({
        commandEconomyEnabled: false,
        supplyAgreementsEnabled: true,
      });
      db.collection("commodityPrices").findOne.mockResolvedValue(
        market === null ? null : { globalPrice: market }
      );
      db.collection("corporations").findOne.mockResolvedValue({
        _id: supplierId,
        name: "Gridworks",
        userId: new ObjectId(),
      });
      const { proposeSupplyAgreement } = await import("./supplyAgreements");
      return proposeSupplyAgreement(
        new Request("http://localhost/api/corporations/buyer/supply-agreements", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            supplierCorpId: supplierId.toString(),
            commodity: "steel",
            volumeCap: 100,
            ...body,
          }),
        }),
        buyerId.toString()
      );
    }

    it("refuses a new proposal that picks no price option", async () => {
      const response = await proposeBuyerSide({ pricePremium: 0.1 }, 100);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/set price, or market price plus or minus/);
      expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
    });

    it("refuses a set price outside 25% of the market and says the allowed range", async () => {
      const response = await proposeBuyerSide({ priceMode: "fixed", fixedUnitPrice: 130 }, 100);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/between 75\.00 and 125\.00/);
      expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
    });

    it("refuses a set price when the commodity has no market price", async () => {
      const response = await proposeBuyerSide({ priceMode: "fixed", fixedUnitPrice: 100 }, null);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/no market price/);
    });

    it("refuses market price plus or minus beyond 35%", async () => {
      const response = await proposeBuyerSide({ priceMode: "indexed", pricePremium: 0.4 }, 100);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(/within 35%/);
    });

    it("stores a set price with the market price it was bounded against", async () => {
      const response = await proposeBuyerSide({ priceMode: "fixed", fixedUnitPrice: 110 }, 100);
      expect(response.status).toBe(200);
      expect(db.collectionMocks.supplyAgreements.insertOne).toHaveBeenCalledWith(
        expect.objectContaining({
          priceMode: "fixed",
          fixedUnitPrice: 110,
          signingMarketPrice: 100,
          pricePremium: 0.1,
          currentOffer: expect.objectContaining({ priceMode: "fixed", fixedUnitPrice: 110 }),
        })
      );
    });

    it("stores market price plus or minus without a set price", async () => {
      const response = await proposeBuyerSide({ priceMode: "indexed", pricePremium: -0.2 }, 100);
      expect(response.status).toBe(200);
      const doc = db.collectionMocks.supplyAgreements.insertOne.mock.calls[0]![0];
      expect(doc).toMatchObject({ priceMode: "indexed", pricePremium: -0.2 });
      expect(doc).not.toHaveProperty("fixedUnitPrice");
    });
  });

  it("ignores a state on a reachable commodity", async () => {
    seedFreightSupplier();
    db.collection("corporateSectors").find.mockReturnValue(
      createAsyncIterableCursor([
        {
          sectorType: "manufacturing",
          capitalStock: 10_000,
          strategyId: "standard",
          stateId: "TX",
        },
        // A buyer plant that consumes the commodity, so delivery is possible.
        { sectorType: "construction", capitalStock: 0, strategyId: "standard", stateId: "TX" },
      ])
    );
    const response = await propose({
      buyerCorpId: new ObjectId().toString(),
      commodity: "steel",
      stateId: "TX",
      volumeCap: 1,
      pricePremium: 0,
    });
    expect(response.status).toBe(200);
    const doc = db.collectionMocks.supplyAgreements.insertOne.mock.calls[0]![0] as {
      stateId?: string;
    };
    expect(doc.stateId).toBeUndefined();
  });

  it("refuses a local service contract in a state where the buyer has no plant", async () => {
    const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
    vi.mocked(resolveCorporation).mockResolvedValue({
      ok: true,
      corporation: { _id: buyerId, userId: new ObjectId() },
    } as never);
    seedFreightSupplier();
    db.collection("states").findOne.mockResolvedValue({ _id: "DC" });
    db.collection("corporations").findOne.mockResolvedValue({ _id: supplierId, name: "Estates" });
    // The supplier leases offices in DC; the buyer's clinics are in TX and OH.
    db.collection("corporateSectors").find.mockImplementation(
      (filter: { corporationId: ObjectId }) =>
        createAsyncIterableCursor(
          filter.corporationId.equals(supplierId)
            ? [
                {
                  sectorType: "real_estate",
                  capitalStock: 10_000,
                  strategyId: "standard",
                  stateId: "DC",
                },
              ]
            : [
                { sectorType: "healthcare", strategyId: "standard", stateId: "TX" },
                { sectorType: "healthcare", strategyId: "standard", stateId: "OH" },
              ]
        )
    );
    const { proposeSupplyAgreement } = await import("./supplyAgreements");
    const response = await proposeSupplyAgreement(
      new Request("http://localhost/api/corporations/buyer/supply-agreements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          priceMode: "indexed",
          supplierCorpId: supplierId.toString(),
          commodity: "real_estate_services",
          stateId: "DC",
          volumeCap: 10,
          pricePremium: 0,
          exclusive: true,
        }),
      }),
      buyerId.toString()
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("only reaches plants in the same state");
    expect(body.error).toContain("OH, TX");
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });

  it("rejects freight because corporation-wide agreements have no state identity", async () => {
    db.collection("gameConfig").findOne.mockResolvedValue({ supplyAgreementsEnabled: true });
    const { proposeSupplyAgreement } = await import("./supplyAgreements");
    const response = await proposeSupplyAgreement(
      new Request("http://localhost/api/corporations/supplier/supply-agreements", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          priceMode: "indexed",
          buyerCorpId: new ObjectId().toString(),
          commodity: "freight",
          volumeCap: 100,
          pricePremium: 0,
        }),
      }),
      supplierId.toString()
    );
    const body = await response.json();

    expect(response.status).toBe(400);
    expect(body.error).toContain("state");
    expect(db.collectionMocks.supplyAgreements.insertOne).not.toHaveBeenCalled();
  });
});

describe("updateSupplyAgreement", () => {
  function update(body: Record<string, unknown>, corpId: ObjectId = buyerId) {
    return import("./supplyAgreements").then(({ updateSupplyAgreement }) =>
      import("@/lib/api/corporations/resolveQuery").then(({ resolveCorporation }) => {
        vi.mocked(resolveCorporation).mockResolvedValue({
          ok: true,
          corporation: { _id: corpId, userId: "user1" },
        } as never);
        return updateSupplyAgreement(
          new Request(
            "http://localhost/api/corporations/counterparty/supply-agreements/agreement",
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ priceMode: "indexed", ...body }),
            }
          ),
          corpId.toString(),
          new ObjectId().toString()
        );
      })
    );
  }

  function seedPendingAgreement(proposedByCorpId = supplierId, durationTurns?: number) {
    const agreementId = new ObjectId();
    db.collectionMocks.supplyAgreements.findOne.mockResolvedValue({
      _id: agreementId,
      supplierCorpId: supplierId,
      buyerCorpId: buyerId,
      commodity: "steel",
      volumeCap: 100,
      pricePremium: 0,
      exclusive: false,
      status: "pending",
      proposedByCorpId,
      ...(durationTurns !== undefined ? { durationTurns } : {}),
      currentOffer: {
        revision: 1,
        proposedByCorpId,
        volumeCap: 100,
        pricePremium: 0,
        exclusive: false,
        proposedAt: new Date("2026-09-12T00:00:00Z"),
      },
      offers: [
        {
          revision: 1,
          proposedByCorpId,
          volumeCap: 100,
          pricePremium: 0,
          exclusive: false,
          proposedAt: new Date("2026-09-12T00:00:00Z"),
        },
      ],
      createdAt: new Date("2026-09-12T00:00:00Z"),
      updatedAt: new Date("2026-09-12T00:00:00Z"),
    });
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
    db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 20, currentYear: 1953 });
    db.collection("gameConfig").findOne.mockResolvedValue({
      commandEconomyEnabled: false,
      supplyAgreementsEnabled: true,
    });
    const supplierDoc = { _id: supplierId, name: "Gridworks", userId: new ObjectId() };
    const buyerDoc = { _id: buyerId, name: "Buyco", userId: new ObjectId() };
    db.collection("corporations").findOne.mockResolvedValue(supplierDoc);
    db.collection("corporations").find.mockReturnValue(
      createAsyncIterableCursor([supplierDoc, buyerDoc])
    );
    return agreementId;
  }

  it("lets the receiving CEO counter and appends the new offer revision", async () => {
    seedPendingAgreement();
    const response = await update({
      action: "counter",
      volumeCap: 120,
      pricePremium: 0.05,
      exclusive: true,
      durationTurns: 48,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, status: "pending", revision: 2 });
    expect(db.collectionMocks.supplyAgreements.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending", proposedByCorpId: supplierId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          volumeCap: 120,
          pricePremium: 0.05,
          exclusive: true,
          durationTurns: 48,
          proposedByCorpId: buyerId,
          currentOffer: expect.objectContaining({
            revision: 2,
            proposedByCorpId: buyerId,
          }),
        }),
        $push: {
          offers: expect.objectContaining({
            revision: 2,
            proposedByCorpId: buyerId,
            volumeCap: 120,
            pricePremium: 0.05,
            durationTurns: 48,
          }),
        },
      })
    );
  });

  it("lets the other side accept a buyer-initiated offer", async () => {
    seedPendingAgreement(buyerId, 48);
    const response = await update({ action: "accept", reviewedRevision: 1 }, supplierId);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, status: "active" });
    expect(db.collectionMocks.supplyAgreements.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending", proposedByCorpId: buyerId }),
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "active",
          startsAtTurn: 20,
          durationTurns: 48,
          expiresAtTurn: 68,
        }),
      })
    );
  });

  it("requires a reviewed revision on acceptance", async () => {
    seedPendingAgreement();
    expect((await update({ action: "accept" })).status).toBe(400);
    expect(db.collectionMocks.supplyAgreements.updateOne).not.toHaveBeenCalled();
  });

  it("leaves an amended offer pending when the recipient reviewed an older revision", async () => {
    seedPendingAgreement();
    const agreements = db.collectionMocks.supplyAgreements;
    const pending = await agreements.findOne();
    agreements.findOne.mockResolvedValue({
      ...pending,
      currentOffer: { ...pending.currentOffer, revision: 2, volumeCap: 150 },
      volumeCap: 150,
    });

    expect((await update({ action: "accept", reviewedRevision: 1 })).status).toBe(409);
    expect(agreements.updateOne).not.toHaveBeenCalled();
    expect((await update({ action: "accept", reviewedRevision: 2 })).status).toBe(200);
    expect(agreements.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: "pending", "currentOffer.revision": 2 }),
      expect.objectContaining({ $set: expect.objectContaining({ volumeCap: 150 }) })
    );
  });

  it("does not let the current offer author counter their own offer", async () => {
    seedPendingAgreement(supplierId);
    const response = await update(
      { action: "counter", volumeCap: 120, pricePremium: 0, exclusive: false },
      supplierId
    );
    const body = await response.json();

    expect(response.status).toBe(403);
    expect(body.error).toContain("counterparty");
    expect(db.collectionMocks.supplyAgreements.updateOne).not.toHaveBeenCalled();
  });
});

it("blocks a negotiated supply commitment funded by a new character", async () => {
  const { resolveCorporation } = await import("@/lib/api/corporations/resolveQuery");
  vi.mocked(resolveCorporation).mockResolvedValue({
    ok: true,
    corporation: {
      _id: supplierId,
      ceoId: new ObjectId(),
      ceoType: "character",
      userId: new ObjectId(),
    },
  } as never);
  db.collection("characters").findOne.mockResolvedValue({ createdTurn: 100 });
  db.collection("gameState").findOne.mockResolvedValue({ currentTurn: 147 });
  const { proposeSupplyAgreement } = await import("./supplyAgreements");
  const response = await proposeSupplyAgreement(
    new Request("http://localhost/api/supply", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        priceMode: "indexed",
        buyerCorpId: buyerId.toString(),
        commodity: "freight",
        volumeCap: 100,
        pricePremium: 0,
      }),
    }),
    supplierId.toString()
  );
  expect(response.status).toBe(403);
  expect((await response.json()).error).toContain("48 turns");
  expect(db.collection("supplyAgreements").insertOne).not.toHaveBeenCalled();
});
