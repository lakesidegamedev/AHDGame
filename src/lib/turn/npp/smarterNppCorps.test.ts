import { describe, expect, it } from "vitest";
import { bucketKey } from "@/lib/market/marketBuckets";
import { indexCandidateBuckets } from "./marketCandidates";
import { findBestMarketCandidate, markMarketsActive, type PlacementSignals } from "./marketSignals";
import { decideNppSectorPricing } from "./rules/nppPricingPolicy";
import { advanceStrategy, DEFENSIVE_REOPEN_MARGIN } from "./corpStrategy";

describe("smarter NPP corporation behavior", () => {
  it("spreads same-turn foundings across states instead of stampeding into one state", () => {
    const candidatesByCountry = indexCandidateBuckets(new Map([["JP", ["HOK", "KAN", "KNS"]]]));
    const signals: PlacementSignals = {
      activeMarketBuckets: new Set([
        bucketKey("HOK", "manufacturing"),
        bucketKey("KAN", "manufacturing"),
        bucketKey("KNS", "manufacturing"),
      ]),
      inPassFoundingsByCell: new Map(),
      unmetDemandUnitsOf: () => 5000,
    };

    const first = findBestMarketCandidate(
      "JP",
      "TYO",
      "manufacturing",
      null,
      new Set(),
      candidatesByCountry,
      new Set(),
      () => 1.4,
      true,
      1,
      signals
    );
    expect(first).not.toBeNull();
    markMarketsActive(signals, [first!]);

    const second = findBestMarketCandidate(
      "JP",
      "TYO",
      "manufacturing",
      null,
      new Set(),
      candidatesByCountry,
      new Set(),
      () => 1.4,
      true,
      1,
      signals
    );
    expect(second).not.toBeNull();
    expect(second!.stateId).not.toBe(first!.stateId);
  });

  it("prefers underserved states with fewer competitors when room and shortage are equal", () => {
    const candidatesByCountry = indexCandidateBuckets(new Map([["US", ["CA", "WY"]]]));
    const signals: PlacementSignals = {
      unmetDemandUnitsOf: () => 5000,
      competitorCountOf: (cell) => (cell.stateId === "CA" ? 8 : 0),
    };

    const picked = findBestMarketCandidate(
      "US",
      "NY",
      "manufacturing",
      null,
      new Set(),
      candidatesByCountry,
      new Set(),
      () => 1.3,
      true,
      1,
      signals
    );
    expect(picked?.stateId).toBe("WY");
  });

  it("clears severe gluts faster, defends unprofitable healthy-demand sites, and captures severe shortages", () => {
    // Severe glut: exits costPlus and steps down 2x faster
    const glut = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0.06,
      currentMode: "costPlus",
      soldShare: 0.25,
      outputShortageScore: 0.85,
      inputPressure: 1.0,
      marginPct: 4,
      pricingStepScale: 1,
    });
    expect(glut.changed).toBe(true);
    expect(glut.nextMode).toBe("market");
    expect(glut.nextPosture).toBe(0.02);

    // Losing money despite strong demand: engages costPlus and lifts negative posture
    const bleed = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: -0.06,
      currentMode: "market",
      soldShare: 0.9,
      outputShortageScore: 1.0,
      inputPressure: 1.02,
      marginPct: -2,
      pricingStepScale: 1,
    });
    expect(bleed.changed).toBe(true);
    expect(bleed.nextMode).toBe("costPlus");
    expect(bleed.nextPosture).toBe(-0.04);

    // Severe shortage: steps up faster (+0.03 at full scale)
    const shortage = decideNppSectorPricing({
      sectorType: "manufacturing",
      mothballed: false,
      currentPosture: 0.02,
      currentMode: "market",
      soldShare: 0.99,
      outputShortageScore: 1.5,
      inputPressure: 1.0,
      marginPct: 12,
      pricingStepScale: 1,
    });
    expect(shortage.changed).toBe(true);
    expect(shortage.nextPosture).toBe(0.05);
  });

  it("graduates harvest and defend corps back to expand once strong headroom reopens", () => {
    const decision = advanceStrategy({
      prior: {
        id: "harvest",
        adoptedTurn: 100,
        baselineScore: 10,
        scores: { harvest: 19, expand: 12 },
      },
      turn: 112,
      eligible: true,
      situation: {
        score: DEFENSIVE_REOPEN_MARGIN + 2,
        debtDominant: false,
        chronicLowFill: false,
        hasHeadroom: true,
        isCaretaker: false,
      },
    });
    expect(decision.changed).toBe(true);
    expect(decision.state.id).toBe("expand");
  });
});
