import { describe, expect, it } from "vitest";
import {
  buildSectorProfitBridge,
  buildSiteModifiersSummary,
  computeRawFacilityWear,
} from "./sectorMoneySummary";

describe("sectorMoneySummary", () => {
  it("reconciles operating profit, subsidy and own-site transfers exactly", () => {
    const bridge = buildSectorProfitBridge({
      operatingProfit: 111_600_000,
      subsidyReceived: 24_300_000,
      ownSiteOutputMemo: 70_800_000,
      ownSiteInputSavingsMemo: 8_900_000,
    });
    expect(bridge.totalSectorCashProfit).toBe(135_900_000);
    expect(bridge.totalValueInclInternalMemo).toBe(206_700_000);
    expect(bridge.ownSiteInputSavingsMemo).toBe(8_900_000);
  });

  it("computes raw facilities worn per turn and per day", () => {
    const wear = computeRawFacilityWear(19_608, 0.0005);
    expect(wear.wearPctPerTurn).toBeCloseTo(0.05, 5);
    expect(wear.rawFacilitiesPerTurn).toBeCloseTo(9.804, 3);
    expect(wear.rawFacilitiesPerDay).toBeCloseTo(235.296, 2);
  });

  it("splits active modifiers into productivity, revenue adjustments and cost surcharges", () => {
    const mods = buildSiteModifiersSummary({
      stateConditionsPp: 5.3,
      salesRevenuePerDay: 146_000_000 * 24,
      revenueEffects: [
        { key: "sectorTypeMatch", label: "Sector fit for your company", anchor: -10_950_000 * 24 },
        { key: "homeLocation", label: "Home location", anchor: 3_650_000 * 24 },
        { key: "regulatoryBurden", label: "Monopoly charge", anchor: -3_066_000 * 24 },
      ],
      subsidyReceivedPerDay: 24_300_000 * 24,
      subsidyPp: 15,
      dominanceCostPerDay: 1_440_000 * 24,
      managementOverheadPerDay: 1_400_000 * 24,
    });
    expect(mods.productivityMultiplier).toBeCloseTo(1.053, 3);
    expect(mods.productivityItems).toEqual([{ label: "State conditions", pp: 5.3 }]);
    expect(mods.revenueItems[0]?.pp).toBe(-7.5);
    expect(mods.revenueEffectsNetPp).toBeCloseTo(-7.1, 1);
    expect(mods.revenueEffectsTotalPerDay).toBe((3_650_000 - 3_066_000 - 10_950_000) * 24);
    expect(mods.costSurchargesTotalPerDay).toBe(2_840_000 * 24);
    expect(mods.revenueItems.find((r) => r.separate)?.label).toContain("subsidy");
  });
});
