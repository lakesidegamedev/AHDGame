import { describe, expect, it } from "vitest";
import {
  formatPacMoney,
  isPresidentialElectionType,
  ledgerCategoryForType,
  pacCurrencySymbol,
  projectPayoutSplit,
  projectScrutinyImpact,
  raceSpendSummary,
} from "./view";

describe("PAC view rules", () => {
  it("formats local currency without multiplying by FX", () => {
    expect(pacCurrencySymbol("US")).toBe("$");
    expect(pacCurrencySymbol("UK")).toBe("£");
    expect(pacCurrencySymbol("DE")).toBe("€");
    expect(pacCurrencySymbol("JP")).toBe("¥");
    expect(pacCurrencySymbol("RU")).toBe("руб ");

    expect(formatPacMoney(15000, "US")).toBe("$15,000");
    expect(formatPacMoney(15000, "UK")).toBe("£15,000");
    expect(formatPacMoney(15000, "DE")).toBe("€15,000");
    expect(formatPacMoney(15000, "JP")).toBe("¥15,000");
    expect(formatPacMoney(184500, "US", { compact: true })).toBe("$185K");
    expect(formatPacMoney(2500, "US", { signed: true })).toBe("+$2,500");
    expect(formatPacMoney(-6000, "US", { signed: true })).toBe("-$6,000");
  });

  it("reconciles payout split to the full unallocated receipts pool", () => {
    for (const [pool, pct, maxPct] of [
      [12400, 0.25, 1],
      [9999, 0.33, 1],
      [500, 1.5, 0.75],
      [0, 0.5, 1],
      [1, 0.5, 1],
    ] as const) {
      const split = projectPayoutSplit(pool, pct, maxPct);
      expect(split.toPlayerDonors + split.keptInTreasury).toBe(split.totalPool);
      expect(split.toPlayerDonors).toBeGreaterThanOrEqual(0);
      expect(split.keptInTreasury).toBeGreaterThanOrEqual(0);
    }
  });

  it("projects scrutiny lockout threshold cleanly", () => {
    expect(projectScrutinyImpact(52, 10, 60, false)).toEqual({
      nextScrutiny: 62,
      triggersRestriction: true,
    });
    expect(projectScrutinyImpact(62, 10, 60, true)).toEqual({
      nextScrutiny: 72,
      triggersRestriction: false,
    });
    expect(projectScrutinyImpact(96, 10, 60, false)).toEqual({
      nextScrutiny: 100,
      triggersRestriction: true,
    });
  });

  it("reconciles per-race ad spending cap", () => {
    const under = raceSpendSummary(2500, 600);
    expect(under).toEqual({ cap: 2500, spent: 600, remaining: 1900 });
    expect(under.spent + under.remaining).toBe(under.cap);

    const over = raceSpendSummary(2500, 3000);
    expect(over).toEqual({ cap: 2500, spent: 3000, remaining: 0 });
  });

  it("categorizes ledger entry types and presidential election types", () => {
    expect(ledgerCategoryForType("contribution")).toBe("contribution");
    expect(ledgerCategoryForType("npp_affiliate_income")).toBe("contribution");
    expect(ledgerCategoryForType("ad_spend")).toBe("ad");
    expect(ledgerCategoryForType("disbursement")).toBe("payout");
    expect(ledgerCategoryForType("sway_escrow")).toBe("sway");
    expect(ledgerCategoryForType("sway_payment")).toBe("sway");
    expect(ledgerCategoryForType("sway_refund")).toBe("sway");

    expect(isPresidentialElectionType("president")).toBe(true);
    expect(isPresidentialElectionType("uachtaran")).toBe(true);
    expect(isPresidentialElectionType("special_president")).toBe(true);
    expect(isPresidentialElectionType("senate")).toBe(false);
  });
});
