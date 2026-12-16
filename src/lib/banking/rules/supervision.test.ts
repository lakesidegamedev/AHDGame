import { describe, expect, it } from "vitest";
import { decideBankCommand } from "./decide";
import type { BankingSnapshot } from "./boundary";
import {
  applySupervisoryLendingCap,
  canChairRevokeBankCharter,
  evaluateSupervisoryStressTest,
  maxTargetedLiquidityForBank,
} from "./supervision";

function baseSnapshot(overrides: Partial<BankingSnapshot["charter"]> = {}): BankingSnapshot {
  return {
    turn: 20,
    policy: {
      privateBanking: true,
      propTrading: false,
      bankTreasury: false,
      propForexFees: false,
      contagion: false,
      lineOfCredit: false,
      advancedCharters: false,
      treasuryCashLedger: false,
      savingsAccounts: "off",
      savingsReadCurrencies: [],
      constructionFinance: false,
    },
    bankId: "507f1f77bcf86cd799439011",
    currency: "USD",
    corporationLiquidCapital: 500_000,
    reserveRatio: 0.1,
    playerDepositsAreLiabilities: false,
    primeRate: 4.25,
    discountWindowSpreadPp: 1.5,
    centralBankId: "US",
    charter: {
      type: "retail",
      status: "active",
      currency: "USD",
      charteredTurn: 1,
      postedCapital: 2_000_000,
      cashReserves: 3_000_000,
      npcDeposits: 10_000_000,
      playerDeposits: 0,
      totalDeposits: 10_000_000,
      totalLoans: 4_000_000,
      depositOffset: -1,
      lendingOffset: 2,
      capitalStanding: "adequate",
      warningBand: "green",
      supervisoryOrder: null,
      ...overrides,
    },
  };
}

describe("banking supervision rules and enforcement", () => {
  it("blocks upstream_cash when supervisor imposes dividendFreeze", () => {
    const decision = decideBankCommand(
      baseSnapshot({ supervisoryOrder: { dividendFreeze: true } }),
      { type: "upstream_cash", amount: 100_000 },
      { commandId: "cmd-1" }
    );
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.message).toMatch(/supervisory order/i);
    }
  });

  it("blocks or caps named loan origination under supervisory lendingCapFraction", () => {
    const borrower = {
      type: "corporation" as const,
      id: "507f1f77bcf86cd799439099",
      incomePerTurn: 1_000_000,
      committedPaymentPerTurn: 0,
      blocked: false,
      currencyMatches: true,
    };
    const frozen = decideBankCommand(
      baseSnapshot({ supervisoryOrder: { lendingCapFraction: 0 } }),
      {
        type: "originate_named_loan",
        loanId: "507f1f77bcf86cd799439022",
        borrower,
        principal: 100_000,
        termTurns: 12,
      },
      { commandId: "cmd-2" }
    );
    expect(frozen.allowed).toBe(false);
    if (!frozen.allowed) {
      expect(frozen.message).toMatch(/frozen/i);
    }

    expect(applySupervisoryLendingCap(1_000_000, { lendingCapFraction: 0.25 })).toBe(250_000);
  });

  it("uses dynamic discountWindowSpreadPp from central bank snapshot", () => {
    const decision = decideBankCommand(
      baseSnapshot(),
      { type: "draw_discount_window", amount: 500_000 },
      { commandId: "cmd-dw" }
    );
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.derived?.ratePercent).toBe(5.75); // 4.25 + 1.5
    }
  });

  it("evaluates supervisory stress tests and chair revocation gates", () => {
    const healthy = evaluateSupervisoryStressTest(
      {
        npcDeposits: 10_000_000,
        cashReserves: 4_000_000,
        totalLoans: 8_000_000,
      },
      0.1
    );
    expect(healthy.passed).toBe(true);

    const fragile = evaluateSupervisoryStressTest(
      {
        npcDeposits: 10_000_000,
        cashReserves: 1_100_000,
        totalLoans: 9_400_000,
      },
      0.1
    );
    expect(fragile.passed).toBe(false);
    expect(fragile.liquidityShortfall).toBeGreaterThan(0);

    expect(
      canChairRevokeBankCharter({
        isAdmin: false,
        charter: {
          status: "active",
          capitalStanding: "adequate",
          warningBand: "green",
          panicTurns: 0,
        },
      }).ok
    ).toBe(false);

    expect(
      canChairRevokeBankCharter({
        isAdmin: false,
        charter: {
          status: "active",
          capitalStanding: "undercapitalized",
          warningBand: "amber",
          panicTurns: 0,
        },
      }).ok
    ).toBe(true);

    expect(
      maxTargetedLiquidityForBank({ totalDeposits: 10_000_000, cbLiquidityAdvanceDebt: 1_000_000 })
    ).toBe(4_000_000);
  });
});
