import { describe, expect, it } from "vitest";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { CAPITAL_GOODS_BASKET } from "@/lib/market/producerMarket/capitalSpendRules";
import { HOUSEHOLD_CONSUMER_BASKET } from "@/lib/market/producerMarket/householdRules";
import { GOVERNMENT_COMMODITY_DEMAND } from "@/lib/market/governmentCommodityDemand";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commoditiesCore";
import { EXTRACTION_OUTPUT_SCALE } from "@/lib/constants/commoditiesTables";
import {
  EXTRACTION_REBALANCE_RAMP_TURNS,
  applyExtractionIntensityRebalance,
  buildDepositMarketHeatByResource,
  computeProspectCapacityGain,
  computeProspectYieldRange,
  depositMarketHeatMultiplier,
  effectiveExtractionOutputScale,
  extractionRebalanceActive,
  extractionRebalanceShare,
  extractionResourceSupplyScale,
  extractionSectorSupplyScale,
  geologicalPotentialForStateResource,
  geologyDiscoveryScaling,
  rebalanceCapitalGoodsBasket,
  rebalanceGovernmentDemandRows,
  rebalanceHouseholdBasket,
  resolveLiveExtractionRebalanceShare,
  resolveProducerDemandRebalance,
  scaleCapacityDocForRebalance,
  slidingDepositCapacity,
} from "./extractionRebalance";

const sumValues = (map: Readonly<Record<string, number | undefined>>): number =>
  Object.values(map).reduce<number>((sum, value) => sum + (value ?? 0), 0);

describe("extractionRebalance ramp schedule", () => {
  it("stays off when disabled and ramps linearly over 24 turns when enabled", () => {
    expect(extractionRebalanceActive(undefined)).toBe(false);
    expect(extractionRebalanceActive(0)).toBe(false);
    expect(extractionRebalanceActive(1)).toBe(true);

    expect(extractionRebalanceShare(0, 100, 105)).toBe(0);
    expect(extractionRebalanceShare(1, 100, 99)).toBe(0);
    expect(extractionRebalanceShare(1, 100, 100)).toBeCloseTo(
      1 / EXTRACTION_REBALANCE_RAMP_TURNS,
      9
    );
    expect(extractionRebalanceShare(1, 100, 111)).toBeCloseTo(
      12 / EXTRACTION_REBALANCE_RAMP_TURNS,
      9
    );
    expect(extractionRebalanceShare(1, 100, 123)).toBe(1);
    expect(extractionRebalanceShare(1, 100, 200)).toBe(1);
  });

  it("anchors live turns cleanly when enabled without a stored start turn", () => {
    expect(resolveLiveExtractionRebalanceShare(null, 400)).toBe(0);
    expect(
      resolveLiveExtractionRebalanceShare({ producerExtractionRebalanceStage: 1 }, 400)
    ).toBeCloseTo(1 / EXTRACTION_REBALANCE_RAMP_TURNS, 9);
    expect(
      resolveLiveExtractionRebalanceShare(
        { producerExtractionRebalanceStage: 1, producerExtractionRebalanceStartTurn: 390 },
        413
      )
    ).toBe(1);
  });
});

describe("extractionRebalance demand and supply conservation", () => {
  it("preserves exact input cost sum and avoids self-loops across every sector strategy", () => {
    for (const [sectorType, strategies] of Object.entries(SECTOR_STRATEGIES)) {
      for (const strategy of strategies) {
        const beforeSum = sumValues(strategy.demand);
        const zero = applyExtractionIntensityRebalance(
          sectorType,
          strategy.demand,
          0,
          strategy.supply
        );
        expect(sumValues(zero)).toBeCloseTo(beforeSum, 9);

        const full = applyExtractionIntensityRebalance(
          sectorType,
          strategy.demand,
          1,
          strategy.supply
        );
        expect(sumValues(full)).toBeCloseTo(beforeSum, 9);

        if (sectorType === "extraction") {
          expect(full).toEqual(zero);
          continue;
        }
        const ownOutputs = new Set(
          Object.entries(strategy.supply)
            .filter(([, rate]) => (rate ?? 0) > 0)
            .map(([commodity]) => commodity)
        );
        for (const output of ownOutputs) {
          if (!(output in strategy.demand)) {
            expect(full[output as keyof typeof full] ?? 0).toBe(0);
          }
        }
      }
    }
  });

  it("removes raw iron/coal double-counting from capital goods and government rows while conserving totals", () => {
    const capBefore = sumValues(CAPITAL_GOODS_BASKET);
    const capAfter = rebalanceCapitalGoodsBasket(CAPITAL_GOODS_BASKET, 1);
    expect(sumValues(capAfter)).toBeCloseTo(capBefore, 9);
    expect(capAfter.iron ?? 0).toBe(0);
    expect(capAfter.coal ?? 0).toBe(0);

    const govtBefore = GOVERNMENT_COMMODITY_DEMAND.reduce(
      (sum, row) => sum + row.plantSliceFraction,
      0
    );
    const govtAfterRows = rebalanceGovernmentDemandRows(GOVERNMENT_COMMODITY_DEMAND, 1);
    const govtAfter = govtAfterRows.reduce((sum, row) => sum + row.plantSliceFraction, 0);
    expect(govtAfter).toBeCloseTo(govtBefore, 9);
    expect(
      govtAfterRows.filter((r) => r.commodity === "iron" || r.commodity === "coal")
    ).toHaveLength(0);

    const hhBefore = sumValues(HOUSEHOLD_CONSUMER_BASKET);
    const hhAfter = rebalanceHouseholdBasket(HOUSEHOLD_CONSUMER_BASKET, 1);
    expect(sumValues(hhAfter)).toBeCloseTo(hhBefore, 9);
    expect(hhAfter.natural_gas ?? 0).toBeLessThan(HOUSEHOLD_CONSUMER_BASKET.natural_gas ?? 0);
  });

  it("fades extraction output scale to 1.0 and scales extraction supply smoothly", () => {
    for (const resource of EXTRACTABLE_RESOURCES) {
      expect(effectiveExtractionOutputScale(resource, false, 1)).toBe(1);
      expect(effectiveExtractionOutputScale(resource, true, 0)).toBe(
        EXTRACTION_OUTPUT_SCALE[resource] ?? 1
      );
      expect(effectiveExtractionOutputScale(resource, true, 1)).toBe(1);
      expect(extractionResourceSupplyScale(resource, 0)).toBe(1);
      expect(extractionResourceSupplyScale(resource, 1)).toBeLessThan(1);
    }
    expect(extractionSectorSupplyScale({ oil: 0.5, natural_gas: 0.5 }, 0)).toBe(1);
    expect(extractionSectorSupplyScale({ oil: 0.5, natural_gas: 0.5 }, 1)).toBeCloseTo(
      (extractionResourceSupplyScale("oil", 1) + extractionResourceSupplyScale("natural_gas", 1)) /
        2,
      9
    );
  });

  it("resolves combined producer demand rebalance and stamps start turn only when absent", () => {
    const first = resolveProducerDemandRebalance({
      stage: 1,
      startTurn: undefined,
      turn: 420,
      householdBasket: HOUSEHOLD_CONSUMER_BASKET,
      governmentRows: GOVERNMENT_COMMODITY_DEMAND,
      capitalGoodsBasket: CAPITAL_GOODS_BASKET,
    });
    expect(first.startTurnToStamp).toBe(420);
    expect(first.share).toBeCloseTo(1 / EXTRACTION_REBALANCE_RAMP_TURNS, 9);

    const off = resolveProducerDemandRebalance({
      stage: 0,
      startTurn: undefined,
      turn: 420,
      householdBasket: HOUSEHOLD_CONSUMER_BASKET,
      governmentRows: GOVERNMENT_COMMODITY_DEMAND,
      capitalGoodsBasket: CAPITAL_GOODS_BASKET,
    });
    expect(off.startTurnToStamp).toBeUndefined();
    expect(off.share).toBe(0);
  });
});

describe("sliding-scale deposits and geology-scaled prospecting", () => {
  it("slides seeded deposits monotonically with econ scale toward real-world geology and respects hot/cold pressure", () => {
    const seededTxOil = 1_350_000;
    const storedTxOil = 1_741_526; // seeded + 391,526 prospected
    const geoPotential = geologicalPotentialForStateResource(seededTxOil, "oil");
    expect(geoPotential).toBe(1_012_500_000);

    // Off = byte-identical stored value; zero stays zero.
    expect(
      slidingDepositCapacity({
        storedCapacity: storedTxOil,
        seededCapacity: seededTxOil,
        resource: "oil",
        rebalanceShare: 0,
        econScale: 0.1,
      })
    ).toBe(storedTxOil);
    expect(
      slidingDepositCapacity({
        storedCapacity: 0,
        seededCapacity: 0,
        resource: "iron",
        rebalanceShare: 1,
        econScale: 0.25,
      })
    ).toBe(0);

    const atTiny = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 0.0007,
    });
    const at1Pct = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 0.01,
    });
    const at25Pct = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 0.25,
    });
    const atFull = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 1,
    });

    expect(atTiny).toBeGreaterThan(storedTxOil);
    expect(at1Pct).toBeGreaterThan(atTiny);
    expect(at25Pct).toBeGreaterThan(at1Pct);
    expect(atFull).toBe(geoPotential + (storedTxOil - seededTxOil));

    // Hot market expands; cold market trims while never dropping below stored baseline.
    const hotHeat = depositMarketHeatMultiplier(200, 100);
    const coldHeat = depositMarketHeatMultiplier(50, 100);
    expect(hotHeat).toBeGreaterThan(1.1);
    expect(hotHeat).toBeLessThanOrEqual(1.18);
    expect(coldHeat).toBeLessThan(0.9);
    expect(coldHeat).toBeGreaterThanOrEqual(0.82);
    expect(depositMarketHeatMultiplier(100, 100)).toBeCloseTo(1, 9);

    const at1PctHot = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 0.01,
      marketHeatMultiplier: hotHeat,
    });
    const at1PctCold = slidingDepositCapacity({
      storedCapacity: storedTxOil,
      seededCapacity: seededTxOil,
      resource: "oil",
      rebalanceShare: 1,
      econScale: 0.01,
      marketHeatMultiplier: coldHeat,
    });
    expect(at1PctHot).toBeGreaterThan(at1Pct);
    expect(at1PctCold).toBeLessThan(at1Pct);
    expect(at1PctCold).toBeGreaterThanOrEqual(storedTxOil);

    const doc = { stateId: "TX", resources: { oil: storedTxOil, coal: 30_000 } };
    const heatMap = buildDepositMarketHeatByResource({
      oil: { supply: 100, demand: 150 },
      coal: { supply: 150, demand: 100 },
    });
    const scaled = scaleCapacityDocForRebalance(doc, 1, {
      seededResources: { oil: seededTxOil, coal: 30_000 },
      econScale: 0.01,
      marketHeatByResource: heatMap,
    });
    expect(scaled.resources.oil).toBeGreaterThan(storedTxOil);
    expect(scaled.resources.coal).toBeGreaterThan(30_000);
  });

  it("scales prospecting yields by remaining geological potential and matches legacy when off", () => {
    const seeded = 1_350_000;
    const geo = geologicalPotentialForStateResource(seeded, "oil");

    const frontier = geologyDiscoveryScaling(5_000_000, geo, 1);
    const mid = geologyDiscoveryScaling(geo * 0.4, geo, 1);
    const mature = geologyDiscoveryScaling(geo * 0.9, geo, 1);
    const enhanced = geologyDiscoveryScaling(geo * 1.2, geo, 1);
    expect(frontier.yieldBoost).toBeGreaterThan(mid.yieldBoost);
    expect(mid.yieldBoost).toBeGreaterThan(mature.yieldBoost);
    expect(mature.yieldBoost).toBeGreaterThan(enhanced.yieldBoost);

    const legacy = computeProspectCapacityGain({
      storedCapacity: seeded,
      seededCapacity: seeded,
      resource: "oil",
      rdMult: 1,
      eraYield: 1,
      yieldRoll: 0.5,
      rebalanceShare: 0,
    });
    expect(legacy.storedGain).toBe(Math.round(seeded * 0.055));
    expect(legacy.effectiveGain).toBe(legacy.storedGain);

    const range = computeProspectYieldRange({
      storedCapacity: seeded,
      seededCapacity: seeded,
      resource: "oil",
      rdMult: 1.5,
      eraYield: 1,
      rebalanceShare: 1,
      econScale: 0.0007,
    });
    expect(range.maxEffectiveGain).toBeGreaterThan(range.minEffectiveGain);
    expect(range.minEffectiveGain).toBeGreaterThan(legacy.effectiveGain);
  });

  it("keeps mature domestic iron basins responsive to prospecting at live econ scale", () => {
    const mnSeededIron = 675_000 * 7;
    const mnStoredIron = 162_176_632;
    const geoPotential = geologicalPotentialForStateResource(mnSeededIron, "iron");
    expect(geoPotential).toBe(mnSeededIron * 100);

    const range = computeProspectYieldRange({
      storedCapacity: mnStoredIron,
      seededCapacity: mnSeededIron,
      resource: "iron",
      rdMult: 1.62,
      eraYield: 1,
      rebalanceShare: 1,
      econScale: 0.275,
      marketHeatMultiplier: 1.105,
    });
    expect(range.provenRatio).toBeLessThan(1);
    expect(range.minEffectiveGain).toBeGreaterThan(10_000_000);
    expect(range.maxEffectiveGain).toBeGreaterThan(range.minEffectiveGain);
  });

  it("keeps live Michigan iron responsive and scales up further during shortages without shocking surpluses", () => {
    const miSeededIron = 135_000 * 7; // 945k
    const miStoredIron = 339_817_953;

    // Cold/surplus market: sliding deposit stays disciplined (no overnight glut).
    const coldEff = slidingDepositCapacity({
      storedCapacity: miStoredIron,
      seededCapacity: miSeededIron,
      resource: "iron",
      rebalanceShare: 1,
      econScale: 0.37,
      marketHeatMultiplier: 0.94,
    });
    const neutralEff = slidingDepositCapacity({
      storedCapacity: miStoredIron,
      seededCapacity: miSeededIron,
      resource: "iron",
      rebalanceShare: 1,
      econScale: 0.37,
      marketHeatMultiplier: 1,
    });
    const hotEff = slidingDepositCapacity({
      storedCapacity: miStoredIron,
      seededCapacity: miSeededIron,
      resource: "iron",
      rebalanceShare: 1,
      econScale: 0.37,
      marketHeatMultiplier: 1.18,
    });
    expect(coldEff).toBeLessThanOrEqual(neutralEff);
    expect(hotEff).toBeGreaterThan(neutralEff * 1.15);

    // Prospecting MI iron stays below 100% basin potential and yields meaningful strikes.
    const calmRange = computeProspectYieldRange({
      storedCapacity: miStoredIron,
      seededCapacity: miSeededIron,
      resource: "iron",
      rdMult: 1.5,
      eraYield: 1,
      rebalanceShare: 1,
      econScale: 0.37,
      marketHeatMultiplier: 1,
    });
    expect(calmRange.geologicalPotential).toBe(miSeededIron * 500);
    expect(calmRange.provenRatio).toBeLessThan(1);
    expect(calmRange.maxEffectiveGain / neutralEff).toBeGreaterThan(0.09);

    // During an active shortage, prospecting discovery accelerates further to outrun M4 demand.
    const hotRange = computeProspectYieldRange({
      storedCapacity: miStoredIron,
      seededCapacity: miSeededIron,
      resource: "iron",
      rdMult: 1.5,
      eraYield: 1,
      rebalanceShare: 1,
      econScale: 0.37,
      marketHeatMultiplier: 1.18,
    });
    expect(hotRange.minEffectiveGain).toBeGreaterThan(calmRange.minEffectiveGain);
    expect(hotRange.maxEffectiveGain).toBeGreaterThan(calmRange.maxEffectiveGain);

    // Even deep past 2x basin potential, enhanced recovery keeps a durable floor (0.50x, 12% cap).
    const deep = geologyDiscoveryScaling(
      calmRange.geologicalPotential * 3,
      calmRange.geologicalPotential,
      1
    );
    expect(deep.yieldBoost).toBeCloseTo(0.5, 9);
    expect(deep.maxGainFraction).toBeCloseTo(0.12, 9);
  });
});
