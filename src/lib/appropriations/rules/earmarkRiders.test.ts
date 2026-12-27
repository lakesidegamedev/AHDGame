import { describe, expect, it } from "vitest";
import {
  EARMARK_VOTE_SWAY_SCORE,
  MAX_EARMARK_FISCAL_HAWK_PENALTY,
  MAX_EARMARK_RIDERS_PER_BILL,
  MAX_EARMARK_SHARE_OF_BILL,
  earmarkFiscalHawkPenalty,
  earmarkTotalLocal,
  earmarkVoteSwayBonus,
  resolveBillSpendingBasisLocal,
  validateEarmarkRiderAddition,
  type BillEarmarkRider,
} from "./earmarkRiders";

function rider(overrides: Partial<BillEarmarkRider> = {}): BillEarmarkRider {
  return {
    id: overrides.id ?? "r1",
    stateId: overrides.stateId ?? "TX",
    category: overrides.category ?? "infrastructure",
    amountLocal: overrides.amountLocal ?? 100,
    addedByCharacterId: overrides.addedByCharacterId ?? "char-1",
    addedByPartyId: overrides.addedByPartyId ?? "party-1",
    addedAtTurn: overrides.addedAtTurn ?? 12,
  };
}

describe("earmarkRiders rules", () => {
  it("exports expected caps", () => {
    expect(MAX_EARMARK_RIDERS_PER_BILL).toBe(3);
    expect(MAX_EARMARK_SHARE_OF_BILL).toBe(0.05);
    expect(EARMARK_VOTE_SWAY_SCORE).toBe(12);
  });

  it("earmarkTotalLocal sums valid positive amounts and ignores invalid entries", () => {
    expect(earmarkTotalLocal(undefined)).toBe(0);
    expect(earmarkTotalLocal([])).toBe(0);
    expect(
      earmarkTotalLocal([
        { amountLocal: 250 },
        { amountLocal: Number.NaN },
        { amountLocal: -10 },
        { amountLocal: Number.POSITIVE_INFINITY },
        { amountLocal: 150 },
      ])
    ).toBe(400);
  });

  it("validates a legal earmark rider up to exactly 5% of bill spending", () => {
    const result = validateEarmarkRiderAddition(
      [rider({ stateId: "CA", amountLocal: 300 })],
      { stateId: " TX ", category: " transit ", amountLocal: 200 },
      10_000
    );
    expect(result).toEqual({
      ok: true,
      normalizedStateId: "TX",
      normalizedCategory: "transit",
      projectedTotalLocal: 500,
      capLocal: 500,
    });
  });

  it("rejects empty stateId, empty category, non-positive amount, and invalid bill total", () => {
    expect(
      validateEarmarkRiderAddition([], { stateId: "   ", category: "water", amountLocal: 10 }, 1000)
    ).toMatchObject({ ok: false, code: "INVALID_STATE" });
    expect(
      validateEarmarkRiderAddition([], { stateId: "NY", category: "", amountLocal: 10 }, 1000)
    ).toMatchObject({ ok: false, code: "INVALID_CATEGORY" });
    expect(
      validateEarmarkRiderAddition([], { stateId: "NY", category: "water", amountLocal: 0 }, 1000)
    ).toMatchObject({ ok: false, code: "INVALID_AMOUNT" });
    expect(
      validateEarmarkRiderAddition(
        [],
        { stateId: "NY", category: "water", amountLocal: Number.NaN },
        1000
      )
    ).toMatchObject({ ok: false, code: "INVALID_AMOUNT" });
    expect(
      validateEarmarkRiderAddition([], { stateId: "NY", category: "water", amountLocal: 10 }, 0)
    ).toMatchObject({ ok: false, code: "INVALID_BILL_TOTAL" });
  });

  it("rejects more than 3 riders per bill", () => {
    const existing = [
      rider({ id: "1", stateId: "TX", amountLocal: 10 }),
      rider({ id: "2", stateId: "CA", amountLocal: 10 }),
      rider({ id: "3", stateId: "NY", amountLocal: 10 }),
    ];
    const result = validateEarmarkRiderAddition(
      existing,
      { stateId: "FL", category: "defense", amountLocal: 10 },
      10_000
    );
    expect(result).toMatchObject({ ok: false, code: "MAX_RIDERS_EXCEEDED" });
  });

  it("rejects duplicate stateId case-insensitively on the same bill", () => {
    const existing = [rider({ stateId: "TX", amountLocal: 100 })];
    const result = validateEarmarkRiderAddition(
      existing,
      { stateId: " tx ", category: "energy", amountLocal: 50 },
      10_000
    );
    expect(result).toMatchObject({ ok: false, code: "DUPLICATE_STATE" });
  });

  it("rejects total earmarks exceeding 5% of bill spending", () => {
    const existing = [rider({ stateId: "TX", amountLocal: 300 })];
    const result = validateEarmarkRiderAddition(
      existing,
      { stateId: "OH", category: "healthcare", amountLocal: 201 },
      10_000
    );
    expect(result).toMatchObject({ ok: false, code: "CAP_EXCEEDED" });
  });

  it("earmarkVoteSwayBonus awards +12 to matching state legislators and 0 otherwise", () => {
    const riders = [rider({ stateId: "TX" }), rider({ id: "r2", stateId: "OH" })];
    expect(earmarkVoteSwayBonus(riders, "tx")).toBe(EARMARK_VOTE_SWAY_SCORE);
    expect(earmarkVoteSwayBonus(riders, " OH ")).toBe(EARMARK_VOTE_SWAY_SCORE);
    expect(earmarkVoteSwayBonus(riders, "CA")).toBe(0);
    expect(earmarkVoteSwayBonus(riders, null)).toBe(0);
    expect(earmarkVoteSwayBonus([], "TX")).toBe(0);
  });

  it("earmarkFiscalHawkPenalty scales cleanly and stays bounded", () => {
    expect(earmarkFiscalHawkPenalty([], 10_000)).toBe(0);
    expect(earmarkFiscalHawkPenalty([rider({ amountLocal: 250 })], 0)).toBe(0);
    expect(earmarkFiscalHawkPenalty([rider({ amountLocal: 250 })], 10_000)).toBe(
      MAX_EARMARK_FISCAL_HAWK_PENALTY / 2
    );
    expect(earmarkFiscalHawkPenalty([rider({ amountLocal: 500 })], 10_000)).toBe(
      MAX_EARMARK_FISCAL_HAWK_PENALTY
    );
    expect(earmarkFiscalHawkPenalty([rider({ amountLocal: 999 })], 10_000)).toBe(
      MAX_EARMARK_FISCAL_HAWK_PENALTY
    );
  });

  it("resolveBillSpendingBasisLocal prefers supplyStatement totals and falls back to budgetValidation", () => {
    expect(
      resolveBillSpendingBasisLocal({
        supplyStatement: {
          proposedTotal: 5_000,
          currentTotal: 4_000,
          baselineTotal: 3_000,
        } as never,
        budgetValidation: { costAmount: 1_000 } as never,
      })
    ).toBe(5_000);
    expect(
      resolveBillSpendingBasisLocal({
        budgetValidation: { costAmount: 2_500 } as never,
      })
    ).toBe(2_500);
    expect(resolveBillSpendingBasisLocal({})).toBe(0);
  });
});
