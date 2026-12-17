import { describe, expect, it } from "vitest";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { productiveCapacityUnits } from "@/lib/corporations/wholePlants/rules";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commoditiesCore";
import {
  EXTRACTION_SUPPLY_SCALE_TARGET,
  extractionResourceSupplyScale,
  extractionSectorSupplyScale,
} from "./extractionRebalance";
import {
  computeExtractionSectorCapacityRebase,
  effectiveExtractionResourceSupplyScale,
  effectiveExtractionSupplyScale,
  extractionCapacityRebased,
  shouldRebaseExtractionCapacity,
} from "./extractionCapacityRebase";

describe("extractionCapacityRebase guards and effective scale", () => {
  it("runs one-time rebase only when plants are enabled, ramp is complete, and world is unstamped", () => {
    expect(
      shouldRebaseExtractionCapacity({
        plantsEnabled: false,
        rebalanceShare: 1,
        capacityRebasedTurn: undefined,
      })
    ).toBe(false);
    expect(
      shouldRebaseExtractionCapacity({
        plantsEnabled: true,
        rebalanceShare: 23 / 24,
        capacityRebasedTurn: undefined,
      })
    ).toBe(false);
    expect(
      shouldRebaseExtractionCapacity({
        plantsEnabled: true,
        rebalanceShare: 1,
        capacityRebasedTurn: undefined,
      })
    ).toBe(true);
    expect(
      shouldRebaseExtractionCapacity({
        plantsEnabled: true,
        rebalanceShare: 1,
        capacityRebasedTurn: 460,
      })
    ).toBe(false);
  });

  it("recognizes either world-level or sector-level rebase stamps and releases the operating cap", () => {
    expect(extractionCapacityRebased(null, null)).toBe(false);
    expect(extractionCapacityRebased({ producerExtractionCapacityRebasedTurn: 460 }, null)).toBe(
      true
    );
    expect(extractionCapacityRebased(null, { extractionRebalanceBasisAppliedTurn: 460 })).toBe(
      true
    );

    expect(effectiveExtractionSupplyScale({ iron: 0.78 }, 1, false)).toBeCloseTo(
      EXTRACTION_SUPPLY_SCALE_TARGET.iron,
      9
    );
    expect(effectiveExtractionSupplyScale({ iron: 0.78 }, 1, true)).toBe(1);

    for (const resource of EXTRACTABLE_RESOURCES) {
      expect(effectiveExtractionResourceSupplyScale(resource, 1, false)).toBeCloseTo(
        extractionResourceSupplyScale(resource, 1),
        9
      );
      expect(effectiveExtractionResourceSupplyScale(resource, 1, true)).toBe(1);
    }
  });
});

describe("computeExtractionSectorCapacityRebase", () => {
  it("rebases multi-plant extraction sectors to exact proportional capacity while preserving paid book value", () => {
    const supply = { iron: 0.78 };
    const set = computeExtractionSectorCapacityRebase({
      sectorType: "extraction",
      capitalStock: 100_000,
      plantCount: 400,
      plantUnitRemainder: 0,
      plantWearUnits: 120,
      operatingCapacityUnits: 100_000,
      revenue: 15_384_615,
      otherOpexPerUnitAnchor: 10,
      buildQueue: [
        {
          unitsOrdered: 2_000,
          strategyId: "iron_mining",
          costPaidAnchor: 5_000_000,
          startTurn: 420,
          onlineTurn: 516,
          smooth: true,
          deliveryBaseFraction: 0,
          constructionLoanId: "loan-1",
        },
      ],
      destinationSupply: supply,
      plantSize: 250,
      wholePlants: true,
      turn: 460,
    });

    expect(set).not.toBeNull();
    expect(set!.capitalStock).toBe(25_000);
    expect(set!.plantCount).toBe(100);
    expect(set!.plantUnitRemainder).toBe(0);
    expect(set!.plantWearUnits).toBeCloseTo(30, 9);
    expect(set!.operatingCapacityUnits).toBeCloseTo(25_000, 9);
    expect(set!.revenue).toBeCloseTo(15_384_615 * 0.25, 6);
    expect(set!.otherOpexPerUnitAnchor).toBeCloseTo(40, 9);
    expect(set!.extractionRebalanceBasisAppliedTurn).toBe(460);
    // Paid book anchor is never touched by the rebase.
    expect("capacityBookAnchor" in set!).toBe(false);
    // Build queue scales ordered units while leaving paid cost and loan metadata untouched.
    expect(set!.buildQueue).toHaveLength(1);
    expect(set!.buildQueue![0].unitsOrdered).toBeCloseTo(500, 9);
    expect(set!.buildQueue![0].costPaidAnchor).toBe(5_000_000);
    expect(set!.buildQueue![0].constructionLoanId).toBe("loan-1");
  });

  it("preserves exact physical daily output across every extraction strategy on whole-plant rebase", () => {
    for (const strategy of SECTOR_STRATEGIES.extraction) {
      const plantSize = plantSizeForSector({ sectorType: "extraction", strategyId: strategy.id });
      const openingStock = plantSize * 400; // 100,000 units/day
      const preRebaseEffectiveDaily =
        openingStock * effectiveExtractionSupplyScale(strategy.supply, 1, false);

      const set = computeExtractionSectorCapacityRebase({
        sectorType: "extraction",
        capitalStock: openingStock,
        plantCount: 400,
        plantUnitRemainder: 0,
        plantWearUnits: 0,
        operatingCapacityUnits: openingStock,
        revenue: 10_000_000,
        destinationSupply: strategy.supply,
        plantSize,
        wholePlants: true,
        turn: 460,
      });

      expect(set).not.toBeNull();
      const postProductive = productiveCapacityUnits(set!.capitalStock, set!.plantUnitRemainder);
      const postEffectiveDaily =
        postProductive * effectiveExtractionSupplyScale(strategy.supply, 1, true);
      expect(postEffectiveDaily).toBeCloseTo(preRebaseEffectiveDaily, 6);
      expect(set!.capitalStock).toBe(set!.plantCount! * plantSize);
      expect(set!.plantUnitRemainder).toBeGreaterThanOrEqual(0);
      expect(set!.plantUnitRemainder).toBeLessThan(plantSize);
      expect(set!.operatingCapacityUnits).toBeCloseTo(postProductive, 6);
      expect(set!.revenue).toBeCloseTo(
        10_000_000 * extractionSectorSupplyScale(strategy.supply, 1),
        6
      );
    }
  });

  it("protects a single-plant mine from rounding down to zero and never gifts a plant to a 0-plant founding site", () => {
    const smallMine = computeExtractionSectorCapacityRebase({
      sectorType: "extraction",
      capitalStock: 250,
      plantCount: 1,
      plantUnitRemainder: 0,
      plantWearUnits: 40,
      operatingCapacityUnits: 250,
      revenue: 50_000,
      destinationSupply: { iron: 0.78 },
      plantSize: 250,
      wholePlants: true,
      turn: 460,
    });
    expect(smallMine!.capitalStock).toBe(250);
    expect(smallMine!.plantCount).toBe(1);
    expect(smallMine!.plantUnitRemainder).toBe(0);
    expect(smallMine!.operatingCapacityUnits).toBe(250);
    expect(smallMine!.revenue).toBe(50_000);

    const foundingSite = computeExtractionSectorCapacityRebase({
      sectorType: "extraction",
      capitalStock: 0,
      plantCount: 0,
      plantUnitRemainder: 100,
      plantWearUnits: 0,
      destinationSupply: { iron: 0.78 },
      plantSize: 250,
      wholePlants: true,
      turn: 460,
    });
    expect(foundingSite!.capitalStock).toBe(0);
    expect(foundingSite!.plantCount).toBe(0);
    expect(foundingSite!.plantUnitRemainder).toBeCloseTo(25, 9);
  });

  it("skips non-extraction sectors and already-rebased sectors", () => {
    expect(
      computeExtractionSectorCapacityRebase({
        sectorType: "manufacturing",
        capitalStock: 10_000,
        destinationSupply: { steel: 0.7 },
        plantSize: 25,
        wholePlants: true,
        turn: 460,
      })
    ).toBeNull();

    expect(
      computeExtractionSectorCapacityRebase({
        sectorType: "extraction",
        capitalStock: 25_000,
        extractionRebalanceBasisAppliedTurn: 460,
        destinationSupply: { iron: 0.78 },
        plantSize: 250,
        wholePlants: true,
        turn: 461,
      })
    ).toBeNull();
  });

  it("handles continuous (non-whole-plants) worlds cleanly", () => {
    const set = computeExtractionSectorCapacityRebase({
      sectorType: "extraction",
      capitalStock: 10_000,
      operatingCapacityUnits: 10_000,
      revenue: 500_000,
      destinationSupply: { timber: 0.64 },
      plantSize: 250,
      wholePlants: false,
      turn: 460,
    });
    expect(set!.capitalStock).toBeCloseTo(3_000, 9);
    expect(set!.plantCount).toBe(12);
    expect(set!.plantUnitRemainder).toBe(0);
    expect(set!.operatingCapacityUnits).toBeCloseTo(3_000, 9);
    expect(set!.revenue).toBeCloseTo(150_000, 9);
  });
});
