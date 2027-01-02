import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { MergerReview } from "@/lib/db/types/mergerReview";

vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
vi.mock("@/lib/nationalization/treasury", () => ({
  collectFundedCorporationPayment: vi.fn(async () => null),
  creditTreasuryProceedsFromAnchor: vi.fn(),
}));
vi.mock("@/lib/financialTxLog/atomicCashGuard", () => ({
  atomicallyDebitCorpLiquidCapital: vi.fn(),
}));
vi.mock("@/lib/financialTxLog/emit", () => ({ emitTx: vi.fn() }));
vi.mock("@/lib/currency/corporationCapital", () => ({
  anchorToCorpLiquidCapital: (a: number) => a,
  corpLiquidCapitalToAnchor: (a: number) => a,
  fxRateForCorpFromMap: vi.fn((_corp: unknown, rates: ReadonlyMap<string, number>) => {
    return rates.get("USD") ?? 1;
  }),
  getCorpFxRate: vi.fn().mockResolvedValue(1),
  resolveCorpLiquidCurrencyCode: () => "USD",
}));
vi.mock("@/lib/market/featureFlag", () => ({
  getMarketSystemModeForDb: vi.fn().mockResolvedValue("off"),
  marketAtLeast: () => false,
}));
vi.mock("../corpMarketShare", () => ({ loadIndustryBasis: vi.fn() }));
vi.mock("./divestiture", () => ({
  controlChildrenFromCorporations: vi.fn(() => new Map()),
  loadControlChildren: vi.fn().mockResolvedValue(new Map()),
  controlledGroupIds: vi.fn(),
  settleDivestitureIfSatisfied: vi.fn().mockResolvedValue(false),
}));
vi.mock("../commands/acquisitions/resolveAcquisitionOfferStatus", () => ({
  resolveAcquisitionOfferStatus: vi.fn().mockResolvedValue({ ok: true }),
}));

import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { creditTreasuryProceedsFromAnchor } from "@/lib/nationalization/treasury";
import { loadIndustryBasis } from "../corpMarketShare";
import { getCorpFxRate } from "@/lib/currency/corporationCapital";
import {
  controlledGroupIds,
  loadControlChildren,
  settleDivestitureIfSatisfied,
} from "./divestiture";
import { resolveAcquisitionOfferStatus } from "../commands/acquisitions/resolveAcquisitionOfferStatus";
import {
  attachMergerRemedy,
  decideMergerReview,
  fineOverdueDivestitures,
  resolveDueMergerReviews,
} from "./lifecycle";
import { MERGER_REMEDY_OVERDUE_FINE_RATE, MERGER_REMEDY_TURNS } from "./constants";

const ACQ = new ObjectId();
const SUB = new ObjectId();

function makeReview(over: Partial<MergerReview> = {}): MergerReview {
  return {
    _id: new ObjectId(),
    acquirerCorporationId: ACQ,
    targetCorporationId: new ObjectId(),
    acquirerName: "AcquireCo",
    targetName: "TargetCo",
    countryId: "US",
    authoritySeatId: "attorney_general",
    lawLevel: 2,
    thresholdPercent: 60,
    leadSectorType: "manufacturing",
    combinedSharePercent: 70,
    overlaps: [],
    trigger: "agreedAcquisition",
    status: "pending",
    openedAtTurn: 100,
    decideByTurn: 106,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  } as MergerReview;
}

function makeDb(
  opts: {
    claimed?: boolean;
    pending?: MergerReview[];
    overdue?: unknown[];
    pendingOffers?: unknown[];
  } = {}
) {
  const reviewUpdate = vi.fn().mockResolvedValue({ matchedCount: opts.claimed === false ? 0 : 1 });
  const corpUpdate = vi.fn().mockResolvedValue({ matchedCount: 1 });
  const offerFind = vi.fn(() => ({ toArray: () => Promise.resolve(opts.pendingOffers ?? []) }));
  const db = {
    collection: vi.fn((name: string) => {
      if (name === "mergerReviews")
        return {
          updateOne: reviewUpdate,
          find: () => ({ toArray: () => Promise.resolve(opts.pending ?? []) }),
        };
      if (name === "corporations")
        return {
          updateOne: corpUpdate,
          find: () => ({
            toArray: () => Promise.resolve(opts.overdue ?? []),
            project: () => ({ toArray: () => Promise.resolve([]) }),
          }),
        };
      if (name === "acquisitionOffers")
        return {
          find: offerFind,
        };
      return {};
    }),
  } as unknown as Db;
  return { db, reviewUpdate, corpUpdate, offerFind };
}

describe("decideMergerReview", () => {
  beforeEach(() => vi.clearAllMocks());

  it("stamps an authority decision and always remedies the industry that tripped", async () => {
    const { db, reviewUpdate } = makeDb();
    const decider = new ObjectId();
    const r = await decideMergerReview(db, {
      review: makeReview({ leadSectorType: "steel" as never }),
      decision: "clearedWithRemedy",
      currentTurn: 104,
      decidedByCharacterId: decider,
    });
    expect(r.ok).toBe(true);
    const set = reviewUpdate.mock.calls[0][1].$set;
    expect(set.status).toBe("clearedWithRemedy");
    expect(set.resolvedBy).toBe("authority");
    expect(set.remedySectorType).toBe("steel");
    expect(set.decidedByCharacterId).toBe(decider);
  });

  it("stamps the deadline path as such and names no decider", async () => {
    const { db, reviewUpdate } = makeDb();
    await decideMergerReview(db, { review: makeReview(), decision: "cleared", currentTurn: 106 });
    const set = reviewUpdate.mock.calls[0][1].$set;
    expect(set.resolvedBy).toBe("deadline");
    expect(set.decidedByCharacterId).toBeUndefined();
  });

  it("attaches no remedy to a plain clearance", async () => {
    const { db, reviewUpdate } = makeDb();
    await decideMergerReview(db, { review: makeReview(), decision: "cleared", currentTurn: 104 });
    expect(reviewUpdate.mock.calls[0][1].$set.remedySectorType).toBeUndefined();
  });

  it("refuses to decide a review that is no longer pending", async () => {
    const { db, reviewUpdate } = makeDb();
    const r = await decideMergerReview(db, {
      review: makeReview({ status: "cleared" }),
      decision: "blocked",
      currentTurn: 104,
    });
    expect(r.ok).toBe(false);
    expect(reviewUpdate).not.toHaveBeenCalled();
  });

  it("loses the race rather than double-deciding when the claim does not match", async () => {
    const { db } = makeDb({ claimed: false });
    const r = await decideMergerReview(db, {
      review: makeReview(),
      decision: "blocked",
      currentTurn: 104,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(409);
  });

  it("routes matching pending acquisition offers through resolveAcquisitionOfferStatus when blocked", async () => {
    const review = makeReview();
    const pendingOffer = {
      _id: new ObjectId(),
      acquirerCorporationId: review.acquirerCorporationId,
      targetCorporationId: review.targetCorporationId,
      status: "pending",
    };
    const { db, offerFind } = makeDb({ pendingOffers: [pendingOffer] });
    const r = await decideMergerReview(db, {
      review,
      decision: "blocked",
      currentTurn: 124,
    });
    expect(r.ok).toBe(true);
    expect(offerFind).toHaveBeenCalledWith({
      acquirerCorporationId: review.acquirerCorporationId,
      targetCorporationId: review.targetCorporationId,
      status: "pending",
    });
    expect(vi.mocked(resolveAcquisitionOfferStatus)).toHaveBeenCalledWith(
      db,
      pendingOffer,
      "rejected",
      124
    );
  });

  it("leaves matching pending acquisition offers open when a review is cleared", async () => {
    const { db, offerFind } = makeDb();
    const r = await decideMergerReview(db, {
      review: makeReview(),
      decision: "cleared",
      currentTurn: 110,
      decidedByCharacterId: new ObjectId(),
    });
    expect(r.ok).toBe(true);
    expect(offerFind).not.toHaveBeenCalled();
    expect(vi.mocked(resolveAcquisitionOfferStatus)).not.toHaveBeenCalled();
  });

  it("lets a seated authority overturn a blocked review to cleared or clearedWithRemedy", async () => {
    const { db, reviewUpdate } = makeDb();
    const ag = new ObjectId();
    const blocked = makeReview({
      status: "blocked",
      resolvedBy: "deadline",
      decisionNote: "old note",
    });

    const cleared = await decideMergerReview(db, {
      review: blocked,
      decision: "cleared",
      currentTurn: 130,
      decidedByCharacterId: ag,
    });
    expect(cleared.ok).toBe(true);
    expect(reviewUpdate.mock.calls[0][0]).toEqual({ _id: blocked._id, status: "blocked" });
    expect(reviewUpdate.mock.calls[0][1].$set).toMatchObject({
      status: "cleared",
      resolvedBy: "authority",
      decidedByCharacterId: ag,
      resolvedAtTurn: 130,
    });
    expect(reviewUpdate.mock.calls[0][1].$unset).toEqual({ decisionNote: "" });

    const withRemedy = await decideMergerReview(db, {
      review: makeReview({
        status: "blocked",
        resolvedBy: "authority",
        leadSectorType: "steel" as never,
      }),
      decision: "clearedWithRemedy",
      currentTurn: 131,
      decidedByCharacterId: ag,
      decisionNote: "Approve with divestiture",
    });
    expect(withRemedy.ok).toBe(true);
    expect(reviewUpdate.mock.calls[1][1].$set).toMatchObject({
      status: "clearedWithRemedy",
      remedySectorType: "steel",
      decisionNote: "Approve with divestiture",
    });
  });

  it("refuses deadline overturns and re-blocking an already blocked review", async () => {
    const { db, reviewUpdate } = makeDb();
    const blocked = makeReview({ status: "blocked", resolvedBy: "deadline" });

    const byDeadline = await decideMergerReview(db, {
      review: blocked,
      decision: "cleared",
      currentTurn: 130,
    });
    expect(byDeadline).toMatchObject({ ok: false, status: 409 });

    const reblock = await decideMergerReview(db, {
      review: blocked,
      decision: "blocked",
      currentTurn: 130,
      decidedByCharacterId: new ObjectId(),
    });
    expect(reblock).toMatchObject({ ok: false, status: 409 });
    expect(reviewUpdate).not.toHaveBeenCalled();
  });
});

describe("resolveDueMergerReviews", () => {
  beforeEach(() => vi.clearAllMocks());

  it("resolves each due referral on the published bands", async () => {
    const pending = [
      makeReview({ combinedSharePercent: 62 }), // +2  → cleared
      makeReview({ combinedSharePercent: 68 }), // +8  → remedy
      makeReview({ combinedSharePercent: 90 }), // +30 → blocked
    ];
    const { db, reviewUpdate } = makeDb({ pending });
    const r = await resolveDueMergerReviews(db, 110);
    expect(r.resolved).toBe(3);
    const statuses = reviewUpdate.mock.calls.map((c) => c[1].$set.status);
    expect(statuses).toEqual(["cleared", "clearedWithRemedy", "blocked"]);
  });
});

describe("attachMergerRemedy", () => {
  beforeEach(() => vi.clearAllMocks());

  it("binds the obligation to the acquirer with the review's own threshold", async () => {
    const { db, corpUpdate } = makeDb();
    const review = makeReview({
      status: "clearedWithRemedy",
      remedySectorType: "steel" as never,
      thresholdPercent: 50,
    });
    await attachMergerRemedy(db, review, ACQ, 200);
    const obligation = corpUpdate.mock.calls[0][1].$set.pendingDivestiture;
    expect(obligation.sectorType).toBe("steel");
    expect(obligation.dueTurn).toBe(200 + MERGER_REMEDY_TURNS);
    expect(obligation.thresholdPercent).toBe(50);
  });

  it("binds nothing when the clearance carried no condition", async () => {
    const { db, corpUpdate } = makeDb();
    await attachMergerRemedy(db, makeReview({ status: "cleared" }), ACQ, 200);
    expect(corpUpdate).not.toHaveBeenCalled();
  });
});

describe("fineOverdueDivestitures", () => {
  const overdueCorp = {
    _id: ACQ,
    name: "AcquireCo",
    liquidCurrencyCode: "USD",
    pendingDivestiture: {
      reviewId: new ObjectId(),
      sectorType: "steel",
      dueTurn: 199,
      thresholdPercent: 60,
      countryId: "US",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(settleDivestitureIfSatisfied).mockResolvedValue(false);
    vi.mocked(atomicallyDebitCorpLiquidCapital).mockResolvedValue({ ok: true, newBalance: 0 });
    vi.mocked(controlledGroupIds).mockResolvedValue(new Set([ACQ.toString(), SUB.toString()]));
    vi.mocked(loadIndustryBasis).mockResolvedValue(
      new Map([
        [
          "steel",
          {
            basisByCorp: new Map(),
            // The group's revenue is split across the parent and a controlled
            // subsidiary; an outsider's revenue must not be counted.
            anchorByCorp: new Map([
              [ACQ.toString(), 400],
              [SUB.toString(), 600],
              [new ObjectId().toString(), 9_000],
            ]),
            basisMarket: 10_000,
          },
        ],
      ]) as never
    );
  });

  it("shares the control scan, market basis and currency quote across overdue orders", async () => {
    const second = { ...overdueCorp, _id: new ObjectId() };
    const { db } = makeDb({ overdue: [overdueCorp, second] });
    const firstGroup = new Set([ACQ.toString()]);
    const secondGroup = new Set([SUB.toString()]);
    vi.mocked(controlledGroupIds)
      .mockResolvedValueOnce(firstGroup)
      .mockResolvedValueOnce(secondGroup);
    expect(await fineOverdueDivestitures(db, 200)).toEqual({
      fined: 2,
      cleared: 0,
      totalAnchor: 50,
    });
    expect(loadControlChildren).toHaveBeenCalledTimes(1);
    expect(loadIndustryBasis).toHaveBeenCalledTimes(1);
    expect(getCorpFxRate).toHaveBeenCalledTimes(1);
    const checks = vi.mocked(settleDivestitureIfSatisfied).mock.calls;
    expect(checks[0][2]?.group).toBe(firstGroup);
    expect(checks[1][2]?.group).toBe(secondGroup);
    expect(checks[0][2]?.basis).toBe(checks[1][2]?.basis);
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital).mock.calls.map((call) => call[2])).toEqual([
      20, 30,
    ]);
  });

  it("skips the industry and ownership reads without overdue orders", async () => {
    const { db } = makeDb();
    expect(await fineOverdueDivestitures(db, 200)).toEqual({
      fined: 0,
      cleared: 0,
      totalAnchor: 0,
    });
    expect(loadControlChildren).not.toHaveBeenCalled();
    expect(loadIndustryBasis).not.toHaveBeenCalled();
  });

  it("reuses provided lookups for control children, industry basis, and fx rates", async () => {
    const { db } = makeDb({ overdue: [overdueCorp] });
    const lookups = {
      corporations: [overdueCorp as never],
      stateCountryMap: new Map([["st-1", "US"]]),
      exchangeRatesByCurrency: new Map([["USD" as const, 2]]),
      corpById: new Map(),
    };
    expect(await fineOverdueDivestitures(db, 200, lookups)).toEqual({
      fined: 1,
      cleared: 0,
      totalAnchor: 50,
    });
    expect(loadControlChildren).not.toHaveBeenCalled();
    expect(getCorpFxRate).not.toHaveBeenCalled();
    expect(loadIndustryBasis).toHaveBeenCalledWith(db, "US", ["steel"], false, lookups);
  });

  it("fines on the whole controlled group's revenue, not just the parent's", async () => {
    const { db } = makeDb({ overdue: [overdueCorp] });
    const r = await fineOverdueDivestitures(db, 200);
    expect(r.fined).toBe(1);
    // (400 + 600) × 5% = 50. The unrelated 9,000 is excluded.
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).toHaveBeenCalledWith(
      db,
      ACQ,
      1_000 * MERGER_REMEDY_OVERDUE_FINE_RATE,
      { corporateObligation: true }
    );
    // The treasury is credited the ANCHOR amount, so the receiving country
    // converts into its own currency rather than banking the payer's local
    // figure verbatim.
    expect(vi.mocked(creditTreasuryProceedsFromAnchor)).toHaveBeenCalledWith(
      db,
      "US",
      50,
      expect.any(Date),
      // The fine's corporation row lacks a government side, so the treasury witnesses it.
      { flow: "regulatory_fine" }
    );
  });

  it("discharges instead of fining when the group has already sold down", async () => {
    vi.mocked(settleDivestitureIfSatisfied).mockResolvedValue(true);
    const { db } = makeDb({ overdue: [overdueCorp] });
    const r = await fineOverdueDivestitures(db, 200);
    expect(r.fined).toBe(0);
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).not.toHaveBeenCalled();
  });

  it("escalates the fine rate as a divestiture stays overdue, capped at 30%", async () => {
    const { db } = makeDb({ overdue: [overdueCorp] });
    // dueTurn = 199, currentTurn = 212 => 13 turns overdue => 10%
    await fineOverdueDivestitures(db, 212);
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).toHaveBeenLastCalledWith(db, ACQ, 100, {
      corporateObligation: true,
    });

    // dueTurn = 199, currentTurn = 230 => 31 turns overdue => 20%
    await fineOverdueDivestitures(db, 230);
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).toHaveBeenLastCalledWith(db, ACQ, 200, {
      corporateObligation: true,
    });

    // dueTurn = 199, currentTurn = 300 => 101 turns overdue => capped at 30%
    await fineOverdueDivestitures(db, 300);
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).toHaveBeenLastCalledWith(db, ACQ, 300, {
      corporateObligation: true,
    });
  });

  it("leaves the order standing when the corp cannot pay, rather than waiving it", async () => {
    vi.mocked(atomicallyDebitCorpLiquidCapital).mockResolvedValue({
      ok: false,
      error: "Insufficient corporate funds",
    } as never);
    const { db, corpUpdate } = makeDb({ overdue: [overdueCorp] });
    const r = await fineOverdueDivestitures(db, 200);
    expect(r.fined).toBe(0);
    expect(vi.mocked(creditTreasuryProceedsFromAnchor)).not.toHaveBeenCalled();
    // No $unset of the obligation — it is retried next turn.
    expect(corpUpdate).not.toHaveBeenCalled();
  });

  it("clears an overdue JP manufacturing order with zero share without fining even if another order throws", async () => {
    const jpCorpId = new ObjectId();
    const brokenCorp = {
      ...overdueCorp,
      _id: new ObjectId(),
      name: "Broken Corp",
    };
    const jpCorp = {
      _id: jpCorpId,
      name: "Zero JP Share Corp",
      countryId: "US",
      userId: new ObjectId(),
      pendingDivestiture: {
        reviewId: new ObjectId(),
        sectorType: "manufacturing",
        dueTurn: 20,
        thresholdPercent: 50,
        countryId: "JP",
      },
    };
    vi.mocked(settleDivestitureIfSatisfied)
      .mockRejectedValueOnce(new Error("transient db read error"))
      .mockResolvedValueOnce(true);

    const { db } = makeDb({ overdue: [brokenCorp, jpCorp] });
    const r = await fineOverdueDivestitures(db, 463);
    expect(r).toEqual({ fined: 0, cleared: 1, totalAnchor: 0 });
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).not.toHaveBeenCalled();
  });

  it("auto-clears a compliant non-overdue order before its deadline without levying a fine", async () => {
    const compliantNotDue = {
      ...overdueCorp,
      _id: new ObjectId(),
      pendingDivestiture: { ...overdueCorp.pendingDivestiture, dueTurn: 210 },
    };
    const nonCompliantNotDue = {
      ...overdueCorp,
      _id: new ObjectId(),
      pendingDivestiture: { ...overdueCorp.pendingDivestiture, dueTurn: 210 },
    };
    vi.mocked(settleDivestitureIfSatisfied)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const { db } = makeDb({ overdue: [compliantNotDue, nonCompliantNotDue] });
    const r = await fineOverdueDivestitures(db, 200);
    expect(r).toEqual({ fined: 0, cleared: 1, totalAnchor: 0 });
    expect(vi.mocked(atomicallyDebitCorpLiquidCapital)).not.toHaveBeenCalled();
  });
});

it("requires a player ruling on a share stake and leaves merger offers alone", async () => {
  const review = makeReview({
    trigger: "crossOwnership",
    crossOwnership: { maxShares: 250, totalShares: 1000, buyerRoot: "buyer", targetRoot: "target" },
  });
  const { db, reviewUpdate, offerFind } = makeDb({ pending: [review] });
  await expect(resolveDueMergerReviews(db, 200)).resolves.toEqual({ resolved: 0 });
  expect(reviewUpdate).not.toHaveBeenCalled();
  await expect(
    decideMergerReview(db, {
      review,
      decision: "clearedWithRemedy",
      currentTurn: 200,
      decidedByCharacterId: ACQ,
    })
  ).resolves.toMatchObject({ ok: false });
  await expect(
    decideMergerReview(db, {
      review,
      decision: "blocked",
      currentTurn: 200,
      decidedByCharacterId: ACQ,
    })
  ).resolves.toMatchObject({ ok: true, review: { status: "blocked", resolvedBy: "authority" } });
  expect(offerFind).not.toHaveBeenCalled();
});
