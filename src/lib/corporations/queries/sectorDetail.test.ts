import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getCorporationSectorDetail } from "./sectorDetail";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn().mockResolvedValue(null) }));

let db: MockDb;

beforeEach(async () => {
  vi.clearAllMocks();
  db = createMockDb();
  db.collection("exchangeRates").find.mockReturnValue({
    toArray: async () => [{ currencyCode: "USD", rate: 1 }],
  });
  db.collection("corporations");
  db.collection("corporateSectors");

  const { getDb } = await import("@/lib/mongodb");
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
});

describe("getCorporationSectorDetail", () => {
  it.each([false, true])(
    "applies the media and pricing projections with flags set to %s",
    async (enabled) => {
      const corporationId = new ObjectId();
      const sectorId = new ObjectId();
      const editorialStance = { economic: 0.4, social: -0.2 };
      db.collectionMocks.corporations.findOne
        .mockResolvedValueOnce({
          _id: corporationId,
          sequentialId: 6,
          name: "News Corp",
          type: "media",
          countryId: "US",
        })
        .mockResolvedValueOnce({ editorialStance });
      db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
        _id: sectorId,
        corporationId,
        stateId: "CA",
        countryId: "US",
        sectorType: "media",
        revenue: 1_000_000,
      });
      db.collection("gameConfig").findOne.mockResolvedValue({
        explicitPlantCostsEnabled: enabled,
        mediaEditorialEnabled: enabled,
      });

      const response = await getCorporationSectorDetail(
        new Request(`http://localhost/api/corporations/6/sectors/${sectorId}`),
        { params: Promise.resolve({ id: "6", sectorId: sectorId.toHexString() }) }
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(db.collectionMocks.corporateSectors.findOne).toHaveBeenNthCalledWith(
        1,
        { _id: sectorId, corporationId },
        { projection: enabled ? {} : { pricingMode: 0, costPlusCostBasis: 0 } }
      );
      expect(db.collectionMocks.corporations.findOne).toHaveBeenNthCalledWith(
        1,
        { sequentialId: 6 },
        { projection: { editorialStance: 0 } }
      );
      if (enabled) {
        expect(db.collectionMocks.corporations.findOne).toHaveBeenNthCalledWith(
          2,
          { _id: corporationId },
          { projection: { editorialStance: 1 } }
        );
        expect(data.corporation).toMatchObject({ editorialStance, mediaEditorialEnabled: true });
      } else {
        expect(db.collectionMocks.corporations.findOne).toHaveBeenCalledTimes(1);
        expect(data.corporation).not.toHaveProperty("editorialStance");
        expect(data.corporation).not.toHaveProperty("mediaEditorialEnabled");
      }
    }
  );

  it("returns the vehicle industry model on the public sector row", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 6,
      name: "Vehicle Corp",
      type: "manufacturing",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "MI",
      countryId: "US",
      sectorType: "manufacturing",
      strategyId: "standard",
      revenue: 1_000_000,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/6/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "6", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.sector).toMatchObject({
      sectorType: "manufacturing",
      bustingCooldownUntilTurn: null,
    });
    expect(db.collectionMocks.exchangeRates.find).toHaveBeenCalledExactlyOnceWith({});
    expect(db.collectionMocks.sourcingNetworkLoad).toBeUndefined();
  });

  it("includes same-state freight load and supply in the plants sector DTO", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    const ownerUserId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: ownerUserId.toHexString() } as Awaited<
      ReturnType<typeof getAuthUser>
    >);
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      userId: ownerUserId,
      sequentialId: 6,
      name: "Steel Corp",
      type: "manufacturing",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "manufacturing",
      strategyId: "standard",
      revenue: 1_000_000,
      producedUnits: 100,
      soldUnits: 90,
      operatingCapacityUnits: 120,
      capitalStock: 120,
    });
    db.collection("gameConfig").findOne.mockResolvedValue({ marketSystemMode: "plants" });
    db.collection("commodityPrices").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          commodity: "freight",
          globalSupply: 75 * 24,
          globalDemand: 50 * 24,
          stateSupply: { CA: 75 * 24 },
          stateDemand: { CA: 50 * 24 },
        },
      ]),
    });
    db.collection("sourcingNetworkLoad")
      .find()
      .toArray.mockResolvedValue([
        { turn: 42, freightTeuByState: { CA: { bulk: 12 * 24, special: 3 * 24, grid: 0 } } },
      ]);

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/6/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "6", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.commodities.freightState).toEqual({
      mode: "sourcing",
      observedLoad: 15,
      capacity: 75,
      turn: 42,
    });
    expect(db.collectionMocks.sourcingNetworkLoad.find).toHaveBeenCalledWith({});
  });

  it("returns reconciled per-turn funded state and national freight balances on funded worlds", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    const ownerUserId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: ownerUserId.toHexString() } as Awaited<
      ReturnType<typeof getAuthUser>
    >);
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      userId: ownerUserId,
      sequentialId: 6,
      name: "Pacific Hauling",
      type: "logistics",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "logistics",
      strategyId: "standard",
      revenue: 1_000_000,
      producedUnits: 100,
      soldUnits: 100,
      operatingCapacityUnits: 120,
      capitalStock: 120,
    });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 534,
      worldEpochId: "epoch-1",
    });
    db.collection("gameConfig").findOne.mockResolvedValue({
      marketSystemMode: "plants",
      producerMarketLiveFromTurn: 1,
    });
    db.collection("commodityPrices").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          commodity: "freight",
          turn: 534,
          globalSupply: 1_143_741,
          globalDemand: 1_197_371,
          stateSupply: { CA: 108_190.78 },
          stateDemand: { CA: 33_184.59 },
          nationalSupply: { US: 1_143_741 },
          nationalDemand: { US: 1_197_371 },
        },
      ]),
    });
    db.collection("sourcingNetworkLoad")
      .find()
      .toArray.mockResolvedValue([
        { turn: 534, freightTeuByState: { CA: { bulk: 162_286, special: 0, grid: 0 } } },
      ]);
    db.collectionMocks.sourcingNetworkLoad.find.mockClear();

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/6/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "6", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.commodities.freightState).toEqual({
      mode: "funded",
      nationalSource: "modelled",
      turn: 534,
      stateSupply: 4_507.95,
      stateDemand: 1_382.69,
      countryId: "US",
      countrySupply: 47_655.88,
      countryDemand: 49_890.46,
    });
    expect(db.collectionMocks.sourcingNetworkLoad.find).not.toHaveBeenCalled();
  });

  it("lists advertising as an input once the world buys it on the funded turn", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    const ownerUserId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: ownerUserId.toHexString() } as Awaited<
      ReturnType<typeof getAuthUser>
    >);
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      userId: ownerUserId,
      sequentialId: 6,
      name: "Steel Corp",
      type: "manufacturing",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "manufacturing",
      strategyId: "additive_manufacturing",
      revenue: 1_000_000,
    });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      worldEpochId: "epoch-1",
      producerOpening: { worldEpoch: "epoch-1", turn: 10, digest: "d" },
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/6/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "6", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    const commodities = (data.commodities?.demands ?? []).map(
      (d: { commodity: string }) => d.commodity
    );
    expect(commodities).toContain("advertising");
  });

  it("redacts financial details for private corps from public viewers but keeps attack info accessible", async () => {
    const corporationId = new ObjectId();
    const ownerUserId = new ObjectId();
    const sectorId = new ObjectId();

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 7,
      name: "Private Corp",
      userId: ownerUserId,
      isPrivate: true,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/7/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "7", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    // Should return 200 instead of 403, viewer can access the page
    expect(response.status).toBe(200);
    // Financial data should be redacted
    expect(data.sector.revenue).toBeNull();
    expect(data.sector.currentGrowthCost).toBeNull();
    expect(data.sector.workers).toBeNull();
    expect(data.financials).toBeNull();
    expect(data.margins).toBeNull();
    expect(data.ceo).toBeNull();
    // Non-financial fields should still be visible
    expect(data.sector.sectorType).toBe("technology");
    expect(data.sector.stateId).toBe("CA");
    expect(data.isCeo).toBe(false);
    // A non-extraction company viewing a non-extraction sector is not offered Prospect.
    expect(data.corporation.canProspect).toBe(false);
    // The withheld figures are labelled so the client shows "why" rather than a
    // bare ", " that reads as $0. Anonymous viewer of a private corp → signed-out.
    expect(data.financialVisibility).toEqual({ hidden: true, reason: "signed-out" });
  });

  it("shows a private subsidiary's books to the CEO of its controlling parent", async () => {
    const parentId = new ObjectId();
    const subId = new ObjectId();
    const parentCeoUserId = new ObjectId();
    const sectorId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValueOnce({
      userId: parentCeoUserId.toHexString(),
    } as Awaited<ReturnType<typeof getAuthUser>>);

    db.collectionMocks.corporations.findOne.mockImplementation(async (query: { _id?: ObjectId }) =>
      query?._id && query._id.equals(parentId)
        ? { _id: parentId, userId: parentCeoUserId, ceoVacant: false }
        : {
            _id: subId,
            sequentialId: 8,
            name: "Wholly Owned Sub",
            userId: new ObjectId("000000000000000000000000"),
            ceoType: "npp",
            isPrivate: true,
            totalShares: 1_000,
            shareholders: [{ corporationId: parentId, shares: 1_000 }],
            countryId: "US",
            liquidCurrencyCode: "USD",
          }
    );
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: subId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/8/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "8", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.sector.revenue).not.toBeNull();
    expect(data.financialVisibility).toEqual({ hidden: false, reason: "visible" });
  });

  it("fogs live financials for a public corp's sector from a non-insider viewer, but keeps identity/CEO info visible", async () => {
    const corporationId = new ObjectId();
    const ownerUserId = new ObjectId();
    const sectorId = new ObjectId();

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 8,
      name: "Public Corp",
      userId: ownerUserId,
      isPrivate: false,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });
    db.collection("characters");
    db.collectionMocks.characters.findOne.mockResolvedValue({
      _id: ownerUserId,
      name: "CEO Name",
      sequentialId: 1,
      avatarUrl: null,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/8/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "8", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    // Live financials are hidden from a non-insider viewer of a public corp,
    // same as the corp page's financial fog of war.
    expect(data.sector.revenue).toBeNull();
    expect(data.sector.currentGrowthCost).toBeNull();
    expect(data.sector.workers).toBeNull();
    expect(data.financials).toBeNull();
    expect(data.margins).toBeNull();
    // Unlike the private-corp case, identity is not a secret for a public
    // corp, CEO and non-financial sector info stay visible.
    expect(data.ceo).not.toBeNull();
    expect(data.sector.sectorType).toBe("technology");
    expect(data.sector.stateId).toBe("CA");
    // Anonymous device (no session) on a public corp → signed-out, so the UI
    // says "sign in as the owner", not "$0". This is the exact case behind the
    // "my own sector shows dashes" report: the phone was not logged in.
    expect(data.financialVisibility).toEqual({ hidden: true, reason: "signed-out" });
  });

  it("labels a signed-in rival viewing a public corp as public-rival", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    const corporationId = new ObjectId();
    const ownerUserId = new ObjectId();
    const rivalUserId = new ObjectId();
    const sectorId = new ObjectId();

    // A different, non-admin account than the owner.
    vi.mocked(getAuthUser).mockResolvedValueOnce({
      userId: rivalUserId.toHexString(),
      isAdmin: false,
      isModerator: false,
    } as Awaited<ReturnType<typeof getAuthUser>>);

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 10,
      name: "Public Corp",
      userId: ownerUserId,
      isPrivate: false,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });
    db.collection("characters");
    db.collectionMocks.characters.findOne.mockResolvedValue(null);

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/10/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "10", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.financials).toBeNull();
    expect(data.financialVisibility).toEqual({ hidden: true, reason: "public-rival" });
  });

  it("never fogs a sector's financials from an admin, public or private corp", async () => {
    const { getAuthUser } = await import("@/lib/auth");

    for (const isPrivate of [false, true]) {
      const corporationId = new ObjectId();
      const ownerUserId = new ObjectId();
      const adminUserId = new ObjectId();
      const sectorId = new ObjectId();

      // Admin is a DIFFERENT account than the owner, the exemption must come
      // from isAdmin, not from happening to own the corp.
      vi.mocked(getAuthUser).mockResolvedValueOnce({
        userId: adminUserId.toHexString(),
        isAdmin: true,
        isModerator: true,
      } as Awaited<ReturnType<typeof getAuthUser>>);

      db.collectionMocks.corporations.findOne.mockResolvedValue({
        _id: corporationId,
        sequentialId: 11,
        name: isPrivate ? "Private Corp" : "Public Corp",
        userId: ownerUserId,
        isPrivate,
        countryId: "US",
        liquidCurrencyCode: "USD",
      });
      db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
        _id: sectorId,
        corporationId,
        stateId: "CA",
        countryId: "US",
        sectorType: "technology",
        revenue: 1_000_000,
      });
      db.collection("characters");
      db.collectionMocks.characters.findOne.mockResolvedValue(null);

      const response = await getCorporationSectorDetail(
        new Request(`http://localhost/api/corporations/11/sectors/${sectorId.toHexString()}`),
        { params: Promise.resolve({ id: "11", sectorId: sectorId.toHexString() }) }
      );
      const data = await response.json();

      expect(response.status).toBe(200);
      expect(data.sector.revenue, `isPrivate=${isPrivate}`).not.toBeNull();
      expect(data.financials, `isPrivate=${isPrivate}`).not.toBeNull();
      // Figures an outsider would not get are labelled as an admin view.
      expect(data.financialVisibility, `isPrivate=${isPrivate}`).toEqual({
        hidden: false,
        reason: "visible",
        adminView: true,
      });
    }
  });

  it("withholds market actions while corporation actions are paused", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    const corporationId = new ObjectId();
    const viewerId = new ObjectId();
    const viewerCorporationId = new ObjectId();
    const sectorId = new ObjectId();
    const characterId = new ObjectId();
    vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: viewerId.toHexString() } as Awaited<
      ReturnType<typeof getAuthUser>
    >);
    db.collectionMocks.corporations.findOne.mockImplementation(async (query) =>
      query.ceoId
        ? {
            _id: viewerCorporationId,
            userId: viewerId,
            liquidCapital: 1000000,
            countryId: "US",
            liquidCurrencyCode: "USD",
          }
        : {
            _id: corporationId,
            name: "Test corporation",
            countryId: "US",
            liquidCurrencyCode: "USD",
          }
    );
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1000000,
      forSale: { priceAnchor: 100, npvAnchor: 125, listedAt: new Date(0) },
    });
    db.collection("characters");
    db.collectionMocks.characters.findOne.mockResolvedValue({ _id: characterId, userId: viewerId });
    db.collection("gameState");
    db.collectionMocks.gameState.findOne.mockResolvedValue({
      _id: "current",
      corporationActionsPaused: true,
    });
    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/9/sectors/${sectorId}`),
      { params: Promise.resolve({ id: "9", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.attackInfo).toBeNull();
    expect(data.forSaleInfo.eligible).toBe(false);
  });

  it("does not grant a vacant CEO seat's management capability", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    const corporationId = new ObjectId();
    const viewerId = new ObjectId();
    const sectorId = new ObjectId();
    vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: viewerId.toHexString() } as Awaited<
      ReturnType<typeof getAuthUser>
    >);
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      name: "Test corporation",
      userId: viewerId,
      ceoVacant: true,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1000000,
    });
    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/9/sectors/${sectorId}`),
      { params: Promise.resolve({ id: "9", sectorId: sectorId.toHexString() }) }
    );
    expect(response.status).toBe(200);
    expect((await response.json()).isCeo).toBe(false);
  });

  it("does not fog a public corp's sector financials for its own CEO", async () => {
    const { getAuthUser } = await import("@/lib/auth");
    const corporationId = new ObjectId();
    const ownerUserId = new ObjectId();
    const sectorId = new ObjectId();
    const unionId = new ObjectId();

    vi.mocked(getAuthUser).mockResolvedValueOnce({
      userId: ownerUserId.toHexString(),
      isAdmin: false,
      isModerator: false,
    } as Awaited<ReturnType<typeof getAuthUser>>);

    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 9,
      name: "Public Corp",
      userId: ownerUserId,
      isPrivate: false,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });
    db.collection("unions");
    db.collectionMocks.unions.findOne.mockResolvedValue({
      _id: unionId,
      name: "United Steelworkers",
      ownerId: null,
      demandedWageLevel: 1.3,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/9/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "9", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data.isCeo).toBe(true);
    // The CEO sees their own live sector financials, not the fogged view.
    expect(data.sector.revenue).not.toBeNull();
    expect(data.financials).not.toBeNull();
    expect(data.financialVisibility).toEqual({ hidden: false, reason: "visible" });
    // Workforce identity is present even before a president takes office, but
    // a vacant union's dormant demand must not become an active CEO-facing one.
    expect(data.sector.unionId).toBe(unionId.toHexString());
    expect(data.sector.unionName).toBe("United Steelworkers");
    expect(data.sector.unionWageDemand).toBeNull();
  });
  it.each([
    ["a sibling character on the CEO's account", false],
    ["the CEO character", true],
  ])("sector financials for %s of a public corp", async (_label, asCeo) => {
    const { getAuthUser } = await import("@/lib/auth");
    const corporationId = new ObjectId();
    const ownerUserId = new ObjectId();
    const ceoCharacterId = new ObjectId();
    const siblingCharacterId = new ObjectId();
    const sectorId = new ObjectId();
    vi.mocked(getAuthUser).mockResolvedValueOnce({
      userId: ownerUserId.toHexString(),
      activeCharacterId: (asCeo ? ceoCharacterId : siblingCharacterId).toHexString(),
      isAdmin: false,
      isModerator: false,
    } as Awaited<ReturnType<typeof getAuthUser>>);
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 10,
      name: "Public Corp",
      userId: ownerUserId,
      ceoId: ceoCharacterId,
      isPrivate: false,
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "technology",
      revenue: 1_000_000,
    });
    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/10/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "10", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.isCeo).toBe(asCeo);
    if (asCeo) {
      expect(data.sector.revenue).not.toBeNull();
      expect(data.financials).not.toBeNull();
    } else {
      expect(data.sector.revenue).toBeNull();
      expect(data.financials).toBeNull();
      expect(data.margins).toBeNull();
      expect(data.financialVisibility.hidden).toBe(true);
    }
  });
  it.each([0, 100, 200])(
    "uses the saved internal price in the header and plants statement, income %s",
    async (income) => {
      const corporationId = new ObjectId();
      const sectorId = new ObjectId();
      const owner = new ObjectId();
      const { getAuthUser } = await import("@/lib/auth");
      vi.mocked(getAuthUser).mockResolvedValueOnce({ userId: owner.toString() } as Awaited<
        ReturnType<typeof getAuthUser>
      >);
      db.collectionMocks.corporations.findOne.mockResolvedValue({
        _id: corporationId,
        userId: owner,
        sequentialId: 6,
        name: "Supplier",
        type: "manufacturing",
        countryId: "US",
        liquidCurrencyCode: "USD",
      });
      db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
        _id: sectorId,
        corporationId,
        stateId: "CA",
        countryId: "US",
        sectorType: "manufacturing",
        strategyId: "standard",
        revenue: 1000,
        realizedRevenue: 0,
        capitalStock: 10,
        producedUnits: 240,
        soldUnits: 0,
        currentGrowthCost: 0,
        plantsPnl: {
          source: "funded",
          turn: 12,
          revenue: 0,
          totalCost: 2400,
          profit: -2400,
          internalSupplyIncome: income * 24,
        },
        producerSettlement: {
          turn: 12,
          producedUnits: 10,
          soldUnits: 0,
          inputsConsumed: 60,
          labourPaid: 20,
          otherOperatingPaid: 20,
          products: [
            {
              commodity: "steel",
              producedUnits: 10,
              internalDeliveredUnits: 10,
              askingUnitPrice: 20,
            },
          ],
        },
      });
      db.collection("gameConfig").findOne.mockResolvedValue({ marketSystemMode: "plants" });
      const response = await getCorporationSectorDetail(
        new Request(`http://localhost/api/corporations/6/sectors/${sectorId}`),
        { params: Promise.resolve({ id: "6", sectorId: sectorId.toString() }) }
      );
      const data = await response.json();
      expect(response.status).toBe(200);
      const header = data.financials.siteStatement;
      const panel = data.plants.pnl.statement;
      expect(header).toEqual(panel);
      expect(header).toMatchObject({
        turn: 12,
        revenue: income * 24,
        totalCost: 2400,
        profit: (income - 100) * 24,
      });
      expect(data.plants.pnl.revenueAnchor).toBe(header.revenue);
      expect(data.plants.pnl.profitAnchor).toBe(header.profit);
      expect(data.plants.truth.fillAdjustedMarginPct).toBe(header.netMarginPct);
      const pnl = data.plants.pnl;
      expect(
        pnl.revenueAnchor -
          pnl.inputsAnchor -
          pnl.labourAnchor -
          pnl.upkeepAnchor -
          pnl.complianceAnchor -
          pnl.otherOperatingAnchor -
          pnl.growthAndBuildAnchor
      ).toBeCloseTo(pnl.profitAnchor);
    }
  );
});

describe("getCorporationSectorDetail with a euro-country sibling", () => {
  it("loads when the owner also runs a sector stored in an era-blind host currency", async () => {
    // A US corp's French sector is stored in the host's era-blind currency,
    // which has no live quote. Every page of that corp apportions costs across
    // all its sectors, so each one has to read that sibling at the era rate.
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentYear: 2027,
      preset: "2027-default",
    });
    db.collection("exchangeRates").find.mockReturnValue({
      toArray: async () => [
        { currencyCode: "USD", rate: 1 },
        { currencyCode: "EUR", rate: 0.9 },
      ],
    });
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 7,
      name: "Overseas Corp",
      type: "manufacturing",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    const homeSector = {
      _id: sectorId,
      corporationId,
      stateId: "MI",
      countryId: "US",
      sectorType: "manufacturing",
      strategyId: "standard",
      revenue: 1_000_000,
    };
    const frenchSector = {
      _id: new ObjectId(),
      corporationId,
      stateId: "FR-IDF",
      countryId: "FR",
      sectorType: "manufacturing",
      strategyId: "standard",
      revenue: 2_000_000,
    };
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(homeSector);
    db.collectionMocks.corporateSectors.find.mockReturnValue({
      project: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      toArray: vi.fn().mockResolvedValue([homeSector, frenchSector]),
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/7/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "7", sectorId: sectorId.toHexString() }) }
    );

    expect(response.status).toBe(200);
  });

  it("parallelizes independent queries and avoids duplicate gameConfig reads", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();

    let resolveCorp!: (value: unknown) => void;
    let gameConfigStartedDuringCorpLookup = false;
    db.collectionMocks.corporations.findOne.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCorp = resolve;
        })
    );
    db.collection("gameConfig").findOne.mockImplementation(async () => {
      gameConfigStartedDuringCorpLookup = true;
      return { marketSystemMode: "plants", prospectingEnabled: true };
    });

    let resolveState!: (value: unknown) => void;
    let independentContextQueriesStartedWhileStatePending = false;
    db.collection("states").findOne.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveState = resolve;
        })
    );
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "manufacturing",
      strategyId: "standard",
      revenue: 1_000_000,
    });

    const responsePromise = getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/7/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "7", sectorId: sectorId.toHexString() }) }
    );

    await vi.waitFor(() => expect(resolveCorp).toBeTypeOf("function"));
    expect(gameConfigStartedDuringCorpLookup).toBe(true);
    resolveCorp({
      _id: corporationId,
      sequentialId: 7,
      name: "Parallel Corp",
      type: "manufacturing",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });

    await vi.waitFor(() => expect(resolveState).toBeTypeOf("function"));
    independentContextQueriesStartedWhileStatePending =
      db.collection("commodityPrices").find.mock.calls.length > 0 &&
      db.collection("tariffs").find.mock.calls.length > 0 &&
      db.collection("gameState").findOne.mock.calls.length > 0;
    expect(independentContextQueriesStartedWhileStatePending).toBe(true);
    resolveState({ _id: "CA", countryId: "US", name: "California" });

    const response = await responsePromise;
    expect(response.status).toBe(200);
    // Stage 1 gameConfig read is reused across extraction & payload without duplicate lookups.
    const gameConfigCalls = db.collection("gameConfig").findOne.mock.calls as Array<
      [unknown, { projection?: Record<string, unknown> }?]
    >;
    expect(
      gameConfigCalls.some(
        ([, opts]) =>
          opts?.projection &&
          "prospectingEnabled" in opts.projection &&
          Object.keys(opts.projection).length === 1
      )
    ).toBe(false);
    expect(
      gameConfigCalls.some(
        ([, opts]) =>
          opts?.projection &&
          "extractionOutputScaleEnabled" in opts.projection &&
          !("marketGovernorCap" in opts.projection)
      )
    ).toBe(false);
  });

  it("exposes pricing asks, mode, and pricingProtectedUntilTurn to a directing parent CEO on funded worlds", async () => {
    const parentId = new ObjectId();
    const subId = new ObjectId();
    const parentCeoUserId = new ObjectId();
    const sectorId = new ObjectId();
    const { getAuthUser } = await import("@/lib/auth");
    vi.mocked(getAuthUser).mockResolvedValueOnce({
      userId: parentCeoUserId.toHexString(),
    } as Awaited<ReturnType<typeof getAuthUser>>);

    db.collectionMocks.corporations.findOne.mockImplementation(async (query: { _id?: ObjectId }) =>
      query?._id && query._id.equals(parentId)
        ? {
            _id: parentId,
            sequentialId: 1,
            name: "Parent Corp",
            userId: parentCeoUserId,
            ceoVacant: false,
          }
        : {
            _id: subId,
            sequentialId: 2,
            name: "Managed Sub",
            userId: new ObjectId("000000000000000000000000"),
            ceoType: "npp",
            subsidiaryFormalizedAtTurn: 50,
            totalShares: 1_000,
            shareholders: [{ corporationId: parentId, shares: 1_000 }],
            countryId: "US",
            liquidCurrencyCode: "USD",
          }
    );
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue({
      _id: sectorId,
      corporationId: subId,
      stateId: "WY",
      countryId: "US",
      sectorType: "real_estate",
      revenue: 1_000_000,
      pricingMode: "costPlus",
      pricingPosture: 0,
      parentDirectedPricing: {
        byCorporationId: parentId,
        byUserId: parentCeoUserId,
        pricingMode: "market",
        pricingPosture: 0,
        atTurn: 968,
        untilTurn: 1016,
      },
      producerSettlement: {
        turn: 968,
        producedUnits: 100,
        offeredUnits: 100,
        soldUnits: 100,
        inputsConsumed: 50_000,
        labourPaid: 50_000,
        products: [
          {
            commodity: "real_estate_services",
            book: "state:WY",
            producedUnits: 100,
            offeredUnits: 100,
            soldUnits: 100,
            revenue: 120_000,
            askingUnitPrice: 1200,
          },
        ],
      },
    });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 968,
      worldEpochId: "epoch-1",
    });
    db.collection("gameConfig").findOne.mockResolvedValue({
      marketSystemMode: "plants",
      explicitPlantCostsEnabled: false,
      producerMarketLiveFromTurn: 1,
    });

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/2/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "2", sectorId: sectorId.toHexString() }) }
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(db.collectionMocks.corporateSectors.findOne).toHaveBeenNthCalledWith(
      1,
      { _id: sectorId, corporationId: subId },
      { projection: {} }
    );
    expect(data.parentDirection).toMatchObject({
      parentName: "Parent Corp",
      pricingProtectedUntilTurn: 1016,
    });
    expect(data.pricing.pricingMode).toBe("costPlus");
    expect(data.pricing.asks).toHaveLength(1);
    expect(data.pricing.asks[0].askingUnitPrice).toBe(1200);
  });

  it("returns 404 when the sector is missing", async () => {
    const corporationId = new ObjectId();
    const sectorId = new ObjectId();
    db.collectionMocks.corporations.findOne.mockResolvedValue({
      _id: corporationId,
      sequentialId: 7,
      name: "Missing Sector Corp",
      type: "manufacturing",
      countryId: "US",
    });
    db.collectionMocks.corporateSectors.findOne.mockResolvedValue(null);

    const response = await getCorporationSectorDetail(
      new Request(`http://localhost/api/corporations/7/sectors/${sectorId.toHexString()}`),
      { params: Promise.resolve({ id: "7", sectorId: sectorId.toHexString() }) }
    );
    expect(response.status).toBe(404);
  });
});
