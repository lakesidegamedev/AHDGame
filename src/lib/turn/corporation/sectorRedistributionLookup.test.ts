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
          extraChargeRate: 0.05,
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
    expect(charge).toBeCloseTo(50 * 0.05);
    const credit = out.creditBySectorId.get("small") ?? 0;
    expect(credit).toBeLessThanOrEqual(50 * 0.3 + 1e-9);
    const totalCredit = [...out.creditBySectorId.values()].reduce((a, b) => a + b, 0);
    const totalCharge = [...out.surchargeBySectorId.values()].reduce((a, b) => a + b, 0);
    expect(totalCredit).toBeLessThanOrEqual(totalCharge + 1e-9);
  });

  it("offers what rivals cannot take to small companies in other industries, never to payers", () => {
    const row = (
      sectorId: string,
      sectorType: string,
      revenueLocal: number,
      over: Partial<Input["rows"][number]> = {}
    ) => ({
      sectorId,
      countryId: "US",
      sectorType,
      revenueLocal,
      isStateOwned: false,
      ...over,
    });
    const out = buildSectorRedistributionLookup({
      currencyByCountry: () => undefined,
      exchangeRatesByCurrency: fx,
      rows: [
        row("mono", "tech", 240_000, { extraChargeRate: 0.05, groupId: "giant" }),
        row("rival", "tech", 2_400),
        row("farm", "food", 4_800),
        row("giantFarm", "food", 4_800, { groupId: "giant" }),
        row("bigFarm", "food", 4_800, { receivesAid: false }),
        row("stateFarm", "food", 4_800, { isStateOwned: true }),
        row("abroad", "food", 4_800, { countryId: "UK" }),
      ],
      nationalSharePctBySectorId: new Map([["mono", 95]]),
    });
    // Charge 10,000 x 5% = 500 a turn. Rival: 100 x 30%. Farm: 200 x 15%.
    expect(Object.fromEntries(out.creditBySectorId)).toEqual({ rival: 30, farm: 30 });
  });

  it("never pays out more than was collected", () => {
    const out = buildSectorRedistributionLookup({
      currencyByCountry: () => undefined,
      exchangeRatesByCurrency: fx,
      rows: [
        {
          sectorId: "mono",
          countryId: "US",
          sectorType: "tech",
          revenueLocal: 2_400,
          isStateOwned: false,
          extraChargeRate: 0.05,
        },
        ...["a", "b", "c"].map((sectorId) => ({
          sectorId,
          countryId: "US",
          sectorType: "food",
          revenueLocal: 24_000,
          isStateOwned: false,
        })),
      ],
      nationalSharePctBySectorId: new Map([["mono", 95]]),
    });
    expect([...out.creditBySectorId.values()].reduce((a, b) => a + b, 0)).toBeCloseTo(5);
  });
});
