import { describe, expect, it } from "vitest";
import { decideBankCommand } from "@/lib/banking/rules/decide";
import { BANKING_POLICY_ALL_ON } from "@/lib/banking/rules/policy";
import type { BankingSnapshot, BorrowerSnapshot } from "@/lib/banking/rules/boundary";
import {
  isSmallBusinessQualifier,
  smallBusinessRanks,
  smallBusinessCreditMultiplierForLevel,
  smallBusinessLoanSubsidyPpForLevel,
  smallBusinessTaxReductionPctForLevel,
} from "./rules";

function makeBankSnapshot(primeRate = 5): BankingSnapshot {
  return {
    turn: 100,
    policy: BANKING_POLICY_ALL_ON,
    bankId: "640000000000000000000001",
    currency: "USD",
    charter: {
      type: "retail",
      status: "active",
      currency: "USD",
      charteredTurn: 1,
      postedCapital: 500_000_000,
      cashReserves: 500_000_000,
      npcDeposits: 200_000_000,
      playerDeposits: 0,
      totalDeposits: 200_000_000,
      totalLoans: 0,
      depositOffset: 0,
      lendingOffset: 0,
      discountWindowDebt: 0,
      discountWindowArrears: 0,
      cbMarginDebt: 0,
      cbLiquidityAdvanceDebt: 0,
      cbMarginArrears: 0,
      interbankDebt: 0,
      propBookMarkValue: 0,
      sovereignTreasuryMarkValue: 0,
      requireApproval: false,
    },
    corporationLiquidCapital: 100_000_000,
    reserveRatio: 0.1,
    playerDepositsAreLiabilities: false,
    primeRate,
    centralBankId: "640000000000000000000099",
  };
}

describe("small business eligibility & law schedules", () => {
  it("returns just the requested rank with the same ties, exclusions and group order", () => {
    const rows = [
      ...[11, 0, 7, NaN, 7, 1, 21, -1, Infinity].map((capAnchor, i) => ({
        id: "p" + i,
        group: "player" as const,
        capAnchor,
      })),
      ...[100, 1, 1, 50].map((capAnchor, i) => ({
        id: "n" + i,
        group: "npp" as const,
        capAnchor,
      })),
      // Legacy string keys can collide with an ObjectId's text form.
      { id: "p6", group: "player" as const, capAnchor: 3 },
      { id: "p0", group: "npp" as const, capAnchor: 12 },
    ];
    const all = smallBusinessRanks(rows);
    for (const id of [...rows.map((row) => row.id), "absent"]) {
      const only = smallBusinessRanks(rows, id);
      expect([...only]).toEqual(all.has(id) ? [[id, all.get(id)]] : []);
    }
  });

  it("ranks players and NPPs separately, includes boundary ties and preserves ownership guards", () => {
    const ranks = smallBusinessRanks([
      ...[15, 10, 20, 15, 100, 0, NaN].map((capAnchor, i) => ({
        id: String(i),
        group: "player" as const,
        capAnchor,
      })),
      ...[1, 2, 3].map((capAnchor, i) => ({ id: "n" + i, group: "npp" as const, capAnchor })),
    ]);
    const qualifies = (id: string, state = false, parent = false) =>
      isSmallBusinessQualifier({
        isStateOwned: state,
        hasControllingParent: parent,
        size: ranks.get(id),
      });
    expect(ranks.get("0")).toEqual({ group: "player", rank: 2, count: 5, limit: 2 });
    expect(ranks.get("n1")).toEqual({ group: "npp", rank: 2, count: 3, limit: 2 });
    expect(
      ["1", "0", "3", "2", "4", "5", "6", "n0", "n1", "n2"].map((id) => qualifies(id))
    ).toEqual([true, true, true, false, false, false, false, true, true, false]);
    expect(qualifies("1", true)).toBe(false);
    expect(qualifies("1", false, true)).toBe(false);
  });

  it("maps law levels 0..4 to tax relief, rate subsidy, and LOC credit multiplier", () => {
    expect(smallBusinessTaxReductionPctForLevel(0)).toBe(0);
    expect(smallBusinessTaxReductionPctForLevel(4)).toBe(50);
    expect(smallBusinessLoanSubsidyPpForLevel(0)).toBe(0);
    expect(smallBusinessLoanSubsidyPpForLevel(4)).toBe(4);
    expect(smallBusinessCreditMultiplierForLevel(0)).toBe(1);
    expect(smallBusinessCreditMultiplierForLevel(4)).toBe(2);
  });

  it("subsidizes small-business loan rate (floored at 1%) and expands LOC headroom in decideBankCommand", () => {
    const snapshot = makeBankSnapshot(5);
    const baseBorrower: BorrowerSnapshot = {
      type: "corporation",
      id: "640000000000000000000002",
      incomePerTurn: 100_000,
      committedPaymentPerTurn: 0,
      blocked: false,
      currencyMatches: true,
      equityCap: 200_000,
    };

    // Baseline rejects principal above equityCap (200k)
    const rejected = decideBankCommand(
      snapshot,
      {
        type: "originate_named_loan",
        loanId: "640000000000000000000010",
        borrower: baseBorrower,
        principal: 300_000,
        termTurns: 24,
      },
      { commandId: "cmd-base" }
    );
    expect(rejected.allowed).toBe(false);

    // With Small Business Credit Program L4 (-4 pp rate subsidy, 2x credit multiplier),
    // the same borrower clears 300k at a subsidized rate floored at >= 1%.
    const approved = decideBankCommand(
      snapshot,
      {
        type: "originate_named_loan",
        loanId: "640000000000000000000011",
        borrower: {
          ...baseBorrower,
          smallBusinessRateSubsidyPp: 4,
          smallBusinessCreditMultiplier: 2,
        },
        principal: 300_000,
        termTurns: 24,
      },
      { commandId: "cmd-sb" }
    );
    expect(approved.allowed).toBe(true);
    if (approved.allowed) {
      const inserted = approved.transition.projections[0]?.insert as { ratePercent?: number };
      expect(inserted.ratePercent).toBeGreaterThanOrEqual(1);
      // Unsubsidized rate on prime=5 with default bank spread would be strictly higher than subsidized
      const baseline = decideBankCommand(
        snapshot,
        {
          type: "originate_named_loan",
          loanId: "640000000000000000000012",
          borrower: baseBorrower,
          principal: 100_000,
          termTurns: 24,
        },
        { commandId: "cmd-base-small" }
      );
      expect(baseline.allowed).toBe(true);
      if (baseline.allowed) {
        const baseLoan = baseline.transition.projections[0]?.insert as { ratePercent?: number };
        expect(inserted.ratePercent!).toBeLessThan(baseLoan.ratePercent!);
      }
    }
  });
});
