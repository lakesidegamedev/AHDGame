/**
 * Agreed-acquisition execution against the durable settlement seams.
 *
 * State-based (in-memory collections), not call-based: every preserved
 * assertion from the old suite now reads the money, the shell, and the
 * settlement record instead of the mocks the old flow used to call.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { foreignOperationsRestrictionId } from "@/lib/corporations/foreignOperations/store";
import type { AcquisitionSettlement } from "@/lib/db/types/acquisitionSettlement";
import { buildAcquisitionWorld, readBalances, ACQUIRER_CASH } from "./acquisitionSettlementWorld";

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
// Merger review is exercised in its own suite; here it must not interfere.
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn().mockResolvedValue({ ok: true }),
  acquisitionsBarredByDivestiture: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/corporations/mergerReview/lifecycle", () => ({
  attachMergerRemedy: vi.fn().mockResolvedValue(undefined),
}));

import { executeAgreedAcquisition } from "./executeAgreedAcquisition";
import { emitTx } from "@/lib/financialTxLog/emit";

describe("executeAgreedAcquisition", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses an industry-restricted acquisition before paying any holders", async () => {
    const w = buildAcquisitionWorld();
    const hostCountryId = "UK";
    const sectorType = "agriculture";
    const offer = { ...w.offer, status: "accepted" as const };
    await w.db
      .collection("acquisitionOffers")
      .updateOne({ _id: w.offerId }, { $set: { status: "accepted" } });
    w.memory.seed("states", [{ _id: "ST0", countryId: hostCountryId }]);
    w.memory.seed("foreignOperationsRestrictions", [
      {
        _id: foreignOperationsRestrictionId(hostCountryId, sectorType, w.acq),
        hostCountryId,
        sectorType,
        corporationId: w.acq,
        createdBy: new ObjectId(),
        createdTurn: 190,
      },
    ]);

    const result = await executeAgreedAcquisition({ db: w.db, offer, currentTurn: 200 });

    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(await readBalances(w)).toMatchObject({ acquirer: ACQUIRER_CASH, charA: 0 });
    expect(await w.db.collection("corporations").findOne({ _id: w.tgt })).not.toHaveProperty(
      "acquisitionSettlementId"
    );
    expect(await w.db.collection("acquisitionSettlements").findOne({ _id: w.offerId })).toBeNull();
  });

  it.each([0, 50])(
    "keeps a funded fee claim on the target even when escrow remaining is %s",
    async (amountLocal) => {
      const w = buildAcquisitionWorld();
      await w.memory.collection("corporations").updateOne(
        { _id: w.tgt },
        {
          $set: { bankPropForexFee: { key: "pending-fee", amountLocal } },
        }
      );
      const result = await executeAgreedAcquisition({
        db: w.db,
        offer: w.offer as never,
        currentTurn: 200,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/forex fee is settling/);
      const balances = await readBalances(w);
      expect(balances.targetGone).toBe(false);
      expect(balances.acquirer).toBe(ACQUIRER_CASH);
      expect(balances.charA).toBe(0);
    }
  );

  it("assumes the target’s bonds and retires only the buyer-held units on replay", async () => {
    const w = buildAcquisitionWorld();
    const bondId = new ObjectId();
    const now = new Date("2040-01-01T00:00:00Z");
    await w.db
      .collection<{ _id: string }>("gameState")
      .updateOne({ _id: "current" }, { $set: { worldEpochId: "same-world" } });
    const outside = { characterId: w.charA, units: 3 };
    w.memory.seed("bonds", [
      {
        _id: bondId,
        corporationId: w.tgt,
        issuerName: "TargetCo",
        currencyCode: "GBP",
        faceValue: 1_000,
        totalIssued: 10_000,
        unsoldUnits: 1,
        publicFloat: 5,
        holders: [{ corporationId: w.acq, units: 2 }, outside],
        couponRate: 6.5,
        maturityTurn: 320,
        matured: false,
        updatedAt: now,
      },
    ]);
    const request = { db: w.db, offer: w.offer as never, currentTurn: 200 };
    expect(await executeAgreedAcquisition(request)).toMatchObject({ ok: true });
    expect(await executeAgreedAcquisition(request)).toMatchObject({ ok: true });
    expect((await readBalances(w)).targetGone).toBe(true);
    expect(await w.memory.collection("bonds").findOne({ _id: bondId })).toMatchObject({
      corporationId: w.acq,
      currencyCode: "GBP",
      totalIssued: 8_000,
      publicFloat: 5,
      holders: [outside],
      couponRate: 6.5,
      maturityTurn: 320,
    });
    expect(
      await w.memory.collection("acquisitionSettlements").findOne({ _id: w.offerId })
    ).toMatchObject({
      shellDeleted: true,
      bondManifest: { bonds: [expect.objectContaining({ buyerUnitsRetired: 2, cashToBuyer: 0 })] },
    });
  });

  it("refuses a reserved bond before the buyer pays", async () => {
    const w = buildAcquisitionWorld();
    w.memory.seed("bonds", [
      {
        _id: new ObjectId(),
        corporationId: w.tgt,
        totalIssued: 1_000,
        publicFloat: 0,
        matured: false,
        holders: [{ characterId: w.charA, units: 1, saleIntentId: new ObjectId() }],
      },
    ]);
    const result = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(await readBalances(w)).toMatchObject({ targetGone: false, acquirer: ACQUIRER_CASH });
  });

  it("transfers a target's cross-corporation equity to the acquirer on merge", async () => {
    const w = buildAcquisitionWorld();
    const elsewhereId = new ObjectId();
    w.memory.seed("corporations", [
      {
        _id: elsewhereId,
        name: "ElsewhereCo",
        liquidCapital: 0,
        countryId: "US",
        shareholders: [{ corporationId: w.tgt, shares: 10 }],
      },
    ]);
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(r.ok).toBe(true);
    const elsewhere = await w.memory.collection("corporations").findOne({ _id: elsewhereId });
    expect(
      (elsewhere?.shareholders as Array<{ corporationId: ObjectId }>)?.some((h) =>
        h.corporationId?.equals(w.acq)
      )
    ).toBe(true);
    expect(
      (elsewhere?.shareholders as Array<{ corporationId: ObjectId }>)?.some((h) =>
        h.corporationId?.equals(w.tgt)
      )
    ).toBe(false);
  });

  it("blocks when the acquirer cannot afford the price (no assets moved)", async () => {
    const w = buildAcquisitionWorld({ acquirerCash: 100 });
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/insufficient corporate funds/i);
    const balances = await readBalances(w);
    expect(balances.acquirer).toBe(100);
    expect(balances.charA).toBe(0);
    expect(balances.targetGone).toBe(false);
    expect(balances.acquirerSectors).toBe(0);
  });

  it("pays the public-float slice to the equity market pool that holds the float", async () => {
    const w = buildAcquisitionWorld();
    w.memory.seed("equityMarketPools", [
      { _id: "USD", cashLocal: 1_000, targetCashLocal: 0, lifetime: { purchasesIn: 0 } },
    ]);
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });

    expect(r.ok).toBe(true);
    const b = await readBalances(w);
    const pool = await w.memory.collection("equityMarketPools").findOne({ _id: "USD" as never });
    expect(pool?.cashLocal).toBe(1_000 + 100_000);
    expect((pool?.lifetime as Record<string, number>).purchasesIn).toBe(100_000);
    expect(b.treasury).toBe(0);
    // Money is conserved: every holder slice plus the pool slice equals the price.
    const paid = b.charA + b.charB + b.imperial + (b.corpHolder - 1_000) + b.fundCash + 100_000;
    expect(paid).toBe(w.price);
    expect(b.acquirer).toBe(ACQUIRER_CASH - w.price + w.shellCash);
  });

  it("happy path: debits acquirer, pays every holder bucket, moves sectors, deletes the target shell", async () => {
    const w = buildAcquisitionWorld({ sectorCount: 2 });
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.sectorsMoved).toBe(2);
    const b = await readBalances(w);
    // Acquirer paid exactly the agreed price, then absorbed the shell cash.
    expect(b.acquirer).toBe(ACQUIRER_CASH - 1_000_000 + 5_000_000);
    // Every holder bucket paid its pinned slice exactly once.
    expect(b.charA).toBe(300_000);
    expect(b.charB).toBe(200_000);
    expect(b.imperial).toBe(100_000);
    expect(b.corpHolder).toBe(1_000 + 200_000);
    expect(b.fundCash).toBe(100_000);
    expect(b.fundHoldings).toBe(0);
    expect(b.treasury).toBe(100_000);
    // Each sector re-parented, and the shell deleted.
    expect(b.acquirerSectors).toBe(2);
    expect(b.targetGone).toBe(true);
    const settlement = (await w.memory
      .collection("acquisitionSettlements")
      .findOne({ _id: w.offerId })) as unknown as AcquisitionSettlement | null;
    expect(settlement?.status).toBe("applied");
    expect(settlement?.legs.every((leg) => leg.applied)).toBe(true);
  });

  it("records one exit row for the absorbed target, naming the acquirer as successor", async () => {
    const w = buildAcquisitionWorld({ sectorCount: 1 });
    await executeAgreedAcquisition({ db: w.db, offer: w.offer as never, currentTurn: 200 });

    const exits = await w.memory.collection("corporationExits").find({}).toArray();
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({
      reason: "acquired",
      ownerKind: "player",
      successorId: w.offer.acquirerCorporationId,
    });
    expect(String(exits[0]._id)).toBe(String(w.offer.targetCorporationId));
  });

  it("ledgers the acquirer outflow and both shell-cash legs", async () => {
    const w = buildAcquisitionWorld();
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(r.ok).toBe(true);

    const legs = vi.mocked(emitTx).mock.calls.map((c) => c[1]);
    const outflow = legs.find((l) => l.type === "share_buyout_outflow");
    expect(outflow).toBeDefined();
    expect(outflow?.amount).toBe(-1_000_000);
    expect((outflow?.subjectId as ObjectId).equals(w.acq)).toBe(true);

    // The shell's cash is not created or destroyed: it leaves the target and
    // lands on the acquirer, so the two legs must net to zero.
    const shellLegs = legs.filter((l) => l.type === "corp_dissolution_distribution");
    expect(shellLegs).toHaveLength(2);
    expect(shellLegs.reduce((sum, l) => sum + l.amount, 0)).toBe(0);
  });

  it("tags every holder ledger leg with the acquisition kind and turn", async () => {
    const w = buildAcquisitionWorld();
    await executeAgreedAcquisition({ db: w.db, offer: w.offer as never, currentTurn: 200 });
    const calls = vi.mocked(emitTx).mock.calls.map((c) => c[1]);
    const payouts = calls.filter((l) => l.type === "share_buyout_payout");
    // Four ledgered holder buckets (character x2, imperial, corporate, treasury).
    expect(payouts).toHaveLength(5);
    for (const leg of payouts) {
      expect(leg.turn).toBe(200);
      expect((leg.meta as Record<string, unknown>).kind).toBe("agreed_acquisition");
    }
  });

  it("moves the target bank to the acquirer instead of deleting it (ticket-1267)", async () => {
    const w = buildAcquisitionWorld({ charter: true });
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });

    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bankCharterTransferred).toBe(true);
    const balances = await readBalances(w);
    expect(balances.targetGone).toBe(true);
    const acquirer = await w.memory.collection("corporations").findOne({ _id: w.acq });
    expect(acquirer?.bankCharter).toMatchObject({ charteredTurn: 150, currency: "USD" });
    const tgtHex = w.tgt.toHexString();
    const acqHex = w.acq.toHexString();
    // Every satellite row re-keyed off the shell exactly once.
    expect(
      await w.memory.collection("bankLoans").countDocuments({ bankCorporationId: w.tgt })
    ).toBe(0);
    expect(
      await w.memory.collection("bankLoans").countDocuments({ bankCorporationId: w.acq })
    ).toBe(1);
    expect(
      await w.memory.collection("interbankLoans").countDocuments({
        $or: [{ lenderCorporationId: w.tgt }, { borrowerCorporationId: w.tgt }],
      })
    ).toBe(0);
    expect(await w.memory.collection("savingsAccounts").countDocuments({ holder: tgtHex })).toBe(0);
    expect(await w.memory.collection("savingsAccounts").countDocuments({ holder: acqHex })).toBe(1);
    expect(
      await w.memory
        .collection("characters")
        .countDocuments({ "currencyBalances.savingsHolder.USD": tgtHex })
    ).toBe(0);
  });

  it("hands the target's live extraction contracts to the acquirer", async () => {
    const w = buildAcquisitionWorld({ extractionContracts: true });
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(r.ok).toBe(true);
    const contracts = w.memory.collection("extractionContracts");
    expect(await contracts.countDocuments({ corporationId: w.acq })).toBe(1);
    expect(await contracts.countDocuments({ corporationId: w.tgt })).toBe(1);
    expect(
      await contracts.countDocuments({ corporationId: w.tgt, revokedTurn: { $exists: true } })
    ).toBe(1);
  });

  it("blocks acquiring a banked target when the acquirer already operates a bank", async () => {
    const w = buildAcquisitionWorld({ charter: true, acquirerCharter: true });
    const r = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/already operates a bank/);
      expect(r.status).toBe(400);
    }
    const balances = await readBalances(w);
    expect(balances.acquirer).toBe(ACQUIRER_CASH);
    expect(balances.charA).toBe(0);
    expect(balances.targetGone).toBe(false);
    expect(
      await w.memory.collection("acquisitionSettlements").countDocuments({ _id: w.offerId })
    ).toBe(0);
  });
});

// These fixtures exercise settlement/recovery, including legacy negotiated prices.
// The independent safeguards suite exercises real valuation and first-run rejection.
vi.mock("./referenceValuation", () => ({
  referenceValuation: vi.fn().mockResolvedValue({
    valuationAnchor: 0,
    minimumPriceAnchor: 0,
    liquidCapitalAnchor: 0,
    sectorNpvAnchor: 0,
    portfolioAnchor: 0,
    bankEquityAnchor: 0,
    debtAnchor: 0,
  }),
  referenceValuationAnchor: vi.fn().mockResolvedValue(0),
}));
