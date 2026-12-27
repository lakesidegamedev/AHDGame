import { describe, expect, it } from "vitest";
import {
  evaluateInvestmentSanctions,
  hasComprehensiveBilateralBlock,
  isRussia2027InvestmentLockout,
  type InvestmentSanctionLane,
} from "./investmentSanctions";

const lanes: InvestmentSanctionLane[] = [];
const base = {
  currentTurn: 12,
  preset: "2027-default",
  year: 2027,
  lanes,
};

describe("investment sanctions rules", () => {
  it("leaves domestic and non-sanctioned foreign investment open", () => {
    expect(
      evaluateInvestmentSanctions({ ...base, ownerCountryId: "RU", hostCountryId: "RU" })
    ).toEqual({ allowed: true });
    expect(
      evaluateInvestmentSanctions({ ...base, ownerCountryId: "CN", hostCountryId: "RU" })
    ).toEqual({ allowed: true });
    expect(
      evaluateInvestmentSanctions({
        ...base,
        preset: "2019-default",
        year: 2019,
        ownerCountryId: "US",
        hostCountryId: "RU",
      })
    ).toEqual({ allowed: true });
    expect(
      evaluateInvestmentSanctions({
        ...base,
        preset: "2027-default",
        ownerCountryId: "DE",
        hostCountryId: "CN",
      })
    ).toEqual({ allowed: true });
  });

  it("blocks the 2027 Western-to-Russia investment lockout until sanctions are lifted", () => {
    for (const owner of ["US", "UK", "DE", "CA", "FR", "JP", "SE", "PL"]) {
      const verdict = evaluateInvestmentSanctions({
        ...base,
        ownerCountryId: owner,
        hostCountryId: "RU",
      });
      expect(verdict.allowed, owner).toBe(false);
      if (!verdict.allowed) {
        expect(verdict.reason).toBe("russia_2027_lockout");
        expect(verdict.message).toMatch(/sanction/i);
      }
    }
    expect(
      isRussia2027InvestmentLockout({
        ownerCountryId: "US",
        hostCountryId: "RU",
        preset: "2027-default",
        sanctionsLifted: true,
      })
    ).toBe(false);
    expect(
      evaluateInvestmentSanctions({
        ...base,
        ownerCountryId: "US",
        hostCountryId: "RU",
        sanctionsLifted: true,
      })
    ).toEqual({ allowed: true });
    expect(
      evaluateInvestmentSanctions({
        ...base,
        ownerCountryId: "US",
        hostCountryId: "RU",
        lanes: [
          {
            sourceCountry: "US",
            targetCountry: "RU",
            commodity: "all",
            direction: "both",
            mode: "block",
            expiresTurn: -1,
          },
        ],
      })
    ).toEqual({ allowed: true });
  });

  it("blocks foreign investment when comprehensive block embargoes cover both directions", () => {
    const bothWays: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "both",
        mode: "block",
      },
    ];
    expect(hasComprehensiveBilateralBlock(bothWays, "US", "CN", 12)).toBe(true);
    const verdict = evaluateInvestmentSanctions({
      ...base,
      preset: "2019-default",
      year: 2019,
      ownerCountryId: "US",
      hostCountryId: "CN",
      lanes: bothWays,
    });
    expect(verdict).toMatchObject({
      allowed: false,
      reason: "bilateral_sanctions_embargo",
    });

    const splitDirections: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "export",
        mode: "block",
      },
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "import",
        mode: "block",
      },
    ];
    expect(hasComprehensiveBilateralBlock(splitDirections, "US", "CN", 12)).toBe(true);
  });

  it("ignores one-way, partial, capped, and expired lanes", () => {
    const oneWay: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "export",
        mode: "block",
      },
    ];
    expect(hasComprehensiveBilateralBlock(oneWay, "US", "CN", 12)).toBe(false);

    const partialCommodity: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "electronics",
        direction: "both",
        mode: "block",
      },
    ];
    expect(hasComprehensiveBilateralBlock(partialCommodity, "US", "CN", 12)).toBe(false);

    const capped: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "both",
        mode: "cap",
      },
    ];
    expect(hasComprehensiveBilateralBlock(capped, "US", "CN", 12)).toBe(false);

    const expired: InvestmentSanctionLane[] = [
      {
        sourceCountry: "US",
        targetCountry: "CN",
        commodity: "all",
        direction: "both",
        mode: "block",
        expiresTurn: 11,
      },
    ];
    expect(hasComprehensiveBilateralBlock(expired, "US", "CN", 12)).toBe(false);
    expect(
      hasComprehensiveBilateralBlock([{ ...expired[0], expiresTurn: 12 }], "US", "CN", 12)
    ).toBe(true);
  });
});
