import { describe, expect, it } from "vitest";
import { groupAdvisoryBuyerFunding, mergeCountryFundingRows } from "./groupAdvisoryBuyerRules";

describe("groupAdvisoryBuyerRules", () => {
  it("emits funded financial_services demand only for active turns and merges cleanly into investmentFunding", () => {
    const advisory = groupAdvisoryBuyerFunding(
      [
        {
          groupAdvisorySchedules: [
            { countryId: "US", startTurn: 100, endTurn: 135, perTurnAnchor: 500_000 },
            { countryId: "US", startTurn: 10, endTurn: 20, perTurnAnchor: 999_999 },
            { countryId: "DE", startTurn: 100, endTurn: 111, perTurnAnchor: 120_000 },
          ],
        },
      ],
      105
    );

    expect(advisory).toEqual([
      {
        countryId: "DE",
        fundingLocal: 120_000,
        lines: [{ commodity: "financial_services", book: "world", amountLocal: 120_000 }],
      },
      {
        countryId: "US",
        fundingLocal: 500_000,
        lines: [{ commodity: "financial_services", book: "world", amountLocal: 500_000 }],
      },
    ]);

    const merged = mergeCountryFundingRows(
      [
        {
          countryId: "US",
          fundingLocal: 1_000_000,
          lines: [{ commodity: "steel", book: "world", amountLocal: 1_000_000 }],
        },
      ],
      advisory
    );
    const us = merged.find((r) => r.countryId === "US")!;
    expect(us.fundingLocal).toBe(1_500_000);
    expect(us.lines).toHaveLength(2);
    expect(merged.find((r) => r.countryId === "DE")?.fundingLocal).toBe(120_000);
  });
});
