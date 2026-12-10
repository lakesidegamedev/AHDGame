/**
 * End-to-end subsidiary resale flow: parent proposes selling a formalized
 * subsidiary to an active player-run corporation, buyer chooses to keep it as
 * a subsidiary or merge it on accept, proceeds pay the parent (and minority
 * holders pro rata), and old-parent management fields are cleared on handover.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { AcquisitionOffer } from "@/lib/db/types/acquisitionOffer";

vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
vi.mock("@/lib/currency/featureFlag", () => ({ isForexEnabled: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/currency/corporationCapital")>();
  return {
    ...mod,
    loadFxRatesByCurrency: vi.fn().mockResolvedValue(new Map()),
    getCorpFxRate: vi.fn().mockResolvedValue(1),
  };
});
vi.mock("@/lib/financialTxLog/emit", () => ({ emitTx: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn().mockResolvedValue({ ok: true }),
  acquisitionsBarredByDivestiture: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/corporations/mergerReview/lifecycle", () => ({
  attachMergerRemedy: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/corporations/cleanupShareMarketActivity", () => ({
  cleanupShareMarketActivityForCorporations: vi.fn().mockResolvedValue({}),
  cleanupShareMarketActivityForCorporationTargets: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/lib/bonds/sectorExitBasis", () => ({
  sectorExitValueAnchor: vi.fn().mockReturnValue(0),
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("baseline"),
  marketAtLeast: vi.fn().mockReturnValue(false),
}));
vi.mock("@/lib/gameState", () => ({
  getGameState: vi.fn().mockResolvedValue({ currentYear: 1950 }),
}));
vi.mock("@/lib/currency/gdpAnchorRate", () => ({
  loadWorldEraUnitScale: vi.fn().mockResolvedValue(1),
}));

import { proposeSubsidiarySaleOffer, quoteSubsidiarySaleFloor } from "./subsidiarySaleOffer";
import {
  acceptAcquisitionOffer,
  listDealsForCorp,
  listPendingSubsidiarySalesForParent,
} from "./acquisitionOffers";
import { createNotification } from "@/lib/notifications";

const TURN = 200;

interface SaleWorld {
  memory: InMemoryDb;
  db: Db;
  sellerId: ObjectId;
  subId: ObjectId;
  buyerId: ObjectId;
  minorityCharId: ObjectId;
  sellerUserId: ObjectId;
  buyerUserId: ObjectId;
  sellerCeoId: ObjectId;
  buyerCeoId: ObjectId;
}

function buildSaleWorld(opts?: {
  parentShares?: number;
  minorityShares?: number;
  subCash?: number;
  buyerCash?: number;
  buyerCeoType?: "character" | "npp";
  buyerFormalized?: boolean;
  subFormalized?: boolean;
  activeTransition?: boolean;
}): SaleWorld {
  const memory = createInMemoryDb();
  const sellerId = new ObjectId();
  const subId = new ObjectId();
  const buyerId = new ObjectId();
  const minorityCharId = new ObjectId();
  const sellerUserId = new ObjectId();
  const buyerUserId = new ObjectId();
  const sellerCeoId = new ObjectId();
  const buyerCeoId = new ObjectId();

  const parentShares = opts?.parentShares ?? 10_000;
  const minorityShares = opts?.minorityShares ?? 0;
  const totalShares = parentShares + minorityShares;

  memory.seed("gameState", [{ _id: "current", currentTurn: TURN }]);
  memory.seed("characters", [
    {
      _id: sellerCeoId,
      userId: sellerUserId,
      name: "Seller CEO",
      countryId: "US",
      createdAtTurn: 1,
      cashOnHand: 0,
    },
    {
      _id: buyerCeoId,
      userId: buyerUserId,
      name: "Buyer CEO",
      countryId: "US",
      createdAtTurn: 1,
      cashOnHand: 0,
    },
    {
      _id: minorityCharId,
      userId: new ObjectId(),
      name: "Minority Holder",
      countryId: "US",
      createdAtTurn: 1,
      cashOnHand: 0,
    },
  ]);
  memory.seed("corporations", [
    {
      _id: sellerId,
      name: "Parent Corp",
      countryId: "US",
      userId: sellerUserId,
      ceoId: sellerCeoId,
      ceoType: "character",
      totalShares: 100_000,
      shareholders: [{ characterId: sellerCeoId, shares: 100_000 }],
      sharePrice: 100,
      liquidCapital: 1_000_000,
      ...(opts?.activeTransition
        ? {
            pendingGroupTransitions: [
              {
                id: "tr1",
                kind: "merge",
                fromCorpId: subId.toHexString(),
                fromName: "Sub Energy",
                toCorpId: sellerId.toHexString(),
                toName: "Parent Corp",
                startedTurn: TURN - 2,
                endsTurn: TURN + 10,
                totalTurns: 12,
                upfrontFeeAnchor: 100,
                advisoryPerTurnAnchor: 10,
                marginPenaltyPts: -3,
              },
            ],
          }
        : {}),
    },
    {
      _id: subId,
      name: "Sub Energy",
      countryId: "US",
      ceoId: new ObjectId(),
      ceoType: "npp",
      totalShares,
      shareholders: [
        { corporationId: sellerId, shares: parentShares },
        ...(minorityShares > 0 ? [{ characterId: minorityCharId, shares: minorityShares }] : []),
      ],
      sharePrice: 50,
      liquidCapital: opts?.subCash ?? 200_000,
      ...(opts?.subFormalized === false ? {} : { subsidiaryFormalizedAtTurn: 120 }),
      parentDividendFloorPct: 50,
      parentDividendFloorSetByCorpId: sellerId,
      groupDirection: {
        revision: "r1",
        ceoTenureKey: "k1",
        rootId: sellerId.toHexString(),
        objective: "expansion",
        regions: [],
        allowInvestment: true,
        setTurn: 150,
        response: "accepted",
        ceoId: "npp",
      },
      groupReceiving: {
        rootId: sellerId.toHexString(),
        ceoId: "npp",
        ceoTenureKey: "k1",
        enabled: true,
        effectiveTurn: 150,
      },
    },
    {
      _id: buyerId,
      name: "Buyer Holdings",
      countryId: "US",
      userId: opts?.buyerCeoType === "npp" ? undefined : buyerUserId,
      ceoId: buyerCeoId,
      ceoType: opts?.buyerCeoType ?? "character",
      totalShares: 100_000,
      shareholders: [{ characterId: buyerCeoId, shares: 100_000 }],
      sharePrice: 100,
      liquidCapital: opts?.buyerCash ?? 5_000_000,
      ...(opts?.buyerFormalized ? { subsidiaryFormalizedAtTurn: 100 } : {}),
    },
  ]);
  memory.seed("corporateSectors", [
    {
      _id: new ObjectId(),
      corporationId: subId,
      countryId: "US",
      stateId: "IL",
      sectorType: "energy",
      revenue: 100_000,
    },
  ]);

  return {
    memory,
    db: memory as unknown as Db,
    sellerId,
    subId,
    buyerId,
    minorityCharId,
    sellerUserId,
    buyerUserId,
    sellerCeoId,
    buyerCeoId,
  };
}

describe("subsidiary resale end-to-end", () => {
  beforeEach(() => vi.clearAllMocks());

  it("transfers a wholly owned subsidiary to a player buyer as a subsidiary and clears old-parent fields", async () => {
    const w = buildSaleWorld();
    const seller = (await w.memory
      .collection("corporations")
      .findOne({ _id: w.sellerId })) as unknown as Corporation;

    const proposed = await proposeSubsidiarySaleOffer(w.db, {
      seller,
      targetId: w.subId,
      buyerId: w.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: w.sellerCeoId,
      proposerUserId: w.sellerUserId,
      currentTurn: TURN,
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: w.buyerUserId,
        title: "Subsidiary sale offer received",
      })
    );

    // Visible as outgoing for seller and incoming for buyer.
    const sellerDeals = await listDealsForCorp(w.db, w.sellerId);
    expect(sellerDeals.outgoing).toHaveLength(1);
    expect(sellerDeals.outgoing[0]).toMatchObject({
      initiatedBy: "seller",
      sellerCorporationId: w.sellerId.toHexString(),
      targetCorporationId: w.subId.toHexString(),
      acquirerCorporationId: w.buyerId.toHexString(),
    });
    expect(sellerDeals.outgoing[0].outcome).toBeUndefined();
    expect(await listPendingSubsidiarySalesForParent(w.db, w.sellerId, TURN)).toHaveLength(1);

    const buyerDeals = await listDealsForCorp(w.db, w.buyerId);
    expect(buyerDeals.incoming).toHaveLength(1);
    expect(buyerDeals.incoming[0].initiatedBy).toBe("seller");

    const offer = (await w.memory
      .collection("acquisitionOffers")
      .findOne({ _id: proposed.offerId })) as unknown as AcquisitionOffer;
    const accepted = await acceptAcquisitionOffer(w.db, {
      offer,
      currentTurn: TURN,
      outcome: "subsidiary",
    });
    expect(accepted).toMatchObject({
      ok: true,
      outcome: "subsidiary",
      acquirerName: "Buyer Holdings",
      targetName: "Sub Energy",
      priceAnchor: 1_000_000,
    });

    const sellerAfter = await w.memory.collection("corporations").findOne({ _id: w.sellerId });
    const buyerAfter = await w.memory.collection("corporations").findOne({ _id: w.buyerId });
    const subAfter = await w.memory.collection("corporations").findOne({ _id: w.subId });

    // Money conserved: buyer paid 1M, seller received 1M, sub kept its 200k cash.
    expect(buyerAfter?.liquidCapital).toBe(4_000_000);
    expect(sellerAfter?.liquidCapital).toBe(2_000_000);
    expect(subAfter?.liquidCapital).toBe(200_000);

    // New parent owns 100% and old-parent fields are cleared.
    expect(subAfter?.shareholders).toEqual([
      expect.objectContaining({ corporationId: w.buyerId, shares: 10_000 }),
    ]);
    expect(subAfter?.subsidiaryFormalizedAtTurn).toBe(TURN);
    expect(subAfter?.parentDividendFloorPct).toBeUndefined();
    expect(subAfter?.parentDividendFloorSetByCorpId).toBeUndefined();
    expect(subAfter?.groupDirection).toBeUndefined();
    expect(subAfter?.groupReceiving).toBeUndefined();
  });

  it("pays majority parent and minority holders pro rata and lets buyer choose merge", async () => {
    const w = buildSaleWorld({ parentShares: 7_000, minorityShares: 3_000, subCash: 200_000 });
    const seller = (await w.memory
      .collection("corporations")
      .findOne({ _id: w.sellerId })) as unknown as Corporation;

    const proposed = await proposeSubsidiarySaleOffer(w.db, {
      seller,
      targetId: w.subId,
      buyerId: w.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: w.sellerCeoId,
      proposerUserId: w.sellerUserId,
      currentTurn: TURN,
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const offer = (await w.memory
      .collection("acquisitionOffers")
      .findOne({ _id: proposed.offerId })) as unknown as AcquisitionOffer;
    const accepted = await acceptAcquisitionOffer(w.db, {
      offer,
      currentTurn: TURN,
      outcome: "merge",
    });
    expect(accepted).toMatchObject({
      ok: true,
      sectorsMoved: 1,
      acquirerName: "Buyer Holdings",
      targetName: "Sub Energy",
    });

    const sellerAfter = await w.memory.collection("corporations").findOne({ _id: w.sellerId });
    const buyerAfter = await w.memory.collection("corporations").findOne({ _id: w.buyerId });
    const minorityAfter = await w.memory
      .collection("characters")
      .findOne({ _id: w.minorityCharId });
    const subAfter = await w.memory.collection("corporations").findOne({ _id: w.subId });
    const buyerSectors = await w.memory
      .collection("corporateSectors")
      .find({ corporationId: w.buyerId })
      .toArray();

    // 70% to parent (700k), 30% to minority character (300k), buyer absorbs sub's 200k cash & sector.
    expect(sellerAfter?.liquidCapital).toBe(1_700_000);
    expect(minorityAfter?.cashOnHand).toBe(300_000);
    expect(buyerAfter?.liquidCapital).toBe(4_200_000);
    expect(subAfter).toBeNull();
    expect(buyerSectors).toHaveLength(1);
  });

  it("blocks selling to AI-run corporations, formalized subsidiaries, below NAV floor, or mid-transition", async () => {
    // AI-run buyer blocked
    const wNpp = buildSaleWorld({ buyerCeoType: "npp" });
    const sellerNpp = (await wNpp.memory
      .collection("corporations")
      .findOne({ _id: wNpp.sellerId })) as unknown as Corporation;
    const nppRes = await proposeSubsidiarySaleOffer(wNpp.db, {
      seller: sellerNpp,
      targetId: wNpp.subId,
      buyerId: wNpp.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: wNpp.sellerCeoId,
      currentTurn: TURN,
    });
    expect(nppRes.ok).toBe(false);
    if (!nppRes.ok) expect(nppRes.error).toMatch(/player-run/i);

    // Formalized subsidiary buyer blocked
    const wBuyerSub = buildSaleWorld({ buyerFormalized: true });
    const sellerBuyerSub = (await wBuyerSub.memory
      .collection("corporations")
      .findOne({ _id: wBuyerSub.sellerId })) as unknown as Corporation;
    const subBuyerRes = await proposeSubsidiarySaleOffer(wBuyerSub.db, {
      seller: sellerBuyerSub,
      targetId: wBuyerSub.subId,
      buyerId: wBuyerSub.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: wBuyerSub.sellerCeoId,
      currentTurn: TURN,
    });
    expect(subBuyerRes.ok).toBe(false);
    if (!subBuyerRes.ok) expect(subBuyerRes.error).toMatch(/formalized subsidiary/i);

    // Active restructuring transition blocked
    const wTransition = buildSaleWorld({ activeTransition: true });
    const sellerTr = (await wTransition.memory
      .collection("corporations")
      .findOne({ _id: wTransition.sellerId })) as unknown as Corporation;
    const trRes = await proposeSubsidiarySaleOffer(wTransition.db, {
      seller: sellerTr,
      targetId: wTransition.subId,
      buyerId: wTransition.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: wTransition.sellerCeoId,
      currentTurn: TURN,
    });
    expect(trRes.ok).toBe(false);
    if (!trRes.ok) expect(trRes.status).toBe(409);

    // Below net-asset floor blocked (subCash = 200_000)
    const wLow = buildSaleWorld({ subCash: 200_000 });
    const sellerLow = (await wLow.memory
      .collection("corporations")
      .findOne({ _id: wLow.sellerId })) as unknown as Corporation;
    const lowRes = await proposeSubsidiarySaleOffer(wLow.db, {
      seller: sellerLow,
      targetId: wLow.subId,
      buyerId: wLow.buyerId,
      priceAnchor: 100_000,
      proposerCharacterId: wLow.sellerCeoId,
      currentTurn: TURN,
    });
    expect(lowRes.ok).toBe(false);
    if (!lowRes.ok) expect(lowRes.error).toMatch(/at least/i);
  });

  it("quotes the net-asset floor only for the controlling parent of a formalized subsidiary", async () => {
    const w = buildSaleWorld({ subCash: 250_000 });
    const okQuote = await quoteSubsidiarySaleFloor(w.db, {
      sellerId: w.sellerId,
      targetId: w.subId,
    });
    expect(okQuote).toEqual({
      ok: true,
      targetId: w.subId.toString(),
      targetName: "Sub Energy",
      valuationAnchor: 500_000,
      minimumPriceAnchor: 250_000,
    });

    const denied = await quoteSubsidiarySaleFloor(w.db, {
      sellerId: w.buyerId,
      targetId: w.subId,
    });
    expect(denied).toMatchObject({ ok: false, status: 403 });
  });

  it("compensates a competing pending offer's in_progress settlement during post-sale sweep", async () => {
    const w = buildSaleWorld();
    const rivalId = new ObjectId();
    const rivalOfferId = new ObjectId();
    const now = new Date();
    await w.memory.collection("corporations").insertOne({
      _id: rivalId,
      name: "Rival Bidder",
      countryId: "US",
      userId: new ObjectId(),
      ceoId: new ObjectId(),
      ceoType: "character",
      totalShares: 10_000,
      shareholders: [],
      sharePrice: 100,
      liquidCapital: 400_000,
    });
    await w.memory.collection("acquisitionOffers").insertOne({
      _id: rivalOfferId,
      acquirerCorporationId: rivalId,
      targetCorporationId: w.subId,
      priceAnchor: 600_000,
      targetValuationAnchor: 500_000,
      proposedByCharacterId: new ObjectId(),
      status: "pending",
      outcome: "subsidiary",
      createdAtTurn: TURN - 1,
      expiresAtTurn: TURN + 20,
      createdAt: now,
      updatedAt: now,
    });
    await w.memory.collection("acquisitionSettlements").insertOne({
      _id: rivalOfferId,
      key: `agreed_acquisition:${rivalOfferId.toHexString()}`,
      status: "in_progress",
      acquirerCorporationId: rivalId,
      targetCorporationId: w.subId,
      acquirerName: "Rival Bidder",
      targetName: "Sub Energy",
      priceAnchor: 600_000,
      priceInAcquirerCapital: 600_000,
      acquirerCurrency: "USD",
      legs: [
        {
          key: "debit",
          kind: "acquirer_debit",
          collection: "corporations",
          filter: { _id: rivalId },
          inc: { liquidCapital: -600_000 },
          payoutAnchor: 600_000,
          costInAcquirerCapital: 600_000,
          currencyCode: "USD",
          note: "debit",
          applied: true,
          ledgerEmitted: true,
          ledgers: [],
        },
        {
          key: `holder:corporation:${w.sellerId.toHexString()}`,
          kind: "holder_credit",
          collection: "corporations",
          filter: { _id: w.sellerId },
          inc: { liquidCapital: 600_000 },
          payoutAnchor: 600_000,
          costInAcquirerCapital: 600_000,
          currencyCode: "USD",
          note: "payout",
          applied: false,
          ledgerEmitted: false,
          ledgers: [],
        },
      ],
      refundTotal: 0,
      sectorTotal: 0,
      shellCashTargetLocal: 0,
      targetCurrency: "USD",
      sectorsMoved: 0,
      bankCharterTransferred: false,
      shellDeleted: false,
      outcome: "subsidiary",
      createdAt: now,
      updatedAt: now,
    });

    const seller = (await w.memory
      .collection("corporations")
      .findOne({ _id: w.sellerId })) as unknown as Corporation;
    const proposed = await proposeSubsidiarySaleOffer(w.db, {
      seller,
      targetId: w.subId,
      buyerId: w.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: w.sellerCeoId,
      currentTurn: TURN,
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;

    const offer = (await w.memory
      .collection("acquisitionOffers")
      .findOne({ _id: proposed.offerId })) as unknown as AcquisitionOffer;
    const accepted = await acceptAcquisitionOffer(w.db, {
      offer,
      currentTurn: TURN,
      outcome: "subsidiary",
    });
    expect(accepted.ok).toBe(true);

    const rivalOfferAfter = await w.memory
      .collection("acquisitionOffers")
      .findOne({ _id: rivalOfferId });
    const rivalSettlementAfter = await w.memory
      .collection("acquisitionSettlements")
      .findOne({ _id: rivalOfferId });
    const rivalAfter = await w.memory.collection("corporations").findOne({ _id: rivalId });

    expect(rivalOfferAfter?.status).toBe("withdrawn");
    expect(rivalSettlementAfter?.status).toBe("compensated");
    expect(rivalAfter?.liquidCapital).toBe(1_000_000);
  });

  it("sees reserved corp sell orders in eligibility checks and notifies a distinct target CEO", async () => {
    const w = buildSaleWorld();
    const subCeoUserId = new ObjectId();
    const grandChildId = new ObjectId();
    await w.memory
      .collection("corporations")
      .updateOne({ _id: w.subId }, { $set: { userId: subCeoUserId, ceoType: "character" } });
    await w.memory.collection("corporations").insertOne({
      _id: grandChildId,
      name: "Grandchild Corp",
      countryId: "US",
      ceoId: new ObjectId(),
      ceoType: "npp",
      totalShares: 10_000,
      shareholders: [],
      sharePrice: 10,
      liquidCapital: 10_000,
    });
    // Target escrowed its controlling 60% stake in Grandchild on the order book.
    await w.memory.collection("shareOrders").insertOne({
      _id: new ObjectId(),
      corporationId: grandChildId,
      type: "sell",
      status: "open",
      placerCorporationId: w.subId,
      sharesRemaining: 6_000,
    });

    const seller = (await w.memory
      .collection("corporations")
      .findOne({ _id: w.sellerId })) as unknown as Corporation;
    const blocked = await proposeSubsidiarySaleOffer(w.db, {
      seller,
      targetId: w.subId,
      buyerId: w.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: w.sellerCeoId,
      currentTurn: TURN,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error).toMatch(/controls other corporations/i);

    // Once the escrowed sell order is gone, sale succeeds and notifies the target's CEO.
    await w.memory.collection("shareOrders").deleteMany({});
    const proposed = await proposeSubsidiarySaleOffer(w.db, {
      seller,
      targetId: w.subId,
      buyerId: w.buyerId,
      priceAnchor: 1_000_000,
      proposerCharacterId: w.sellerCeoId,
      currentTurn: TURN,
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: subCeoUserId,
        title: "Subsidiary sale proposed",
      })
    );

    const offer = (await w.memory
      .collection("acquisitionOffers")
      .findOne({ _id: proposed.offerId })) as unknown as AcquisitionOffer;
    const accepted = await acceptAcquisitionOffer(w.db, {
      offer,
      currentTurn: TURN,
      outcome: "subsidiary",
    });
    expect(accepted.ok).toBe(true);
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: subCeoUserId,
        title: "Subsidiary sold by parent",
      })
    );
  });
});
