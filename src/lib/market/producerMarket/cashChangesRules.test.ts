import { describe, expect, it } from "vitest";
import {
  closingProducerCash,
  ProducerCashChanges,
  ProducerCashOverdrawError,
  producerCashChangeMap,
  producerCashSnapshotTolerance,
  reconcileProducerCash,
} from "./cashChangesRules";

describe("producer cash movement accounting", () => {
  it("keeps a small movement through cancelling large movements", () => {
    const changes = new ProducerCashChanges(["buyer", "seller"]);
    changes.transfer("buyer", "seller", 1e16);
    changes.transfer("buyer", "seller", 0.1);
    changes.transfer("seller", "buyer", 1e16);
    expect(changes.rows()).toEqual([
      { accountId: "buyer", change: -0.1 },
      { accountId: "seller", change: 0.1 },
    ]);
  });

  it("rebases accumulated balance drift while preserving ordinary snapshots", () => {
    const opening = [
      { id: "buyer", cash: 6e12 },
      { id: "seller", cash: 100 },
    ];
    const changes = new ProducerCashChanges(opening.map((a) => a.id));
    let reported = opening[0].cash;
    for (let i = 0; i < 1000; i++) {
      changes.transfer("buyer", "seller", 0.1);
      reported -= 0.1;
    }
    const closing = closingProducerCash(opening, changes.rows(), [
      { id: "buyer", cash: reported },
      { id: "seller", cash: 200 },
    ]);
    expect(closing).toEqual([
      { id: "buyer", cash: 6e12 - 100 },
      { id: "seller", cash: 200 },
    ]);
    expect(reported).not.toBe(closing[0].cash);
    expect(
      closingProducerCash(
        [{ id: "x", cash: 1 }],
        [{ accountId: "x", change: 0 }],
        [{ id: "x", cash: 1 + Number.EPSILON }]
      )[0].cash
    ).toBe(1 + Number.EPSILON);
  });

  it("lets rounding on a fully spent balance through but not a real overdraw", () => {
    const opening = [
      { id: "buyer", cash: 4323007.434996008 },
      { id: "small", cash: 10 },
      { id: "seller", cash: 0 },
    ];
    const close = (buyer: number, small: number) =>
      closingProducerCash(opening, [
        { accountId: "buyer", change: -buyer },
        { accountId: "small", change: -small },
        { accountId: "seller", change: buyer + small },
      ]);
    expect(close(4323007.434998401, 10)[0].cash).toBe(0);
    expect(() => close(4323007.436, 10)).toThrow(ProducerCashOverdrawError);
    expect(() => close(4323007, 10.000001)).toThrow(ProducerCashOverdrawError);
  });

  it("rejects money creation, unknown accounts, malformed witnesses and overdrafts", () => {
    expect(() =>
      closingProducerCash([{ id: "buyer", cash: 6e12 }], [{ accountId: "buyer", change: 0.01 }])
    ).toThrow("conserve");
    expect(() => new ProducerCashChanges(["buyer"]).transfer("buyer", "missing", 1)).toThrow(
      "Invalid"
    );
    expect(() => new ProducerCashChanges(["buyer", "buyer"])).toThrow("Invalid");
    expect(() => new ProducerCashChanges(["buyer"], [])).toThrow("Missing");
    expect(() => new ProducerCashChanges(["buyer"], [{ accountId: "missing", change: 0 }])).toThrow(
      "Invalid"
    );
    expect(() => producerCashChangeMap([{ accountId: "buyer", change: NaN }])).toThrow("witness");
    expect(() =>
      closingProducerCash([{ id: "buyer", cash: NaN }], [{ accountId: "buyer", change: 0 }])
    ).toThrow("invalid");
    expect(() =>
      closingProducerCash([{ id: "buyer", cash: 1 }], [{ accountId: "buyer", change: 0 }], [])
    ).toThrow("invalid");
    expect(() =>
      closingProducerCash(
        [
          { id: "a", cash: 0 },
          { id: "b", cash: 1 },
        ],
        [
          { accountId: "a", change: -1 },
          { accountId: "b", change: 1 },
        ]
      )
    ).toThrow(ProducerCashOverdrawError);
  });
});

describe("producerCashSnapshotTolerance", () => {
  it("absorbs summed rounding drift on a large balance (turn 151)", () => {
    const opening = 41005915.83564983;
    const change = 1276847.1418696789;
    const closing = 42282762.977519624;
    const gap = Math.abs(opening + change - closing);
    expect(gap).toBeGreaterThan(1e-7);
    expect(gap).toBeLessThanOrEqual(producerCashSnapshotTolerance(opening + change, closing));
  });

  it("still rejects a real cent of difference", () => {
    expect(0.01).toBeGreaterThan(producerCashSnapshotTolerance(42282762.98, 42282762.99));
    expect(0.01).toBeGreaterThan(producerCashSnapshotTolerance(6e12, 6e12 + 0.01));
  });
});

describe("producer market cash reconciliation", () => {
  it("accepts per-account float drift the old total bound rejected", () => {
    // 3000 accounts, each a hundredth of a cent below its opening balance.
    const opening = new Map<string, number>();
    const closing: { id: string; cash: number }[] = [];
    for (let i = 0; i < 3000; i++) {
      const cash = 1000 + i;
      opening.set(`acct-${i}`, cash);
      closing.push({ id: `acct-${i}`, cash: cash - 5e-5 });
    }
    const reconcile = reconcileProducerCash(opening, closing);
    const drift = Math.abs(reconcile.drift);
    expect(drift).toBeGreaterThan(1e-7);
    expect(drift).toBeGreaterThan(Math.abs(reconcile.openingTotal) * 1e-12);
    expect(reconcile.ok).toBe(true);
    expect(reconcile.message).toContain("allowed");
  });

  it("rejects a mismatch larger than the summed per-account tolerance", () => {
    const opening = new Map<string, number>([
      ["a", 500],
      ["b", 500],
    ]);
    const reconcile = reconcileProducerCash(opening, [
      { id: "a", cash: 500 },
      { id: "b", cash: 499 },
    ]);
    expect(reconcile.ok).toBe(false);
    expect(reconcile.drift).toBe(-1);
    expect(reconcile.message).toContain("opening 1000 closing 999 drift -1");
  });

  it("names accounts that appear on only one side of the snapshot", () => {
    const opening = new Map<string, number>([
      ["a", 10],
      ["b", 10],
    ]);
    const reconcile = reconcileProducerCash(opening, [
      { id: "a", cash: 10 },
      { id: "c", cash: 10 },
    ]);
    expect(reconcile.ok).toBe(false);
    expect(reconcile.unmatchedOpening).toBe(1);
    expect(reconcile.unmatchedClosing).toBe(1);
    expect(reconcile.message).toContain("missing from the closing snapshot");
    expect(reconcile.message).toContain("missing from the opening snapshot");
  });

  it("rejects duplicate closing accounts even when totals match", () => {
    const opening = new Map<string, number>([
      ["a", 10],
      ["b", 10],
    ]);
    const reconcile = reconcileProducerCash(opening, [
      { id: "a", cash: 10 },
      { id: "a", cash: 10 },
    ]);
    expect(reconcile.ok).toBe(false);
    expect(reconcile.duplicateClosing).toBe(1);
    expect(reconcile.unmatchedOpening).toBe(1);
    expect(reconcile.message).toContain("duplicate accounts");
  });

  it("rejects a non-finite closing total", () => {
    const opening = new Map<string, number>([["a", 10]]);
    const reconcile = reconcileProducerCash(opening, [{ id: "a", cash: Number.NaN }]);
    expect(reconcile.ok).toBe(false);
  });
});
