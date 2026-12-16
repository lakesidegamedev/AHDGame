import { describe, it, expect } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  buildSavingsFlowPipeline,
  savingsFlowPressureRatio,
  SAVINGS_STOCK_DENOMINATOR_FLOOR,
} from "./savingsFlowPressure";

describe("savingsFlowPressureRatio", () => {
  it("returns 0 when there is no net flow", () => {
    expect(savingsFlowPressureRatio(0, 0, 0)).toBe(0);
    expect(savingsFlowPressureRatio(0, 1_000_000, 50_000)).toBe(0);
  });

  it("clamps extreme net flow against the stock denominator floor", () => {
    const r = savingsFlowPressureRatio(50_000_000, 200_000_000, 100_000);
    expect(r).toBeLessThanOrEqual(1);
    expect(r).toBeGreaterThan(0);
    expect(r).toBeCloseTo(
      50_000_000 / Math.max(100_000, SAVINGS_STOCK_DENOMINATOR_FLOOR, 50_000_000),
      6
    );
  });

  it("uses gross-flow churn floor when stock is tiny but activity is large", () => {
    const gross = 40_000_000;
    const net = 10_000_000;
    const denom = Math.max(200_000, SAVINGS_STOCK_DENOMINATOR_FLOOR, gross * 0.25);
    expect(savingsFlowPressureRatio(net, gross, 200_000)).toBeCloseTo(net / denom, 6);
  });

  it("clamps to -1 and +1", () => {
    expect(savingsFlowPressureRatio(9e15, 9e15, 1)).toBe(1);
    expect(savingsFlowPressureRatio(-9e15, 9e15, 1)).toBe(-1);
  });
});

describe("buildSavingsFlowPipeline", () => {
  it("tapers a single flow linearly over 24 turns instead of dropping off a cliff at turn 13", async () => {
    const memory = createInMemoryDb();
    memory.seed("savingsLedger", [
      { countryId: "US", type: "withdraw", amount: 24_000_000, turn: 100 },
      { countryId: "US", type: "interest", amount: 99_000_000, turn: 100 },
    ]);
    const ledger = memory.collection("savingsLedger");

    const weightedAt = async (turn: number) => {
      const rows = (await ledger
        .aggregate(buildSavingsFlowPipeline(turn, "US"))
        .toArray()) as Array<{ _id: { type: string }; total: number }>;
      return rows.find((r) => r._id.type === "withdraw")?.total ?? 0;
    };

    expect(await weightedAt(100)).toBeCloseTo(24_000_000, 4);
    expect(await weightedAt(112)).toBeCloseTo(12_000_000, 4);
    expect(await weightedAt(113)).toBeCloseTo(11_000_000, 4);
    expect(await weightedAt(123)).toBeCloseTo(1_000_000, 4);
    expect(await weightedAt(124)).toBe(0);
  });

  it("reconciles single-country and all-country pipelines identically", async () => {
    const memory = createInMemoryDb();
    memory.seed("savingsLedger", [
      { countryId: "US", type: "withdraw", amount: 12_000_000, turn: 118 },
      { countryId: "US", type: "deposit", amount: 6_000_000, turn: 108 },
      { countryId: "CA", type: "withdraw", amount: 8_000_000, turn: 119 },
    ]);
    const ledger = memory.collection("savingsLedger");

    const allRows = (await ledger.aggregate(buildSavingsFlowPipeline(120)).toArray()) as Array<{
      _id: { countryId: string; type: string };
      total: number;
    }>;
    const usRows = (await ledger
      .aggregate(buildSavingsFlowPipeline(120, "US"))
      .toArray()) as Array<{ _id: { type: string }; total: number }>;

    const allUsWithdraw =
      allRows.find((r) => r._id.countryId === "US" && r._id.type === "withdraw")?.total ?? 0;
    const allUsDeposit =
      allRows.find((r) => r._id.countryId === "US" && r._id.type === "deposit")?.total ?? 0;
    const oneUsWithdraw = usRows.find((r) => r._id.type === "withdraw")?.total ?? 0;
    const oneUsDeposit = usRows.find((r) => r._id.type === "deposit")?.total ?? 0;

    expect(oneUsWithdraw).toBeCloseTo(allUsWithdraw, 6);
    expect(oneUsDeposit).toBeCloseTo(allUsDeposit, 6);
    expect(oneUsWithdraw).toBeCloseTo(12_000_000 * (22 / 24), 4);
    expect(oneUsDeposit).toBeCloseTo(6_000_000 * (12 / 24), 4);
  });
});
