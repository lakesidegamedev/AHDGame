import { describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { personalPortfolioNetWorth } from "@/lib/portfolio/rules/netWorth";
import { DOLLAR_BILLIONAIRE_ACHIEVEMENT } from "./dollarBillionaireDefinition";
import { isDollarBillionaire, maybeAwardDollarBillionaire } from "./dollarBillionaire";

vi.mock("@/lib/achievements", () => ({ awardAchievement: vi.fn() }));
vi.mock("@/lib/achievements/cache", () => ({ invalidateDefinitionsCache: vi.fn() }));

import { awardAchievement } from "@/lib/achievements";

describe("dollar billionaire", () => {
  it("converts net portfolio value to USD including liabilities", () => {
    const net = personalPortfolioNetWorth({
      stockValue: 1e9,
      bondValue: 5e8,
      fundValue: 5e8,
      cashValue: 2e8,
      loanDebt: 1e8,
      incomeTaxDebt: 1e8,
    });
    expect(isDollarBillionaire(net, 0.5)).toBe(true);
    expect(isDollarBillionaire(net - 1, 0.5)).toBe(false);
    expect(isDollarBillionaire(net, 2)).toBe(true);
  });

  it("requires a valid live USD quote", () => {
    for (const rate of [undefined, 0, -1, NaN, Infinity])
      expect(isDollarBillionaire(3e9, rate)).toBe(false);
  });

  it("provisions idempotently and awards only qualifying characters", async () => {
    const updateOne = vi.fn().mockResolvedValue({ upsertedCount: 1 });
    const db = { collection: () => ({ updateOne }) } as unknown as Db;
    const user = new ObjectId();
    const character = new ObjectId();
    await maybeAwardDollarBillionaire(db, user, character, 5e8, 1);
    expect(updateOne).not.toHaveBeenCalled();
    await maybeAwardDollarBillionaire(db, user, character, 2e9, 0.5);
    expect(updateOne).toHaveBeenCalledWith(
      { slug: DOLLAR_BILLIONAIRE_ACHIEVEMENT.slug },
      { $setOnInsert: expect.objectContaining(DOLLAR_BILLIONAIRE_ACHIEVEMENT) },
      { upsert: true }
    );
    expect(awardAchievement).toHaveBeenCalledWith(
      user,
      DOLLAR_BILLIONAIRE_ACHIEVEMENT.slug,
      character
    );
  });
});
