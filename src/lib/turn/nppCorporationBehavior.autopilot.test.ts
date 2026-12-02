/**
 * Autopilot corps run the NPP brain and carry the situation signals the turn
 * turns into owner advisories. The strategy restriction itself is the caretaker
 * set (isCaretaker), covered in corpStrategy.test.ts.
 */
import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { makeNppCorpDecision, type CommodityPriceRatioFn } from "./nppCorporationBehavior";
import { AUTOPILOT_MODIFIERS } from "@/lib/corporations/autopilot";
import type { Corporation, CorporateSector } from "@/lib/db/types";

const noPrices: CommodityPriceRatioFn = () => null;

function corp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: new ObjectId(),
    countryId: "US",
    type: "manufacturing",
    headquartersState: "CA",
    liquidCapital: 50_000_000,
    ceoType: "character",
    ceoId: new ObjectId(),
    userId: new ObjectId(),
    autopilot: { enabledTurn: 1 },
    ...overrides,
  } as unknown as Corporation;
}

function lowFillSector(): CorporateSector {
  return {
    _id: new ObjectId(),
    sectorType: "manufacturing",
    countryId: "US",
    stateId: "CA",
    revenue: 10_000_000,
    profitMargin: 30,
    targetGrowthRate: 2,
    soldFraction: 0.2,
  } as unknown as CorporateSector;
}

function decide(c: Corporation) {
  return makeNppCorpDecision(
    {
      corp: c,
      sectors: [lowFillSector(), lowFillSector()],
      turn: 100,
      now: new Date(),
      modifiers: AUTOPILOT_MODIFIERS,
      strategyEligible: true,
    },
    new Map(),
    new Set<string>(),
    noPrices
  );
}

describe("makeNppCorpDecision autopilot signals", () => {
  it("reports the low-fill signal for the owner", () => {
    const decision = decide(corp());
    expect(decision.autopilotSignals).toEqual({
      chronicLowFill: true,
      debtDominant: false,
      losingSectors: 0,
    });
  });

  it("reports nothing for an NPP-run corp", () => {
    const decision = decide(corp({ ceoType: "npp", autopilot: undefined }));
    expect(decision.autopilotSignals).toBeUndefined();
  });

  it("keeps a deep-losing sector the NPP brain would shed and reports it", () => {
    const sectors = [
      { ...lowFillSector(), soldFraction: 0.9 },
      { ...lowFillSector(), sectorType: "technology", profitMargin: -40, soldFraction: 0.9 },
    ] as CorporateSector[];
    const run = (c: Corporation) =>
      makeNppCorpDecision(
        { corp: c, sectors, turn: 100, now: new Date(), modifiers: AUTOPILOT_MODIFIERS },
        new Map(),
        new Set<string>(),
        noPrices
      );
    const npp = run(corp({ ceoType: "npp", autopilot: undefined }));
    expect(npp.divestedSectorIds).toHaveLength(1);
    const autopilot = run(corp());
    expect(autopilot.divestedSectorIds).toBeUndefined();
    expect(autopilot.autopilotSignals?.losingSectors).toBe(1);
  });
});

describe("makeNppCorpDecision autopilot budget record", () => {
  it("sizes budgets from the current funded results when stored sector revenue is inflated", () => {
    const decision = makeNppCorpDecision(
      {
        corp: corp(),
        sectors: [{ ...lowFillSector(), realizedRevenue: 1_000_000_000 }],
        turn: 100,
        now: new Date(),
        modifiers: AUTOPILOT_MODIFIERS,
        settledBudgetBasis: { revenue: 1_000_000, incomePreDividends: 300_000 },
      },
      new Map(),
      new Set<string>(),
      noPrices
    );
    expect(decision.updates.logisticsBudget).toBe(720_000);
    expect(decision.autopilotBudgetChanges?.logistics?.pctOfRevenue).toBe(0.03);
  });

  it("records each budget it changed, matching the update it writes", () => {
    const decision = decide(corp({ marketingBudget: 1, logisticsBudget: 1, rdBudget: 1 }));
    const changes = decision.autopilotBudgetChanges ?? {};
    const updates = decision.updates as Record<string, number | undefined>;
    expect(Object.keys(changes).length).toBeGreaterThan(0);
    if (changes.marketing) {
      expect(changes.marketing).toMatchObject({ turn: 100, from: 1, to: updates.marketingBudget });
    }
    if (changes.rd) expect(changes.rd.to).toBe(updates.rdBudget);
  });

  it("records nothing when the corporation is not on autopilot", () => {
    const decision = decide(corp({ autopilot: undefined }));
    expect(decision.autopilotBudgetChanges ?? {}).toEqual({});
  });
});
