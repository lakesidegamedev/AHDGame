import { describe, expect, it } from "vitest";
import { buildProductionTurnWorld } from "./__fixtures__/productionTurnWorld";
import { createSectorTurnSharedCache } from "./sectorTurnSharedCache";
import { buildFreightBillingBySector } from "./freightBillingTurn";
import { processSectors } from "./sectorCalculations";
import {
  createProducerPhysicalScratch,
  prepareProducerPhysicalSector,
  type ProducerPhysicalEnv,
} from "./producerPhysicalPreparation";

describe("shared funded sector inputs", () => {
  it("keeps freight charges and credits identical when reusing opening strategies", () => {
    const { lookups, labour, sectors, turn } = buildProductionTurnWorld({
      corporations: 15,
      sectorsPerCorp: 7,
    });
    for (const [index, sector] of sectors.entries()) {
      sector.producedUnits = 25 + index;
      sector.mothballed = index % 19 === 0;
      if (index % 5 === 0) {
        sector.transitionFromStrategyId = "standard";
        sector.transitionStartTurn = turn - 1;
      }
    }
    const args = {
      lookups,
      currentTurn: turn,
      currentYear: 1991,
      commandEconomyEnabled: true,
      plantsEnabled: true,
    };
    const sharedCache = createSectorTurnSharedCache({ ...args, labour, techTreesEnabled: true });
    const reference = buildFreightBillingBySector(args);
    expect(reference.chargeBySectorId.size).toBeGreaterThan(0);
    expect(reference.creditBySectorId.size).toBeGreaterThan(0);
    expect(buildFreightBillingBySector({ ...args, sharedCache })).toEqual(reference);
  });

  it("shares regional totals across passes and keeps active disaster penalties specific to the plant", () => {
    const { lookups, labour, sectors, turn } = buildProductionTurnWorld({
      corporations: 2,
      sectorsPerCorp: 2,
    });
    const sector = { ...sectors[0], sectorType: "financial" as const, strategyId: "standard" };
    lookups.activeDisasterEffectsByState.clear();
    lookups.activeDisasterEffectsByState.set(sector.stateId, [
      {
        sectorType: "financial",
        strategyId: "standard",
        value: -8,
        physicality: "physical",
        startTurn: turn - 1,
        durationTurns: 4,
      },
    ]);
    const cache = createSectorTurnSharedCache({
      lookups,
      labour,
      currentTurn: turn,
      currentYear: 2019,
      plantsEnabled: true,
      techTreesEnabled: true,
    });
    expect(cache.disasterPenaltyFor({ ...sector, stateId: "unaffected" })).toEqual({
      marginPenalty: 0,
      productionPenalty: 0,
    });
    expect(cache.disasterPenaltyFor(sector).productionPenalty).toBe(-6);
    expect(cache.disasterPenaltyFor({ ...sector, strategyId: "other" }).productionPenalty).toBe(0);
    const facts = { sectorType: sector.sectorType, strategyId: sector.strategyId, countryId: "US" };
    const total = cache.stateMetricMarginFor(sector.stateId, facts, true);
    let reads = 0;
    const load = () => {
      reads++;
      return facts;
    };
    expect(cache.stateMetricTotalsFor(sector, "US", load)).toBe(total);
    expect(reads).toBe(0);
    cache.stateMetricTotalsFor(sector, "CA", load);
    cache.stateMetricTotalsFor({ ...sector, transitionFromStrategyId: "other" }, "US", load);
    expect(reads).toBe(2);
  });

  it("preserves sector writes, corporate writes and labour collectors with mixed funded coverage", () => {
    const run = (cached: boolean) => {
      const { lookups, labour, market, sectors, turn, now } = buildProductionTurnWorld({
        corporations: 3,
        sectorsPerCorp: 3,
        liveDocumentShape: true,
      });
      const currentYear = 2019;
      lookups.fundedValuationStage = 1;
      lookups.fundedHeadcountStage = 1;
      market.explicitPlantCostsEnabled = true;
      market.clearingBySectorId = undefined;
      const receiptsBySectorId = new Map(
        sectors.slice(1).map((sector, i) => [
          sector._id.toHexString(),
          {
            turn,
            revenue: 80.125 + i,
            profit: 30.625 - i,
            producedUnits: 11,
            soldUnits: 8,
            labour: 12.25,
          },
        ])
      );
      const headcountBySectorId = new Map(
        sectors
          .slice(1)
          .map((sector, i) => [
            sector._id.toHexString(),
            { desiredWorkers: 49 + i, workers: i % 2 === 0 ? 0 : 25 },
          ])
      );
      if (cached) {
        createSectorTurnSharedCache({
          lookups,
          labour,
          currentTurn: turn,
          currentYear,
          plantsEnabled: true,
          techTreesEnabled: true,
        });
      }
      const result = processSectors(
        lookups,
        turn,
        now,
        true,
        currentYear,
        labour,
        market,
        false,
        false,
        new Set(),
        false,
        { receiptsBySectorId, headcountBySectorId, settledProfitByCorp: new Map() }
      );
      return {
        sectorOps: result.sectorOps,
        corpOps: result.corpOps,
        corpSnapshots: result.corpSnapshots,
        wageIndex: result.labourWageIndexByState,
        labourDemand: result.labourDemandByState,
        labourDemandWages: result.labourDemandWageIndexByState,
        displaced: result.automationDisplacedByState,
        strikes: result.strikeEvents,
        capacityEvents: result.capacityBindingEvents,
      };
    };
    expect(run(true)).toStrictEqual(run(false));
  });

  it("preserves plant preparation when the same snapshot supplies both passes", () => {
    const { lookups, labour, sectors, corporations, turn } = buildProductionTurnWorld({
      corporations: 2,
      sectorsPerCorp: 1,
    });
    lookups.eraUnitScale = 1;
    const corp = corporations[0];
    const sector = {
      ...sectors[0],
      capitalStock: 240,
      capacityBookAnchor: 100,
      buildQueue: [],
      sectorType: "financial" as const,
      strategyId: "standard",
      producerCapacity: { worldEpoch: "world", turn: turn - 1 },
      producerInventory: {
        worldEpoch: "world",
        turn: turn - 1,
        inputStock: [],
        outputStock: [],
      },
    };
    const prepare = (cached: boolean) => {
      const env: ProducerPhysicalEnv = {
        lookups,
        labour,
        currentTurn: turn,
        currentYear: 2019,
        techTreesEnabled: true,
        advertisingInput: true,
        wageIndexByState: new Map(),
        automationIndexByState: new Map(),
        labourDemandByState: new Map(),
        pendingStrikeEvents: [],
      };
      const sharedCache = cached
        ? createSectorTurnSharedCache({ ...env, lookups, plantsEnabled: true })
        : undefined;
      const tech = sharedCache?.techEffectsFor(corp, sector);
      const prepared = prepareProducerPhysicalSector({
        worldEpoch: "world",
        env,
        sector,
        corporation: corp,
        inputPriceHeadroom: 1.25,
        resolvedTechEffects: tech,
        sharedCache,
        scratch: createProducerPhysicalScratch(),
      });
      return { prepared, demand: env.labourDemandByState, wages: env.wageIndexByState };
    };
    expect(prepare(true)).toStrictEqual(prepare(false));
  });
});
