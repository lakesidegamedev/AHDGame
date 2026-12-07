import { describe, expect, it } from "vitest";
import { buildProductionTurnWorld } from "./__fixtures__/productionTurnWorld";
import { createSectorTurnSharedCache } from "./sectorTurnSharedCache";
import { processSectors } from "./sectorCalculations";
import {
  createProducerPhysicalScratch,
  prepareProducerPhysicalSector,
  type ProducerPhysicalEnv,
} from "./producerPhysicalPreparation";

describe("shared funded sector inputs", () => {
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
