import { describe, expect, it } from "vitest";
import type { BankCharter } from "@/lib/db/types/bank";
import {
  bankConsolidationConflict,
  combinedBankCharterType,
  consolidateBankCharterFields,
} from "./bankCharterConsolidation";

const baseCharter = (overrides: Partial<BankCharter>): BankCharter => ({
  type: "retail",
  status: "active",
  currency: "USD",
  charteredTurn: 100,
  postedCapital: 50_000_000,
  depositOffset: 0,
  lendingOffset: 0,
  cashReserves: 100_000_000,
  npcDeposits: 300_000_000,
  playerDeposits: 100_000_000,
  totalDeposits: 400_000_000,
  totalLoans: 320_000_000,
  confidence: 0.9,
  ...overrides,
});

describe("bankCharterConsolidation rules", () => {
  it("allows same-currency active banks and blocks cross-currency or unsettled escrows", () => {
    const usdA = { name: "JPM", bankCharter: baseCharter({ currency: "USD" }) };
    const usdB = { name: "BofA", bankCharter: baseCharter({ currency: "USD" }) };
    const eur = { name: "DB", bankCharter: baseCharter({ currency: "EUR" }) };
    const unsettled = {
      name: "EscrowBank",
      bankCharter: baseCharter({ currency: "USD" }),
      bankSovereignEscrows: { k1: { amountLocal: 100 } },
    } as never;

    expect(bankConsolidationConflict(usdB, usdA)).toBeNull();
    expect(bankConsolidationConflict(eur, usdA)).toMatch(/same currency/i);
    expect(bankConsolidationConflict(unsettled, usdA)).toMatch(/unsettled/i);
  });

  it("upgrades retail + investment to universal and sums all balance-sheet fields", () => {
    expect(combinedBankCharterType("retail", "investment")).toBe("universal");
    expect(combinedBankCharterType("universal", "retail")).toBe("universal");
    expect(combinedBankCharterType("retail", "retail")).toBe("retail");

    const merged = consolidateBankCharterFields(
      baseCharter({
        type: "retail",
        charteredTurn: 200,
        postedCapital: 75_000_000,
        cashReserves: 130_000_000,
        npcDeposits: 400_000_000,
        playerDeposits: 110_000_000,
        totalDeposits: 510_000_000,
        totalLoans: 390_000_000,
        discountWindowDebt: 10_000_000,
        confidence: 0.8,
      }),
      baseCharter({
        type: "universal",
        charteredTurn: 50,
        postedCapital: 120_000_000,
        cashReserves: 195_000_000,
        npcDeposits: 620_000_000,
        playerDeposits: 200_000_000,
        totalDeposits: 820_000_000,
        totalLoans: 640_000_000,
        cbMarginDebt: 25_000_000,
        confidence: 0.95,
      })
    );
    expect(merged.type).toBe("universal");
    expect(merged.charteredTurn).toBe(50);
    expect(merged.postedCapital).toBe(195_000_000);
    expect(merged.cashReserves).toBe(325_000_000);
    expect(merged.totalDeposits).toBe(1_330_000_000);
    expect(merged.totalLoans).toBe(1_030_000_000);
    expect(merged.discountWindowDebt).toBe(10_000_000);
    expect(merged.cbMarginDebt).toBe(25_000_000);
    expect(merged.confidence).toBeCloseTo((0.95 * 820 + 0.8 * 510) / 1330, 4);
  });
});
