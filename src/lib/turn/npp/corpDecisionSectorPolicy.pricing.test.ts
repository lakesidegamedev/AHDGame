import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import { applyNppSectorPolicies } from "./corpDecisionSectorPolicy";
import { glutStaggerEligible } from "./cohort";
import type { SectorProfitInfo } from "./sectorProfitability";
import type { NppCorpDecision, NppCorpDecisionContext } from "./corpDecisionTypes";
import { ceoArchetypeModifiers } from "@/lib/npp/ceoArchetype";
import type { StrategyLevers } from "./corpStrategy";
import { resolveOperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";

const EXPAND_LEVERS: StrategyLevers = {
  growthDelta: 0,
  allowExpansion: true,
  allowGrowthCapex: true,
  dividendMult: 1,
  marketingMult: 1,
  rdMult: 1,
  divestMarginFloorDelta: 0,
};

function findStaggerTurn(corpId: ObjectId, minTurn: number): number {
  for (let t = minTurn; t < minTurn + 50; t++) {
    if (glutStaggerEligible(corpId.toString(), t)) return t;
  }
  return minTurn;
}

describe("applyNppSectorPolicies pricing protection and below-market costPlus escape", () => {
  it("respects parentDirectedPricing until untilTurn and escapes below-market costPlus once expired", () => {
    const corpId = new ObjectId();
    const sectorId = new ObjectId();
    const protectedTurn = findStaggerTurn(corpId, 970);
    const expiredTurn = findStaggerTurn(corpId, protectedTurn + 48);

    const corp = {
      _id: corpId,
      countryId: "US",
      name: "Ben Harrison Real Estate",
      type: "real_estate",
    } as Corporation;

    const trappedSector = {
      _id: sectorId,
      corporationId: corpId,
      countryId: "US",
      stateId: "US-WY",
      sectorType: "real_estate",
      strategyId: "proptech",
      mothballed: false,
      pricingMode: "costPlus",
      pricingPosture: 0,
      soldFraction: 1,
      producerSettlement: {
        turn: protectedTurn,
        producedUnits: 1000,
        offeredUnits: 1000,
        soldUnits: 1000,
        inputsConsumed: 500_000,
        labourPaid: 500_000,
        products: [
          {
            commodity: "real_estate_services",
            book: "state:US-WY",
            producedUnits: 1000,
            offeredUnits: 1000,
            soldUnits: 1000,
            costPlus: { unitCost: 1273.54, markup: 0 },
          },
        ],
      },
      parentDirectedPricing: {
        byCorporationId: new ObjectId(),
        byUserId: new ObjectId(),
        pricingMode: "costPlus",
        pricingPosture: 0,
        atTurn: protectedTurn - 1,
        untilTurn: protectedTurn + 47,
      },
    } as unknown as CorporateSector;

    const runAtTurn = (turn: number) => {
      const sectorUpdates: NppCorpDecision["sectorUpdates"] = [];
      const sector = {
        ...trappedSector,
        producerSettlement: { ...trappedSector.producerSettlement!, turn },
      } as CorporateSector;
      const sectorProfits: SectorProfitInfo[] = [
        { sector, income: -130_000_000, margin: -210, marginCategory: "loss", isProfitable: false },
      ];
      const result = applyNppSectorPolicies({
        sectorProfits,
        divestedSectorIds: [],
        operatingCorpType: "real_estate",
        primaryIndustryOnly: true,
        plants: { enabled: true } as never,
        sectorUpdates,
        now: new Date(),
        constraintFlags: {},
        modifiers: ceoArchetypeModifiers("cautious"),
        levers: EXPAND_LEVERS,
        corp,
        placementSignals: {
          marketUnitPriceOf: () => 10_442,
          statePriceRatioOf: () => 2.5,
        },
        priceRatioOf: () => 2.5,
        ctx: { turn, ceoLevel: 5 } as NppCorpDecisionContext,
        sectors: [sector],
        operator: resolveOperatorPermissions(
          {
            autopilot: false,
            caretaker: false,
            ownedByParent: true,
          },
          undefined
        ),
      });
      return { result, sectorUpdates };
    };

    const whileProtected = runAtTurn(protectedTurn);
    expect(whileProtected.result.pricingAdjustments).toBe(0);
    expect(
      whileProtected.sectorUpdates.filter(
        (u) =>
          u.update.$set?.pricingMode !== undefined || u.update.$set?.pricingPosture !== undefined
      )
    ).toHaveLength(0);

    const afterExpiry = runAtTurn(expiredTurn);
    expect(afterExpiry.result.pricingAdjustments).toBe(1);
    const pricingUpdate = afterExpiry.sectorUpdates.find(
      (u) => u.update.$set?.pricingMode !== undefined
    );
    expect(pricingUpdate?.update.$set?.pricingMode).toBe("market");
    expect(pricingUpdate?.update.$set?.pricingPosture).toBeGreaterThan(0);
  });
});
