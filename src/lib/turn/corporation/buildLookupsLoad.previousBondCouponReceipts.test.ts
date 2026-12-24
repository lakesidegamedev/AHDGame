import { it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadPreviousBondCouponReceiptsAnchor } from "./buildLookupsLoad";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it("reads only the previous turn's settled coupon receipts, in anchor", async () => {
  const memory = createInMemoryDb();
  const paid = new ObjectId();
  const unpaid = new ObjectId();
  const stale = new ObjectId();
  const noCurrency = new ObjectId();
  const badRate = new ObjectId();
  memory.seed("corporationHistory", [
    // Paid turn 4: 6000 CAD at 1.5 CAD per anchor = 4000 ₳.
    {
      _id: new ObjectId(),
      corporationId: paid,
      turn: 4,
      currencyCode: "CAD",
      fxRateAtWrite: 1.5,
      settledBondCouponIncome: 6000,
    },
    // Accrued but nothing received (unpaid sovereign coupon claim).
    {
      _id: new ObjectId(),
      corporationId: unpaid,
      turn: 4,
      currencyCode: "CAD",
      fxRateAtWrite: 1.5,
      settledBondCouponIncome: 0,
    },
    // Current turn's row must not be read.
    {
      _id: new ObjectId(),
      corporationId: paid,
      turn: 5,
      currencyCode: "CAD",
      fxRateAtWrite: 1.5,
      settledBondCouponIncome: 999999,
    },
    // Pre-currency rows carry no fx rate and pass through.
    {
      _id: new ObjectId(),
      corporationId: noCurrency,
      turn: 4,
      settledBondCouponIncome: 250,
    },
    // A broken fx stamp cannot be trusted to convert; skip it.
    {
      _id: new ObjectId(),
      corporationId: badRate,
      turn: 4,
      currencyCode: "CAD",
      fxRateAtWrite: 0,
      settledBondCouponIncome: 500,
    },
    // Two turns ago must not be re-taxed.
    {
      _id: new ObjectId(),
      corporationId: stale,
      turn: 3,
      currencyCode: "CAD",
      fxRateAtWrite: 1.5,
      settledBondCouponIncome: 3000,
    },
  ]);
  const receipts = await loadPreviousBondCouponReceiptsAnchor(memory as unknown as Db, 5);
  expect(receipts.get(paid.toHexString())).toBe(4000);
  expect(receipts.get(noCurrency.toHexString())).toBe(250);
  expect(receipts.has(unpaid.toHexString())).toBe(false);
  expect(receipts.has(stale.toHexString())).toBe(false);
  expect(receipts.has(badRate.toHexString())).toBe(false);
  expect(receipts.size).toBe(2);
});

it("reads nothing before the first turn", async () => {
  const memory = createInMemoryDb();
  memory.seed("corporationHistory", [
    {
      _id: new ObjectId(),
      corporationId: new ObjectId(),
      turn: 0,
      currencyCode: "USD",
      fxRateAtWrite: 1,
      settledBondCouponIncome: 500,
    },
  ]);
  const receipts = await loadPreviousBondCouponReceiptsAnchor(memory as unknown as Db, 0);
  expect(receipts.size).toBe(0);
});
