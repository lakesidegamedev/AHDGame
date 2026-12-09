/**
 * State-based regression test: blocking a merger review while a matching
 * pending acquisition offer holds an in-progress settlement must compensate
 * that settlement (refunding the undelivered remainder and releasing the
 * target claim) rather than leaving funds or locks stranded.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { MergerReview } from "@/lib/db/types/mergerReview";
import {
  buildAcquisitionWorld,
  defaultSlices,
  readBalances,
  ACQUIRER_CASH,
} from "../commands/acquisitions/acquisitionSettlementWorld";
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
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/corporations/mergerReview/gate", () => ({
  assertMergerClearance: vi.fn().mockResolvedValue({ ok: true }),
  acquisitionsBarredByDivestiture: vi.fn().mockReturnValue(null),
}));
vi.mock("../commands/acquisitions/referenceValuation", () => ({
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

import { executeAgreedAcquisition } from "../commands/acquisitions/executeAgreedAcquisition";
import { loadAcquisitionSettlement } from "../commands/acquisitions/acquisitionSettlement";
import { decideMergerReview } from "./lifecycle";

type WriteEntry = { collection: string; op: WriteOp };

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

describe("decideMergerReview blocking an offer with an in-progress settlement", () => {
  beforeEach(() => vi.clearAllMocks());

  it("compensates the settlement, refunds undelivered cash, and releases the target claim", async () => {
    const log = await referenceLog();
    const holderMoney = log
      .map((e, i) => ({ ...e, i }))
      .filter(
        (e) =>
          e.op === "updateOne" &&
          (e.collection === "characters" || e.collection === "imperialCharacters")
      );
    expect(holderMoney.length).toBeGreaterThanOrEqual(2);

    const w = buildAcquisitionWorld({});
    const faulty = withInjectedCrash(w.memory, {
      onCall: holderMoney[1].i + 2,
      afterWrite: true,
    });
    const crashed = await executeAgreedAcquisition({
      db: faulty.db,
      offer: w.offer as never,
      currentTurn: 200,
    }).catch((err) => err);
    expect(crashed).toBeInstanceOf(InjectedCrash);
    expect((await loadAcquisitionSettlement(w.db, w.offerId))?.status).toBe("in_progress");

    const review: MergerReview = {
      _id: new ObjectId(),
      acquirerCorporationId: w.acq,
      targetCorporationId: w.tgt,
      acquirerName: "AcquireCo",
      targetName: "TargetCo",
      countryId: "US",
      authoritySeatId: "attorney_general",
      lawLevel: 2,
      thresholdPercent: 60,
      leadSectorType: "manufacturing",
      combinedSharePercent: 75,
      overlaps: [],
      trigger: "agreedAcquisition",
      status: "pending",
      openedAtTurn: 200,
      decideByTurn: 224,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as MergerReview;
    w.memory.seed("mergerReviews", [review as never]);

    const decided = await decideMergerReview(w.db, {
      review,
      decision: "blocked",
      currentTurn: 224,
    });
    expect(decided.ok).toBe(true);

    const offer = await w.memory.collection("acquisitionOffers").findOne({ _id: w.offerId });
    expect(offer?.status).toBe("rejected");

    const settlement = await loadAcquisitionSettlement(w.db, w.offerId);
    expect(settlement?.status).toBe("compensated");
    const slices = defaultSlices(w.price);
    const delivered = slices.charA + slices.charB;
    expect(settlement?.refundTotal).toBe(w.price - delivered);

    const balances = await readBalances(w);
    expect(balances.charA).toBe(slices.charA);
    expect(balances.charB).toBe(slices.charB);
    expect(balances.imperial).toBe(0);
    expect(balances.acquirer).toBe(ACQUIRER_CASH - delivered);
    expect(balances.targetGone).toBe(false);

    const target = await w.memory.collection("corporations").findOne({ _id: w.tgt });
    expect(target?.acquisitionSettlementId).toBeUndefined();
  });
});
