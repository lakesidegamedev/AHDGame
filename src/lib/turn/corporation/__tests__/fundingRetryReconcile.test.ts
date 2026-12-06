import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { applyMoneyMove, type MoneyMove } from "@/lib/banking/moneyMove";
import { reconcileAppliedFunding } from "../fundingRetryReconcile";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const v = { currencyCode: "ATS", localPerAnchor: 10 };
const batch = (amounts: Record<string, number>): MoneyMove => ({
  key: "producer_investment_funding-batch:epoch:697",
  kind: "producer_investment_funding",
  turn: 697,
  record: { batchIndependentDebits: true },
  legs: Object.entries(amounts).flatMap(([id, amount]) => [
    { kind: "mint" as const, amount, valuation: v, note: "work" },
    {
      kind: "credit" as const,
      amount,
      valuation: v,
      collection: "producerEconomyAccounts",
      filter: { _id: id },
      path: "cash",
      note: "buyer",
    },
  ]),
});

describe("turn 697: a funding batch applied by a failed attempt", () => {
  it("is brought to each retry's amounts instead of stalling the turn", async () => {
    const memory = createInMemoryDb();
    memory.seed("producerEconomyAccounts", [
      { _id: "a", cash: 0 },
      { _id: "b", cash: 0 },
      { _id: "c", cash: 0 },
    ]);
    const db = memory as unknown as Db;
    expect((await applyMoneyMove(db, batch({ a: 100, b: 50 }))).status).toBe("applied");
    // The retry computes different amounts under the same key: the journal refuses it.
    const retry = batch({ a: 120, b: 30, c: 5 });
    expect((await applyMoneyMove(db, retry)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);
    const cash = async () =>
      Object.fromEntries(
        memory.collection("producerEconomyAccounts").docs.map((d) => [d._id, d.cash])
      );
    expect(await cash()).toEqual({ a: 120, b: 30, c: 5 });
    // The same retry again changes nothing; a later retry corrects from the corrected base.
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);
    expect(await cash()).toEqual({ a: 120, b: 30, c: 5 });
    expect(await reconcileAppliedFunding(db, batch({ a: 90, b: 30 }))).toBe(true);
    expect(await cash()).toEqual({ a: 90, b: 30, c: 0 });
  });

  it("leaves other rejections alone", async () => {
    const memory = createInMemoryDb();
    const db = memory as unknown as Db;
    expect(await reconcileAppliedFunding(db, batch({ a: 1 }))).toBe(false);
    const debit: MoneyMove = {
      key: "x",
      kind: "k",
      turn: 1,
      legs: [
        {
          kind: "debit",
          amount: 1,
          collection: "c",
          filter: { _id: "a" },
          path: "cash",
          note: "n",
        },
      ],
    };
    expect(await reconcileAppliedFunding(db, debit)).toBe(false);
  });

  it("caps downward reclaims at available wallet cash when a downstream move swept savings", async () => {
    const memory = createInMemoryDb();
    memory.seed("producerEconomyAccounts", [
      { _id: "a", cash: 0 },
      { _id: "b", cash: 0 },
    ]);
    const db = memory as unknown as Db;
    expect((await applyMoneyMove(db, batch({ a: 500, b: 200 }))).status).toBe("applied");

    // Simulate household savings sweep leaving only $0.01 in wallet a.
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "a" }, { $set: { cash: 0.01 } });

    const retry = batch({ a: 450, b: 150 });
    expect((await applyMoneyMove(db, retry)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);

    const cash = () =>
      Object.fromEntries(
        memory.collection("producerEconomyAccounts").docs.map((d) => [d._id, d.cash])
      );
    expect(cash().a).toBeCloseTo(0, 6);
    expect(cash().b).toBeCloseTo(150, 6);

    // Repeating the same retry finds 0 remaining reclaimable cash on a and stays balanced.
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);
    expect(cash().a).toBeCloseTo(0, 6);
    expect(cash().b).toBeCloseTo(150, 6);
  });

  it("recovers a pre-existing partial retry correction with refused and low-cash debits", async () => {
    const memory = createInMemoryDb();
    memory.seed("producerEconomyAccounts", [
      { _id: "a", cash: 0 },
      { _id: "b", cash: 0 },
      { _id: "c", cash: 0 },
      { _id: "d", cash: 0 },
    ]);
    const db = memory as unknown as Db;
    expect((await applyMoneyMove(db, batch({ a: 500, b: 400, c: 300, d: 200 }))).status).toBe(
      "applied"
    );

    // Downstream sweep left only $0.01 in c and d, while a and b already lost 50 each in a crashed correction.
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "a" }, { $set: { cash: 450 } });
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "b" }, { $set: { cash: 350 } });
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "c" }, { $set: { cash: 0.01 } });
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "d" }, { $set: { cash: 0.01 } });

    const partialKey = "producer_investment_funding-batch:epoch:697:reconcile:partial9ecd";
    memory.seed("bankMoneyMoves", [
      {
        _id: partialKey,
        kind: "producer_investment_funding_retry_correction",
        turn: 697,
        status: "partial",
        genericMoneyMoveVersion: 2,
        ackRevision: 1,
        batchIndependentDebits: true,
        correctsKey: "producer_investment_funding-batch:epoch:697",
        error: "Leg 4 did not apply",
        legs: [
          {
            kind: "debit",
            amount: 50,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "a" },
            path: "cash",
            note: "retry correction",
            applied: true,
          },
          {
            kind: "burn",
            amount: 50,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
          {
            kind: "debit",
            amount: 50,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "b" },
            path: "cash",
            note: "retry correction",
            applied: true,
          },
          {
            kind: "burn",
            amount: 50,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
          {
            kind: "debit",
            amount: 50,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "c" },
            path: "cash",
            note: "retry correction",
            applied: false,
            refusal: "Leg 4 did not apply: guard failed.",
          },
          {
            kind: "burn",
            amount: 50,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
          {
            kind: "debit",
            amount: 50,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "d" },
            path: "cash",
            note: "retry correction",
            applied: false,
          },
          {
            kind: "burn",
            amount: 50,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
        ],
      },
    ]);

    const retry = batch({ a: 450, b: 350, c: 250, d: 150 });
    expect((await applyMoneyMove(db, retry)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);

    const recovered = memory
      .collection("bankMoneyMoves")
      .docs.find((d) => d._id === partialKey) as {
      status: string;
      legs: { applied?: boolean; kind: string }[];
      supersededDebits?: { filter?: { _id?: string } }[];
    };
    expect(recovered.status).toBe("applied");
    expect(recovered.legs).toHaveLength(4);
    expect(recovered.legs.every((l) => l.applied)).toBe(true);
    expect(recovered.supersededDebits?.map((d) => d.filter?._id).sort()).toEqual(["c", "d"]);

    const cash = Object.fromEntries(
      memory.collection("producerEconomyAccounts").docs.map((d) => [d._id, d.cash])
    );
    expect(cash.a).toBeCloseTo(450, 6);
    expect(cash.b).toBeCloseTo(350, 6);
    expect(cash.c).toBeCloseTo(0, 6);
    expect(cash.d).toBeCloseTo(0, 6);
  });

  it("closes an all-refused unapplied partial retry correction as rejected without a hole", async () => {
    const memory = createInMemoryDb();
    memory.seed("producerEconomyAccounts", [
      { _id: "a", cash: 0 },
      { _id: "b", cash: 0 },
    ]);
    const db = memory as unknown as Db;
    expect((await applyMoneyMove(db, batch({ a: 300, b: 200 }))).status).toBe("applied");

    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "a" }, { $set: { cash: 0 } });
    await memory
      .collection("producerEconomyAccounts")
      .updateOne({ _id: "b" }, { $set: { cash: 0 } });

    const partialKey = "producer_investment_funding-batch:epoch:697:reconcile:allrefused";
    memory.seed("bankMoneyMoves", [
      {
        _id: partialKey,
        kind: "producer_investment_funding_retry_correction",
        turn: 697,
        status: "partial",
        genericMoneyMoveVersion: 2,
        ackRevision: 1,
        batchIndependentDebits: true,
        legs: [
          {
            kind: "debit",
            amount: 40,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "a" },
            path: "cash",
            note: "retry correction",
            applied: false,
            refusal: "Leg 0 did not apply: guard failed.",
          },
          {
            kind: "burn",
            amount: 40,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
          {
            kind: "debit",
            amount: 20,
            valuation: v,
            collection: "producerEconomyAccounts",
            filter: { _id: "b" },
            path: "cash",
            note: "retry correction",
            applied: false,
          },
          {
            kind: "burn",
            amount: 20,
            valuation: v,
            note: "retry correction: funding lowered",
            applied: false,
          },
        ],
      },
    ]);

    const retry = batch({ a: 260, b: 180 });
    expect((await applyMoneyMove(db, retry)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, retry)).toBe(true);

    const closed = memory.collection("bankMoneyMoves").docs.find((d) => d._id === partialKey) as {
      status: string;
      legs: { applied?: boolean }[];
    };
    expect(closed.status).toBe("rejected");
    expect(closed.legs.every((l) => !l.applied)).toBe(true);
    const cash = Object.fromEntries(
      memory.collection("producerEconomyAccounts").docs.map((d) => [d._id, d.cash])
    );
    expect(cash).toEqual({ a: 0, b: 0 });
  });

  it("handles oscillating retry amounts without digest collision", async () => {
    const memory = createInMemoryDb();
    memory.seed("producerEconomyAccounts", [
      { _id: "a", cash: 0 },
      { _id: "b", cash: 0 },
    ]);
    const db = memory as unknown as Db;
    const planA = batch({ a: 100, b: 50 });
    const planB = batch({ a: 120, b: 30 });
    const planC = batch({ a: 105, b: 45 });
    expect((await applyMoneyMove(db, planA)).status).toBe("applied");

    expect((await applyMoneyMove(db, planB)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, planB)).toBe(true);

    expect((await applyMoneyMove(db, planC)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, planC)).toBe(true);

    // Retry returns to planB after planC already ran: must not collide with prior B correction.
    expect((await applyMoneyMove(db, planB)).status).toBe("rejected");
    expect(await reconcileAppliedFunding(db, planB)).toBe(true);

    const cash = Object.fromEntries(
      memory.collection("producerEconomyAccounts").docs.map((d) => [d._id, d.cash])
    );
    expect(cash).toEqual({ a: 120, b: 30 });
  });
});
