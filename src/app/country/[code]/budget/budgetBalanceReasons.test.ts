import { describe, expect, it } from "vitest";
import {
  buildBudgetBalanceReasons,
  resolveFederalRevenueLabel,
  resolveFederalSpendingLabel,
} from "./budgetBalanceReasons";

const fmt = (n: number) => `$${(n / 1_000_000_000).toFixed(1)}B`;

describe("buildBudgetBalanceReasons", () => {
  it("reconciles every driver plus residual to totalDelta exactly for a deficit budget", () => {
    const revenueLines = [
      { id: "incomeTax", label: "Income Tax", amount: 2_430_000_000_000 },
      { id: "payrollTax", label: "Payroll Tax", amount: 1_710_000_000_000 },
      { id: "domesticCorporateTax", label: "Corporate Tax, Domestic", amount: 460_000_000_000 },
      { id: "exciseDuty", label: "Federal Excise Tax", amount: 110_000_000_000 },
      { id: "carbonTax", label: "Federal Carbon Tax", amount: 85_000_000_000 },
      { id: "other", label: "Other Revenue", amount: 105_000_000_000 },
    ];
    const spendingLines = [
      { id: "socialSecurity", label: "Social Security", amount: 1_480_000_000_000 },
      { id: "healthcare", label: "Healthcare", amount: 1_620_000_000_000 },
      { id: "defense", label: "Defense", amount: 890_000_000_000 },
      { id: "incomeSecurity", label: "Income Security", amount: 410_000_000_000 },
      { id: "veterans", label: "Veterans Affairs", amount: 320_000_000_000 },
      { id: "debtInterest", label: "Debt Service", amount: 880_000_000_000 },
      { id: "other", label: "Other Spending", amount: 500_000_000_000 },
    ];
    const revenueTotal = revenueLines.reduce((s, l) => s + l.amount, 0);
    const spendingTotal = spendingLines.reduce((s, l) => s + l.amount, 0);
    const gdpBase = 28_730_000_000_000;

    const { totalDelta, reasons } = buildBudgetBalanceReasons({
      revenueLines,
      spendingLines,
      revenueTotal,
      spendingTotal,
      gdpBase,
      formatMoney: fmt,
    });

    const sumTenths = reasons.reduce((sum, r) => sum + Math.round(r.delta * 10), 0);
    expect(sumTenths).toBe(Math.round(totalDelta * 10));
    expect(reasons.some((r) => r.label === "Other revenue and spending")).toBe(true);
    expect(reasons.some((r) => r.label === "Debt Service")).toBe(true);
    expect(new Set(reasons.map((r) => r.label)).size).toBe(reasons.length);
  });

  it("reconciles cleanly for a surplus budget with rounding residue", () => {
    const revenueLines = [
      { id: "incomeTax", label: "Income Tax", amount: 333_333_333 },
      { id: "salesTax", label: "Sales Tax", amount: 333_333_333 },
      { id: "tariffs", label: "Tariffs", amount: 333_333_334 },
    ];
    const spendingLines = [
      { id: "education", label: "Education", amount: 222_222_222 },
      { id: "justice", label: "Justice & Law Enforcement", amount: 222_222_222 },
    ];

    const { totalDelta, reasons } = buildBudgetBalanceReasons({
      revenueLines,
      spendingLines,
      revenueTotal: 1_000_000_000,
      spendingTotal: 444_444_444,
      gdpBase: 3_000_000_000,
      formatMoney: fmt,
    });

    const sumTenths = reasons.reduce((sum, r) => sum + Math.round(r.delta * 10), 0);
    expect(sumTenths).toBe(Math.round(totalDelta * 10));
  });

  it("provides plain-English labels for all new spending categories and universal taxes", () => {
    const spendingKeys = [
      "incomeSecurity",
      "veterans",
      "justice",
      "scienceAndEnergy",
      "housingAndAgriculture",
      "foreignAffairs",
    ];
    for (const key of spendingKeys) {
      const label = resolveFederalSpendingLabel(key);
      expect(label).not.toBe(key);
      expect(label).not.toMatch(/[a-z][A-Z]/);
      expect(label).not.toMatch(/[—–]/);
    }

    const revenueKeys = [
      "exciseDuty",
      "carbonTax",
      "resourceWindfallTax",
      "digitalServicesTax",
      "stampDuty",
      "bankLevy",
      "estateTax",
      "wealthTax",
      "capitalGainsTax",
      "automationLevy",
    ];
    for (const key of revenueKeys) {
      const label = resolveFederalRevenueLabel(key, "US");
      expect(label).not.toBe(key);
      expect(label).not.toMatch(/[a-z][A-Z]/);
      expect(label).not.toMatch(/[—–]/);
    }
  });
});
