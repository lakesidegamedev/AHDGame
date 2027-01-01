import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { goPublic } from "./goPublic";

const placementMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  plan: vi.fn(),
  refund: vi.fn(),
  settle: vi.fn(),
}));

vi.mock("@/lib/equities/primaryMarket", () => ({
  prepareEquityPrimaryPlacement: placementMocks.prepare,
  planEquityPrimaryPlacement: placementMocks.plan,
  refundPreparedEquityPlacement: placementMocks.refund,
  recordCappedPrimaryPlacement: vi.fn(),
}));

vi.mock("@/lib/banking/underwritingSettlement", () => ({
  settlePrimaryUnderwritingFill: placementMocks.settle,
}));

function makeCorp(overrides: Record<string, unknown> = {}) {
  const ceoId = new ObjectId();
  return {
    _id: new ObjectId(),
    isPrivate: true,
    ceoId,
    shareholders: [{ characterId: ceoId, shares: 10_000_000 }],
    totalShares: 10_000_000,
    publicFloat: 0,
    sharePrice: 1.0,
    liquidCapital: 1_000_000,
    liquidCurrencyCode: "USD",
    createdAt: new Date(),
    foundedAtTurn: 0,
    ...overrides,
  };
}

function makeDb() {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
  const findOne = vi.fn().mockResolvedValue(null);
  return {
    db: {
      collection: vi.fn().mockImplementation(() => ({ updateOne, findOne })),
    } as unknown as Db,
    updateOne,
    findOne,
  };
}

describe("goPublic command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    placementMocks.prepare.mockImplementation(
      (_db, _corporation, requestedShares: number, pricePerShare: number) => ({
        poolActive: false,
        requestedShares,
        placedShares: requestedShares,
        unsoldShares: 0,
        paidLocal: requestedShares * pricePerShare,
      })
    );
    placementMocks.plan.mockImplementation((_db, _corp, requestedShares: number) => {
      const placedShares = Math.floor(requestedShares * 0.6);
      return {
        poolActive: true,
        currency: "USD",
        requestedShares,
        placedShares,
        unsoldShares: requestedShares - placedShares,
        plannedGrossLocal: placedShares,
      };
    });
    placementMocks.settle.mockResolvedValue({ status: "applied" });
  });

  it("publishes only funded IPO shares through the underwriting journal", async () => {
    const corporation = makeCorp({ totalShares: 100, sharePrice: 1 });
    const bankId = new ObjectId();
    const offer = {
      bankCorporationId: bankId,
      issuerCorporationId: corporation._id,
      charteredTurn: 5,
      currencyCode: "USD",
      feeRate: 0.015,
      instrumentType: "equity",
      originalQuoteTurn: 9,
    };
    const { db, updateOne } = makeDb();
    const result = await goPublic({
      db,
      corporation: corporation as never,
      floatPct: 40,
      currentTurn: 9,
      underwriting: {
        offer,
        bank: {
          _id: bankId,
          name: "Bank",
          bankCharter: {
            status: "active",
            type: "investment",
            currency: "USD",
            charteredTurn: 5,
          },
        },
      } as never,
    });

    if (!result.ok) throw new Error(result.error);
    const issued = result.newShares;
    const listed = Math.floor(issued * 0.6);
    const fee = Math.round(listed * 0.015 * 100) / 100;
    expect(result).toMatchObject({
      ok: true,
      newShares: issued,
      listedShares: listed,
      pendingShares: issued - listed,
      proceeds: listed - fee,
      totalSharesAfter: 100 + listed,
      grossPlacedLocal: listed,
      underwritingFeeLocal: fee,
      issuerNetLocal: listed - fee,
    });
    expect(placementMocks.prepare).not.toHaveBeenCalled();
    expect(placementMocks.settle).toHaveBeenCalledOnce();
    const projection = placementMocks.settle.mock.calls[0][1].instrumentProjection;
    expect(projection.collection).toBe("corporations");
    expect(projection.pipelineUpdate[0].$set.totalShares).toEqual({
      $add: [{ $ifNull: ["$totalShares", 0] }, listed],
    });
    expect(projection.pipelineUpdate[0].$set.pendingShareIssuance.remainingShares).toBe(
      issued - listed
    );
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("rejects when corp is already public", async () => {
    const corp = makeCorp({ isPrivate: false });
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 200,
    });
    expect(result.ok).toBe(false);
  });

  it("allows IPO immediately after founding private (no oscillation = no cooldown)", async () => {
    // Founding-as-private then immediately IPOing is equivalent to founding-as-IPO,
    // so foundedAtTurn must NOT gate the cooldown.
    const corp = makeCorp({ foundedAtTurn: 1000 });
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_050,
    });
    expect(result.ok).toBe(true);
  });

  it("rejects when private corp has non-CEO minority shareholders", async () => {
    const ceoId = new ObjectId();
    const minorityCharId = new ObjectId();
    const corp = makeCorp({
      ceoId,
      shareholders: [
        { characterId: ceoId, shares: 9_000_000 },
        { characterId: minorityCharId, shares: 1_000_000 },
      ],
    });
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/minority shareholders/i);
  });

  it("rejects when within IPO_COOLDOWN_TURNS of last privatization", async () => {
    // Founded at turn 0, then privatized at turn 950, currentTurn 1000.
    // Only 50 turns have passed since privatization.
    const corp = makeCorp({ foundedAtTurn: 0, lastPrivatizationTurn: 950 });
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/cooldown/i);
  });

  it("on success: returns issuance result and writes update with set/inc", async () => {
    const corp = makeCorp({ sharePrice: 2.0 });
    const { db, updateOne } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_000,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.newShares).toBe(4_285_714);
    // `proceeds` is the notional offering size (returned for the API response),
    // NOT a cash credit — going public issues float inventory and moves no money.
    expect(result.proceeds).toBe(8_571_428); // 4_285_714 × 2.0
    const updateCall = updateOne.mock.calls[0];
    const setOps = updateCall[1].$set;
    const incOps = updateCall[1].$inc;
    expect(setOps.isPrivate).toBe(false);
    expect(setOps.hiddenFromExchange).toBe(false);
    expect(setOps.lastIpoTurn).toBe(1_000);
    expect(incOps.totalShares).toBe(4_285_714);
    expect(incOps.publicFloat).toBe(4_285_714);
    // Issuance must NOT pre-credit cash or record proceeds. The corp
    // realizes both as the float is actually bought (treasury-backed market maker).
    expect(incOps.liquidCapital).toBeUndefined();
    expect(incOps.shareIssuanceProceeds).toBeUndefined();
  });

  it("issues and lists the selected float even when the pool buys only a small tranche", async () => {
    const corp = makeCorp({ totalShares: 10_934_794, sharePrice: 648 });
    const { db, updateOne } = makeDb();
    placementMocks.prepare.mockResolvedValueOnce({
      poolActive: true,
      requestedShares: 8_946_649,
      placedShares: 81_446,
      unsoldShares: 8_865_203,
      paidLocal: 52_787_596,
      currency: "USD",
    });

    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 45,
      currentTurn: 1_079,
      superShareMultiplier: 10,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.totalSharesAfter).toBe(19_881_443);
    expect(result.newShares).toBe(8_946_649);
    expect(result.listedShares).toBe(8_946_649);
    expect(result.pendingShares).toBe(8_865_203);
    const pipeline = updateOne.mock.calls[0][1];
    expect(pipeline[0].$set.totalShares).toEqual({
      $add: [{ $ifNull: ["$totalShares", 0] }, 8_946_649],
    });
    expect(pipeline[0].$set.publicFloat).toEqual({
      $add: [{ $ifNull: ["$publicFloat", 0] }, 8_946_649],
    });
    expect(pipeline[0].$set.liquidCapital).toEqual({
      $add: [{ $ifNull: ["$liquidCapital", 0] }, 52_787_596],
    });
    expect(pipeline[0].$set.pendingShareIssuance).toMatchObject({
      remainingShares: 8_865_203,
      issuedUpfront: true,
    });
    expect(placementMocks.refund).not.toHaveBeenCalled();
  });

  it("rejects a float above 49% without supershares", async () => {
    const corp = makeCorp();
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 60,
      currentTurn: 1_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/out of range/i);
  });

  it("dual-class IPO: allows a 75% float and stamps the supershare structure", async () => {
    const corp = makeCorp();
    const { db, updateOne } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 75,
      currentTurn: 1_000,
      superShareMultiplier: 10,
    });
    expect(result.ok).toBe(true);
    // Second update stamps the multiplier + designates CEO shares as supershares.
    expect(updateOne).toHaveBeenCalledTimes(2);
    const [filter, pipeline] = updateOne.mock.calls[1];
    expect(filter.superShareMultiplier).toEqual({ $exists: false });
    expect(pipeline[0].$set.superShareMultiplier).toBe(10);
    expect(pipeline[0].$set.superSharesAdoptedAtTurn).toBe(1_000);
  });

  it("rejects an invalid supershare multiplier", async () => {
    const corp = makeCorp();
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_000,
      superShareMultiplier: 50,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/multiplier/i);
  });

  it("rejects supershares when the corp already has a dual-class structure", async () => {
    const corp = makeCorp({ superShareMultiplier: 5 });
    const { db } = makeDb();
    const result = await goPublic({
      db,
      corporation: corp as never,
      floatPct: 30,
      currentTurn: 1_000,
      superShareMultiplier: 10,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/already has/i);
  });

  describe("parent-corporation listing consent", () => {
    function parentOwnedSetup(overrides: { shareholders?: unknown[] } = {}) {
      const parentId = new ObjectId();
      const parentUserId = new ObjectId();
      const parentCeoId = new ObjectId();
      const ceoId = new ObjectId();
      const parentDoc = {
        _id: parentId,
        userId: parentUserId,
        ceoId: parentCeoId,
        ceoType: "character",
        ceoVacant: false,
      };
      const corp = makeCorp({
        ceoId,
        shareholders: overrides.shareholders ?? [{ corporationId: parentId, shares: 10_000_000 }],
        listingParentApproval: {
          parentCorporationId: parentId,
          approvedByUserId: parentUserId,
          approvedByCharacterId: parentCeoId,
          approvedAtTurn: 990,
        },
      });
      return { parentId, parentUserId, parentCeoId, ceoId, parentDoc, corp };
    }

    it("rejects a parent-owned IPO until the controlling parent approves", async () => {
      const parentId = new ObjectId();
      const corp = makeCorp({
        shareholders: [{ corporationId: parentId, shares: 10_000_000 }],
      });
      const { db } = makeDb();
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 25,
        currentTurn: 1_000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/controlling parent corporation must approve/i);
    });

    it("allows a parent-owned IPO with a valid parent CEO approval and clears it", async () => {
      const { parentId, parentDoc, corp } = parentOwnedSetup();
      const { db, updateOne, findOne } = makeDb();
      findOne.mockResolvedValue(parentDoc);
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 25,
        currentTurn: 1_000,
      });
      expect(result.ok).toBe(true);
      expect(findOne).toHaveBeenCalledWith({ _id: parentId }, expect.anything());
      expect(updateOne.mock.calls[0][1].$unset).toEqual({ listingParentApproval: "" });
    });

    it("clears parent approval in the pool-active pipeline update", async () => {
      const { parentDoc, corp } = parentOwnedSetup();
      const { db, updateOne, findOne } = makeDb();
      findOne.mockResolvedValue(parentDoc);
      placementMocks.prepare.mockResolvedValueOnce({
        poolActive: true,
        requestedShares: 3_333_333,
        placedShares: 1_000_000,
        unsoldShares: 2_333_333,
        paidLocal: 1_000_000,
        currency: "USD",
      });
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 25,
        currentTurn: 1_000,
      });
      expect(result.ok).toBe(true);
      const pipeline = updateOne.mock.calls[0][1];
      expect(pipeline).toContainEqual({ $unset: "listingParentApproval" });
    });

    it("rejects a stale approval after the parent changed CEO", async () => {
      const { parentDoc, corp } = parentOwnedSetup();
      parentDoc.ceoId = new ObjectId();
      const { db, findOne } = makeDb();
      findOne.mockResolvedValue(parentDoc);
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 25,
        currentTurn: 1_000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/controlling parent corporation must approve/i);
    });

    it("still blocks when another minority holder sits beside the parent", async () => {
      const { corp } = parentOwnedSetup();
      corp.shareholders.push({ characterId: new ObjectId(), shares: 100 });
      const { db } = makeDb();
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 25,
        currentTurn: 1_000,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/minority shareholders/i);
    });

    it("rejects dual-class supershares while a parent holds shares", async () => {
      const { parentDoc, corp } = parentOwnedSetup();
      const { db, findOne } = makeDb();
      findOne.mockResolvedValue(parentDoc);
      const result = await goPublic({
        db,
        corporation: corp as never,
        floatPct: 60,
        currentTurn: 1_000,
        superShareMultiplier: 10,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/Weighted voting rights/i);
    });
  });
});
