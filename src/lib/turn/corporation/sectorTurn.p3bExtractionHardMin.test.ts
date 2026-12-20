import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { CAPITAL_SEED_HEADROOM, impliedOutputUnits } from "@/lib/market/capital";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { buildMarketContext } from "@/lib/market/marketContext";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import type { CorporationLookups } from "./types";
import { processSector, type SectorTurnEnv } from "./sectorTurn";

/**
 * P3b — extraction runs on ONE capacity system under plants.
 *
 * Below plants, geology reaches an extraction sector as a soft REVENUE haircut:
 * floored at 0.5 and faded in over a 240-turn per-sector grace window. Under
 * plants it becomes a HARD MIN on produced units — no floor, no per-sector
 * grace — fading in on the sector's own `plantsStartTurn` like every other
 * plants leg, so the flip turn is still a no-op.
 */

const CORP_ID = new ObjectId();
const SECTOR_ID = new ObjectId();
const STATE_ID = "US-TX";
const COUNTRY_ID = "US";
const DAILY_REVENUE = 240_000;
/** Well below the 0.5 haircut floor — the whole point of the hard min. */
const UTILIZATION = 0.2;

function makeCorp(): Corporation {
  return {
    _id: CORP_ID,
    name: "Deepbore Minerals",
    countryId: COUNTRY_ID,
    sectorType: "extraction",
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
    sectorType: "extraction",
    strategyId: "standard",
    revenue: DAILY_REVENUE,
    profitMargin: 20,
    effectiveProfitMargin: 20,
    currentGrowthRate: 0,
    targetGrowthRate: 0,
    currentGrowthCost: 0,
    productionPolicy: 0,
    productionPolicyLevel: 0,
    workers: 1000,
    createdAt: new Date(),
    ...overrides,
  } as unknown as CorporateSector;
}

function makeLookups(utilization = UTILIZATION): CorporationLookups {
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
    marketShareBySectorId: new Map([[SECTOR_ID.toString(), 0]]),
    allTariffs: [],
    activeFtaPairs: new Set(),
    ftaCoverage: { byCountryEconomyWide: new Map(), bySectorType: new Map() },
    activeSubsidies: [],
    priceRatioByCommodity: new Map(),
    globalCommodityBalances: new Map(),
    stateInputAvailabilityByState: new Map(),
    nationalCommodityBalancesByCountry: new Map(),
    rawStateBalances: new Map(),
    extractionCapacityUtilBySector: new Map([
      [SECTOR_ID.toString(), { utilization, bindingResource: "oil" }],
    ]),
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

function makeEnv(
  mode: "capital" | "plants",
  currentTurn: number,
  utilization = UTILIZATION
): SectorTurnEnv {
  return {
    lookups: makeLookups(utilization),
    turn: currentTurn,
    currentTurn,
    now: new Date("2026-08-01T00:00:00Z"),
    techTreesEnabled: false,
    labour: { wagesEnabled: false },
    market: buildMarketContext(mode, { cap: 0.15, rampTurns: 240 }),
    wageIndexByState: new Map(),
    automationIndexByState: new Map(),
    labourDemandByState: new Map(),
    pendingStrikeEvents: [],
    pendingCapacityBindingEvents: [],
    sectorOps: [],
  } as unknown as SectorTurnEnv;
}

function run(
  mode: "capital" | "plants",
  sector: CorporateSector,
  currentTurn = 1000,
  utilization = UTILIZATION
) {
  const env = makeEnv(mode, currentTurn, utilization);
  const result = processSector(env, makeCorp(), sector, 1, undefined, 1);
  const op = env.sectorOps[0] as { updateOne: { update: { $set: Record<string, unknown> } } };
  return { result, env, update: op.updateOne.update.$set };
}

const SUPPLY = getEffectiveStrategyRates("extraction", "standard", undefined, undefined, 0)
  .supply as Partial<Record<CommodityType, number>>;
const IMPLIED_UNITS = impliedOutputUnits(DAILY_REVENUE, SUPPLY, COMMODITY_BASE_PRICES, 1);
const STOCK = IMPLIED_UNITS * CAPITAL_SEED_HEADROOM;

describe("P3b extraction hard-min (plants)", () => {
  it("preserves the geological allowance when parking excess plant capacity", () => {
    const sector = makeSector({
      capitalStock: STOCK,
      capacityHaircutStartTurn: 1,
      plantsStartTurn: 1,
    });
    const full = run("plants", sector);
    const parkedSpare = run("plants", { ...sector, activeCapacityPercent: 25 });
    const belowAllowance = run("plants", { ...sector, activeCapacityPercent: 10 });
    expect(parkedSpare.update.producedUnits).toBe(full.update.producedUnits);
    expect(belowAllowance.update.producedUnits as number).toBeCloseTo(
      (full.update.producedUnits as number) / 2,
      6
    );
    expect(parkedSpare.update.contractAchievableUnits).toBe(full.update.contractAchievableUnits);
    expect(belowAllowance.update.contractAchievableUnits).toBe(full.update.contractAchievableUnits);
    expect(parkedSpare.update.capitalStock).toBe(full.update.capitalStock);
  });

  it("leaves the flip turn unchanged even with a fully-ramped legacy haircut", () => {
    // `capacityHaircutStartTurn` far in the past ⇒ the legacy haircut is fully
    // ramped and pinned at its 0.5 floor under capital mode. On the sector's
    // FIRST plants turn the hard min must not move realized revenue at all.
    const sector = () =>
      makeSector({ capitalStock: STOCK, capacityHaircutStartTurn: 1 } as Partial<CorporateSector>);
    const capitalRun = run("capital", sector());
    const plantsRun = run("plants", sector());

    expect(plantsRun.result.hourlyRevenue).toBeCloseTo(capitalRun.result.hourlyRevenue, 8);
    expect(plantsRun.result.costs).toBeCloseTo(capitalRun.result.costs, 8);
  });

  it("cuts produced units to the deposit once the plants ramp has completed", () => {
    // Same sector, well past its own plants flip: geology is now a hard min at
    // 0.2, below the 0.5 floor the legacy haircut could never go under.
    const capitalRun = run(
      "capital",
      makeSector({ capitalStock: STOCK, capacityHaircutStartTurn: 1 } as Partial<CorporateSector>)
    );
    const plantsRun = run(
      "plants",
      makeSector({
        capitalStock: STOCK,
        capacityHaircutStartTurn: 1,
        plantsStartTurn: 1,
      } as Partial<CorporateSector>)
    );

    // Capital mode is floored at 0.5 of nameplate; plants is not.
    expect(plantsRun.update.producedUnits as number).toBeLessThan(
      capitalRun.update.producedUnits as number
    );
    // ≈ capacity × utilization (capacity is one turn of depreciation below STOCK).
    expect((plantsRun.update.producedUnits as number) / (STOCK * UTILIZATION)).toBeCloseTo(1, 2);
    expect(plantsRun.result.hourlyRevenue).toBeLessThan(capitalRun.result.hourlyRevenue);
  });
});

describe("extraction capacity haircut ramp re-anchor", () => {
  it("restarts the ramp after a one-turn utilization drop from 0.9 to 0.1", () => {
    const currentTurn = 1000;
    const first = run(
      "capital",
      makeSector({ capacityUtilization: 0.9, capacityHaircutStartTurn: 1 }),
      currentTurn,
      0.1
    );

    expect(first.update.capacityHaircutStartTurn).toBe(currentTurn);

    const next = run(
      "capital",
      makeSector({ capacityUtilization: 0.1, capacityHaircutStartTurn: currentTurn }),
      currentTurn + 1,
      0.1
    );
    expect(next.result.hourlyRevenue / first.result.hourlyRevenue).toBeCloseTo(0.99625, 6);
    expect(next.result.hourlyRevenue / first.result.hourlyRevenue).toBeGreaterThan(0.5);
  });

  it("keeps the existing ramp anchor when utilization drops by less than 0.25", () => {
    const runAfterSmallDrop = run(
      "capital",
      makeSector({ capacityUtilization: 0.9, capacityHaircutStartTurn: 1 }),
      1000,
      0.7
    );

    expect(runAfterSmallDrop.update.capacityHaircutStartTurn).toBe(1);
  });
  it("does not reset an immature ramp, so oscillation cannot freeze the clamp", () => {
    // Anchor re-set 5 turns ago (age 5 < EXTRACTION_CAPACITY_HAIRCUT_TURNS).
    // Another sharp drop must NOT re-anchor: repeated >0.25 sawtooths would
    // otherwise reset every time and the haircut would never accrue.
    const oscillating = run(
      "capital",
      makeSector({ capacityUtilization: 0.9, capacityHaircutStartTurn: 995 }),
      1000,
      0.1
    );

    expect(oscillating.update.capacityHaircutStartTurn).toBe(995);
  });
});
