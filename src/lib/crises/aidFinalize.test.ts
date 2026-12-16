vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
import { approvalDeltaUpdate } from "@/lib/approval/rules/adjustment";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import {
  processCrisisAidResolutions,
  reverseCrisisAidPenalties,
  isResolvedBillStatus,
} from "./aidFinalize";
import type { CrisisAidCommitment } from "@/lib/db/types/crisisAid";
import { AID_FAILED_PENALTY, AID_PENALTY_TURNS } from "@/lib/constants/crises";
import { refundTreasurySpend } from "@/lib/budget/treasurySpend";
import { applyEffectsForCrisis } from "@/lib/crises/interactionEngine";

vi.mock("@/lib/wireEvent", () => ({ logWireEvent: vi.fn().mockResolvedValue(undefined) }));

// Mock applyEffectsForCrisis so we don't need to set up crisisInteractions in every test.
vi.mock("@/lib/crises/interactionEngine", () => ({
  applyEffectsForCrisis: vi.fn().mockResolvedValue(undefined),
}));

// Mock applyCrisisEffects - approval-only reversal; don't need real stateMetrics.
vi.mock("@/lib/crises/applyEffects", () => ({
  applyCrisisEffects: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/budget/treasurySpend", () => ({
  refundTreasurySpend: vi.fn().mockResolvedValue(undefined),
  spendFromTreasury: vi.fn().mockResolvedValue({
    fromSurplus: 10_000,
    addedToDebt: 0,
    newTreasuryBalance: 90_000,
    newDebtPrincipal: 0,
  }),
}));

let db: MockDb;

function makeCommitment(over: Partial<CrisisAidCommitment> = {}): CrisisAidCommitment {
  return {
    _id: new ObjectId(),
    crisisId: new ObjectId(),
    billId: new ObjectId(),
    senderCountryId: "US",
    proposerCharacterId: new ObjectId(),
    proposerName: "P",
    amountLocal: 10_000,
    amountPctGdp: 0.01,
    recoveryEffects: [],
    senderEffects: [],
    treasuryDebited: 10_000,
    status: "pending",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
  };
}

beforeEach(() => {
  db = createMockDb();
  // Pre-instantiate all collections the code touches.
  ["crisisAidCommitments", "bills", "federalBudget", "governmentApprovals"].forEach((c) =>
    db.collection(c)
  );
  vi.clearAllMocks();
});

// ── isResolvedBillStatus ──────────────────────────────────────────────────────

describe("isResolvedBillStatus", () => {
  it("classifies 'signed' as passed", () => {
    expect(isResolvedBillStatus("signed")).toBe("passed");
  });

  it("classifies 'failed' as failed", () => {
    expect(isResolvedBillStatus("failed")).toBe("failed");
  });

  it("classifies 'withdrawn' as failed", () => {
    expect(isResolvedBillStatus("withdrawn")).toBe("failed");
  });

  it("classifies 'override_failed' as failed", () => {
    expect(isResolvedBillStatus("override_failed")).toBe("failed");
  });

  it("returns null for 'active' (still in-flight)", () => {
    expect(isResolvedBillStatus("active")).toBeNull();
  });
});

// ── processCrisisAidResolutions - PASSED path ────────────────────────────────

describe("processCrisisAidResolutions - passed", () => {
  it("looks up all pending bills once and defers the wire until after commit", async () => {
    const signed = makeCommitment();
    const missing = makeCommitment();
    const active = makeCommitment();
    db.collectionMocks.crisisAidCommitments.find.mockReturnValue({
      toArray: async () => [signed, missing, active],
    });
    db.collectionMocks.bills.find.mockReturnValue({
      toArray: async () => [
        { _id: active.billId, status: "active" },
        { _id: signed.billId, status: "signed" },
      ],
    });
    const jobs: Array<() => Promise<void>> = [];
    const result = await processCrisisAidResolutions(db as unknown as Db, 100, (_label, job) => {
      jobs.push(job);
    });
    expect(result).toEqual({ passed: 1, failed: 0 });
    expect(db.collectionMocks.bills.find).toHaveBeenCalledExactlyOnceWith(
      { _id: { $in: [signed.billId, missing.billId, active.billId] } },
      { projection: { status: 1 } }
    );
    expect(jobs).toHaveLength(1);
    const { logWireEvent } = await import("@/lib/wireEvent");
    expect(logWireEvent).not.toHaveBeenCalled();
    await jobs[0]!();
    expect(logWireEvent).toHaveBeenCalledTimes(1);
  });

  it("marks a commitment as passed when its bill is signed", async () => {
    const c = makeCommitment();

    // Drive find() → pending list
    db.collectionMocks["crisisAidCommitments"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([c]),
    });

    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: c.billId, status: "signed" }]),
    });

    const res = await processCrisisAidResolutions(db as unknown as Db, 100);

    expect(res).toEqual({ passed: 1, failed: 0 });

    // commitment updated to "passed"
    const updateCalls = db.collectionMocks["crisisAidCommitments"]!.updateOne.mock.calls;
    const passedCall = updateCalls.find(
      (call) => (call[1] as { $set?: Record<string, unknown> })?.$set?.status === "passed"
    );
    expect(passedCall).toBeDefined();
  });
});

// ── processCrisisAidResolutions - FAILED path ────────────────────────────────

describe("processCrisisAidResolutions - failed", () => {
  it("claws back and applies penalty when the bill fails", async () => {
    const c = makeCommitment(); // recoveryEffects:[], senderEffects:[] → no-ops

    // Drive find() → pending list
    db.collectionMocks["crisisAidCommitments"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([c]),
    });

    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: c.billId, status: "failed" }]),
    });

    const res = await processCrisisAidResolutions(db as unknown as Db, 100);

    expect(res).toEqual({ passed: 0, failed: 1 });

    // governmentApprovals.updateOne called with $inc.approvalRating === -AID_FAILED_PENALTY
    const approvalCalls = db.collectionMocks["governmentApprovals"]!.updateOne.mock.calls;
    const penaltyCall = approvalCalls.find(
      (call) => JSON.stringify(call[1]) === JSON.stringify(approvalDeltaUpdate(-AID_FAILED_PENALTY))
    );
    expect(penaltyCall).toBeDefined();

    // crisisAidCommitments.updateOne called with status:"failed"
    const commitmentCalls = db.collectionMocks["crisisAidCommitments"]!.updateOne.mock.calls;
    const failedCall = commitmentCalls.find(
      (call) => (call[1] as { $set?: Record<string, unknown> })?.$set?.status === "failed"
    );
    expect(failedCall).toBeDefined();

    // approvalPenaltyExpiresTurn > currentTurn (100)
    const expiresTurn = (failedCall![1] as { $set?: Record<string, unknown> })?.$set
      ?.approvalPenaltyExpiresTurn as number;
    expect(expiresTurn).toBe(100 + AID_PENALTY_TURNS);
    expect(refundTreasurySpend).toHaveBeenCalledWith(
      expect.anything(),
      "US",
      10_000,
      expect.objectContaining({ key: `crisis-aid:${c.crisisId.toString()}:US` })
    );
  });

  it("does nothing when another pass already clawed the commitment back", async () => {
    const c = makeCommitment();
    db.collectionMocks["crisisAidCommitments"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([c]),
    });
    db.collectionMocks["crisisAidCommitments"]!.updateOne.mockResolvedValue({
      modifiedCount: 0,
      matchedCount: 0,
    });
    db.collectionMocks["bills"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: c.billId, status: "failed" }]),
    });
    await processCrisisAidResolutions(db as unknown as Db, 100);
    expect(refundTreasurySpend).not.toHaveBeenCalled();
    expect(applyEffectsForCrisis).not.toHaveBeenCalled();
    expect(db.collectionMocks["governmentApprovals"]!.updateOne).not.toHaveBeenCalled();
  });
});

// ── reverseCrisisAidPenalties ─────────────────────────────────────────────────

describe("reverseCrisisAidPenalties", () => {
  it("reverses the penalty for expired commitments and returns the count", async () => {
    const c = makeCommitment({
      status: "failed",
      approvalPenaltyExpiresTurn: 100,
      penaltyReversed: false,
    });

    // Drive find() → one due commitment
    db.collectionMocks["crisisAidCommitments"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([c]),
    });

    db.collectionMocks["crisisAidCommitments"]!.bulkWrite.mockResolvedValue({ matchedCount: 1 });
    const n = await reverseCrisisAidPenalties(db as unknown as Db, 100);

    expect(n).toBe(1);

    const approvalOps = db.collectionMocks["governmentApprovals"]!.bulkWrite.mock.calls.flatMap(
      (call) => call[0]
    );
    expect(approvalOps).toContainEqual({
      updateOne: { filter: { _id: "US" }, update: approvalDeltaUpdate(AID_FAILED_PENALTY) },
    });
    expect(db.collectionMocks["crisisAidCommitments"]!.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: c._id, penaltyReversed: { $ne: true } },
          update: { $set: { penaltyReversed: true, updatedAt: expect.any(Date) } },
        },
      },
    ]);
  });

  it("returns 0 when no commitments are due", async () => {
    // find() → empty list (nothing expired yet)
    db.collectionMocks["crisisAidCommitments"]!.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const n = await reverseCrisisAidPenalties(db as unknown as Db, 99);
    expect(n).toBe(0);
    expect(db.collectionMocks["governmentApprovals"]!.updateOne).not.toHaveBeenCalled();
  });
});
