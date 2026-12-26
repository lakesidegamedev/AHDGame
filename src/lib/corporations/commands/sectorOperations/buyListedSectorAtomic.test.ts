import { buildSectorForSaleInfo } from "@/lib/corporations/queries/sectorDetailSections";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { emitTxStrict } from "@/lib/financialTxLog/emit";
import { deliveredFraction, queueUndeliveredCost } from "@/lib/corporations/buildDelivery";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { buyListedSector } from "./buyListedSector";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { getDb } from "@/lib/mongodb";
import { npcSectorSellerAccepts, quoteNpcSectorOffer } from "./npcSectorOfferQuote";
vi.mock("./npcSectorOfferQuote", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./npcSectorOfferQuote")>()),
  quoteNpcSectorOffer: vi.fn(),
  npcSectorSellerAccepts: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/banking/constructionSale", () => ({ buySecuredConstructionProperty: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: vi.fn().mockResolvedValue({ ok: true, user: { userId: "buyer" } }),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));
vi.mock("@/lib/api/corporations/resolveQuery", () => ({
  resolveCorporation: async (db: Awaited<ReturnType<typeof getDb>>, id: string) => ({
    ok: true,
    corporation: await db.collection("corporations").findOne({ _id: new ObjectId(id) }),
  }),
}));
vi.mock("./turnGuard", () => ({ rejectWhileTurnProcessing: async () => null }));
vi.mock("@/lib/economy/queries/privateEnterpriseGate", () => ({
  isPrivateEnterpriseBlocked: async () => false,
}));
vi.mock("@/lib/corporations/commands/acquisitions/controllerTransferBarrier", () => ({
  controllerTransferBarrierError: async () => null,
}));
vi.mock("@/lib/corporations/brandFacilityLoss", () => ({
  applyBrandFacilityLoss: async () => undefined,
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: async () => "plants",
  marketAtLeast: () => true,
}));
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  getCorpFxRate: async () => 1,
  getSectorHostFxRate: async () => 1,
}));
vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: async () => undefined,
  emitTxStrict: vi.fn(),
}));
vi.mock("@/lib/corporations/economicActionLog", () => ({
  logEconomicAction: async () => undefined,
}));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
}));
function fixture(merge: boolean) {
  const { db, memory } = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(db);
  const buyerId = new ObjectId(),
    sellerId = new ObjectId(),
    sourceId = new ObjectId(),
    survivorId = new ObjectId();
  memory.seed("gameState", [
    { _id: "current", currentTurn: 10, worldEpochId: "test", isProcessing: false },
  ]);
  memory.seed("corporations", [
    {
      _id: buyerId,
      name: "Buyer",
      userId: "buyer",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 5000,
    },
    {
      _id: sellerId,
      name: "Seller",
      userId: "seller",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 1000,
    },
  ]);
  const base = {
    stateId: "TX",
    countryId: "US",
    sectorType: "agriculture",
    strategyId: "traditional",
    revenue: 1000,
    workers: 5,
    profitMargin: 20,
    plantCount: 1,
    capitalStock: 100,
    capacityBookAnchor: 3000,
    inventoryUnits: { food: 10 },
    inventoryValueAnchor: 50,
  };
  const source = {
    ...base,
    _id: sourceId,
    corporationId: sellerId,
    forSale: { priceAnchor: 1000 },
    buildQueue: [
      { id: "paid-order", unitsOrdered: 100, costPaidAnchor: 2000, startTurn: 9, onlineTurn: 12 },
    ],
    constructionInProgressAnchor: 2000,
  };
  memory.seed("corporateSectors", [
    source,
    ...(merge
      ? [
          {
            ...base,
            _id: survivorId,
            corporationId: buyerId,
            buildQueue: [],
            constructionInProgressAnchor: 0,
          },
        ]
      : []),
  ]);
  memory.seed("states", [{ _id: "TX", countryId: "US", name: "Texas" }]);
  const buy = (expectedPriceAnchor?: number, expectedConversion?: unknown, npcOffer?: unknown) =>
    buyListedSector(
      new Request("http://localhost/sector/buy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buyerCorporationId: String(buyerId),
          expectedPriceAnchor,
          expectedConversion,
          npcOffer,
        }),
      }),
      { params: Promise.resolve({ id: String(sellerId), sectorId: String(sourceId) }) }
    );
  return { db, memory, buyerId, sellerId, sourceId, survivorId, buy };
}
describe("atomic acquisition of settled property", () => {
  beforeEach(() => vi.clearAllMocks());
  it.each([false, true])(
    "charges the quoted conversion only to the buyer and preserves output (paused=%s)",
    async (mothballed) => {
      const controls = {
        productionPolicyLevel: -8,
        negativeProductionSustainedTurns: 4,
        mothballed,
        activeCapacityPercent: mothballed ? 0 : 60,
      };
      const f = fixture(true);
      const sites = f.memory.collection("corporateSectors");
      const corps = f.memory.collection("corporations");
      await sites.updateOne(
        { _id: f.sourceId },
        {
          $set: {
            sectorType: "manufacturing",
            strategyId: "standard",
            productionPolicyLevel: 12,
            activeCapacityPercent: 100,
          },
        }
      );
      await sites.updateOne(
        { _id: f.survivorId },
        { $set: { sectorType: "manufacturing", strategyId: "heavy_metals", ...controls } }
      );
      const sector = await f.db
        .collection<CorporateSector>("corporateSectors")
        .findOne({ _id: f.sourceId });
      const buyer = await f.db.collection<Corporation>("corporations").findOne({ _id: f.buyerId });
      const info = await buildSectorForSaleInfo(f.db, {
        sector: sector!,
        viewerCorporation: buyer,
        isCeo: false,
        viewerCorpFxRate: 1,
        sellerCurrency: "USD",
      });
      expect(info?.eligible).toBe(true);
      const conversion = info!.conversion!;
      expect(conversion.terms.costLocal).toBeGreaterThan(0);
      expect(info!.priceInViewerCapital).toBe(
        conversion.purchaseLocal + conversion.terms.costLocal
      );
      const confirmation = { ...conversion.terms, totalLocal: info!.priceInViewerCapital };
      expect((await f.buy(1000)).status).toBe(409);
      expect((await f.buy(1000, { ...confirmation, costLocal: 1 })).status).toBe(409);
      expect((await f.buy(1000, { ...confirmation, totalLocal: 1 })).status).toBe(409);
      expect(corps.docs.map((c) => c.liquidCapital)).toEqual([5000, 1000]);
      const response = await f.buy(1000, confirmation);
      expect(await response.json()).toMatchObject({
        success: true,
        priceInBuyerCapital: confirmation.totalLocal,
        conversionLocal: confirmation.costLocal,
      });
      expect(corps.docs.map((c) => c.liquidCapital)).toEqual([
        5000 - confirmation.totalLocal,
        2000,
      ]);
      expect(emitTxStrict).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ amount: -confirmation.costLocal, type: "corp_sector_retool" }),
        expect.anything()
      );
      expect(sites.docs).toHaveLength(1);
      expect(sites.docs[0].capitalStock).toBe(100);
      const orders = sites.docs[0].buildQueue as SectorBuildOrder[];
      expect(orders).toHaveLength(2);
      const incoming = orders.find((order) => order.costPaidAnchor === 0)!;
      expect(incoming.unitsOrdered).toBeGreaterThan(0);
      expect(deliveredFraction(incoming, 10)).toBe(0);
      expect(deliveredFraction(incoming, 11)).toBeCloseTo(1 / confirmation.turns);
      expect(deliveredFraction(incoming, 10 + confirmation.turns)).toBe(1);
      expect(incoming).toMatchObject({
        startTurn: 10,
        onlineTurn: 10 + confirmation.turns,
        deliveryBaseFraction: 0,
      });
      expect(orders.find((order) => order.costPaidAnchor === 2000)).toBeDefined();
      expect(sites.docs[0]).toMatchObject({
        strategyId: "heavy_metals",
        ...controls,
        transitionCooldownUntilTurn: 22,
        capacityBookAnchor: 6000,
      });
    }
  );

  it("refuses a sibling character on the buying CEO's account", async () => {
    const f = fixture(false);
    await f.memory
      .collection("corporations")
      .updateOne({ _id: f.buyerId }, { $set: { ceoId: new ObjectId(), ceoType: "player" } });
    vi.mocked(requireBasicAuth).mockResolvedValueOnce({
      ok: true,
      user: { userId: "buyer", activeCharacterId: new ObjectId().toHexString() },
    } as never);

    expect((await f.buy()).status).toBe(403);
    expect(f.memory.collection("corporations").docs.map((corp) => corp.liquidCapital)).toEqual([
      5000, 1000,
    ]);
    expect(f.memory.collection("corporateSectors").docs[0].corporationId).toEqual(f.sellerId);
  });

  it.each([false, true])(
    "blocks related custom %s secured sales before value moves",
    async (secured) => {
      const f = fixture(false);
      await f.memory
        .collection("corporations")
        .updateOne({ _id: f.sellerId }, { $set: { userId: "buyer" } });
      await f.memory.collection("corporateSectors").updateOne(
        { _id: f.sourceId },
        {
          $set: {
            forSale: { priceAnchor: 500, suggestedPriceAnchor: 1000 },
            ...(secured ? { constructionFinancing: { loanFunded: true, status: "building" } } : {}),
          },
        }
      );
      expect((await f.buy(1000)).status).toBe(409);
      expect((await f.buy(500)).status).toBe(403);
      expect(
        (await f.memory.collection("corporations").findOne({ _id: f.buyerId }))?.liquidCapital
      ).toBe(5000);
      const { buySecuredConstructionProperty } = await import("@/lib/banking/constructionSale");
      expect(buySecuredConstructionProperty).not.toHaveBeenCalled();
    }
  );
  it.each([false, true])(
    "allows related sales at the suggested price, secured=%s",
    async (secured) => {
      const f = fixture(false);
      await f.memory
        .collection("corporations")
        .updateOne({ _id: f.sellerId }, { $set: { userId: "buyer" } });
      await f.memory.collection("corporateSectors").updateOne(
        { _id: f.sourceId },
        {
          $set: {
            forSale: { priceAnchor: 1000, suggestedPriceAnchor: 1000 },
            ...(secured
              ? { constructionFinancing: { loanFunded: true, status: "building", currency: "USD" } }
              : {}),
          },
        }
      );
      const { buySecuredConstructionProperty } = await import("@/lib/banking/constructionSale");
      if (secured)
        vi.mocked(buySecuredConstructionProperty).mockResolvedValueOnce({
          ok: true,
          quote: {
            priceAnchor: 1000,
            buyerCostLocal: 1000,
            ownerProceeds: 0,
            buyerCurrency: "USD",
            principalRepaid: 1000,
          },
        } as never);
      expect((await f.buy(1000)).status).toBe(200);
      if (secured) expect(buySecuredConstructionProperty).toHaveBeenCalledOnce();
    }
  );
  it("allows unrelated discounted purchase", async () => {
    const f = fixture(false);
    await f.memory
      .collection("corporateSectors")
      .updateOne(
        { _id: f.sourceId },
        { $set: { forSale: { priceAnchor: 500, suggestedPriceAnchor: 1000 } } }
      );
    expect((await f.buy()).status).toBe(409);
    expect((await f.buy(1000)).status).toBe(409);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: f.buyerId }))?.liquidCapital
    ).toBe(5000);
    expect((await f.buy(500)).status).toBe(200);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: f.buyerId }))?.liquidCapital
    ).toBe(4500);
  });
  it("allows an authorized secured retry even if the parties are now related", async () => {
    const f = fixture(false);
    await f.memory
      .collection("corporations")
      .updateOne({ _id: f.sellerId }, { $set: { userId: "buyer" } });
    await f.memory.collection("corporateSectors").updateOne(
      { _id: f.sourceId },
      {
        $set: {
          forSale: { priceAnchor: 500, suggestedPriceAnchor: 1000 },
          constructionFinancing: {
            loanFunded: true,
            status: "building",
            currency: "USD",
            borrowerId: String(f.sellerId),
            sale: { buyerId: String(f.buyerId) },
          },
        },
      }
    );
    const { buySecuredConstructionProperty } = await import("@/lib/banking/constructionSale");
    vi.mocked(buySecuredConstructionProperty).mockResolvedValueOnce({
      ok: true,
      quote: {
        priceAnchor: 500,
        buyerCostLocal: 500,
        ownerProceeds: 0,
        buyerCurrency: "USD",
        principalRepaid: 500,
      },
    } as never);
    expect((await f.buy()).status).toBe(200);
    expect(buySecuredConstructionProperty).toHaveBeenCalledOnce();
  });
  it("restores cash, inventory and paid construction when source deletion fails after merge", async () => {
    const f = fixture(true);
    const sectors = f.memory.collection("corporateSectors");
    vi.spyOn(sectors, "deleteOne").mockRejectedValueOnce(new Error("interrupted source deletion"));
    expect((await f.buy()).status).toBe(500);
    expect(sectors.docs).toHaveLength(2);
    expect((await sectors.findOne({ _id: f.survivorId }))?.capitalStock).toBe(100);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: f.buyerId }))?.liquidCapital
    ).toBe(5000);
    expect((await f.buy()).status).toBe(200);
    expect(sectors.docs).toHaveLength(1);
    expect(sectors.docs[0]).toMatchObject({
      capitalStock: 200,
      inventoryUnits: { food: 20 },
      inventoryValueAnchor: 100,
    });
    expect(sectors.docs[0].buildQueue as unknown[]).toHaveLength(1);
    expect(queueUndeliveredCost(sectors.docs[0].buildQueue as SectorBuildOrder[], 10)).toBe(2000);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: f.buyerId }))?.liquidCapital
    ).toBe(4000);
    expect(
      (await f.memory.collection("corporations").findOne({ _id: f.sellerId }))?.liquidCapital
    ).toBe(2000);
  });
  it("overlapping purchases deliver property and charge once", async () => {
    const f = fixture(false);
    const results = await Promise.all([f.buy(), f.buy()]);
    expect(results.filter((response) => response.status === 200)).toHaveLength(1);
    expect(f.memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      4000, 2000,
    ]);
    expect(f.memory.collection("corporateSectors").docs[0].corporationId).toEqual(f.buyerId);
    expect(f.memory.collection("corporateSectors").docs[0].buildQueue as unknown[]).toHaveLength(1);
  });
  it("refuses acquisition while a frozen turn is awaiting recovery", async () => {
    const f = fixture(false);
    await f.memory
      .collection("gameState")
      .updateOne(
        { _id: "current" },
        { $set: { isProcessing: true, processingAbandonedAt: new Date(0) } }
      );
    expect((await f.buy()).status).toBe(409);
    expect(f.memory.collection("corporations").docs.map((row) => row.liquidCapital)).toEqual([
      5000, 1000,
    ]);
  });
});

describe("direct offers for an unlisted non-player site", () => {
  const quote = {
    basePriceAnchor: 1_000,
    priceAnchor: 1_200,
    premiumPercent: 20,
    acceptancePercent: 65,
    quotedTurn: 10,
    worldEpoch: "test",
    listing: {
      listedAt: new Date(),
      priceAnchor: 1_200,
      npvAnchor: 1_000,
      suggestedPriceAnchor: 1_000,
    },
  };
  const confirmation = {
    premiumPercent: 20,
    quotedTurn: 10,
    worldEpoch: "test",
    totalLocal: 1_200,
  };

  async function unlistedSite() {
    const f = fixture(false);
    await f.memory
      .collection("corporateSectors")
      .updateOne({ _id: f.sourceId }, { $unset: { forSale: "" } });
    return f;
  }

  it("settles an accepted offer at the quoted premium without creating a listing", async () => {
    const f = await unlistedSite();
    vi.mocked(quoteNpcSectorOffer).mockResolvedValueOnce(quote);
    vi.mocked(npcSectorSellerAccepts).mockReturnValueOnce(true);

    const response = await f.buy(quote.priceAnchor, undefined, confirmation);

    expect(response.status, await response.clone().text()).toBe(200);
    expect(f.memory.collection("corporations").docs.map((corp) => corp.liquidCapital)).toEqual([
      3_800, 2_200,
    ]);
    expect(f.memory.collection("corporateSectors").docs[0].corporationId).toEqual(f.buyerId);
    expect(f.memory.collection("corporateSectors").docs[0].forSale).toBeUndefined();
  });

  it("charges nothing for a declined offer or a stale quote", async () => {
    const f = await unlistedSite();
    vi.mocked(quoteNpcSectorOffer).mockResolvedValueOnce(quote).mockResolvedValueOnce(quote);
    vi.mocked(npcSectorSellerAccepts).mockReturnValueOnce(false);

    const declined = await f.buy(quote.priceAnchor, undefined, confirmation);
    const stale = await f.buy(quote.priceAnchor, undefined, { ...confirmation, quotedTurn: 9 });

    await expect(declined.json()).resolves.toMatchObject({
      error: "The company declined your offer. Your company was not charged.",
    });
    expect(stale.status).toBe(409);
    expect(f.memory.collection("corporations").docs.map((corp) => corp.liquidCapital)).toEqual([
      5_000, 1_000,
    ]);
    expect(f.memory.collection("corporateSectors").docs[0].corporationId).toEqual(f.sellerId);
    expect(f.memory.collection("corporateSectors").docs[0].forSale).toBeUndefined();
  });
});
