import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { processIorbPayouts } from "./iorbTurn";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";

describe("processIorbPayouts", () => {
  it("sets lastBankingIorbIncome to the single-turn payout instead of incrementing it", async () => {
    const corpId = new ObjectId();
    const corpBulkWrite = vi.fn(async () => ({}));
    const cbBulkWrite = vi.fn(async () => ({}));
    const db = {
      collection: vi.fn((name: string) => ({
        bulkWrite: name === "corporations" ? corpBulkWrite : cbBulkWrite,
      })),
    } as unknown as Db;

    const cashReserves = 10_000_000;
    const iorbRate = 4.8;
    const expectedPayout =
      Math.round(((cashReserves * (iorbRate / 100)) / TURNS_PER_YEAR) * 100) / 100;

    const summary = await processIorbPayouts(
      db,
      100,
      [
        {
          _id: corpId,
          bankCharter: {
            status: "active",
            currency: "USD",
            cashReserves,
            lastIorbTurn: 99,
            lastBankingIorbIncome: 999_999,
          } as never,
        },
      ],
      new Map([["US", { primeRate: 5.0, iorbRate }]])
    );

    expect(summary).toEqual({ banksCredited: 1, totalInterestPaid: expectedPayout });
    const ops = (corpBulkWrite.mock.calls as unknown[][])[0][0] as Array<{
      updateOne: { update: { $inc: Record<string, number>; $set: Record<string, number> } };
    }>;
    expect(ops[0].updateOne.update.$set["bankCharter.lastBankingIorbIncome"]).toBe(expectedPayout);
    expect(ops[0].updateOne.update.$inc["bankCharter.lastBankingIorbIncome"]).toBeUndefined();
    expect(ops[0].updateOne.update.$inc["bankCharter.cashReserves"]).toBe(expectedPayout);
  });
});
