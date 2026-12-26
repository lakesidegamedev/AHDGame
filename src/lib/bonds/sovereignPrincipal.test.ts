import { describe, expect, it } from "vitest";
import { effectiveSovereignDebtPrincipal, sovereignDebtTerms } from "./sovereignPrincipal";

describe("effectiveSovereignDebtPrincipal and unified sovereignDebtTerms", () => {
  it("takes max(bondPrincipal, negative treasury overdraft) without double-counting", () => {
    expect(effectiveSovereignDebtPrincipal(0, -43_670_000_000_000)).toBe(43_670_000_000_000);
    expect(effectiveSovereignDebtPrincipal(10_000, -5_000)).toBe(10_000);
    expect(effectiveSovereignDebtPrincipal(10_000, -15_000)).toBe(15_000);
  });

  it("does not net positive treasury reserves against gross bond principal", () => {
    expect(effectiveSovereignDebtPrincipal(5_000, 10_000)).toBe(5_000);
    expect(effectiveSovereignDebtPrincipal(0, 10_000)).toBe(0);
  });

  it("ignores the legacy signed treasury balance on funded treasury-cash worlds", () => {
    expect(
      effectiveSovereignDebtPrincipal(0, -43_060_000_000_000, { treasuryCashLedgerEnabled: true })
    ).toBe(0);
    expect(
      effectiveSovereignDebtPrincipal(10_000, -15_000, { treasuryCashLedgerEnabled: true })
    ).toBe(10_000);
    const terms = sovereignDebtTerms(0, {
      gdp: 84_625_000_000_000,
      treasuryBalance: -43_060_000_000_000,
      treasuryCashLedgerEnabled: true,
    });
    expect(terms.debtToGdpRatio).toBe(0);
    expect(terms.creditRating).toBe("AAA");
  });

  it("prices debtToGdpRatio and credit rating from combined bonds + negative treasury overdraft", () => {
    const terms = sovereignDebtTerms(0, {
      gdp: 76_800_000_000_000,
      treasuryBalance: -43_670_000_000_000,
    });
    expect(terms.debtToGdpRatio).toBeCloseTo(43_670 / 76_800, 4);
    expect(terms.debtToGdpRatio).toBeGreaterThan(0.55);
  });

  it("still counts negative treasuryBalance overdrafts for non-reset-treasury countries", () => {
    expect(
      effectiveSovereignDebtPrincipal(10_000, -50_000, {
        treasuryCashLedgerEnabled: true,
        usesResetTreasury: false,
      })
    ).toBe(50_000);
    expect(
      effectiveSovereignDebtPrincipal(10_000, -50_000, {
        treasuryCashLedgerEnabled: true,
        usesResetTreasury: true,
      })
    ).toBe(10_000);
  });
});
