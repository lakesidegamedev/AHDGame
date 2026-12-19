import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { buildMarketContext } from "@/lib/market/marketContext";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import type { CorporationLookups } from "./types";
import { processSector, type SectorTurnEnv } from "./sectorTurn";
import { buildFreightBillingBySector } from "./freightBillingTurn";
import type { CommodityType } from "@/lib/constants/commodities";
import { recordedGroupRouteMembers } from "@/lib/market/internalSupply/rules";
import { computeSectorCommodityUnits } from "@/lib/corporations/corpCommodityFlows";

/**
 * Canonical freight billing v1 (issue #897) turn wiring, flag ON: the
 * apportioned charge is a named cost line riding sector costs, the credit a
 * named revenue leg riding sector revenue, both persisted per sector. With the
 * maps absent (the flag is off) nothing is computed or written, except to
 * clear a stale value written while billing was on.
 */

const CORP_ID = new ObjectId();
const SECTOR_ID = new ObjectId();
const STATE_ID = "US-CA";
const COUNTRY_ID = "US";
const DAILY_REVENUE = 240_000;

function makeCorp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    ...overrides,
    _id: CORP_ID,
    name: "Freightco",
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

function makeEnv(currentTurn: number): SectorTurnEnv {
  return {
    lookups: makeLookups(),
    turn: currentTurn,
    currentTurn,
    now: new Date("2026-08-01T00:00:00Z"),
    techTreesEnabled: false,
    labour: { wagesEnabled: false },
    market: buildMarketContext("plants"),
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

function run(
  sector: CorporateSector,
  billing?: { charge?: Map<string, number>; credit?: Map<string, number> },
  currentTurn = 1000,
  corp: Corporation = makeCorp()
) {
  const env = makeEnv(currentTurn);
  if (billing) {
    env.market.freightBillingChargeBySectorId = billing.charge ?? new Map();
    env.market.freightBillingCreditBySectorId = billing.credit ?? new Map();
  }
  const result = processSector(env, corp, sector, 1, undefined, 1);
  return { result, update: sectorUpdateOf(env) };
}

describe("sector turn — canonical freight billing, flag ON", () => {
  // The apportioned maps carry DAILY money: the sourcing pass settles the
  // daily commodity ledger, so its state bills are a day's shipping.
  const CHARGE = 2_880; // ₳/day
  const CREDIT = 1_080; // ₳/day
  const sectorKey = SECTOR_ID.toString();

  it("persists both legs as named daily lines and stamps the turn", () => {
    const { update } = run(makeSector(), {
      charge: new Map([[sectorKey, CHARGE]]),
      credit: new Map([[sectorKey, CREDIT]]),
    });
    expect(update.freightBillingCharge as number).toBeCloseTo(CHARGE, 8);
    expect(update.freightBillingCredit as number).toBeCloseTo(CREDIT, 8);
    expect(update.freightBillingTurn).toBe(1000);
  });

  it("charge rides sector costs, credit rides sector revenue, one turn's share each", () => {
    const baseline = run(makeSector());
    const billed = run(makeSector(), {
      charge: new Map([[sectorKey, CHARGE]]),
      credit: new Map([[sectorKey, CREDIT]]),
    });
    expect(billed.result.costs - baseline.result.costs).toBeCloseTo(CHARGE / TURNS_PER_DAY, 8);
    expect(billed.result.hourlyRevenue - baseline.result.hourlyRevenue).toBeCloseTo(
      CREDIT / TURNS_PER_DAY,
      8
    );
  });

  it("a full day of turns pays the daily bill once, not once per turn (ticket 1448)", () => {
    const baseline = run(makeSector());
    const billed = run(makeSector(), { charge: new Map([[sectorKey, CHARGE]]) });
    const perTurn = billed.result.costs - baseline.result.costs;
    expect(perTurn * TURNS_PER_DAY).toBeCloseTo(CHARGE, 6);
  });

  it("logistics strength discounts the shipping bill but not haul revenue", () => {
    const billing = {
      charge: new Map([[sectorKey, CHARGE]]),
      credit: new Map([[sectorKey, CREDIT]]),
    };
    const plain = run(makeSector(), billing);
    // LS 100 of the 200 reference = half of the 40% maximum discount = x0.8.
    const logistics = run(makeSector(), billing, 1000, makeCorp({ logisticsStrength: 100 }));
    expect(logistics.update.freightBillingCharge as number).toBeCloseTo(CHARGE * 0.8, 8);
    expect(logistics.update.freightBillingCredit as number).toBeCloseTo(CREDIT, 8);
    expect(plain.result.costs - logistics.result.costs).toBeCloseTo(
      (CHARGE * 0.2) / TURNS_PER_DAY,
      8
    );
    expect(logistics.result.hourlyRevenue).toBeCloseTo(plain.result.hourlyRevenue, 8);
  });

  it("a sector with no apportioned money persists explicit zero legs", () => {
    const { result, update } = run(makeSector(), { charge: new Map(), credit: new Map() });
    expect(update.freightBillingCharge).toBe(0);
    expect(update.freightBillingCredit).toBe(0);
    const baseline = run(makeSector());
    expect(result.costs).toBeCloseTo(baseline.result.costs, 8);
    expect(result.hourlyRevenue).toBeCloseTo(baseline.result.hourlyRevenue, 8);
  });
});

describe("sector turn — canonical freight billing, flag OFF", () => {
  it("writes no billing fields on a sector that never billed", () => {
    const { update, result } = run(makeSector());
    expect("freightBillingCharge" in update).toBe(false);
    expect("freightBillingCredit" in update).toBe(false);
    expect("freightBillingTurn" in update).toBe(false);
    expect(result).toBeDefined();
  });

  it("clears a stale value written while billing was on", () => {
    const { update } = run(makeSector({ freightBillingCharge: 480, freightBillingCredit: 180 }));
    expect(update.freightBillingCharge).toBe(0);
    expect(update.freightBillingCredit).toBe(0);
  });
});

describe("sector turn - canonical freight billing on funded turns", () => {
  it("charges inbound freight and cross-state service delivery on funded turns without crediting duplicate haul revenue", () => {
    const CHARGE = 480; // daily -> 20/turn
    const CREDIT = 360; // daily -> suppressed to 0 on funded turns
    const CROSS_STATE_PER_TURN = 15; // 360/day
    const env = makeEnv(1000);
    env.isFunded = true;
    env.market.plantsEnabled = true;
    env.market.freightBillingChargeBySectorId = new Map([[SECTOR_ID.toString(), CHARGE]]);
    env.market.freightBillingCreditBySectorId = new Map([[SECTOR_ID.toString(), CREDIT]]);
    const receipt = {
      revenue: 500,
      profit: 300,
      producedUnits: 10,
      soldUnits: 10,
      labour: 80,
      inputsConsumed: 100,
      siteOperating: 20,
      crossStateDeliveryCost: CROSS_STATE_PER_TURN,
    };
    const result = processSector(
      env,
      makeCorp(),
      makeSector(),
      1,
      undefined,
      1,
      true,
      false,
      receipt
    );
    const update = sectorUpdateOf(env);
    // Daily persisted charge includes inbound (480) + cross-state (15 * 24 = 360) = 840.
    expect(update.freightBillingCharge as number).toBeCloseTo(
      CHARGE + CROSS_STATE_PER_TURN * TURNS_PER_DAY,
      8
    );
    // Duplicate legacy haul revenue credit is suppressed on funded turns.
    expect(update.freightBillingCredit as number).toBe(0);
    expect(update.freightBillingTurn).toBe(1000);
    expect(result.costParts?.freight).toBeCloseTo(CHARGE / TURNS_PER_DAY + CROSS_STATE_PER_TURN, 8);
  });
});

describe("buildFreightBillingBySector — corp-phase glue", () => {
  const BUYER_ID = new ObjectId();
  const HAULER_ID = new ObjectId();

  function glueLookups(over: {
    freightChargesByDestState?: Map<string, Map<CommodityType, number>>;
    freightHaulRevenueByOriginState?: Map<string, number>;
    freightDemandByDestState?: Map<string, Map<CommodityType, number>>;
    freightSupplyByOriginState?: Map<string, number>;
    ownRouteFreightByCorp?: CorporationLookups["ownRouteFreightByCorp"];
    ownRouteGroupMembersByRoot?: CorporationLookups["ownRouteGroupMembersByRoot"];
  }) {
    const corp = makeCorp();
    const buyer = makeSector({ _id: BUYER_ID, stateId: "US-NY", sectorType: "manufacturing" });
    const hauler = makeSector({
      _id: HAULER_ID,
      stateId: "US-TX",
      sectorType: "logistics",
    });
    return {
      sectorsByCorp: new Map([[CORP_ID.toString(), [buyer, hauler]]]),
      corpById: new Map([[CORP_ID.toString(), corp]]),
      eraUnitScale: 1,
      exchangeRatesByCurrency: new Map([["USD", 1]]),
      stateResourceCapacityByState: new Map(),
      ...over,
    } as unknown as Parameters<typeof buildFreightBillingBySector>[0]["lookups"];
  }

  it("does not charge a tiny sole corporate buyer for the rest of the state's imports", () => {
    const lookups = glueLookups({
      freightChargesByDestState: new Map([["US-NY", new Map([["iron", 500]])]]),
    });
    const args = {
      lookups,
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: undefined,
      commandEconomyEnabled: false,
    };
    const baseline = buildFreightBillingBySector(args);
    // The same sector demand is one percent of the sourcing buyer intent.
    // Obtain that demand through the production helper, preserving the real seam.
    const buyer = lookups.sectorsByCorp.get(CORP_ID.toString())![0];
    const units = computeSectorCommodityUnits(buyer, 1000);
    lookups.freightDemandByDestState = new Map([
      ["US-NY", new Map([["iron", units.demand.get("iron")! * 100]])],
    ]);
    const billing = buildFreightBillingBySector(args);
    expect(baseline.chargeBySectorId.has(BUYER_ID.toString())).toBe(false);
    expect(billing.chargeBySectorId.get(BUYER_ID.toString())).toBeCloseTo(5);
    expect(billing.unapportionedCharges).toBeCloseTo(495);
  });

  it.each([
    ["1991-default", 1991, 1],
    ["1953-default", 1953, 0.45],
  ] as const)("uses the %s input recipe and sourcing demand basis", (preset, year, calibration) => {
    const lookups = glueLookups({
      freightChargesByDestState: new Map([["US-NY", new Map([["iron", 500]])]]),
    });
    lookups.preset = preset;
    const buyer = lookups.sectorsByCorp.get(CORP_ID.toString())![0];
    const units = computeSectorCommodityUnits(buyer, 1000, { preset: lookups.preset });
    lookups.freightDemandByDestState = new Map([
      ["US-NY", new Map([["iron", units.demand.get("iron")! * calibration * 100]])],
    ]);
    const billing = buildFreightBillingBySector({
      lookups,
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: year,
      commandEconomyEnabled: false,
    });
    expect(billing.chargeBySectorId.get(BUYER_ID.toString())).toBeCloseTo(5);
    expect(billing.unapportionedCharges).toBeCloseTo(495);
  });

  it("bills the demanding sector and credits the freight supplier, conserving totals", () => {
    const billing = buildFreightBillingBySector({
      lookups: glueLookups({
        // Manufacturing demands iron, so the buyer is the only demander in NY.
        freightChargesByDestState: new Map([["US-NY", new Map([["iron" as CommodityType, 500]])]]),
        freightHaulRevenueByOriginState: new Map([["US-TX", 200]]),
        freightDemandByDestState: new Map([
          [
            "US-NY",
            new Map([
              ["iron", computeSectorCommodityUnits(makeSector(), 1000).demand.get("iron")!],
            ]),
          ],
        ]),
        freightSupplyByOriginState: new Map([
          [
            "US-TX",
            computeSectorCommodityUnits(makeSector({ sectorType: "logistics" }), 1000).supply.get(
              "freight"
            )!,
          ],
        ]),
      }),
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: undefined,
      commandEconomyEnabled: false,
    });
    expect(billing.chargeBySectorId.get(BUYER_ID.toString())).toBeCloseTo(500, 8);
    expect(billing.creditBySectorId.get(HAULER_ID.toString())).toBeCloseTo(200, 8);
    expect(billing.unapportionedCharges).toBe(0);
    expect(billing.unapportionedHaulRevenue).toBe(0);
  });

  it("includes wholly owned group destination plants for recorded route freight", () => {
    const childId = new ObjectId();
    const childSectorId = new ObjectId();
    const childCorp = { ...makeCorp(), _id: childId };
    const childSector = makeSector({
      _id: childSectorId,
      corporationId: childId,
      stateId: "US-NY",
    });
    const lookups = glueLookups({
      ownRouteFreightByCorp: new Map([
        ["group:" + CORP_ID.toString(), new Map([["US-NY", new Map([["iron", 500]])]])],
      ]),
      ownRouteGroupMembersByRoot: new Map([
        [CORP_ID.toString(), new Set([CORP_ID.toString(), childId.toString()])],
      ]),
    });
    lookups.sectorsByCorp.set(childId.toString(), [childSector]);
    lookups.corpById.set(childId.toString(), childCorp);
    const buyer = lookups.sectorsByCorp.get(CORP_ID.toString())![0]!;
    const childUnits = computeSectorCommodityUnits(childSector, 1000).demand.get("iron") ?? 0;
    const parentUnits = computeSectorCommodityUnits(buyer, 1000).demand.get("iron") ?? 0;

    const billing = buildFreightBillingBySector({
      lookups,
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: undefined,
      commandEconomyEnabled: false,
    });

    expect(billing.chargeBySectorId.get(BUYER_ID.toString())).toBeCloseTo(
      (500 * parentUnits) / (parentUnits + childUnits)
    );
    expect(billing.chargeBySectorId.get(childSectorId.toString())).toBeCloseTo(
      (500 * childUnits) / (parentUnits + childUnits)
    );
    expect(billing.unapportionedCharges).toBe(0);
  });

  it.each(["market", "own", "group"] as const)(
    "bills a subsidiary's completed haul after shipping is disabled under %s",
    (priority) => {
      const childId = new ObjectId();
      const childSectorId = new ObjectId();
      const root = CORP_ID.toString();
      const members = recordedGroupRouteMembers(
        [
          {
            id: root,
            totalShares: 100,
            holders: [{ shares: 100 }],
            policy: { priority, discount: 0, ownFirstAcrossStates: false },
          },
          {
            id: childId.toString(),
            totalShares: 100,
            holders: [{ corporationId: root, shares: 100 }],
          },
        ],
        ["group:" + root]
      );
      const lookups = glueLookups({
        ownRouteFreightByCorp: new Map([
          ["group:" + root, new Map([["US-NY", new Map([["iron", 500]])]])],
        ]),
        ownRouteGroupMembersByRoot: members,
      });
      lookups.sectorsByCorp.set(root, []);
      lookups.sectorsByCorp.set(childId.toString(), [
        makeSector({ _id: childSectorId, corporationId: childId, stateId: "US-NY" }),
      ]);
      lookups.corpById.set(childId.toString(), { ...makeCorp(), _id: childId });
      const billing = buildFreightBillingBySector({
        lookups,
        currentTurn: 1000,
        plantsEnabled: false,
        currentYear: undefined,
        commandEconomyEnabled: false,
      });
      expect(billing.chargeBySectorId.get(childSectorId.toString())).toBeCloseTo(500);
      expect(billing.unapportionedCharges).toBe(0);
    }
  );

  it("routes money nobody can own to the unapportioned remainders", () => {
    const billing = buildFreightBillingBySector({
      lookups: glueLookups({
        // No sector lives in either state.
        freightChargesByDestState: new Map([["US-WY", new Map([["iron" as CommodityType, 300]])]]),
        freightHaulRevenueByOriginState: new Map([["US-MT", 100]]),
      }),
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: undefined,
      commandEconomyEnabled: false,
    });
    expect(billing.chargeBySectorId.size).toBe(0);
    expect(billing.creditBySectorId.size).toBe(0);
    expect(billing.unapportionedCharges).toBeCloseTo(300);
    expect(billing.unapportionedHaulRevenue).toBeCloseTo(100);
  });

  it("with empty aggregates (flag off shape) it apportions nothing", () => {
    const billing = buildFreightBillingBySector({
      lookups: glueLookups({}),
      currentTurn: 1000,
      plantsEnabled: false,
      currentYear: undefined,
      commandEconomyEnabled: false,
    });
    expect(billing.chargeBySectorId.size).toBe(0);
    expect(billing.creditBySectorId.size).toBe(0);
    expect(billing.unapportionedCharges).toBe(0);
    expect(billing.unapportionedHaulRevenue).toBe(0);
  });
});
