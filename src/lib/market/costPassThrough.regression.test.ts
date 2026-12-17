import { describe, expect, it } from "vitest";
import { SECTOR_DEMAND, type CommodityType } from "@/lib/constants/commodities";
import { applyPrecursorRecipePull } from "@/lib/market/producerMarket/consumerEconomyRules";
import { priceRealizationFactor } from "./priceRealization";
import { sectorInputCostIndex } from "./costPassThrough";

describe("producer cost pressure matches realized input prices", () => {
  it("does not pass a raw price spike through after the billed input price stops rising", () => {
    const baseMap = Object.fromEntries(
      SECTOR_DEMAND.agriculture!.map((r) => [r.commodity, r.rate])
    );
    const effective = applyPrecursorRecipePull("agriculture", baseMap, 1);
    const prices = new Map(Object.keys(effective).map((c) => [c as CommodityType, 9]));
    expect(sectorInputCostIndex("agriculture", prices)).toBeCloseTo(priceRealizationFactor(9));
  });
});
