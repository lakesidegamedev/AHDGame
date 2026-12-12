import { createSectorTurnSharedCache } from "./sectorTurnSharedCache";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  COMMODITY_BASE_PRICES,
  plantsSupplyScaledUnits,
  type CommodityType,
} from "@/lib/constants/commodities";
import { getOutputMultiplier } from "@/lib/utils/productionPolicy";
import { ENERGY_PRODUCTIVITY_RAMP_BY_PRESET } from "@/lib/corporations/rules/energyProductivityRamp";
import {
  CAPITAL_DEPRECIATION_PER_TURN,
  CAPITAL_SEED_HEADROOM,
  impliedOutputUnits,
} from "@/lib/market/capital";
import { buildMarketContext } from "@/lib/market/marketContext";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import {
  PLANT_CREW_FLOOR_SHARE,
  PLANT_CREW_MAX_DROP_PER_TURN,
  revenuePerCapacityUnitForStrategy,
} from "@/lib/constants/capacityEconomy";
import { retoolRescaleFields } from "@/lib/corporations/retoolRescale";
import { TURNS_PER_DAY, GROWTH_RATE_TURNS_PER_YEAR } from "@/lib/constants/corporations";
import type { CorporationLookups } from "./types";
import { processFundedSector, processSector, type SectorTurnEnv } from "./sectorTurn";
import {
  fundedSectorOpsAll,
  fundedSectorResult,
} from "@/lib/market/producerMarket/fundedSectorRules";
import { fundedSectorValuation } from "./fundedSectorValuation";
import { prepareInternalSupplySectorResults } from "./internalSupplySectorPass";
import { DEMAND_PROBE_MARGIN, DEMAND_THROTTLE_FLOOR } from "./rules/demandThrottle";

/**
 * Plants tier (P2, buildable sectors): capacity is authoritative and revenue is
 * derived from produced units. These tests pin the two things that make the
 * tier safe to flip — the flip-turn identity against capital mode, and the
 * derived-revenue formula — plus the depreciation-only capacity advance and the
 * launch-safety governor.
 */

const CORP_ID = new ObjectId();
const SECTOR_ID = new ObjectId();
const STATE_ID = "US-CA";
const COUNTRY_ID = "US";
const DAILY_REVENUE = 240_000;
const GROWTH_RATE = 4;

function makeCorp(): Corporation {
  return {
    _id: CORP_ID,
    name: "Plantsco",
    countryId: COUNTRY_ID,
    sectorType: "manufacturing",
    liquidCapital: 10_000_000,
    createdAt: new Date(),
  } as unknown as Corporation;
}

function makeSector(overrides: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: SECTOR_ID,
    corporationId: CORP_ID,
    stateId: STATE_ID,
    countryId: COUNTRY_ID,
    sectorType: "manufacturing",
    strategyId: "standard",
    revenue: DAILY_REVENUE,
    profitMargin: 20,
    effectiveProfitMargin: 20,
    currentGrowthRate: GROWTH_RATE,
    targetGrowthRate: GROWTH_RATE,
    currentGrowthCost: 0,
    productionPolicy: 0,
    productionPolicyLevel: 0,
    workers: 1000,
    createdAt: new Date(),
    ...overrides,
  } as unknown as CorporateSector;
}

/** Empty-but-complete lookups: every consumer sees "no data ⇒ neutral". */
function makeLookups(): CorporationLookups {
  return {
    corporations: [],
    sectorsByCorp: new Map(),
    corpById: new Map(),
    ceoBusinessAcumenByCorpId: new Map(),
    bondsByCorpId: new Map(),
    bondsHeldByCorpId: new Map(),
    portfolioAnchorValueByCorpId: new Map(),
    bondAndImfPortfolioAnchorByCorpId: new Map(),
    issuedBondDebtByCorpId: new Map(),
    crossCorpStockHoldingsByHolderCorpId: new Map(),
    primeRateByCountry: new Map(),
    macroInflationByCountry: new Map(),
    investorConfidenceByCountry: new Map(),
    macroDebtToGdpByCountry: new Map(),
    macroDeficitByCountry: new Map(),
    sovereignDefaultMarginByCorpId: new Map(),
    marketShareBySectorId: new Map(),
    allTariffs: [],
    activeFtaPairs: new Set(),
    ftaCoverage: { byCountryEconomyWide: new Map(), bySectorType: new Map() },
    activeSubsidies: [],
    priceRatioByCommodity: new Map(),
    globalCommodityBalances: new Map(),
    stateInputAvailabilityByState: new Map(),
    nationalCommodityBalancesByCountry: new Map(),
    rawStateBalances: new Map(),
    extractionCapacityUtilBySector: new Map(),
    stateResourceCapacityByState: new Map(),
    stateSectorSpecializationByState: new Map(),
    rawWorkforceSkillByState: new Map(),
    labourTightnessByState: new Map(),
    regionalConditionMarginByState: new Map(),
    sectorPresenceKeys: new Set(),
    exportIntensityByCountry: new Map(),
    activeDisasterEffectsByState: new Map(),
    politicalBoardByState: new Map(),
  } as unknown as CorporationLookups;
}

function makeEnv(mode: "capital" | "plants", currentTurn: number): SectorTurnEnv {
  return {
    lookups: makeLookups(),
    turn: currentTurn,
    currentTurn,
    now: new Date("2026-08-01T00:00:00Z"),
    techTreesEnabled: false,
    labour: { wagesEnabled: false },
    market: buildMarketContext(mode),
    wageIndexByState: new Map(),
    automationIndexByState: new Map(),
    labourDemandByState: new Map(),
    pendingStrikeEvents: [],
    pendingCapacityBindingEvents: [],
    sectorOps: [],
  } as unknown as SectorTurnEnv;
}

/** The `$set` payload processSector queued for the sector. */
function sectorUpdateOf(env: SectorTurnEnv): Record<string, unknown> {
  const op = env.sectorOps[0] as { updateOne: { update: { $set?: Record<string, unknown> } } };
  return op.updateOne.update.$set ?? {};
}

function run(mode: "capital" | "plants", sector: CorporateSector, currentTurn = 1000) {
  const env = makeEnv(mode, currentTurn);
  const result = processSector(env, makeCorp(), sector, 1, undefined, 1);
  return { result, update: sectorUpdateOf(env), env };
}

describe("funded receipt sector accounting", () => {
  it.each([
    { focus: "primary", primary: "manufacturing", secondary: "energy", oldPp: 5, targetPp: 15 },
    { focus: "secondary", primary: "energy", secondary: "manufacturing", oldPp: 2.5, targetPp: 5 },
    { focus: "outside", primary: "energy", secondary: null, oldPp: -15, targetPp: -25 },
  ] as const)("phases in $focus focus revenue and reconciles the site accounts", (scenario) => {
    const corp = { ...makeCorp(), type: scenario.primary, secondaryType: scenario.secondary };
    const sector = makeSector({ plantsStartTurn: 900, capitalStock: 1000 });
    const startTurn = 1000;
    for (const [elapsed, progress] of [
      [-1, 0],
      [0, 1 / 48],
      [23, 0.5],
      [47, 1],
      [48, 1],
    ]) {
      const turn = startTurn + elapsed;
      const receipt = { turn, revenue: 1000, profit: 250, producedUnits: 10, soldUnits: 10 };
      const env = makeEnv("plants", turn);
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.lookups.revenueEffects = {
        enabled: true,
        monopolyCharge: false,
        dominanceCost: false,
        corporateFocusStartTurn: startTurn,
      };
      const result = processFundedSector(env, corp, sector, 1, "USD", 1, receipt);
      const focus = result.fundedRevenueEffects?.find((line) => line.key === "sectorTypeMatch");
      const expectedPp = scenario.oldPp + (scenario.targetPp - scenario.oldPp) * progress;
      expect(focus?.amount).toBeCloseTo(expectedPp * 10);
      expect(result.fundedSalesRevenue).toBe(1000);
      const pnl = sectorUpdateOf(env).plantsPnl as NonNullable<CorporateSector["plantsPnl"]>;
      const adjustments = pnl.revenueEffects?.reduce((total, effect) => total + effect.amount, 0);
      expect(pnl.salesRevenue).toBe(1000 * TURNS_PER_DAY);
      expect(pnl.revenue).toBeCloseTo(pnl.salesRevenue! + adjustments!, 0);
      expect(pnl.revenue).toBeCloseTo(result.hourlyRevenue * TURNS_PER_DAY, 0);
    }
  });

  it.each([false, true])(
    "books the sovereign default loss with explicit plant costs %s",
    (explicitPlantCosts) => {
      const corp = { ...makeCorp(), headquartersState: STATE_ID, type: "manufacturing" as const };
      const sector = makeSector({ plantsStartTurn: 900, capitalStock: 1000 });
      const receipt = { turn: 1000, revenue: 1000, profit: 250, producedUnits: 10, soldUnits: 10 };
      const env = makeEnv("plants", receipt.turn);
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.lookups.revenueEffects = { enabled: true, monopolyCharge: false, dominanceCost: false };
      env.market.explicitPlantCostsEnabled = explicitPlantCosts;
      env.lookups.sovereignDefaultMarginByCorpId.set(corp._id.toHexString(), -18);

      const result = processFundedSector(env, corp, sector, 1, "USD", 1, receipt);
      const effects = result.fundedRevenueEffects ?? [];

      expect(effects).toContainEqual({
        key: "sovereignDefault",
        label: "Sovereign default",
        pp: -18,
        amount: -180,
      });
      expect(result.hourlyRevenue).toBe(
        receipt.revenue + effects.reduce((total, effect) => total + effect.amount, 0)
      );
      expect(result.fundedSalesRevenue).toBe(receipt.revenue);
      expect(sectorUpdateOf(env).plantsPnl).toMatchObject({
        revenue: result.hourlyRevenue * TURNS_PER_DAY,
        revenueEffects: expect.arrayContaining([
          expect.objectContaining({ key: "sovereignDefault", amount: -180 * TURNS_PER_DAY }),
        ]),
      });
    }
  );

  it.each([
    { fundedTariffs: true, capacity: "whole plants" },
    { fundedTariffs: false, capacity: "continuous plants" },
    { fundedTariffs: true, capacity: "no plants" },
  ])(
    "matches full settlement with revenue effects for $capacity and funded tariffs $fundedTariffs",
    ({ fundedTariffs, capacity }) => {
      const corp = { ...makeCorp(), headquartersState: STATE_ID, type: "manufacturing" as const };
      const sector = makeSector({
        plantsStartTurn: 900,
        mothballed: true,
        ...(capacity === "no plants"
          ? { capitalStock: 0, currentGrowthRate: 0, targetGrowthRate: 0 }
          : { capitalStock: 1000 }),
      });
      if (capacity === "whole plants") {
        sector.capitalStock = 2 * plantSizeForSector(sector);
        sector.plantUnitRemainder = 5;
      }
      const receipt = {
        turn: 1000,
        revenue: 1750,
        profit: 235,
        producedUnits: 35,
        soldUnits: 21,
        labour: 420,
        inputsConsumed: 600,
        siteOperating: 495,
      };
      const referenceEnv = makeEnv("plants", 1000);
      const inlineEnv = makeEnv("plants", 1000);
      for (const env of [referenceEnv, inlineEnv]) {
        env.isFunded = true;
        env.lookups.fundedValuationStage = 1;
        env.lookups.fundedTariffs = fundedTariffs;
        env.lookups.wholePlantsOn = capacity === "whole plants";
        env.market.throughputEnabled = false;
        env.lookups.revenueEffects = {
          enabled: true,
          monopolyCharge: true,
          dominanceCost: true,
          corporateFocusStartTurn: 980,
        };
        env.lookups.marketShareBySectorId.set(sector._id.toHexString(), 90);
        env.lookups.regionalConditionMarginByState!.set(STATE_ID, -3);
        env.lookups.macroInflationByCountry.set(COUNTRY_ID, -1.5);
        env.lookups.activeSubsidies.push({
          _id: new ObjectId(),
          countryId: COUNTRY_ID,
          stateId: STATE_ID,
          scope: "state",
          scopeType: "sector",
          targetSectorType: "manufacturing",
          targetStrategyId: "standard",
          domesticOnly: true,
          active: true,
          sourceBillId: new ObjectId(),
          createdAt: env.now,
          updatedAt: env.now,
        });
        env.market.explicitPlantCostsEnabled = true;
        env.fundedValuationBySectorId = new Map();
      }
      createSectorTurnSharedCache({ ...inlineEnv, plantsEnabled: true });
      const reference = processSector(
        referenceEnv,
        corp,
        sector,
        1,
        "USD",
        1.27,
        true,
        true,
        receipt
      );
      const inline = processFundedSector(inlineEnv, corp, sector, 1, "USD", 1.27, receipt);
      expect(inline).toStrictEqual(reference);
      expect(inlineEnv.sectorOps).toStrictEqual(referenceEnv.sectorOps);
      expect(inlineEnv.fundedValuationBySectorId).toStrictEqual(
        referenceEnv.fundedValuationBySectorId
      );
      expect(inline.fundedRevenueLegs?.regulatoryBurden).toBeLessThan(0);
      expect(inline.costParts?.dominanceCost).toBeGreaterThan(0);
      expect(inline.fundedSubsidyPp).toBe(7.5);
      expect(inline.fundedSubsidyReceived).toBe(131.25);
    }
  );
  it("keeps crew, retirement and settlement-owned fields consistent without contracts", () => {
    const corp = makeCorp();
    const sector = makeSector({
      capitalStock: 1000,
      plantsStartTurn: 900,
      currentGrowthRate: 0,
      targetGrowthRate: 0,
      producedUnits: 300,
      soldUnits: 90,
      demandIdleTurns: 8,
      demandThrottleFactor: 0.4,
      throughputFactor: 0.8,
    });
    const receipt = { turn: 1000, revenue: 1750, profit: 235, producedUnits: 35, soldUnits: 21 };
    const run = (supplierContracts: Set<string>, strayClearing = false) => {
      const env = makeEnv("plants", 1000);
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.market.explicitPlantCostsEnabled = true;
      if (strayClearing)
        env.market.clearingBySectorId = new Map([
          [sector._id.toHexString(), { factor: 0.2, soldFraction: 0.2, effectivePosture: 0 }],
        ]);
      env.fundedHeadcountBySectorId = new Map([
        [sector._id.toHexString(), { desiredWorkers: 91, workers: 73 }],
      ]);
      createSectorTurnSharedCache({ ...env, plantsEnabled: true, supplierContracts });
      const result = processFundedSector(env, corp, sector, 1, undefined, 1, receipt);
      return { result, update: sectorUpdateOf(env) };
    };
    const withContracts = run(new Set([corp._id.toHexString()]));
    const withoutContracts = run(new Set());
    expect(withContracts.update.contractAchievableUnits).toBeGreaterThan(0);
    expect(withoutContracts.result).toStrictEqual(withContracts.result);
    expect(run(new Set(), true)).toStrictEqual(withoutContracts);
    expect(withoutContracts.update).toStrictEqual({
      ...withContracts.update,
      contractAchievableUnits: 0,
    });
    expect(withoutContracts.update).not.toHaveProperty("demandThrottleFactor");
    expect(withoutContracts.update).not.toHaveProperty("throughputFactor");
  });

  it("stamps funded sectors during the internal supply prepass", () => {
    const corp = makeCorp();
    const sector = makeSector({ capitalStock: 1000, plantsStartTurn: 900 });
    const receipt = { turn: 1000, revenue: 1750, profit: 235, producedUnits: 35, soldUnits: 21 };
    const prepassEnv = makeEnv("plants", 1000);
    const directEnv = makeEnv("plants", 1000);
    for (const env of [prepassEnv, directEnv]) {
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.market.explicitPlantCostsEnabled = true;
      env.fundedValuationBySectorId = new Map();
    }
    prepassEnv.lookups.corporations = [corp];
    prepassEnv.lookups.exchangeRatesByCurrency = new Map<CurrencyCode, number>([["USD", 1]]);
    const unrelated = makeSector({ _id: new ObjectId(), capitalStock: 1000 });
    prepassEnv.lookups.sectorsByCorp.set(corp._id.toString(), [sector, unrelated]);
    prepassEnv.fundedReceiptsBySectorId = new Map([[sector._id.toString(), receipt]]);
    prepassEnv.market.internalSupplyTrades = [
      {
        supplierSectorId: sector._id.toString(),
        buyerSectorId: sector._id.toString(),
        supplierCorpId: corp._id.toString(),
        buyerCorpId: corp._id.toString(),
        commodity: "steel",
        units: 1,
        discount: 0,
        marketPrice: 0,
      },
    ];
    directEnv.market.internalSupplyTrades = prepassEnv.market.internalSupplyTrades;
    const direct = processFundedSector(directEnv, corp, sector, 2, "USD", 1, receipt);
    const prepass = prepareInternalSupplySectorResults(prepassEnv)?.get(sector._id.toString());
    expect(prepass).toEqual(direct);
    expect(prepassEnv.sectorOps).toEqual(directEnv.sectorOps);
    expect(prepassEnv.fundedValuationBySectorId).toEqual(directEnv.fundedValuationBySectorId);
    expect(sectorUpdateOf(prepassEnv)).not.toHaveProperty("capitalStock");
  });
  it.each([
    ["active", { capitalStock: 1000, plantsStartTurn: 900 }, false],
    [
      "costPlus",
      {
        capitalStock: 1000,
        plantsStartTurn: 900,
        pricingMode: "costPlus",
        costPlusCostBasis: { inputCostShare: 0.3, fixedCostShare: 0.2, turn: 999 },
      },
      false,
    ],
    ["mothballed", { capitalStock: 1000, plantsStartTurn: 900, mothballed: true }, false],
    ["zero-factor", { capitalStock: 0, plantsStartTurn: 900, activeCapacityPercent: 0 }, false],
    ["headcount-staged", { capitalStock: 1000, plantsStartTurn: 900 }, true],
  ] as const)("stamps the same complete sector state for %s", (_name, overrides, headcount) => {
    const sector = makeSector(overrides as Partial<CorporateSector>);
    const receipt = {
      turn: 1000,
      revenue: 1750,
      profit: 235,
      producedUnits: 35,
      soldUnits: 21,
      labour: 420,
      inputsConsumed: 600,
      siteOperating: 495,
    };
    const referenceEnv = makeEnv("plants", 1000);
    const inlineEnv = makeEnv("plants", 1000);
    for (const env of [referenceEnv, inlineEnv]) {
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.market.explicitPlantCostsEnabled = true;
      if (headcount)
        env.fundedHeadcountBySectorId = new Map([
          [sector._id.toString(), { desiredWorkers: 91, workers: 73 }],
        ]);
    }
    const referenceResult = fundedSectorResult(
      processSector(referenceEnv, makeCorp(), sector, 1, "USD", 1.27, true, true),
      receipt
    );
    const inlineResult = processFundedSector(
      inlineEnv,
      makeCorp(),
      sector,
      1,
      "USD",
      1.27,
      receipt
    );
    expect(inlineResult).toEqual(referenceResult);
    const history = fundedSectorValuation({
      sector,
      receipt,
      result: inlineResult,
      currentTurn: 1000,
      currentYear: 2000,
      eraUnitScale: 1,
    }).profitHistory;
    sectorUpdateOf(inlineEnv).valuationProfitHistory = history;
    const referenceOps = fundedSectorOpsAll(
      referenceEnv.sectorOps as Parameters<typeof fundedSectorOpsAll>[0],
      new Map([
        [
          sector._id.toString(),
          {
            receipt,
            result: referenceResult,
            daily: (amount: number) => amount * TURNS_PER_DAY * 1.27,
            valuationProfitHistory: history,
          },
        ],
      ]),
      TURNS_PER_DAY
    );
    expect(inlineEnv.sectorOps).toEqual(referenceOps);
    for (const key of [
      "labourDemandByState",
      "wageIndexByState",
      "automationIndexByState",
      "pendingStrikeEvents",
      "pendingCapacityBindingEvents",
    ] as const)
      expect(inlineEnv[key], key).toEqual(referenceEnv[key]);
  });
  it.each([
    makeSector({ capitalStock: 1000, plantsStartTurn: 900 }),
    makeSector({
      capitalStock: 1000,
      plantsStartTurn: 900,
      producedUnits: 120,
      soldUnits: 42,
      demandIdleTurns: 8,
      activeCapacityPercent: 70,
    }),
    makeSector({ capitalStock: 1000, plantsStartTurn: 900, mothballed: true }),
    makeSector({ capitalStock: 0, plantsStartTurn: 900, activeCapacityPercent: 0 }),
  ])("matches the complete funded result and persisted sector ops", (sector) => {
    const receipt = {
      turn: 1000,
      revenue: 1750,
      profit: 235,
      producedUnits: 35,
      soldUnits: 21,
      labour: 420,
      inputsConsumed: 600,
      siteOperating: 495,
    };
    const referenceEnv = makeEnv("plants", 1000);
    const fastEnv = makeEnv("plants", 1000);
    for (const env of [referenceEnv, fastEnv]) {
      env.isFunded = true;
      env.lookups.fundedValuationStage = 1;
      env.market.explicitPlantCostsEnabled = true;
    }
    const reference = processSector(referenceEnv, makeCorp(), sector, 1, undefined, 1, true, true);
    const fast = processSector(fastEnv, makeCorp(), sector, 1, undefined, 1, true);
    const settledReference = fundedSectorResult(reference, receipt);
    const settledFast = fundedSectorResult(fast, receipt);
    expect(settledFast).toEqual(settledReference);
    expect(
      fundedSectorValuation({
        sector,
        receipt,
        result: settledFast,
        currentTurn: 1000,
        currentYear: 2000,
        eraUnitScale: 1,
      })
    ).toEqual(
      fundedSectorValuation({
        sector,
        receipt,
        result: settledReference,
        currentTurn: 1000,
        currentYear: 2000,
        eraUnitScale: 1,
      })
    );
    const daily = (value: number) => value * TURNS_PER_DAY;
    const saved = (env: SectorTurnEnv, result: typeof settledFast) =>
      fundedSectorOpsAll(
        env.sectorOps as Parameters<typeof fundedSectorOpsAll>[0],
        new Map([[sector._id.toString(), { receipt, result, daily }]]),
        TURNS_PER_DAY
      );
    expect(saved(fastEnv, settledFast)).toEqual(saved(referenceEnv, settledReference));
    expect(fastEnv.pendingCapacityBindingEvents).toEqual(referenceEnv.pendingCapacityBindingEvents);
    expect(fastEnv.pendingStrikeEvents).toEqual(referenceEnv.pendingStrikeEvents);
    expect(fastEnv.labourDemandByState).toEqual(referenceEnv.labourDemandByState);
  });
  it("preserves staffing, growth and funded pricing legs", () => {
    const sector = makeSector({ capitalStock: 1000, plantsStartTurn: 900 });
    const legacyEnv = makeEnv("plants", 1000);
    const fundedEnv = makeEnv("plants", 1000);
    legacyEnv.isFunded = true;
    fundedEnv.isFunded = true;
    const legacy = processSector(legacyEnv, makeCorp(), sector, 1, undefined, 1, false);
    const funded = processSector(fundedEnv, makeCorp(), sector, 1, undefined, 1, true);
    for (const key of [
      "workers",
      "newCurrentGrowthRate",
      "fundedSizeCostPp",
      "fundedRegulatoryBurdenRate",
      "fundedRevenueLegs",
      "fundedSubsidyPp",
      "fundedDominancePenaltyPp",
      "fundedDominanceCostPct",
      "nameplateHourlyGrowthCost",
      "nameplateHourlyRevenue",
      "npvContribution",
    ] as const) {
      expect(funded[key], key).toEqual(legacy[key]);
    }
    for (const key of [
      "workers",
      "workersDesired",
      "labourStaffingFactor",
      "unionization",
      "wagePerWorker",
      "workerExpectationIndex",
      "strikeStartedAtTurn",
      "strikeCooldownUntilTurn",
    ]) {
      expect(sectorUpdateOf(fundedEnv)[key], key).toEqual(sectorUpdateOf(legacyEnv)[key]);
    }
  });

  it("keeps landed capacity in the nameplate while funded valuation owns the queue", () => {
    const sector = makeSector({
      capitalStock: 1000,
      plantsStartTurn: 900,
      buildQueue: [
        {
          unitsOrdered: 200,
          costPaidAnchor: 4000,
          startTurn: 999,
          onlineTurn: 1000,
          deliveryBaseFraction: 0,
        },
      ],
    });
    const legacyEnv = makeEnv("plants", 1000);
    const fundedEnv = makeEnv("plants", 1000);
    legacyEnv.isFunded = true;
    fundedEnv.isFunded = true;
    legacyEnv.lookups.fundedValuationStage = 1;
    fundedEnv.lookups.fundedValuationStage = 1;
    const legacy = processSector(legacyEnv, makeCorp(), sector, 1, undefined, 1, false);
    const funded = processSector(fundedEnv, makeCorp(), sector, 1, undefined, 1, true);
    expect(funded.nameplateHourlyRevenue).toBe(legacy.nameplateHourlyRevenue);
    expect(funded.nameplateHourlyGrowthCost).toBe(legacy.nameplateHourlyGrowthCost);
    expect(funded.workers).toBe(legacy.workers);
    expect(sectorUpdateOf(fundedEnv).operatingCapacityUnits).toBe(
      sectorUpdateOf(legacyEnv).operatingCapacityUnits
    );
    expect(sectorUpdateOf(fundedEnv).effectiveMarginModelled).toBe(false);
    expect(fundedEnv.sectorOps).toHaveLength(1);
  });
});

const SUPPLY = getEffectiveStrategyRates("manufacturing", "standard", undefined, undefined, 0)
  .supply as Partial<Record<CommodityType, number>>;
/** Nameplate revenue the pre-plants chain uses this turn (one turn of growth). */
const PRE_FLIP_NAMEPLATE = DAILY_REVENUE * (1 + GROWTH_RATE / GROWTH_RATE_TURNS_PER_YEAR / 100);
const IMPLIED_UNITS = impliedOutputUnits(PRE_FLIP_NAMEPLATE, SUPPLY, COMMODITY_BASE_PRICES, 1);
/** Revenue per output unit of the mix = 1 / Σ(rate/basePrice). */
const MIX_PRICE = PRE_FLIP_NAMEPLATE / IMPLIED_UNITS;

describe("retooling preserves value through the blended production recipe", () => {
  it("normalizes sales when healing an older automated retool", () => {
    const rescaled = retoolRescaleFields({
      sectorType: "extraction",
      fromStrategyId: "coal_mining",
      toStrategyId: "rare_earth_mining",
      plantsEnabled: true,
      capitalStock: 1000,
    });
    const { update } = run(
      "plants",
      makeSector({
        sectorType: "extraction",
        strategyId: "rare_earth_mining",
        transitionFromStrategyId: "coal_mining",
        transitionStartTurn: 1000,
        autoStrategyAdoptedAtTurn: 1000,
        plantsStartTurn: 1,
        currentGrowthRate: 0,
        targetGrowthRate: 0,
        capitalStock: rescaled.capitalStock,
        producedUnits: rescaled.capitalStock,
        soldUnits: rescaled.capitalStock,
        otherOpexPerUnitAnchor: 0.01,
        otherOpexAnchorMarginBasis: 0.8,
      }),
      1006
    );
    expect(update.retoolRescaleApplied).toBe(true);
    expect(
      (update.producedUnits as number) / (update.operatingCapacityUnits as number)
    ).toBeCloseTo(1, 3);
    const pnl = update.plantsPnl as NonNullable<CorporateSector["plantsPnl"]>;
    expect(pnl.otherOpex / TURNS_PER_DAY).toBeCloseTo(10 * (1 - CAPITAL_DEPRECIATION_PER_TURN), 8);
  });
  it("delivers previously paid construction on the owned basis during the blend", () => {
    const from = "coal_mining";
    const to = "rare_earth_mining";
    const originalPrice = revenuePerCapacityUnitForStrategy("extraction", from, 1);
    const rescaled = retoolRescaleFields({
      sectorType: "extraction",
      fromStrategyId: from,
      toStrategyId: to,
      plantsEnabled: true,
      capitalStock: 400,
      buildQueue: [{ unitsOrdered: 40, costPaidAnchor: 900, startTurn: 1002, onlineTurn: 1003 }],
    });
    const { update } = run(
      "plants",
      makeSector({
        sectorType: "extraction",
        strategyId: to,
        transitionFromStrategyId: from,
        transitionStartTurn: 1000,
        plantsStartTurn: 1,
        currentGrowthRate: 0,
        targetGrowthRate: 0,
        revenue: 400 * originalPrice,
        capacityBookAnchor: 50_000,
        constructionInProgressAnchor: 900,
        ...rescaled,
      }),
      1003
    );
    expect((update.revenue as number) / (440 * originalPrice)).toBeCloseTo(
      1 - CAPITAL_DEPRECIATION_PER_TURN,
      12
    );
    expect(update.capacityBookAnchor).toBeCloseTo(50_900 * (1 - CAPITAL_DEPRECIATION_PER_TURN), 8);
    expect(rescaled.buildQueue?.[0].costPaidAnchor).toBe(900);
  });
  it.each([
    { from: "coal_mining", to: "rare_earth_mining", active: 100 },
    { from: "rare_earth_mining", to: "coal_mining", active: 100 },
    { from: "rare_earth_mining", to: "iron_mining", active: 100 },
    { from: "rare_earth_mining", to: "iron_mining", active: 25 },
  ])(
    "keeps nameplate and residual costs on one basis: $from to $to at $active%",
    ({ from, to, active }) => {
      const stock = 2000;
      const originalNameplate = stock * revenuePerCapacityUnitForStrategy("extraction", from, 1);
      const originalResidual = stock * 0.1;
      let sector = makeSector({
        sectorType: "extraction",
        strategyId: to,
        activeCapacityPercent: active,
        transitionFromStrategyId: from,
        transitionStartTurn: 1000,
        plantsStartTurn: 1,
        revenue: originalNameplate,
        capacityBookAnchor: 50_000,
        otherOpexAnchorMarginBasis: 0.8,
        currentGrowthRate: 0,
        targetGrowthRate: 0,
        ...retoolRescaleFields({
          sectorType: "extraction",
          fromStrategyId: from,
          toStrategyId: to,
          plantsEnabled: true,
          capitalStock: stock,
          otherOpexPerUnitAnchor: 0.1,
        }),
      });
      const rescaledStock = sector.capitalStock!;
      for (let elapsed = 0; elapsed <= 12; elapsed++) {
        const { update } = run("plants", sector, 1000 + elapsed);
        const depreciation = (1 - CAPITAL_DEPRECIATION_PER_TURN) ** (elapsed + 1);
        expect((update.revenue as number) / originalNameplate).toBeCloseTo(depreciation, 9);
        expect((update.capitalStock as number) / rescaledStock).toBeCloseTo(depreciation, 9);
        expect((update.capacityBookAnchor as number) / 50_000).toBeCloseTo(depreciation, 9);
        const pnl = update.plantsPnl as NonNullable<CorporateSector["plantsPnl"]>;
        const physicalCapacity = update.operatingCapacityUnits as number;
        const utilized = (update.producedUnits as number) / physicalCapacity;
        expect(utilized).toBeCloseTo(active / 100, 3);
        expect(pnl.otherOpex / TURNS_PER_DAY / originalResidual).toBeCloseTo(
          (depreciation * active) / 100,
          9
        );
        // A unit conversion cannot create a manyfold input bill at fixed prices.
        expect(pnl.inputs).toBeLessThan(originalNameplate * 1.5);
        sector = { ...sector, ...update };
      }
    }
  );
});

describe("plants mode — flip identity", () => {
  it("reproduces the capital-mode result exactly on the flip turn", () => {
    // A sector that has been running under capital: it carries a capitalStock
    // seeded with the 10% headroom, and no plantsStartTurn yet.
    const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;
    const capitalRun = run("capital", makeSector({ capitalStock: stock }));
    const plantsRun = run("plants", makeSector({ capitalStock: stock }));

    expect(plantsRun.result.hourlyRevenue).toBeCloseTo(capitalRun.result.hourlyRevenue, 8);
    expect(plantsRun.update.realizedRevenue as number).toBeCloseTo(
      capitalRun.update.realizedRevenue as number,
      8
    );
    // The stored nameplate is restated from owned capacity, NOT from realized
    // earnings — `revenue` stays a potential figure (it is re-read as next
    // turn's anchor and drives the commodity supply ledger).
    expect(plantsRun.update.revenue as number).toBeCloseTo(
      (plantsRun.update.capitalStock as number) * MIX_PRICE,
      // capitalStock is persisted rounded to 2dp; the nameplate is not.
      -1
    );
    // Profit follows revenue: costs are untouched by the tier.
    const profit = (r: ReturnType<typeof run>) => r.result.hourlyRevenue - r.result.costs;
    expect(profit(plantsRun)).toBeCloseTo(profit(capitalRun), 8);
  });

  it("is exact for a sector arriving with no capacity at all", () => {
    const capitalRun = run("capital", makeSector());
    const plantsRun = run("plants", makeSector());
    expect(plantsRun.result.hourlyRevenue).toBeCloseTo(capitalRun.result.hourlyRevenue, 8);
  });

  it("stamps the governor ramp anchor once, on the flip turn", () => {
    const flip = run("plants", makeSector(), 1000);
    expect(flip.update.plantsStartTurn).toBe(1000);
    const later = run("plants", makeSector({ plantsStartTurn: 1000 }), 1200);
    expect(later.update.plantsStartTurn).toBe(1000);
  });
});

describe("plants mode — capacity", () => {
  it("migrates capacity to max(capitalStock, implied units) on the flip turn", () => {
    // Starved sector: stored capacity BELOW what its revenue implies, so the
    // migration takes the nameplate arm — which now carries CAPITAL_SEED_HEADROOM
    // so a post-flip sector starts with the same 1.1x slack capital-mode seeding
    // gives, instead of pinned at 100% utilization and decaying from turn one.
    const starved = run("plants", makeSector({ capitalStock: IMPLIED_UNITS * 0.5 }));
    expect(starved.update.capitalStock as number).toBeCloseTo(
      Math.round(
        IMPLIED_UNITS * CAPITAL_SEED_HEADROOM * (1 - CAPITAL_DEPRECIATION_PER_TURN) * 100
      ) / 100,
      2
    );
    // Over-capitalized sector keeps every unit it built.
    const rich = run("plants", makeSector({ capitalStock: IMPLIED_UNITS * 3 }));
    expect(rich.update.capitalStock as number).toBeCloseTo(
      Math.round(IMPLIED_UNITS * 3 * (1 - CAPITAL_DEPRECIATION_PER_TURN) * 100) / 100,
      2
    );
  });

  it("advances by depreciation only after the flip — growth no longer builds it", () => {
    const stock = 5_000;
    const post = run(
      "plants",
      makeSector({ capitalStock: stock, plantsStartTurn: 900, currentGrowthRate: 20 }),
      1000
    );
    expect(post.update.capitalStock as number).toBeCloseTo(
      stock * (1 - CAPITAL_DEPRECIATION_PER_TURN),
      2
    );
    // Same sector under capital would have GROWN (growth 20 ⇒ +0.417%/turn).
    const cap = run("capital", makeSector({ capitalStock: stock, currentGrowthRate: 20 }), 1000);
    expect(cap.update.capitalStock as number).toBeGreaterThan(stock);
  });
});

describe("plants mode — derived revenue", () => {
  // Ramp exhausted (λ = 1) and a wide cap, so the governor passes the derived
  // value through untouched and the raw formula is observable.
  const freeEnv = (sector: CorporateSector, currentTurn = 5000) => {
    const env = makeEnv("plants", currentTurn);
    // Cap far wider than any divergence under test ⇒ only the ramp matters.
    env.market = { ...env.market, governorCap: 1_000, governorRampTurns: 1 };
    const result = processSector(env, makeCorp(), sector, 1, undefined, 1);
    return { result, update: sectorUpdateOf(env) };
  };

  it("derives revenue as producedUnits × mixPrice (clearing/embargo legs = 1)", () => {
    const stock = 4_000;
    const { result, update } = freeEnv(
      makeSector({ capitalStock: stock, plantsStartTurn: 100 }),
      1000
    );
    const producedUnits = update.producedUnits as number;
    // Capacity depreciated once, then run through the production legs. With no
    // extraction haircut, no throughput scarcity, no strike and a neutral
    // production policy, produced == depreciated capacity.
    expect(producedUnits).toBeCloseTo(stock * (1 - CAPITAL_DEPRECIATION_PER_TURN), 2);
    // The P1 identity, inverted: units × mixPrice × sales legs == realized.
    expect(result.hourlyRevenue * TURNS_PER_DAY).toBeCloseTo(producedUnits * MIX_PRICE, 4);
    expect(update.realizedRevenue as number).toBeCloseTo(producedUnits * MIX_PRICE, 4);
  });

  it("scales linearly with capacity — twice the plants, twice the revenue", () => {
    const one = freeEnv(makeSector({ capitalStock: 4_000, plantsStartTurn: 100 }));
    const two = freeEnv(makeSector({ capitalStock: 8_000, plantsStartTurn: 100 }));
    expect(two.result.hourlyRevenue).toBeCloseTo(one.result.hourlyRevenue * 2, 6);
  });

  it("reports capacity utilization instead of a capacity haircut", () => {
    const { update } = freeEnv(makeSector({ capitalStock: 4_000, plantsStartTurn: 100 }));
    // produced ÷ capacity — 1 when every production leg is neutral.
    expect(update.capitalUtilization as number).toBeCloseTo(1, 3);
  });
});

describe("plants mode — nameplate stability", () => {
  /**
   * Regression: `sector.revenue` is re-read as next turn's anchor AND is what
   * computeRawSupplyDemand derives world commodity supply from. Persisting the
   * REALIZED figure there compounds every realization leg once per turn, so a
   * sector running at a steady sub-1 price realization decays geometrically
   * even though its capacity and produced units are flat. Pin that the stored
   * nameplate tracks capacity only.
   */
  it("does not compound realization legs into the stored nameplate", () => {
    // Every commodity trading at 0.8 of base ⇒ a steady sub-1 price realization.
    const priceRatios = new Map<CommodityType, number>(
      (Object.keys(SUPPLY) as CommodityType[]).map((c) => [c, 0.8])
    );
    let sector = makeSector();
    let lastRealized = 0;
    let postFlipNameplate = 0;
    for (let t = 1000; t < 1040; t++) {
      const env = makeEnv("plants", t);
      env.lookups.priceRatioByCommodity = priceRatios;
      processSector(env, makeCorp(), sector, 1, undefined, 1);
      const set = sectorUpdateOf(env);
      lastRealized = set.realizedRevenue as number;
      sector = { ...sector, ...set } as CorporateSector;
      if (t === 1000) postFlipNameplate = set.revenue as number;
    }
    // The invariant under test is NO COMPOUNDING, so measure against the
    // post-flip level rather than the pre-flip one: the flip itself applies a
    // deliberate ONE-TIME step (the migration seeds capacity with
    // CAPITAL_SEED_HEADROOM, and under plants the nameplate is restated from
    // capacity). After that step, only depreciation may move it — ~0.05%/turn
    // over the remaining 39 turns ⇒ ≈2%.
    expect(sector.revenue as number).toBeGreaterThan(postFlipNameplate * 0.95);
    expect(sector.revenue as number).toBeLessThan(postFlipNameplate * 1.01);
    // And realized revenue holds its realization gap instead of spiralling.
    expect(lastRealized).toBeGreaterThan(DAILY_REVENUE * 0.8);
  });

  /**
   * The flip-day step itself, pinned so it cannot drift unnoticed.
   *
   * SIDE EFFECT of seeding post-flip capacity with CAPITAL_SEED_HEADROOM: under
   * plants (unlike capital, where capacity is only a haircut) `sector.revenue`
   * is RESTATED from capacity, so a sector arriving with no stored capitalStock
   * takes a one-time ~+10% nameplate step on flip day. That nameplate is also
   * the base computeRawSupplyDemand derives world commodity supply from, so the
   * flip nudges world supply up ~10% for those sectors, once.
   *
   * PROVISIONAL: this is the price of making post-flip sectors consistent with
   * pre-flip ones under the current seeding rule. The alternative — no headroom —
   * bought a flat nameplate at the cost of every post-flip sector being born
   * pinned at 100% utilization and decaying immediately. Which trade is right is
   * the flip-day product decision; revisit when P3 build orders land.
   */
  it("takes a bounded one-time nameplate step on the flip turn", () => {
    const flip = run("plants", makeSector());
    const ratio = (flip.update.revenue as number) / PRE_FLIP_NAMEPLATE;
    expect(ratio).toBeCloseTo(CAPITAL_SEED_HEADROOM * (1 - CAPITAL_DEPRECIATION_PER_TURN), 2);
  });
});

describe("plants mode — launch-safety governor", () => {
  /**
   * C8: the cap is a TRANSITION device, not a permanent ceiling. Mid-ramp it
   * still binds (below); at full ramp it is released, so ten times the capacity
   * really does earn ten times the revenue. Leaving it clamped meant the whole
   * physical layer could never move revenue more than 15% no matter how much a
   * player built — the plants tier was cosmetic beyond that band.
   */
  it("clamps derived revenue mid-ramp", () => {
    // 10x capacity would be a 10x revenue jump. At λ = 0.5 the effective cap is
    // 0.15 / (1 − 0.5) = 0.30, so the blended step is 1 + 0.5 × 0.30 = 1.15.
    const env = makeEnv("plants", 5000);
    env.market = { ...env.market, governorRampTurns: 9800 }; // λ = (5000 − 100) / 9800 = 0.5
    const sector = makeSector({ capitalStock: IMPLIED_UNITS * 10, plantsStartTurn: 100 });
    const plants = processSector(env, makeCorp(), sector, 1, undefined, 1);
    const baseline = run("capital", makeSector({ capitalStock: IMPLIED_UNITS * 10 }), 5000);
    expect(plants.hourlyRevenue).toBeCloseTo(baseline.result.hourlyRevenue * 1.15, 6);
  });

  it("releases the clamp once fully ramped, so built capacity actually pays", () => {
    const env = makeEnv("plants", 5000);
    env.market = { ...env.market, governorRampTurns: 1 }; // λ = 1
    const sector = makeSector({ capitalStock: IMPLIED_UNITS * 10, plantsStartTurn: 100 });
    const plants = processSector(env, makeCorp(), sector, 1, undefined, 1);
    const baseline = run("capital", makeSector({ capitalStock: IMPLIED_UNITS * 10 }), 5000);
    expect(plants.hourlyRevenue).toBeGreaterThan(baseline.result.hourlyRevenue * 5);
  });

  it("needs no downside clamp below full capacity — the two tiers coincide", () => {
    // Below implied units, capital mode's haircut (stock/implied) and plants'
    // capacity-driven derivation produce the SAME revenue by construction:
    //   nameplate × (stock/implied) == stock × mixPrice.
    // So the governor's floor can only ever be reached via the sales legs, not
    // via capacity. Pinned because it is the reason there is no downside test
    // for capacity alone.
    const env = makeEnv("plants", 5000);
    env.market = { ...env.market, governorRampTurns: 1 };
    const starved = makeSector({ capitalStock: IMPLIED_UNITS * 0.4, plantsStartTurn: 100 });
    const plants = processSector(env, makeCorp(), starved, 1, undefined, 1);
    const baseline = run("capital", makeSector({ capitalStock: IMPLIED_UNITS * 0.4 }), 5000);
    // Within the one residual difference: capital mode's stock still grows with
    // the slider this turn (+g/48 %), plants' capacity only depreciates.
    // (0.08% at a 4% growth rate — an order of magnitude inside the ±15% cap.)
    expect(plants.hourlyRevenue / baseline.result.hourlyRevenue).toBeCloseTo(1, 2);
  });

  it("ramps the divergence in from zero — the flip turn itself is a no-op", () => {
    const rich = makeSector({ capitalStock: IMPLIED_UNITS * 10 });
    const flip = run("plants", rich, 1000);
    const baseline = run("capital", makeSector({ capitalStock: IMPLIED_UNITS * 10 }), 1000);
    expect(flip.result.hourlyRevenue).toBeCloseTo(baseline.result.hourlyRevenue, 8);
  });
});

// Capital-mode seeding (seedCapitalStock) gives a sector CAPITAL_SEED_HEADROOM
// (1.1x) its implied units, so it starts with slack instead of pinned at 100%
// utilization. The plants lazy-migration arm omitted that factor, so a sector
// created AFTER the flip was born at exactly 100% utilization and started
// depreciating on turn one — while an otherwise identical sector created before
// the flip carried slack. A sector's economics must not depend on which side of
// the flip day it happened to be created on.
describe("plants mode — flip-day migration headroom", () => {
  it("seeds a never-flipped sector with the same 1.1x headroom capital mode uses", () => {
    const plantsRun = run("plants", makeSector());
    expect(plantsRun.update.capitalStock as number).toBeCloseTo(
      IMPLIED_UNITS * CAPITAL_SEED_HEADROOM * (1 - CAPITAL_DEPRECIATION_PER_TURN),
      // capitalStock is persisted rounded to 2dp.
      2
    );
  });

  it("leaves the new sector with slack rather than pinned at full utilization", () => {
    const capacity = run("plants", makeSector()).update.capitalStock as number;
    // Capacity exceeds the units the revenue base implies, so the sector is not
    // immediately supply-bound.
    expect(capacity).toBeGreaterThan(IMPLIED_UNITS);
  });

  // The other arm of the max(): a REAL stored capitalStock already contains its
  // own headroom history (seeded at 1.1x, depreciated/invested since). Scaling
  // it again would silently gift capacity on every flip.
  it("does not re-apply headroom to an existing stored capitalStock", () => {
    const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;
    const plantsRun = run("plants", makeSector({ capitalStock: stock }));
    expect(plantsRun.update.capitalStock as number).toBeCloseTo(
      stock * (1 - CAPITAL_DEPRECIATION_PER_TURN),
      2
    );
  });
});

describe("plants mode — D13 capital-mode restore point", () => {
  /**
   * `legacyRevenueShadow` is the counterfactual: what `revenue` would be if the
   * flip had never happened. It is only a restore point if it is INDEPENDENT of
   * `sector.revenue`, which plants restates from plant output every turn.
   *
   * The original implementation seeded it from `sectorRevenueAnchor × (1 + g)`
   * every turn, and `sectorRevenueAnchor` is read straight off `sector.revenue`
   * — so after the flip turn it tracked plants revenue, and with plants zeroing
   * `targetGrowthRate` it converged onto it exactly. Rolling back would have
   * restored the plants number under a different name.
   */
  const stepPlantsTurn = (sector: CorporateSector, turn: number) => {
    const { update } = run("plants", sector, turn);
    return makeSector({
      ...sector,
      revenue: update.revenue as number,
      capitalStock: update.capitalStock as number,
      plantsStartTurn: update.plantsStartTurn as number,
      currentGrowthRate: update.currentGrowthRate as number,
      targetGrowthRate: update.targetGrowthRate as number,
      legacyRevenueShadow: update.legacyRevenueShadow as number,
      legacyGrowthRateShadow: update.legacyGrowthRateShadow as number,
      legacyTargetGrowthRateShadow: update.legacyTargetGrowthRateShadow as number,
    });
  };

  it("seeds from the pre-flip nameplate on the flip turn", () => {
    const flip = run("plants", makeSector(), 1000);
    expect(flip.update.legacyRevenueShadow as number).toBeCloseTo(PRE_FLIP_NAMEPLATE, 6);
    // The pre-plants growth chain is captured before plants zeroes it.
    expect(flip.update.legacyGrowthRateShadow).toBe(GROWTH_RATE);
    expect(flip.update.legacyTargetGrowthRateShadow).toBe(GROWTH_RATE);
    expect(flip.update.targetGrowthRate).toBe(0);
  });

  it("diverges from plants revenue over several turns", () => {
    let sector = makeSector();
    const shadows: number[] = [];
    const revenues: number[] = [];
    for (let i = 0; i < 6; i++) {
      sector = stepPlantsTurn(sector, 1000 + i);
      shadows.push(sector.legacyRevenueShadow as number);
      revenues.push(sector.revenue);
    }
    // The shadow compounds at the LEGACY rate, monotonically, every turn.
    for (let i = 1; i < shadows.length; i++) {
      expect(shadows[i]).toBeGreaterThan(shadows[i - 1]);
      expect(shadows[i] / shadows[i - 1]).toBeCloseTo(
        1 + GROWTH_RATE / GROWTH_RATE_TURNS_PER_YEAR / 100,
        9
      );
    }
    // Plants revenue does not follow it (capacity depreciates, growth is off),
    // so the restore point is a genuinely separate series.
    // (plants revenue sits ABOVE the shadow here because the flip migration
    // seeds capacity with CAPITAL_SEED_HEADROOM; the direction is not the
    // point, the separation is.)
    expect(shadows[shadows.length - 1]).not.toBeCloseTo(revenues[revenues.length - 1], 0);
    for (let i = 1; i < revenues.length; i++) {
      expect(revenues[i] / revenues[i - 1]).not.toBeCloseTo(shadows[i] / shadows[i - 1], 6);
    }
  });

  it("compounds off its own previous value, not off restated revenue", () => {
    // A sector whose plants revenue has been knocked far below the shadow: the
    // next shadow must ignore `revenue` entirely.
    const sector = makeSector({
      plantsStartTurn: 900,
      revenue: 10_000,
      capitalStock: 100,
      legacyRevenueShadow: 500_000,
      legacyGrowthRateShadow: GROWTH_RATE,
      legacyTargetGrowthRateShadow: GROWTH_RATE,
      targetGrowthRate: 0,
      currentGrowthRate: 0,
    });
    const { update } = run("plants", sector, 1000);
    expect(update.legacyRevenueShadow as number).toBeCloseTo(
      500_000 * (1 + GROWTH_RATE / GROWTH_RATE_TURNS_PER_YEAR / 100),
      6
    );
  });
});

/**
 * Ticket #1072 follow-up. A nationalized CEO set the production adjustment to
 * −22% and nothing moved: the same tonnage came out, the surplus went unsold,
 * and with the whole market to themselves no price move could clear it.
 *
 * Two bugs, one cause. Tonnage was gated by the REVENUE curve (−5% at −25)
 * while the panel advertises the OUTPUT curve (−10% at −25), and the output
 * curve was then applied a second time on the way out, to the world-supply
 * ledger and the clearing offer only. So the plant built more than it could
 * ever offer and paid to hold the difference.
 */
describe("plants mode — production policy throttles real tonnage (#1072)", () => {
  const POLICY = -22;
  const throttled = (level: number) =>
    run(
      "plants",
      makeSector({
        capitalStock: IMPLIED_UNITS * CAPITAL_SEED_HEADROOM,
        plantsStartTurn: 900,
        productionPolicy: level,
        productionPolicyLevel: level,
      }),
      1000
    ).update.producedUnits as number;

  it("moves produced units by the OUTPUT curve the panel advertises", () => {
    const open = throttled(0);
    const cut = throttled(POLICY);
    expect(open).toBeGreaterThan(0);
    // −22 on a −10%-at−25 curve is −8.8%, not the −4.4% the revenue curve gave
    // and emphatically not the 0% the player measured.
    // 6dp, not exact: producedUnits is persisted rounded.
    expect(cut / open).toBeCloseTo(getOutputMultiplier(POLICY), 4);
    expect(cut).toBeLessThan(open);
  });

  it("offers every unit it produced, so a throttle creates no unsellable slice", () => {
    const produced = throttled(POLICY);
    const offered = plantsSupplyScaledUnits({
      producedUnits: produced,
      isNatcorp: false,
    })!;
    expect(offered).toBeCloseTo(produced, 10);
  });

  it("leaves an unthrottled sector exactly where it was", () => {
    const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;
    const plain = run("plants", makeSector({ capitalStock: stock }), 1000);
    const capital = run("capital", makeSector({ capitalStock: stock }), 1000);
    expect(plain.result.hourlyRevenue).toBeCloseTo(capital.result.hourlyRevenue, 8);
  });
});

/**
 * Ticket #1072: cost is billed on what a plant PRODUCED, revenue is booked on
 * what it SOLD, and unsold output is not capitalised. A plant making 60k and
 * selling 10k therefore paid full freight against a sixth of the revenue, and
 * no amount of good management could close the gap.
 */
describe("plants mode — demand-aware production throttle", () => {
  const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;

  /** producedUnits for a sector carrying last turn's sales history. */
  function producedWithHistory(
    history: { producedUnits?: number; soldUnits?: number } = {}
  ): number {
    return run(
      "plants",
      makeSector({ capitalStock: stock, plantsStartTurn: 100, ...history }),
      1000
    ).update.producedUnits as number;
  }

  function producedWithNamedDemand(
    namedDemandUnits: number,
    history: {
      producedUnits?: number;
      soldUnits?: number;
    }
  ): { producedUnits: number; demandThrottleFactor: number } {
    const env = makeEnv("plants", 1000);
    env.market.contractProductionTargetBySectorId = new Map([
      [SECTOR_ID.toString(), namedDemandUnits],
    ]);
    processSector(
      env,
      makeCorp(),
      makeSector({ capitalStock: stock, plantsStartTurn: 100, ...history }),
      1,
      undefined,
      1
    );
    return {
      producedUnits: sectorUpdateOf(env).producedUnits as number,
      demandThrottleFactor: sectorUpdateOf(env).demandThrottleFactor as number,
    };
  }

  it("cuts output toward what actually sold, instead of stockpiling losses", () => {
    const unthrottled = producedWithHistory();
    const glutted = producedWithHistory({
      producedUnits: unthrottled,
      soldUnits: unthrottled / 6,
    });
    expect(glutted).toBeLessThan(unthrottled);
    // Target is last turn's sales plus the probe margin.
    expect(glutted).toBeCloseTo((unthrottled / 6) * (1 + DEMAND_PROBE_MARGIN), 2);
  });

  it("lets a named buyer lift a supplier above its open-market probe", () => {
    const unthrottled = producedWithHistory();
    const result = producedWithNamedDemand(unthrottled / 2, {
      producedUnits: unthrottled,
      soldUnits: unthrottled / 6,
    });

    expect(result.producedUnits).toBeCloseTo(unthrottled / 2, 2);
    expect(result.demandThrottleFactor).toBeCloseTo(0.5, 3);
  });

  it("persists the demand throttle for the sector diagnostics", () => {
    const unthrottled = producedWithHistory();
    const result = run(
      "plants",
      makeSector({
        capitalStock: stock,
        plantsStartTurn: 100,
        producedUnits: unthrottled,
        soldUnits: unthrottled / 3,
      }),
      1000
    );

    expect(result.update.demandThrottleFactor).toBeCloseTo((1 + DEMAND_PROBE_MARGIN) / 3, 3);
  });

  it("leaves a sector with no sales history exactly where it was", () => {
    // Newly founded, or a world that has never run the clearing pre-pass —
    // there is nothing to infer a demand ceiling from.
    const capital = run("capital", makeSector({ capitalStock: stock }), 1000);
    const plants = run("plants", makeSector({ capitalStock: stock }), 1000);
    expect(plants.result.hourlyRevenue).toBeCloseTo(capital.result.hourlyRevenue, 8);
  });

  it("leaves a plant that cleared its whole run alone", () => {
    const unthrottled = producedWithHistory();
    const clearing = producedWithHistory({
      producedUnits: unthrottled,
      soldUnits: unthrottled,
    });
    expect(clearing).toBeCloseTo(unthrottled, 4);
  });

  it("never idles a plant completely after a turn with no sales", () => {
    // Zero output means zero presence on the clearing book, which would make
    // "sold nothing" permanent. Mothball is the deliberate way to stop.
    const unthrottled = producedWithHistory();
    const dead = producedWithHistory({ producedUnits: unthrottled, soldUnits: 0 });
    expect(dead).toBeCloseTo(unthrottled * DEMAND_THROTTLE_FLOOR, 2);
  });

  it("keeps the contract ceiling independent of production policy while demand-bound", () => {
    const unthrottled = producedWithHistory();
    const history = {
      producedUnits: unthrottled,
      soldUnits: unthrottled / 3,
    };
    const open = run(
      "plants",
      makeSector({
        capitalStock: stock,
        plantsStartTurn: 100,
        productionPolicyLevel: 0,
        ...history,
      }),
      1000
    ).update;
    const cut = run(
      "plants",
      makeSector({
        capitalStock: stock,
        plantsStartTurn: 100,
        productionPolicyLevel: -22,
        productionPolicy: -22,
        ...history,
      }),
      1000
    ).update;

    expect(cut.contractAchievableUnits).toBeCloseTo(open.contractAchievableUnits as number, 2);
  });

  it("keeps the demand ceiling when the operator mothballs the plant", () => {
    const unthrottled = producedWithHistory();
    const history = {
      producedUnits: unthrottled,
      soldUnits: unthrottled / 3,
    };
    const running = run(
      "plants",
      makeSector({ capitalStock: stock, plantsStartTurn: 100, ...history }),
      1000
    ).update;
    const mothballed = run(
      "plants",
      makeSector({ capitalStock: stock, plantsStartTurn: 100, mothballed: true, ...history }),
      1000
    ).update;

    expect(mothballed.producedUnits).toBe(0);
    expect(mothballed.contractAchievableUnits).toBeCloseTo(
      running.contractAchievableUnits as number,
      2
    );
  });
});

describe("plants mode: 1991 energy productivity ramp", () => {
  const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;
  const ramp = ENERGY_PRODUCTIVITY_RAMP_BY_PRESET["1991-default"]!;

  function producedAt(sectorType: string, turn: number, preset: string | undefined) {
    const env = makeEnv("plants", turn);
    (env.lookups as { preset?: string }).preset = preset;
    processSector(
      env,
      makeCorp(),
      makeSector({
        sectorType,
        capitalStock: stock,
        plantsStartTurn: 1,
      } as Partial<CorporateSector>),
      1,
      undefined,
      1
    );
    return sectorUpdateOf(env).producedUnits as number;
  }

  it("changes nothing at the start turn", () => {
    const atStart = producedAt("energy", ramp.startTurn, "1991-default");
    const off = producedAt("energy", ramp.startTurn, "2019-default");
    expect(atStart).toBeCloseTo(off, 6);
  });

  it("lifts energy output per unit of capacity smoothly up to the cap", () => {
    const base = producedAt("energy", ramp.startTurn, "1991-default");
    const mid = producedAt("energy", ramp.startTurn + ramp.rampTurns / 2, "1991-default");
    const end = producedAt("energy", ramp.startTurn + ramp.rampTurns, "1991-default");
    const later = producedAt("energy", ramp.startTurn + ramp.rampTurns + 100, "1991-default");
    expect(mid / base).toBeCloseTo(1 + ramp.gain / 2, 3);
    expect(end / base).toBeCloseTo(1 + ramp.gain, 3);
    expect(later).toBeCloseTo(end, 6);
  });

  it("leaves other sectors and other presets untouched", () => {
    const turn = ramp.startTurn + ramp.rampTurns;
    expect(producedAt("manufacturing", turn, "1991-default")).toBeCloseTo(
      producedAt("manufacturing", ramp.startTurn, "1991-default"),
      6
    );
    expect(producedAt("energy", turn, "2019-default")).toBeCloseTo(
      producedAt("energy", ramp.startTurn, "2019-default"),
      6
    );
  });
});

/**
 * Plants pay wages and idle upkeep for the part that is running. A plant the
 * demand throttle holds at a fraction of its run staffs a crew for that run
 * (never below the crew floor) and pays reduced idle upkeep, while a plant at a
 * full run is billed exactly as before.
 */
describe("plants mode — wages and upkeep follow the scheduled run", () => {
  const stock = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;

  function runCosts(
    history: { producedUnits?: number; soldUnits?: number; plantCrewShare?: number },
    npp = false
  ) {
    const env = makeEnv("plants", 1000);
    env.market.explicitPlantCostsEnabled = true;
    const corp = npp ? ({ ...makeCorp(), ceoType: "npp" } as unknown as Corporation) : makeCorp();
    const result = processSector(
      env,
      corp,
      makeSector({ capitalStock: stock, plantsStartTurn: 100, ...history }),
      1,
      undefined,
      1
    );
    const update = sectorUpdateOf(env);
    return {
      laborCost: update.laborCost as number,
      workers: update.workers as number,
      workersDesired: update.workersDesired as number,
      throttle: update.demandThrottleFactor as number,
      crew: update.plantCrewShare as number,
      upkeep: result.plantsUpkeepCost,
    };
  }

  const unthrottledProduced = run(
    "plants",
    makeSector({ capitalStock: stock, plantsStartTurn: 100 }),
    1000
  ).update.producedUnits as number;
  // Sold almost nothing last turn: the throttle sits on its floor.
  const glutted = { producedUnits: unthrottledProduced, soldUnits: 0 };

  it("lays off gradually: the first throttled turn drops the crew by one step", () => {
    const full = runCosts({ plantCrewShare: 1 });
    const first = runCosts({ ...glutted, plantCrewShare: 1 });
    expect(first.crew).toBeCloseTo(1 - PLANT_CREW_MAX_DROP_PER_TURN, 10);
    expect(first.laborCost / full.laborCost).toBeCloseTo(1 - PLANT_CREW_MAX_DROP_PER_TURN, 2);
  });

  it("hires a brand-new plant straight to its run instead of a full crew", () => {
    const full = runCosts({ plantCrewShare: 1 });
    const fresh = runCosts(glutted); // no stored crew share: never hired anyone
    expect(fresh.crew).toBeCloseTo(PLANT_CREW_FLOOR_SHARE, 10);
    expect(fresh.laborCost / full.laborCost).toBeCloseTo(PLANT_CREW_FLOOR_SHARE, 2);
  });

  it("staffs and pays a throttled plant at the crew floor once settled, not full nameplate", () => {
    const full = runCosts({});
    const throttled = runCosts({ ...glutted, plantCrewShare: PLANT_CREW_FLOOR_SHARE });
    expect(throttled.throttle).toBeCloseTo(DEMAND_THROTTLE_FLOOR, 3);
    expect(throttled.workersDesired).toBeCloseTo(full.workersDesired * PLANT_CREW_FLOOR_SHARE, -1);
    expect(throttled.laborCost / full.laborCost).toBeCloseTo(PLANT_CREW_FLOOR_SHARE, 2);
    expect(throttled.workers).toBeLessThan(full.workers);
  });

  it("follows the run above the floor", () => {
    const full = runCosts({});
    const half = runCosts({
      producedUnits: unthrottledProduced,
      soldUnits: unthrottledProduced / 3,
      plantCrewShare: PLANT_CREW_FLOOR_SHARE,
    });
    const share = half.throttle;
    expect(share).toBeGreaterThan(PLANT_CREW_FLOOR_SHARE);
    expect(share).toBeLessThan(1);
    expect(half.laborCost / full.laborCost).toBeCloseTo(share, 2);
  });

  it("still charges some idle upkeep on a throttled plant", () => {
    // The reduced share is pinned in idleUpkeep.test.ts; here only that
    // overbuilding is not free once the throttle binds.
    expect(runCosts(glutted).upkeep).toBeGreaterThan(0);
  });

  it("bills a plant at a full run exactly as before", () => {
    const first = runCosts({});
    const again = runCosts({ producedUnits: unthrottledProduced, soldUnits: unthrottledProduced });
    expect(again.throttle).toBe(1);
    expect(again.laborCost).toBe(first.laborCost);
    expect(again.workers).toBe(first.workers);
    expect(again.workersDesired).toBe(first.workersDesired);
    expect(again.upkeep).toBe(first.upkeep);
  });

  it("applies the same rule to NPP-run plants", () => {
    const player = runCosts(glutted);
    const npp = runCosts(glutted, true);
    expect(npp.laborCost).toBe(player.laborCost);
    expect(npp.workers).toBe(player.workers);
    expect(npp.upkeep).toBe(player.upkeep);
  });
});
