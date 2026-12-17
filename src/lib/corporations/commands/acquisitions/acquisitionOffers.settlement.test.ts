import { referenceValuation } from "./referenceValuation";
/**
 * Offer-layer guard over the durable acquisition settlement.
 *
 * `resolveAcquisitionOfferStatus` (withdraw/reject) must compensate a running
 * settlement before closing the offer, and `acceptAcquisitionOffer` must close
 * terminal runs as `failed` (never back to `pending`) while leaving retryable
 * runs resumable. Every test is state-based: real executor, in-memory
 * collections, absolute balances. The suite imports the offers module (which
 * pulls the executor) on every run, so a module-cycle hang would fail here,
 * bounded by the repo's 15s per-test timeout.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import {
  buildAcquisitionWorld,
  defaultSlices,
  readBalances,
  ACQUIRER_CASH,
  SHELL_CASH,
  type AcquisitionWorld,
} from "./acquisitionSettlementWorld";
import { withInjectedCrash, InjectedCrash, type WriteOp } from "@/lib/test-utils/faultyDb";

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
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn().mockResolvedValue({ ok: true }),
  acquisitionsBarredByDivestiture: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/corporations/mergerReview/lifecycle", () => ({
  attachMergerRemedy: vi.fn().mockResolvedValue(undefined),
}));

import { assertMergerClearance } from "@/lib/corporations/mergerReview/gate";
import { executeAgreedAcquisition } from "./executeAgreedAcquisition";
import {
  ACQUISITION_OFFER_DURATION_TURNS,
  listDealsForCorp,
  proposeAcquisitionOffer,
  acceptAcquisitionOffer,
  resolveAcquisitionOfferStatus,
  resumeStrandedAcceptedOffers,
  STRANDED_ACCEPTED_OFFER_MS,
} from "./acquisitionOffers";
import { loadAcquisitionSettlement } from "./acquisitionSettlement";

type WriteEntry = { collection: string; op: WriteOp };

/** Shell cash below the default price, so the player-run price floor admits the accept. */
const ACCEPTABLE_SHELL_CASH = 100_000;

async function referenceLog(): Promise<WriteEntry[]> {
  const w = buildAcquisitionWorld({});
  const faulty = withInjectedCrash(w.memory, { onCall: Number.MAX_SAFE_INTEGER });
  const r = await executeAgreedAcquisition({
    db: faulty.db,
    offer: w.offer as never,
    currentTurn: 200,
  });
  expect(r.ok).toBe(true);
  return faulty.log;
}

/** Crash the executor mid-payout (debit plus two holder legs landed), offer untouched. */
async function crashMidPayout(): Promise<AcquisitionWorld> {
  const log = await referenceLog();
  const holderMoney = log
    .map((e, i) => ({ ...e, i }))
    .filter(
      (e) =>
        e.op === "updateOne" &&
        (e.collection === "characters" || e.collection === "imperialCharacters")
    );
  expect(holderMoney.length).toBeGreaterThanOrEqual(2);
  const world = buildAcquisitionWorld({});
  const faulty = withInjectedCrash(world.memory, {
    onCall: holderMoney[1].i + 2,
    afterWrite: true,
  });
  const crashed = await executeAgreedAcquisition({
    db: faulty.db,
    offer: world.offer as never,
    currentTurn: 200,
  }).catch((err) => err);
  expect(crashed).toBeInstanceOf(InjectedCrash);
  const settlement = await loadAcquisitionSettlement(world.db, world.offerId);
  expect(settlement?.status).toBe("in_progress");
  return world;
}

async function offerStatus(w: AcquisitionWorld): Promise<unknown> {
  return (await w.memory.collection("acquisitionOffers").findOne({ _id: w.offerId }))?.status;
}

describe("resolveAcquisitionOfferStatus over settlement states", () => {
  beforeEach(() => vi.clearAllMocks());

  it("withdraws a pending offer with no settlement without touching money", async () => {
    const w = buildAcquisitionWorld({});
    const r = await resolveAcquisitionOfferStatus(w.db, w.offer as never, "withdrawn", 200);
    expect(r).toMatchObject({ ok: true });
    expect(await offerStatus(w)).toBe("withdrawn");
    expect(
      await w.memory.collection("acquisitionSettlements").countDocuments({ _id: w.offerId })
    ).toBe(0);
    const b = await readBalances(w);
    expect(b.acquirer).toBe(ACQUIRER_CASH);
    expect(b.charA).toBe(0);
  });

  it("rejects a pending offer with no settlement without touching money", async () => {
    const w = buildAcquisitionWorld({});
    const r = await resolveAcquisitionOfferStatus(w.db, w.offer as never, "rejected", 200);
    expect(r).toMatchObject({ ok: true });
    expect(await offerStatus(w)).toBe("rejected");
    expect(
      await w.memory.collection("acquisitionSettlements").countDocuments({ _id: w.offerId })
    ).toBe(0);
  });

  it("withdraw compensates a running settlement: refund is exactly price-minus-delivered", async () => {
    const w = await crashMidPayout();
    const slices = defaultSlices(w.price);
    const r = await resolveAcquisitionOfferStatus(w.db, w.offer as never, "withdrawn", 200);
    expect(r).toMatchObject({ ok: true });
    expect(await offerStatus(w)).toBe("withdrawn");
    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    // Two holder legs landed before the crash; the refund is the remainder.
    const delivered = slices.charA + slices.charB;
    expect(settlement?.refundTotal).toBe(w.price - delivered);
    const b = await readBalances(w);
    expect(b.charA).toBe(slices.charA);
    expect(b.charB).toBe(slices.charB);
    expect(b.imperial).toBe(0);
    expect(b.acquirer).toBe(ACQUIRER_CASH - w.price + (w.price - delivered));
    expect(b.targetGone).toBe(false);
    // The target claim is released and execution past the closure is terminal:
    // this is the compensated-guard path that must resolve, never hang.
    const target = await w.memory.collection("corporations").findOne({ _id: w.tgt });
    expect(target?.acquisitionSettlementId).toBeUndefined();
    const retry = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(retry).toMatchObject({ ok: false, status: 409, terminal: true });
    expect(await readBalances(w)).toEqual(b);
  });

  it("withdraw after shell cash landed unwinds exactly (marked and money-only windows)", async () => {
    // The shell credit created money on the acquirer without debiting the
    // target, so compensation must take it back acquirer-side only (never
    // credit the target, never shrink the price refund for it). Both crash
    // windows must converge: after the applied mark, and after the money
    // alone (flag clear, stamp present), which the compensation reconciles.
    for (const moneyOnly of [false, true]) {
      const log = await referenceLog();
      const fundWrites = log
        .map((e, i) => ({ ...e, i }))
        .filter((e) => e.collection === "indexFunds" && e.op === "updateOne");
      expect(fundWrites.length).toBeGreaterThanOrEqual(2);
      const shellIdx = log.findIndex(
        (e, i) =>
          i > fundWrites[fundWrites.length - 1].i &&
          e.collection === "corporations" &&
          e.op === "updateOne"
      );
      expect(shellIdx).toBeGreaterThan(0);
      expect(log[shellIdx + 1]).toMatchObject({
        collection: "acquisitionSettlements",
        op: "updateOne",
      });
      const world = buildAcquisitionWorld({});
      const faulty = withInjectedCrash(world.memory, {
        onCall: shellIdx + (moneyOnly ? 1 : 2),
        afterWrite: true,
      });
      const crashed = await executeAgreedAcquisition({
        db: faulty.db,
        offer: world.offer as never,
        currentTurn: 200,
      }).catch((err) => err);
      expect(crashed).toBeInstanceOf(InjectedCrash);

      const r = await resolveAcquisitionOfferStatus(
        world.db,
        world.offer as never,
        "withdrawn",
        200
      );
      expect(r).toMatchObject({ ok: true });
      expect(await offerStatus(world)).toBe("withdrawn");
      const settlement = await loadAcquisitionSettlement(world.db, world.offerId);
      expect(settlement?.status).toBe("compensated");
      // Every holder bucket landed before the shell cash, so the refund is
      // exactly price-minus-holders = 0; the shell take-back washes the rest.
      const slices = defaultSlices(world.price);
      expect(settlement?.refundTotal).toBe(0);
      const b = await readBalances(world);
      expect(b.charA).toBe(slices.charA);
      expect(b.charB).toBe(slices.charB);
      expect(b.imperial).toBe(slices.imperial);
      expect(b.corpHolder).toBe(1_000 + slices.corp);
      expect(b.fundCash).toBe(slices.fund);
      expect(b.treasury).toBe(slices.float);
      expect(b.acquirer).toBe(ACQUIRER_CASH - world.price);
      expect(b.targetGone).toBe(false);
      const target = await world.memory.collection("corporations").findOne({ _id: world.tgt });
      expect(target?.liquidCapital).toBe(SHELL_CASH);
      const retry = await executeAgreedAcquisition({
        db: world.db,
        offer: world.offer as never,
        currentTurn: 200,
      });
      expect(retry).toMatchObject({ ok: false, status: 409, terminal: true });
      expect(await readBalances(world)).toEqual(b);
    }
  });

  it("reject compensates a running settlement the same way withdraw does", async () => {
    const w = await crashMidPayout();
    const slices = defaultSlices(w.price);
    const r = await resolveAcquisitionOfferStatus(w.db, w.offer as never, "rejected", 200);
    expect(r).toMatchObject({ ok: true });
    expect(await offerStatus(w)).toBe("rejected");
    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    expect(settlement?.refundTotal).toBe(w.price - (slices.charA + slices.charB));
    const retry = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(retry).toMatchObject({ ok: false, status: 409, terminal: true });
  });

  it("withdraw past a compensated settlement does not refund twice", async () => {
    const w = await crashMidPayout();
    const first = await resolveAcquisitionOfferStatus(w.db, w.offer as never, "withdrawn", 200);
    expect(first).toMatchObject({ ok: true });
    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    const refundTotal = settlement?.refundTotal;
    const balances = await readBalances(w);
    // The offer is closed, so a second resolve is a 409 with nothing moved.
    const again = await resolveAcquisitionOfferStatus(
      w.db,
      { ...w.offer, status: "withdrawn" } as never,
      "withdrawn",
      200
    );
    expect(again).toMatchObject({ ok: false, status: 409 });
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.refundTotal).toBe(refundTotal);
    expect(await readBalances(w)).toEqual(balances);
  });

  it("withdraw on a committed (applied) offer is rejected and moves nothing", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    const accepted = await acceptAcquisitionOffer(w.db, {
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(accepted.ok).toBe(true);
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.status).toBe("applied");
    const balances = await readBalances(w);
    const r = await resolveAcquisitionOfferStatus(
      w.db,
      { ...w.offer, status: "accepted" } as never,
      "withdrawn",
      200
    );
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(await readBalances(w)).toEqual(balances);
  });
});

describe("acceptAcquisitionOffer settlement close-out", () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses to accept once the target holds more cash than the price, moving nothing", async () => {
    vi.mocked(referenceValuation).mockResolvedValueOnce({ minimumPriceAnchor: 5_000_000 } as never);
    // Default world: the target holds 5M and the pending offer pays 1M.
    const w = buildAcquisitionWorld({});
    const r = await acceptAcquisitionOffer(w.db, { offer: w.offer as never, currentTurn: 200 });
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(await offerStatus(w)).toBe("pending");
    expect(
      await w.memory.collection("acquisitionSettlements").countDocuments({ _id: w.offerId })
    ).toBe(0);
    const b = await readBalances(w);
    expect(b.acquirer).toBe(ACQUIRER_CASH);
    expect(b.targetGone).toBe(false);
  });

  it("a terminal failure closes the offer as failed, never back to pending", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    await w.memory.collection("imperialCharacters").deleteOne({ _id: w.imperial });
    const r = await acceptAcquisitionOffer(w.db, { offer: w.offer as never, currentTurn: 200 });
    expect(r.ok).toBe(false);
    expect(await offerStatus(w)).toBe("failed");
    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    // The debit never landed (the plan was unpayable up front): full balance kept.
    const b = await readBalances(w);
    expect(b.acquirer).toBe(ACQUIRER_CASH);
    expect(b.charA).toBe(0);
    // Closed offers do not re-open: re-accept is a 409, execution is terminal.
    const reAccept = await acceptAcquisitionOffer(w.db, {
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(reAccept).toMatchObject({ ok: false, status: 409 });
    const retry = await executeAgreedAcquisition({
      db: w.db,
      offer: w.offer as never,
      currentTurn: 200,
    });
    expect(retry).toMatchObject({ ok: false, status: 409, terminal: true });
  });

  it("a retryable failure returns the offer to pending and succeeds on re-accept", async () => {
    const w = buildAcquisitionWorld({ acquirerCash: 100, shellCash: ACCEPTABLE_SHELL_CASH });
    const r = await acceptAcquisitionOffer(w.db, { offer: w.offer as never, currentTurn: 200 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/insufficient corporate funds/i);
    expect(await offerStatus(w)).toBe("pending");
    // Fund the acquirer and re-accept: the pinned record replays, no double-pay.
    await w.memory
      .collection("corporations")
      .updateOne({ _id: w.acq }, { $set: { liquidCapital: ACQUIRER_CASH } });
    const retry = await acceptAcquisitionOffer(w.db, { offer: w.offer as never, currentTurn: 200 });
    expect(retry.ok).toBe(true);
    const b = await readBalances(w);
    expect(b.acquirer).toBe(ACQUIRER_CASH - w.price + w.shellCash);
    expect(b.charA).toBe(defaultSlices(w.price).charA);
    expect(b.targetGone).toBe(true);
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.status).toBe("applied");
  });
});

describe("accept path writes are guarded on accepted", () => {
  beforeEach(() => vi.clearAllMocks());

  it("a crash restore does not overwrite an offer someone else withdrew", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    const faulty = withInjectedCrash(w.memory, {
      collection: "acquisitionSettlements",
      op: "insertOne",
      onCall: 1,
    });
    const realCollection = faulty.db.collection.bind(faulty.db);
    const db = {
      ...faulty.db,
      collection: (name: string) => {
        const col = realCollection(name);
        if (name !== "acquisitionOffers") return col;
        return new Proxy(col, {
          get(target, key, receiver) {
            if (key !== "updateOne") return Reflect.get(target, key, receiver);
            return async (filter: never, update: { $set?: { status?: string } }, opts: never) => {
              if (update.$set?.status === "pending") {
                await target.updateOne({ _id: w.offerId }, { $set: { status: "withdrawn" } });
              }
              return target.updateOne(filter, update, opts);
            };
          },
        });
      },
    };
    await expect(
      acceptAcquisitionOffer(db as never, { offer: w.offer as never, currentTurn: 200 })
    ).rejects.toBeInstanceOf(InjectedCrash);
    expect(await offerStatus(w)).toBe("withdrawn");
  });
});

describe("resumeStrandedAcceptedOffers", () => {
  beforeEach(() => vi.clearAllMocks());

  async function strand(w: AcquisitionWorld, updatedAt: Date): Promise<void> {
    await w.memory
      .collection("acquisitionOffers")
      .updateOne(
        { _id: w.offerId },
        { $set: { status: "accepted", resolvedAtTurn: 200, updatedAt } }
      );
  }

  it("finishes a crashed settlement exactly once and leaves the offer accepted", async () => {
    const w = await crashMidPayout();
    const now = new Date();
    await strand(w, new Date(now.getTime() - STRANDED_ACCEPTED_OFFER_MS - 1000));

    const first = await resumeStrandedAcceptedOffers(w.db, 200, now);
    expect(first).toEqual({ resumed: 1, failed: 0 });
    expect(await offerStatus(w)).toBe("accepted");
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.status).toBe("applied");
    const b = await readBalances(w);
    expect(b.acquirer).toBe(ACQUIRER_CASH - w.price + w.shellCash);
    expect(b.charA).toBe(defaultSlices(w.price).charA);
    expect(b.targetGone).toBe(true);

    const second = await resumeStrandedAcceptedOffers(w.db, 200, new Date(now.getTime() + 60_000));
    expect(second).toEqual({ resumed: 0, failed: 0 });
    expect(await readBalances(w)).toEqual(b);
  });

  it("leaves a recently touched accepted offer alone", async () => {
    const w = await crashMidPayout();
    const now = new Date();
    await strand(w, new Date(now.getTime() - 1000));
    const before = await readBalances(w);
    expect(await resumeStrandedAcceptedOffers(w.db, 200, now)).toEqual({ resumed: 0, failed: 0 });
    expect(await readBalances(w)).toEqual(before);
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.status).toBe("in_progress");
  });

  it("closes a stranded offer as failed when the settlement ends terminal", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    await w.memory.collection("imperialCharacters").deleteOne({ _id: w.imperial });
    const now = new Date();
    await strand(w, new Date(now.getTime() - STRANDED_ACCEPTED_OFFER_MS - 1000));
    expect(await resumeStrandedAcceptedOffers(w.db, 200, now)).toEqual({ resumed: 0, failed: 1 });
    expect(await offerStatus(w)).toBe("failed");
    expect((await readBalances(w)).acquirer).toBe(ACQUIRER_CASH);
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

describe("expired offers retain a recovery executor", () => {
  it("rolls back an interrupted expiry refund and concurrent listings compensate once", async () => {
    const w = await crashMidPayout();
    await w.db
      .collection<{ _id: string }>("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 1000 } });
    const before = await readBalances(w);
    const fault = withInjectedCrash(w.memory, {
      collection: "corporations",
      op: "updateOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(listDealsForCorp(fault.db, w.acq)).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(await offerStatus(w)).toBe("pending");
    expect(await readBalances(w)).toEqual(before);
    await Promise.all([listDealsForCorp(w.db, w.acq), listDealsForCorp(w.db, w.acq)]);
    expect(await offerStatus(w)).toBe("expired");
    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    const delivered = defaultSlices(w.price).charA + defaultSlices(w.price).charB;
    expect((await readBalances(w)).acquirer).toBe(ACQUIRER_CASH - delivered);
    const balances = await readBalances(w);
    await listDealsForCorp(w.db, w.acq);
    expect(await readBalances(w)).toEqual(balances);
  });
});

describe("merger review referral expiry and stale offer cleanup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("extends an acquisition offer's expiry past the merger review deadline when referred", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    await w.memory
      .collection("acquisitionOffers")
      .updateOne({ _id: w.offerId }, { $set: { expiresAtTurn: 205 } });
    vi.mocked(assertMergerClearance).mockResolvedValueOnce({
      ok: false,
      status: 409,
      referred: true,
      error: "Referred to the Attorney General",
      review: { status: "pending", decideByTurn: 224 } as never,
    });

    const r = await acceptAcquisitionOffer(w.db, {
      offer: { ...w.offer, expiresAtTurn: 205 } as never,
      currentTurn: 200,
    });
    expect(r).toMatchObject({ ok: false, status: 409 });
    const updated = await w.memory.collection("acquisitionOffers").findOne({ _id: w.offerId });
    expect(updated?.status).toBe("pending");
    expect(updated?.expiresAtTurn).toBe(224 + ACQUISITION_OFFER_DURATION_TURNS);
  });

  it("lazily expires a past-due pending offer on re-proposal instead of returning 409", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    await w.memory
      .collection("acquisitionOffers")
      .updateOne({ _id: w.offerId }, { $set: { expiresAtTurn: 199 } });
    const acquirer = await w.memory.collection("corporations").findOne({ _id: w.acq });
    const target = await w.memory.collection("corporations").findOne({ _id: w.tgt });

    const r = await proposeAcquisitionOffer(w.db, {
      acquirer: acquirer as never,
      target: target as never,
      priceAnchor: 2_000_000,
      proposerCharacterId: new ObjectId(),
      currentTurn: 200,
    });
    expect(r.ok).toBe(true);
    expect(await offerStatus(w)).toBe("expired");
  });

  it("closes a pending offer stranded behind a blocked merger review so resubmission succeeds", async () => {
    const w = buildAcquisitionWorld({ shellCash: ACCEPTABLE_SHELL_CASH });
    w.memory.seed("mergerReviews", [
      {
        _id: new ObjectId(),
        acquirerCorporationId: w.acq,
        targetCorporationId: w.tgt,
        status: "blocked",
        resolvedBy: "deadline",
      },
    ]);
    const acquirer = await w.memory.collection("corporations").findOne({ _id: w.acq });
    const target = await w.memory.collection("corporations").findOne({ _id: w.tgt });

    const r = await proposeAcquisitionOffer(w.db, {
      acquirer: acquirer as never,
      target: target as never,
      priceAnchor: 2_000_000,
      proposerCharacterId: new ObjectId(),
      currentTurn: 200,
    });
    expect(r.ok).toBe(true);
    expect(await offerStatus(w)).toBe("rejected");
  });
});
