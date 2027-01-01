import { describe, expect, it } from "vitest";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { buildSectorRedistributionLookup } from "./sectorRedistributionLookup";

type Input = Parameters<typeof buildSectorRedistributionLookup>[0];

describe("buildSectorRedistributionLookup", () => {
  const fx = new Map([["TST", 2]]) as unknown as Input["exchangeRatesByCurrency"];

  it("converts daily local revenue into per-turn base units before pooling", () => {
    const out = buildSectorRedistributionLookup({
      currencyByCountry: () => "TST" as CurrencyCode,
      exchangeRatesByCurrency: fx,
      rows: [
        {
          sectorId: "mono",
          countryId: "US",
          sectorType: "tech",
          revenueLocal: 2400,
          isStateOwned: false,
        },
        {
          sectorId: "small",
          countryId: "US",
          sectorType: "tech",
          revenueLocal: 2400,
          isStateOwned: false,
        },
      ],
      nationalSharePctBySectorId: new Map([
        ["mono", 95],
        ["small", 5],
      ]),
    });
    // 2400 local per day = 100 local per turn; / fx 2 = 50 base per turn.
    const charge = out.surchargeBySectorId.get("mono") ?? 0;
    expect(charge).toBeGreaterThan(0);
    expect(charge).toBeLessThanOrEqual(50 * 0.08 + 1e-9);
    const credit = out.creditBySectorId.get("small") ?? 0;
    expect(credit).toBeLessThanOrEqual(50 * 0.3 + 1e-9);
    const totalCredit = [...out.creditBySectorId.values()].reduce((a, b) => a + b, 0);
    const totalCharge = [...out.surchargeBySectorId.values()].reduce((a, b) => a + b, 0);
    expect(totalCredit).toBeLessThanOrEqual(totalCharge + 1e-9);
  });
});
