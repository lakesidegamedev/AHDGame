import { describe, expect, it } from "vitest";
import { canRedeemQuarter, netSovereignIssuance, upcomingSovereignFace } from "./sovereignCash";

describe("funded national borrowing", () => {
  const funded = { treasuryCashLedgerEnabled: true };
  it("uses the active account even at zero and ignores invalid or disabled cash", () => {
    const budget = { treasuryCashLocal: 100_000 };
    expect(
      netSovereignIssuance(4_000, budget, "CA", {
        ...funded,
        resetTreasuryTargets: new Map([["CA", { cashLocal: 0 }]]),
      })
    ).toBe(4_000);
    expect(netSovereignIssuance(4_000, budget, "CA")).toBe(4_000);
    for (const cash of [NaN, Infinity, -100, undefined]) {
      expect(netSovereignIssuance(4_000, { treasuryCashLocal: cash }, "CA", funded)).toBe(4_000);
    }
  });

  it("protects the quarterly deficit, open claims and all maturities sharing cash", () => {
    const budget = {
      revenue: { total: 10_000 },
      spending: { total: 14_000 },
      bankSovereignClaims: [{ amountLocal: 500 }],
    };
    const due = {
      issuerType: "sovereign",
      countryId: "CA",
      matured: false,
      defaulted: false,
      maturityTurn: 48,
      totalIssued: 2_000,
    } as const;
    const face = upcomingSovereignFace(
      [
        due,
        { ...due, maturityTurn: 59 },
        { ...due, maturityTurn: 60 },
        { ...due, defaulted: true },
        { ...due, countryId: "US" },
      ],
      60
    );
    expect(face.get("CA")).toBe(4_000);
    expect(canRedeemQuarter(budget, 5_499, face.get("CA"))).toBe(false);
    expect(canRedeemQuarter(budget, 5_500, face.get("CA"))).toBe(true);
    expect(canRedeemQuarter({}, 50_000, face.get("CA"))).toBe(false);
  });
});
