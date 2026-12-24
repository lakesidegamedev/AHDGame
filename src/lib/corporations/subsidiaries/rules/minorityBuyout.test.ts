import { describe, expect, it } from "vitest";
import {
  SUBSIDIARY_MINORITY_BUYOUT_PREMIUM_RATE,
  computeSubsidiaryMinorityBuyoutQuote,
} from "./minorityBuyout";

describe("computeSubsidiaryMinorityBuyoutQuote", () => {
  it("quotes minority shares at market price plus statutory buyout premium", () => {
    const quote = computeSubsidiaryMinorityBuyoutQuote({
      totalShares: 100_000,
      parentShares: 70_000,
      parentVotingPct: 70,
      publicFloat: 10_000,
      sharePriceAnchor: 20,
      assetFloorTotalAnchor: 1_000_000,
      bankNavFloorPerShareAnchor: 0,
      parentLiquidCapitalAnchor: 1_000_000,
    });
    expect(quote.eligible).toBe(true);
    expect(quote.minorityShares).toBe(30_000);
    expect(quote.premiumRate).toBe(SUBSIDIARY_MINORITY_BUYOUT_PREMIUM_RATE);
    expect(quote.unitPriceAnchor).toBe(22);
    expect(quote.priceBasis).toBe("market");
    expect(quote.totalCostAnchor).toBe(660_000);
    expect(quote.affordable).toBe(true);
    expect(quote.shortfallAnchor).toBe(0);
  });

  it("enforces bank-NAV and asset valuation floors when they exceed market+premium", () => {
    const bankFloored = computeSubsidiaryMinorityBuyoutQuote({
      totalShares: 10_000,
      parentShares: 6_000,
      parentVotingPct: 60,
      publicFloat: 0,
      sharePriceAnchor: 10,
      assetFloorTotalAnchor: 120_000,
      bankNavFloorPerShareAnchor: 18,
      parentLiquidCapitalAnchor: 50_000,
    });
    expect(bankFloored.eligible).toBe(true);
    expect(bankFloored.priceBasis).toBe("bankNav");
    expect(bankFloored.bankNavFloorApplied).toBe(true);
    expect(bankFloored.totalCostAnchor).toBe(72_000);
    expect(bankFloored.affordable).toBe(false);
    expect(bankFloored.shortfallAnchor).toBe(22_000);

    const assetFloored = computeSubsidiaryMinorityBuyoutQuote({
      totalShares: 10_000,
      parentShares: 6_000,
      parentVotingPct: 60,
      publicFloat: 0,
      sharePriceAnchor: 10,
      assetFloorTotalAnchor: 250_000,
      bankNavFloorPerShareAnchor: 18,
      parentLiquidCapitalAnchor: 200_000,
    });
    expect(assetFloored.priceBasis).toBe("assetValue");
    expect(assetFloored.unitPriceAnchor).toBe(25);
    expect(assetFloored.totalCostAnchor).toBe(100_000);
    expect(assetFloored.affordable).toBe(true);
  });

  it("rejects non-controlling stakes and already 100%-owned subsidiaries", () => {
    const notControlled = computeSubsidiaryMinorityBuyoutQuote({
      totalShares: 100_000,
      parentShares: 50_000,
      parentVotingPct: 50,
      publicFloat: 0,
      sharePriceAnchor: 10,
      assetFloorTotalAnchor: 0,
      bankNavFloorPerShareAnchor: 0,
      parentLiquidCapitalAnchor: 5_000_000,
    });
    expect(notControlled.eligible).toBe(false);
    expect(notControlled.reason).toContain("more than 50%");

    const whollyOwned = computeSubsidiaryMinorityBuyoutQuote({
      totalShares: 100_000,
      parentShares: 100_000,
      parentVotingPct: 100,
      publicFloat: 0,
      sharePriceAnchor: 10,
      assetFloorTotalAnchor: 0,
      bankNavFloorPerShareAnchor: 0,
      parentLiquidCapitalAnchor: 5_000_000,
    });
    expect(whollyOwned.eligible).toBe(false);
    expect(whollyOwned.reason).toContain("100%");
  });
});
