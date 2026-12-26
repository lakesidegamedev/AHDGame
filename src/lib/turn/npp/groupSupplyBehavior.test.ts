import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { buildNppGlutMothballUpdates } from "./glutMothballing";
import { pushFundedZeroSalesMothballs } from "./fundedZeroSalesMothball";
import { decideNppSectorPricing } from "./rules/nppPricingPolicy";
import {
  MANDATE_PRESETS,
  MANDATE_PRESET_KEYS,
} from "@/components/corporation/groups/mandatePresets";
import { glutStaggerEligible } from "./cohort";
import type { SectorProfitInfo } from "./sectorProfitability";

function findStaggerTurn(corpId: ObjectId): number {
  for (let t = 200; t < 300; t++) {
    if (glutStaggerEligible(corpId.toString(), t)) return t;
  }
  return 200;
}

function makeCorp(id: ObjectId): Corporation {
  return {
    _id: id,
    countryId: "US",
    name: "Group Supply Sub",
    type: "manufacturing",
  } as Corporation;
}

function makeSector(overrides: Partial<CorporateSector>): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    countryId: "US",
    stateId: "OH",
    sectorType: "manufacturing",
    mothballed: false,
    soldFraction: 0.05,
    pnlLossTurns: 0,
    ...overrides,
  } as CorporateSector;
}

function makeProfit(sector: CorporateSector, income = 100): SectorProfitInfo {
  return {
    sector,
    income,
    margin: income >= 0 ? 15 : -10,
    marginCategory: income >= 0 ? "healthy" : "loss",
    isProfitable: income >= 0,
  };
}

describe("Group Supply Focus NPP behavior", () => {
  it("reopens a cold plant feeding an active group deficit even when open-market price is below restart bar", () => {
    const corpId = new ObjectId();
    const turn = findStaggerTurn(corpId);
    const steelPlant = makeSector({
      corporationId: corpId,
      sectorType: "manufacturing",
      mothballed: true,
    });
    const groupNeeds = new Map([["steel", { neededUnits: 120, missingUnits: 45 }]]);

    const updates = buildNppGlutMothballUpdates({
      corporation: makeCorp(corpId),
      turn,
      now: new Date(),
      plantsEnabled: true,
      sectorProfits: [makeProfit(steelPlant, 0)],
      divestedSectorIds: [],
      priceRatioOf: () => 0.9,
      groupSupplyNeeds: groupNeeds,
    });

    expect(updates).toHaveLength(1);
    expect(updates[0]!.filter._id.equals(steelPlant._id)).toBe(true);
    expect(updates[0]!.update.$set?.mothballed).toBe(false);
  });

  it("protects group-critical plants from glut mothballing while still shedding unrelated glutted plants", () => {
    const corpId = new ObjectId();
    const turn = findStaggerTurn(corpId);
    const steelPlant = makeSector({
      corporationId: corpId,
      sectorType: "manufacturing",
      soldFraction: 0.02,
    });
    const agPlant = makeSector({
      corporationId: corpId,
      sectorType: "agriculture",
      soldFraction: 0.05,
    });
    const groupNeeds = new Map([["steel", { neededUnits: 120, missingUnits: 0 }]]);

    const updates = buildNppGlutMothballUpdates({
      corporation: makeCorp(corpId),
      turn,
      now: new Date(),
      plantsEnabled: true,
      sectorProfits: [makeProfit(steelPlant, 100), makeProfit(agPlant, 100)],
      divestedSectorIds: [],
      priceRatioOf: () => 0.58,
      groupSupplyNeeds: groupNeeds,
    });

    expect(updates).toHaveLength(1);
    expect(updates[0]!.filter._id.equals(agPlant._id)).toBe(true);
    expect(updates[0]!.update.$set?.mothballed).toBe(true);
  });

  it("prioritizes reopening a group-deficit plant in the funded market and blocks premature zero-sales mothballing", () => {
    const corpId = new ObjectId();
    const coldSteel = makeSector({
      corporationId: corpId,
      sectorType: "manufacturing",
      mothballed: true,
    });
    const activeSteel = makeSector({
      corporationId: corpId,
      sectorType: "manufacturing",
      mothballed: false,
      producerZeroSalesTurns: 99,
    });
    const groupNeeds = new Map([["steel", { neededUnits: 100, missingUnits: 35 }]]);
    const sectorUpdates: Array<{
      filter: { _id: ObjectId };
      update: { $set?: { mothballed?: boolean } };
    }> = [];

    pushFundedZeroSalesMothballs({
      ctx: {
        corp: makeCorp(corpId),
        turn: 200,
        transitionFirstFundedTurn: 100,
        groupSupplyNeeds: groupNeeds,
      } as never,
      operator: { role: "npp" } as never,
      sectors: [coldSteel, activeSteel],
      divestedSectorIds: [],
      newlyMothballedIds: new Set(),
      sectorUpdates: sectorUpdates as never,
      now: new Date(),
    });

    expect(sectorUpdates).toHaveLength(1);
    expect(sectorUpdates[0]!.filter._id.equals(coldSteel._id)).toBe(true);
    expect(sectorUpdates[0]!.update.$set?.mothballed).toBe(false);
  });

  it("keeps competitive supply pricing for group-supply sectors instead of hiking scarcity premiums", () => {
    // Under shortage, a normal profit-seeking sector hikes posture upward.
    const normal = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0,
      currentMode: "market",
      soldShare: 1,
      outputShortageScore: 1.6,
      inputPressure: 1,
      marginPct: 18,
      pricingStepScale: 1,
    });
    expect(normal.changed).toBe(true);
    expect(normal.nextPosture).toBeGreaterThan(0);

    // Under Group Supply Focus, a sector supplying the group refuses scarcity markups.
    const groupHold = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0,
      currentMode: "market",
      soldShare: 1,
      outputShortageScore: 1.6,
      inputPressure: 1,
      marginPct: 18,
      pricingStepScale: 1,
      groupSupplyTarget: true,
    });
    expect(groupHold.changed).toBe(false);

    // Existing positive markups step back down toward competitive benchmark pricing.
    const groupTrim = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0.08,
      currentMode: "market",
      soldShare: 1,
      outputShortageScore: 1.6,
      inputPressure: 1,
      marginPct: 18,
      pricingStepScale: 1,
      groupSupplyTarget: true,
    });
    expect(groupTrim.changed).toBe(true);
    expect(groupTrim.nextPosture).toBe(0.06);

    // Negative margins still activate cost-plus defense to preserve solvency.
    const groupLoss = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0,
      currentMode: "market",
      soldShare: 0.9,
      outputShortageScore: 1.3,
      inputPressure: 1.25,
      marginPct: -4,
      pricingStepScale: 1,
      groupSupplyTarget: true,
    });
    expect(groupLoss.nextMode).toBe("costPlus");
  });

  it("exposes a one-click Group Supply quick template preset", () => {
    expect(MANDATE_PRESET_KEYS).toContain("groupSupply");
    expect(MANDATE_PRESETS.groupSupply.direction?.objective).toBe("supply");
    expect(MANDATE_PRESETS.groupSupply.direction?.allowInvestment).toBe(true);
    expect(MANDATE_PRESETS.groupSupply.dividendFloorPct).toBe(0);
  });
});
