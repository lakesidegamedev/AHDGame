import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { makeCorporation } from "@/lib/test-utils/factories";
import type { CorporateSector } from "@/lib/db/types";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { reconcileExtractionRebalanceCapacity } from "./reconcileExtractionRebalanceCapacity";
import {
  prepareProducerPhysicalSector,
  type ProducerPhysicalEnv,
} from "./producerPhysicalPreparation";
import { buildSectorPlantsSection } from "@/lib/corporations/queries/sectorDetailPlants";
import { computePlantsCapacity } from "./sectorTurn/plantsCapacity";
import { getStrategy } from "@/lib/constants/sectorStrategies";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

function makeExtractionSector(overrides: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    countryId: "US",
    stateId: "MN",
    sectorType: "extraction",
    strategyId: "iron_mining",
    targetGrowthRate: 0,
    currentGrowthRate: 0,
    currentGrowthCost: 0,
    revenue: 15_384_615,
    profitMargin: 35,
    workers: 500,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    capitalStock: 100_000,
    plantCount: 400,
    plantUnitRemainder: 0,
    plantWearUnits: 80,
    operatingCapacityUnits: 100_000,
    capacityBookAnchor: 120_000_000,
    otherOpexPerUnitAnchor: 12,
    buildQueue: [],
    producerCapacity: { worldEpoch: "world", turn: 459 },
    producerInventory: { worldEpoch: "world", turn: 459, inputStock: [], outputStock: [] },
    ...overrides,
  };
}

describe("reconcileExtractionRebalanceCapacity", () => {
  const now = new Date("2026-12-06T15:00:00Z");

  it("rebases extraction sectors once at full ramp, leaves other sectors and paid book untouched, and is idempotent", async () => {
    const db = createInMemoryDb();
    const ironSector = makeExtractionSector({ strategyId: "iron_mining", capitalStock: 100_000 });
    const oilSector = makeExtractionSector({
      strategyId: "oil_gas",
      stateId: "TX",
      capitalStock: 100_000,
      plantCount: 400,
      operatingCapacityUnits: 100_000,
      capacityBookAnchor: 80_000_000,
    });
    const mfgSector = makeExtractionSector({
      sectorType: "manufacturing",
      strategyId: "standard",
      capitalStock: 50_000,
      plantCount: 2_000,
      operatingCapacityUnits: 50_000,
      capacityBookAnchor: 60_000_000,
    });

    await corporateSectorsCollection(db as unknown as Db).insertMany([
      ironSector,
      oilSector,
      mfgSector,
    ]);
    await gameConfigCollection(db as unknown as Db).insertOne({
      _id: "default" as never,
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 426,
      wholePlantsStage: 1,
    } as never);

    const config = {
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 426,
      producerExtractionCapacityRebasedTurn: undefined as number | undefined,
      wholePlantsStage: 1,
    };

    // During the ramp (share < 1), no rebase runs.
    const midRamp = await reconcileExtractionRebalanceCapacity(db as unknown as Db, {
      plantsEnabled: true,
      turn: 440,
      now,
      config,
    });
    expect(midRamp.ran).toBe(false);
    expect(midRamp.rebasedCount).toBe(0);

    // At full ramp (turn 460 >= 426 + 23), one-time rebase runs and stamps gameConfig.
    const first = await reconcileExtractionRebalanceCapacity(db as unknown as Db, {
      plantsEnabled: true,
      turn: 460,
      now,
      config,
    });
    expect(first).toEqual({
      ran: true,
      rebasedCount: 2,
      remainingUnstamped: 0,
      capacityRebasedTurn: 460,
    });
    expect(config.producerExtractionCapacityRebasedTurn).toBe(460);

    const updatedIron = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: ironSector._id,
    })) as CorporateSector;
    expect(updatedIron.capitalStock).toBe(25_000);
    expect(updatedIron.plantCount).toBe(4);
    expect(updatedIron.operatingCapacityUnits).toBe(25_000);
    expect(updatedIron.capacityBookAnchor).toBe(120_000_000);
    expect(updatedIron.otherOpexPerUnitAnchor).toBeCloseTo(48, 9);
    expect(updatedIron.extractionRebalanceBasisAppliedTurn).toBe(460);

    const updatedOil = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: oilSector._id,
    })) as CorporateSector;
    expect(updatedOil.capitalStock! + (updatedOil.plantUnitRemainder ?? 0)).toBeCloseTo(
      100_000 * ((0.58 * 0.55 + 0.32 * 0.38) / 0.9),
      5
    );
    expect(updatedOil.capacityBookAnchor).toBe(80_000_000);
    expect(updatedOil.extractionRebalanceBasisAppliedTurn).toBe(460);

    const untouchedMfg = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: mfgSector._id,
    })) as CorporateSector;
    expect(untouchedMfg.capitalStock).toBe(50_000);
    expect(untouchedMfg.extractionRebalanceBasisAppliedTurn).toBeUndefined();

    const storedConfig = await gameConfigCollection(db as unknown as Db).findOne({
      _id: "default" as never,
    });
    expect(storedConfig?.producerExtractionCapacityRebasedTurn).toBe(460);

    // Second run is a pure no-op and never touches newly built mines either.
    const newIronMine = makeExtractionSector({
      strategyId: "iron_mining",
      capitalStock: 250,
      plantCount: 1,
      operatingCapacityUnits: 250,
    });
    await corporateSectorsCollection(db as unknown as Db).insertOne(newIronMine);

    const second = await reconcileExtractionRebalanceCapacity(db as unknown as Db, {
      plantsEnabled: true,
      turn: 461,
      now,
      config,
    });
    expect(second.ran).toBe(false);
    expect(second.rebasedCount).toBe(0);
    const freshMineAfter = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: newIronMine._id,
    })) as CorporateSector;
    expect(freshMineAfter.capitalStock).toBe(250);
  });

  it("resumes safely after a partial batch without double-rebasing already-stamped sectors", async () => {
    const db = createInMemoryDb();
    const alreadyDone = makeExtractionSector({
      strategyId: "iron_mining",
      capitalStock: 25_000,
      plantCount: 100,
      operatingCapacityUnits: 25_000,
      extractionRebalanceBasisAppliedTurn: 460,
    });
    const remaining = makeExtractionSector({
      strategyId: "timber_logging",
      stateId: "OR",
      capitalStock: 100_000,
      plantCount: 400,
      operatingCapacityUnits: 100_000,
    });
    await corporateSectorsCollection(db as unknown as Db).insertMany([alreadyDone, remaining]);
    await gameConfigCollection(db as unknown as Db).insertOne({
      _id: "default" as never,
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 426,
      wholePlantsStage: 1,
    } as never);

    const config = {
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 426,
      wholePlantsStage: 1,
    };

    const res = await reconcileExtractionRebalanceCapacity(db as unknown as Db, {
      plantsEnabled: true,
      turn: 460,
      now,
      config,
    });
    expect(res.rebasedCount).toBe(1);
    expect(res.capacityRebasedTurn).toBe(460);

    const doneAfter = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: alreadyDone._id,
    })) as CorporateSector;
    expect(doneAfter.capitalStock).toBe(25_000);

    const remAfter = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: remaining._id,
    })) as CorporateSector;
    expect(remAfter.capitalStock).toBe(25_000);
    expect(remAfter.plantCount).toBe(4);
  });

  it("eliminates Other limits while keeping physical iron output identical and running new mines at 100%", async () => {
    const corp = makeCorporation({ countryId: "US", liquidCurrencyCode: "USD" });
    const rawSector = makeExtractionSector({
      corporationId: corp._id,
      strategyId: "iron_mining",
      capitalStock: 100_000,
      plantCount: 400,
      operatingCapacityUnits: 100_000,
    });
    const baseEnv = (extractionCapacityRebased: boolean): ProducerPhysicalEnv => ({
      currentTurn: 460,
      currentYear: 2027,
      techTreesEnabled: false,
      wholePlants: true,
      extractionRebalanceStage: 1,
      extractionRebalanceStartTurn: 426,
      extractionCapacityRebased,
      labour: { wagesEnabled: true, unionsEnabled: false, fullEnabled: false },
      wageIndexByState: new Map(),
      automationIndexByState: new Map(),
      pendingStrikeEvents: [],
      labourDemandByState: new Map(),
      lookups: {
        preset: "2027-default",
        eraUnitScale: 1,
        labourTightnessByState: new Map(),
        stateResourceCapacityByState: new Map([["MN", { iron: 10_000_000 }]]),
        priceRatioByCommodity: new Map(),
        activeDisasterEffectsByState: new Map(),
        rawWorkforceSkillByState: new Map(),
        extractionCapacityUtilBySector: new Map([
          [rawSector._id.toHexString(), { utilization: 1, bindingResource: null }],
        ]),
      },
    });

    // Before rebase: 100,000 stock throttled by 0.25 -> 25,000/day effective capacity, 75% "other" idle.
    const prePlan = prepareProducerPhysicalSector({
      worldEpoch: "world",
      env: baseEnv(false),
      corporation: corp,
      sector: rawSector,
      inputPriceHeadroom: 1.25,
    }).prepared.plan;
    const preDailyCapacity = prePlan.capacityUnits * TURNS_PER_DAY;
    expect(preDailyCapacity).toBeCloseTo(25_000, 2);

    // Apply the one-time rebase to the sector.
    const db = createInMemoryDb();
    await corporateSectorsCollection(db as unknown as Db).insertOne(rawSector);
    await gameConfigCollection(db as unknown as Db).insertOne({
      _id: "default" as never,
      producerExtractionRebalanceStage: 1,
      producerExtractionRebalanceStartTurn: 426,
      wholePlantsStage: 1,
    } as never);
    await reconcileExtractionRebalanceCapacity(db as unknown as Db, {
      plantsEnabled: true,
      turn: 460,
      now,
      config: {
        producerExtractionRebalanceStage: 1,
        producerExtractionRebalanceStartTurn: 426,
        wholePlantsStage: 1,
      },
    });
    const rebasedSector = (await corporateSectorsCollection(db as unknown as Db).findOne({
      _id: rawSector._id,
    })) as CorporateSector;

    // After rebase: operatingRecipeRatio = 1.0 -> SAME 25,000/day physical output!
    const postPlan = prepareProducerPhysicalSector({
      worldEpoch: "world",
      env: baseEnv(true),
      corporation: corp,
      sector: rebasedSector,
      inputPriceHeadroom: 1.25,
    }).prepared.plan;
    const postDailyCapacity = postPlan.capacityUnits * TURNS_PER_DAY;
    expect(postDailyCapacity).toBeCloseTo(preDailyCapacity, 2);

    // And sectorTurn computes operatingCapacityUnits === 25,000 (matching producedUnits) -> 0% Other limits!
    const plantsCap = computePlantsCapacity({
      sector: rebasedSector,
      corp,
      plantsEnabled: true,
      isFlipTurn: false,
      preFlipNameplateRevenue: rebasedSector.revenue,
      strategySupply: getStrategy("extraction", "iron_mining").supply,
      eraUnitScale: 1,
      landedBuildUnits: 0,
      landedBuildCostAnchor: 0,
      capacityUnitPriceAnchor: 150,
      newRevenue: rebasedSector.revenue,
      currentTurn: 460,
      governorRampTurns: 1,
      embargoLegacyMothball: false,
      wholePlants: true,
    });
    expect(plantsCap.plantsCapacity).toBeCloseTo(postDailyCapacity, 2);

    const settledSector: CorporateSector = {
      ...rebasedSector,
      operatingCapacityUnits: plantsCap.plantsCapacity,
      producedUnits: postDailyCapacity,
      soldUnits: postDailyCapacity,
      producerSettlement: {
        id: rebasedSector._id.toHexString(),
        worldEpoch: "world",
        turn: 460,
        capacityUnits: postPlan.capacityUnits,
        activeUnits: postPlan.capacityUnits,
        plannedUnits: postPlan.capacityUnits,
        plannedRunShare: 1,
        producedUnits: postPlan.capacityUnits,
        offeredUnits: postPlan.capacityUnits,
        soldUnits: postPlan.capacityUnits,
        deliveredUnits: postPlan.capacityUnits,
        revenue: 100_000,
        purchases: 30_000,
        inputsConsumed: 30_000,
        inventoryWriteOff: 0,
        labourPaid: 20_000,
        otherOperatingPaid: 10_000,
        labourArrears: 0,
        otherOperatingArrears: 0,
        operatingArrears: 0,
        arrearsPaid: 0,
        closingArrears: 0,
        profit: 40_000,
        cashFlow: 40_000,
        inputStock: [],
        outputStock: [],
        products: [],
      },
    };
    const uiSection = buildSectorPlantsSection({
      sector: settledSector,
      sectorType: "extraction",
      currentTurn: 460,
      currentYear: 2027,
      governorCap: 1,
      governorRampTurns: 1,
      marketSharePercent: 10,
      competitorCount: 3,
      primeRate: 5,
      ceoAcumen: 50,
      hostCostOfLivingIndex: 100,
      techGrowthCostMultiplier: 1,
      eraUnitScale: 1,
      preset: "2027-default",
      corpCapitalAnchor: 10_000_000,
      workers: 500,
      money: {
        realizedRevenueAnchor: 2_400_000,
        nameplateRevenueAnchor: plantsCap.plantsNameplateRevenue,
        maintenanceNetAnchor: 960_000,
        labourAnchor: 480_000,
        growthCostAnchor: 0,
        profitAnchor: 960_000,
        inputsAnchor: 720_000,
      },
      regulatoryBurdenPp: 0,
      crisisMarginPenaltyPp: 0,
      depositBound: false,
      fxSpreadRate: 0,
    });
    expect(uiSection.capacityUnits).toBeCloseTo(25_000, 2);
    expect(uiSection.producedUnits).toBeCloseTo(25_000, 2);
    expect(uiSection.idleUnits).toBeCloseTo(0, 6);
    expect(uiSection.idleCauses.filter((c) => c.cause === "other")).toHaveLength(0);

    // Brand-new mine built after rebase runs at 100% (250/day), never throttled to 25%.
    const brandNewMine = makeExtractionSector({
      corporationId: corp._id,
      strategyId: "iron_mining",
      capitalStock: 6_250,
      plantCount: 1,
      operatingCapacityUnits: 6_250,
      extractionRebalanceBasisAppliedTurn: undefined,
    });
    const envWithNew = baseEnv(true);
    envWithNew.lookups.extractionCapacityUtilBySector.set(brandNewMine._id.toHexString(), {
      utilization: 1,
      bindingResource: null,
    });
    const newMinePlan = prepareProducerPhysicalSector({
      worldEpoch: "world",
      env: envWithNew,
      corporation: corp,
      sector: brandNewMine,
      inputPriceHeadroom: 1.25,
    }).prepared.plan;
    expect(newMinePlan.capacityUnits * TURNS_PER_DAY).toBeCloseTo(6_250, 2);
  });
});
