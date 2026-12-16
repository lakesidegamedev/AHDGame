/**
 * The real index-fund cron shares one queued-redemption claim budget across
 * funds (#3366). With more queued funds than claims, a fixed service order
 * would starve the funds at the back forever: holders keep queueing, the
 * front funds use every claim each turn, and the back funds never get one.
 * Every pass stays inside the budget, and every fund is eventually served.
 */
import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db, type Document, type UpdateOneModel } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
const createInMemoryDb = () => createTransactionalMemoryDb().memory;
import { getDb } from "@/lib/mongodb";
import type { IndexFund, IndexFundRedemptionQueueEntry } from "@/lib/db/types/indexFund";
import { runIndexFundCron } from "./fundCron";
import * as payouts from "./queuedPayoutBatch";
import { orderQueuedRedemptionFunds } from "./rules/queuedRedemptionRotation";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/transactionSupport", () => ({
  assertTransactionSupportAtBoot: vi.fn(async () => false),
}));

const NOW = new Date("2000-01-01T00:00:00Z");
const FUNDS = 5;
const BUDGET = 2;

function world() {
  const memory = createInMemoryDb();
  const db = memory as unknown as Db;
  const funds: IndexFund[] = Array.from({ length: FUNDS }, (_, i) => ({
    _id: new ObjectId(),
    slug: `fairness-${i}`,
    name: `Fairness ${i}`,
    tickerSymbol: `FR${i}`,
    scope: "country",
    kind: "broad",
    countryId: "US",
    anchorCurrencyCode: "USD",
    status: "active",
    quotedNav: 100,
    unitSupply: 10_000,
    reserveUnits: 0,
    cashAnchor: 1_000_000,
    holdings: [],
    targetConstituents: [],
    createdAt: NOW,
    updatedAt: NOW,
  }));
  const npps = funds.map((_, i) => ({
    _id: new ObjectId(),
    countryId: "US",
    name: `NPP ${i}`,
    nppInvestmentCashAnchor: 0,
  }));
  memory.seed("indexFunds", funds.map((f) => ({ ...f })) as never);
  memory.seed("npps", npps);
  memory.seed("gameConfig", [{ _id: "default", ledgerShadow: true }]);
  memory.seed("exchangeRates", [{ currencyCode: "USD", rate: 1 }]);
  memory.seed("gameState", [{ _id: "current", currentTurn: 1 }]);
  vi.mocked(getDb).mockResolvedValue(db);
  return { db, funds, npps, memory };
}

/** One fresh request per fund, as holders keep redeeming turn after turn. */
async function queueOnePerFund(w: ReturnType<typeof world>, turn: number): Promise<void> {
  const at = new Date(NOW.getTime() + turn);
  const entries: IndexFundRedemptionQueueEntry[] = w.funds.map((fund, i) => ({
    _id: new ObjectId(),
    fundId: fund._id,
    holderKind: "npp",
    nppId: w.npps[i]._id,
    units: 10,
    requestedNavAnchor: 100,
    requestedAmountAnchor: 1_000,
    paidAmountAnchor: 0,
    status: "queued",
    unitsBurnedAtRequest: true,
    createdAt: at,
    updatedAt: at,
  }));
  await w.db
    .collection<IndexFundRedemptionQueueEntry>("indexFundRedemptionQueue")
    .insertMany(entries);
}

async function servedFundIds(db: Db): Promise<Set<string>> {
  const rows = await db
    .collection<IndexFundRedemptionQueueEntry>("indexFundRedemptionQueue")
    .find({ paidAmountAnchor: { $gt: 0 } })
    .toArray();
  return new Set(rows.map((r) => String(r.fundId)));
}

describe("index fund cron queued-redemption fairness", () => {
  it("bounds claims per turn and serves every fund when funds outnumber claims", async () => {
    const w = world();
    const turns = Math.ceil(FUNDS / BUDGET);
    for (let turn = 11; turn < 11 + turns; turn++) {
      await queueOnePerFund(w, turn);
      const result = await runIndexFundCron(w.db, {
        currentTurn: turn,
        queuedRedemptionClaimsPerPass: BUDGET,
      });
      expect(result.errors).toEqual([]);
      expect(result.redemptionsPaid).toBeLessThanOrEqual(BUDGET);
      expect(result.redemptionsPaid).toBeGreaterThan(0);
    }
    expect((await servedFundIds(w.db)).size).toBe(FUNDS);

    // Each holder's queue entries record exactly the cash it was credited.
    const queue = await w.db
      .collection<IndexFundRedemptionQueueEntry>("indexFundRedemptionQueue")
      .find({})
      .toArray();
    const redeemed = await w.db
      .collection("financialTxLog")
      .find({ type: "index_fund_redeem" })
      .toArray();
    expect(redeemed.length).toBeGreaterThanOrEqual(FUNDS);
    expect(queue.filter((e) => e.status === "processing")).toEqual([]);
    for (const npp of w.npps) {
      const owed = String(npp._id);
      const paid = queue
        .filter((e) => String(e.nppId) === owed)
        .reduce((s, e) => s + e.paidAmountAnchor, 0);
      const credited = redeemed
        .filter((r) => String(r.subjectId) === owed)
        .reduce((s, r) => s + Number(r.anchorAmount), 0);
      expect(paid).toBeCloseTo(credited, 6);
    }
    // Snapshots still cover every fund on every turn.
    const snapshots = await w.db.collection("indexFundSnapshots").countDocuments({});
    expect(snapshots).toBe(FUNDS * turns);
  });

  it("settles both rotated claims in one transaction when their holders are disjoint", async () => {
    const w = world();
    const turn = 25;
    await queueOnePerFund(w, turn);
    const expected = orderQueuedRedemptionFunds(
      w.funds.map((fund) => String(fund._id)),
      BUDGET,
      turn
    ).slice(0, BUDGET);
    const wave = vi.spyOn(payouts, "settleQueuedPayoutWave");
    try {
      const result = await runIndexFundCron(w.db, {
        currentTurn: turn,
        queuedRedemptionClaimsPerPass: BUDGET,
      });
      expect(result.errors).toEqual([]);
      expect(result.redemptionsPaid).toBe(BUDGET);
      expect(wave).toHaveBeenCalledTimes(1);
      expect(wave.mock.calls[0][1].map(({ fund }) => String(fund._id))).toEqual(expected);
      expect(await wave.mock.results[0].value).toEqual([1, 1]);
      expect(await servedFundIds(w.db)).toEqual(new Set(expected));
    } finally {
      wave.mockRestore();
    }
  });

  it("starts the next disjoint fallback payout while the first payout is in flight", async () => {
    const w = world();
    const turn = 25;
    await queueOnePerFund(w, turn);
    const [first, second] = orderQueuedRedemptionFunds(
      w.funds.map((fund) => String(fund._id)),
      BUDGET,
      turn
    );
    const queue = w.memory.collection("indexFundRedemptionQueue");
    const entryIdByFund = new Map(
      queue.docs.map((entry) => [String(entry.fundId), String(entry._id)])
    );
    let releaseFirst!: () => void;
    const waitForRelease = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstFrozen = false;
    let secondFrozen = false;
    const write = queue.bulkWrite.bind(queue);
    vi.spyOn(queue, "bulkWrite").mockImplementation(async (ops) => {
      for (const op of ops) {
        const updateOne = op.updateOne as UpdateOneModel<Document> | undefined;
        if (!updateOne || Array.isArray(updateOne.update) || !updateOne.update.$set?.payoutBatch)
          continue;
        const { filter } = updateOne;
        if (String(filter._id) === entryIdByFund.get(first)) {
          firstFrozen = true;
          await waitForRelease;
        }
        if (String(filter._id) === entryIdByFund.get(second)) secondFrozen = true;
      }
      return write(ops);
    });

    // A successful combined transaction has no individual payout markers.
    // Exercise the same concurrency guarantee when its claim guard misses.
    const wave = vi.spyOn(payouts, "settleQueuedPayoutWave").mockResolvedValueOnce(undefined);
    const run = runIndexFundCron(w.db, {
      currentTurn: turn,
      queuedRedemptionClaimsPerPass: BUDGET,
    });
    try {
      await vi.waitFor(
        () => {
          expect(firstFrozen).toBe(true);
          expect(secondFrozen).toBe(true);
        },
        { timeout: 5000 }
      );
    } finally {
      wave.mockRestore();
      releaseFirst();
      const result = await run;
      expect(result.errors).toEqual([]);
      expect(result.redemptionsPaid).toBe(BUDGET);
    }
  });

  it("does not hold a disjoint payout behind funds sharing a holder", async () => {
    const w = world();
    const turn = 26;
    const [first, second, third] = orderQueuedRedemptionFunds(
      w.funds.map((fund) => String(fund._id)),
      3,
      turn
    );
    const indexOf = (id: string) => w.funds.findIndex((fund) => String(fund._id) === id);
    w.npps[indexOf(second)]._id = w.npps[indexOf(first)]._id;
    await queueOnePerFund(w, turn);
    const queue = w.memory.collection("indexFundRedemptionQueue");
    const entryIdByFund = new Map(
      queue.docs.map((entry) => [String(entry.fundId), String(entry._id)])
    );
    let releaseFirst!: () => void;
    const waitForRelease = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const started = new Set<string>();
    const write = queue.bulkWrite.bind(queue);
    vi.spyOn(queue, "bulkWrite").mockImplementation(async (ops) => {
      for (const op of ops) {
        const updateOne = op.updateOne as UpdateOneModel<Document> | undefined;
        if (!updateOne || Array.isArray(updateOne.update) || !updateOne.update.$set?.payoutBatch)
          continue;
        for (const [fundId, entryId] of entryIdByFund)
          if (String(updateOne.filter._id) === entryId) started.add(fundId);
        if (String(updateOne.filter._id) === entryIdByFund.get(first)) await waitForRelease;
      }
      return write(ops);
    });
    const run = runIndexFundCron(w.db, { currentTurn: turn, queuedRedemptionClaimsPerPass: 3 });
    try {
      await vi.waitFor(
        () => {
          expect(started.has(first)).toBe(true);
          expect(started.has(third)).toBe(true);
          expect(started.has(second)).toBe(false);
        },
        { timeout: 5000 }
      );
    } finally {
      releaseFirst();
      const result = await run;
      expect(result.errors).toEqual([]);
      expect(result.redemptionsPaid).toBe(3);
    }
  });

  it("snapshots the funds a redemption pass touched from one batched read", async () => {
    const w = world();
    await queueOnePerFund(w, 21);
    const funds = w.db.collection("indexFunds") as unknown as {
      findOne: (...args: unknown[]) => unknown;
      find: (...args: unknown[]) => unknown;
    };
    const fundIdStrings = new Set(w.funds.map((fund) => String(fund._id)));
    const findOne = vi.spyOn(funds, "findOne");
    const batched = vi.spyOn(funds, "find");

    const result = await runIndexFundCron(w.db, {
      currentTurn: 21,
      queuedRedemptionClaimsPerPass: BUDGET,
    });

    expect(result.redemptionsPaid).toBe(BUDGET);
    // A payout batch re-reads its fund once to pick up the settled cash. What it
    // must not add is one single-fund read per fund with a queue: the snapshots
    // load every touched fund in a single batched query after the pass.
    const singleFundReads = findOne.mock.calls.filter((call) =>
      fundIdStrings.has(String((call[0] as { _id?: unknown })?._id))
    );
    // One re-read per payout batch. The snapshot pass adds none: it reads every
    // fund with a queued redemption in the batched query asserted below.
    expect(singleFundReads.length).toBeLessThanOrEqual(BUDGET * 2);
    const batchedQueuedReads = batched.mock.calls.filter((call) => {
      const ids = (call[0] as { _id?: { $in?: unknown[] } })?._id?.$in;
      return Array.isArray(ids) && ids.some((id) => fundIdStrings.has(String(id)));
    });
    expect(batchedQueuedReads.length).toBeGreaterThanOrEqual(1);
  });
});
