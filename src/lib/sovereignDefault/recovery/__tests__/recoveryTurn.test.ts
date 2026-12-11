import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Db } from "mongodb";

vi.mock("../../crisisNews", () => ({
  emitRecoveryCompleteNews: vi.fn().mockResolvedValue(undefined),
}));

import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { drainDeferredTurnWork } from "@/lib/turn/deferredTurnWork";
import { processSovereignRecoveryTurn } from "../recoveryTurn";
import { emitRecoveryCompleteNews } from "../../crisisNews";
import { RECOVERY_FLOOR_TURNS, RECOVERY_DISCIPLINE_REQUIRED_STREAK } from "../../constants";

interface FakeBudget {
  _id: string;
  countryId: string;
  sovereignCrisisState: string;
  crisisChoice?: "repudiate" | "restructure";
  creditRating?: "AAA" | "BB" | "CCC";
  debtToGdpRatio?: number;
  lastDefaultTurn?: number;
  recoveryStartedAt?: { turn: number } | null;
  recoveryFiscalDisciplineStreak?: number;
  recoveryGdpPenaltyTurnsRemaining?: number | null;
  recoveryGdpPenaltyPercent?: number | null;
  marketAccessLockedUntilTurn?: number | null;
  failedAuctionConsecutiveCount?: number;
  revenue?: { total: number };
  spending?: { total: number; debtInterest: number };
}

function makeDb(rows: FakeBudget[]) {
  let active = [...rows];
  const sets: Array<{ id: string; $set: Record<string, unknown> }> = [];
  const db = {
    collection: vi.fn(() => ({
      find: vi.fn().mockReturnValue({
        toArray: vi
          .fn()
          .mockImplementation(async () =>
            active.filter(
              (r) => r.sovereignCrisisState === "recovering" || r.lastDefaultTurn != null
            )
          ),
      }),
      bulkWrite: vi.fn(
        async (
          ops: {
            updateOne: { filter: { _id: string }; update: { $set: Record<string, unknown> } };
          }[]
        ) => {
          for (const { updateOne: op } of ops) {
            sets.push({ id: op.filter._id, $set: op.update.$set });
            active = active.map((r) => (r._id === op.filter._id ? { ...r, ...op.update.$set } : r));
          }
          return { matchedCount: ops.length, modifiedCount: ops.length };
        }
      ),
      updateOne: vi.fn(async (filter: { _id: string }, u: Record<string, unknown>) => {
        sets.push({ id: filter._id, $set: u.$set as Record<string, unknown> });
        active = active.map((r) => (r._id === filter._id ? { ...r, ...(u.$set as object) } : r));
        return { acknowledged: true, modifiedCount: 1 };
      }),
    })),
  } as unknown as Db;
  return { db, sets };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("processSovereignRecoveryTurn", () => {
  it("corrects a settled historic default in place and releases its rating at expiry", async () => {
    const { db, sets } = makeDb([
      {
        _id: "federal",
        countryId: "US",
        sovereignCrisisState: "normal",
        lastDefaultTurn: 388,
        crisisChoice: "repudiate",
        creditRating: "AAA",
        debtToGdpRatio: 0,
      },
    ]);

    expect(await processSovereignRecoveryTurn(db, 554)).toEqual({
      countriesEvaluated: 0,
      countriesExited: [],
    });
    await processSovereignRecoveryTurn(db, 555);
    await processSovereignRecoveryTurn(db, 964);

    expect(sets.map((row) => row.$set)).toEqual([{ creditRating: "BB" }, { creditRating: "AAA" }]);
  });

  it("restores the downgrade for countries already recovering with a stale rating", async () => {
    const recovering = { sovereignCrisisState: "recovering", recoveryStartedAt: { turn: 100 } };
    const { db, sets } = makeDb([
      {
        ...recovering,
        _id: "federal",
        countryId: "US",
        crisisChoice: "repudiate",
        creditRating: "AAA",
      },
      {
        ...recovering,
        _id: "NG",
        countryId: "NG",
        crisisChoice: "restructure",
        creditRating: "AAA",
      },
      {
        ...recovering,
        _id: "CN",
        countryId: "CN",
        crisisChoice: "restructure",
        creditRating: "CCC",
      },
    ]);

    await processSovereignRecoveryTurn(db, 120);

    expect(sets[0].$set.creditRating).toBe("CCC");
    expect(sets[1].$set.creditRating).toBe("B");
    expect(sets[2].$set).not.toHaveProperty("creditRating");
  });

  it("evaluates only countries in recovering state", async () => {
    const { db, sets } = makeDb([
      {
        _id: "federal",
        countryId: "US",
        sovereignCrisisState: "recovering",
        recoveryStartedAt: { turn: 100 },
        recoveryFiscalDisciplineStreak: 0,
        revenue: { total: 1000 },
        spending: { total: 1500, debtInterest: 600 },
      },
      {
        _id: "UK",
        countryId: "UK",
        sovereignCrisisState: "normal",
        revenue: { total: 800 },
        spending: { total: 900, debtInterest: 100 },
      },
    ]);
    const r = await processSovereignRecoveryTurn(db, 105);
    expect(r.countriesEvaluated).toBe(1);
    expect(sets).toHaveLength(1);
    expect(sets[0].id).toBe("federal");
  });

  it("increments streak when in good standing", async () => {
    const { db, sets } = makeDb([
      {
        _id: "federal",
        countryId: "US",
        sovereignCrisisState: "recovering",
        recoveryStartedAt: { turn: 100 },
        recoveryFiscalDisciplineStreak: 2,
        revenue: { total: 1000 },
        spending: { total: 900, debtInterest: 200 },
      },
    ]);
    await processSovereignRecoveryTurn(db, 110);
    expect(sets[0].$set.recoveryFiscalDisciplineStreak).toBe(3);
  });

  it("resets streak when not in good standing", async () => {
    const { db, sets } = makeDb([
      {
        _id: "federal",
        countryId: "US",
        sovereignCrisisState: "recovering",
        recoveryStartedAt: { turn: 100 },
        recoveryFiscalDisciplineStreak: 4,
        revenue: { total: 500 },
        spending: { total: 1500, debtInterest: 100 },
      },
    ]);
    await processSovereignRecoveryTurn(db, 110);
    expect(sets[0].$set.recoveryFiscalDisciplineStreak).toBe(0);
  });

  it("exits recovery and emits news when both floor and streak satisfied", async () => {
    const { db, sets } = makeDb([
      {
        _id: "federal",
        countryId: "US",
        sovereignCrisisState: "recovering",
        recoveryStartedAt: { turn: 100 },
        recoveryFiscalDisciplineStreak: RECOVERY_DISCIPLINE_REQUIRED_STREAK - 1,
        revenue: { total: 1000 },
        spending: { total: 900, debtInterest: 200 },
      },
    ]);
    await processSovereignRecoveryTurn(db, 100 + RECOVERY_FLOOR_TURNS);
    expect(sets[0].$set.sovereignCrisisState).toBe("normal");
    expect(emitRecoveryCompleteNews).not.toHaveBeenCalled();
    await drainDeferredTurnWork();
    expect(emitRecoveryCompleteNews).toHaveBeenCalledWith("US", 100 + RECOVERY_FLOOR_TURNS);
  });

  it("skips settlement when a recovery row has no transition", async () => {
    const { db, sets } = makeDb([
      { _id: "federal", countryId: "US", sovereignCrisisState: "recovering" },
    ]);
    expect(await processSovereignRecoveryTurn(db, 100)).toEqual({
      countriesEvaluated: 1,
      countriesExited: [],
    });
    expect(sets).toHaveLength(0);
    expect(withTurnValueSettlement).not.toHaveBeenCalled();
  });

  it("returns empty report when no countries are recovering", async () => {
    const { db } = makeDb([{ _id: "federal", countryId: "US", sovereignCrisisState: "normal" }]);
    const r = await processSovereignRecoveryTurn(db, 100);
    expect(r.countriesEvaluated).toBe(0);
    expect(r.countriesExited).toEqual([]);
  });
});

// Formula/transport fixture; atomic monetary tests exercise the real settlement.
vi.mock("@/lib/turn/withTurnValueSettlement", () => ({
  withTurnValueSettlement: vi.fn(
    async (db: unknown, _phase: string, _turn: number, work: (db: unknown) => unknown) => work(db)
  ),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  afterCommit: async (_db: unknown, work: () => unknown) => work(),
}));
