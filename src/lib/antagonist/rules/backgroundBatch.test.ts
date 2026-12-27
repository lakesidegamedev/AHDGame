import { describe, expect, it } from "vitest";
import {
  BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS,
  BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES,
  backgroundBatchDecisionSchema,
  buildBackgroundBatchPrompt,
  clampBackgroundBatchDecision,
  isBackgroundBatchDue,
  stripForbiddenDashes,
} from "./backgroundBatch";

describe("backgroundBatch rules", () => {
  it("exposes expected defaults", () => {
    expect(BACKGROUND_BATCH_DEFAULT_CADENCE_TURNS).toBe(12);
    expect(BACKGROUND_BATCH_DEFAULT_MAX_COUNTRIES).toBe(16);
  });

  it("strips em dashes and en dashes from headlines and rationales", () => {
    expect(stripForbiddenDashes("Trade talks \u2014 phase two \u2013 steady")).toBe(
      "Trade talks - phase two - steady"
    );

    const parsed = backgroundBatchDecisionSchema.parse({
      entityId: "br",
      tradeStance: "open",
      fiscalStance: "neutral",
      alignmentTilt: 0.02,
      stabilityDelta: 0.01,
      diplomaticHeadline: "Brazil \u2014 expands port access \u2013 steady outlook",
      rationale: "Exports grew \u2014 fiscal stance unchanged",
    });

    expect(parsed.entityId).toBe("BR");
    expect(parsed.diplomaticHeadline).not.toContain("\u2014");
    expect(parsed.diplomaticHeadline).not.toContain("\u2013");
    expect(parsed.rationale).not.toContain("\u2014");
  });

  it("rejects out-of-range alignmentTilt, stabilityDelta, or oversized headline", () => {
    expect(
      backgroundBatchDecisionSchema.safeParse({
        entityId: "MX",
        tradeStance: "balanced",
        fiscalStance: "neutral",
        alignmentTilt: 0.09,
        stabilityDelta: 0,
        diplomaticHeadline: "Valid headline",
        rationale: "Valid rationale",
      }).success
    ).toBe(false);

    expect(
      backgroundBatchDecisionSchema.safeParse({
        entityId: "MX",
        tradeStance: "balanced",
        fiscalStance: "neutral",
        alignmentTilt: 0,
        stabilityDelta: -0.05,
        diplomaticHeadline: "Valid headline",
        rationale: "Valid rationale",
      }).success
    ).toBe(false);

    expect(
      backgroundBatchDecisionSchema.safeParse({
        entityId: "MX",
        tradeStance: "balanced",
        fiscalStance: "neutral",
        alignmentTilt: 0,
        stabilityDelta: 0,
        diplomaticHeadline: "x".repeat(141),
        rationale: "Valid rationale",
      }).success
    ).toBe(false);
  });

  it("clamps tradeExposure, stability, and alignmentTilt inside guardrails", () => {
    const high = clampBackgroundBatchDecision(
      {
        entityId: "SG",
        tradeStance: "open",
        fiscalStance: "neutral",
        alignmentTilt: 0.05,
        stabilityDelta: 0.02,
        diplomaticHeadline: "Ports busy",
        rationale: "Strong throughput",
      },
      { tradeExposure: 0.94, stability: 0.97 }
    );
    expect(high.tradeExposure).toBe(0.95);
    expect(high.stability).toBe(0.98);
    expect(high.alignmentTilt).toBe(0.05);

    const low = clampBackgroundBatchDecision(
      {
        entityId: "AR",
        tradeStance: "protectionist",
        fiscalStance: "austerity",
        alignmentTilt: -0.05,
        stabilityDelta: -0.02,
        diplomaticHeadline: "Tariffs raised",
        rationale: "Reserve defense",
      },
      { tradeExposure: 0.06, stability: 0.21 }
    );
    expect(low.tradeExposure).toBe(0.05);
    expect(low.stability).toBe(0.2);
    expect(low.alignmentTilt).toBe(-0.05);
  });

  it("packs multiple nations into one compact JSON-instructing prompt", () => {
    const prompt = buildBackgroundBatchPrompt([
      {
        entityId: "BR",
        displayName: "Brazil",
        economicSystem: "market",
        population: 215_000_000,
        fiscalCapacity: 0.34,
        stability: 0.68,
        tradeExposure: 0.31,
        lastBackgroundBatchTurn: null,
        growthPct: 2.1,
        inflationPct: 4.5,
      },
      {
        entityId: "IN",
        displayName: "India",
        economicSystem: "market",
        population: 1_420_000_000,
        fiscalCapacity: 0.29,
        stability: 0.72,
        tradeExposure: 0.42,
        lastBackgroundBatchTurn: 12,
      },
    ]);

    expect(prompt).toContain("BR");
    expect(prompt).toContain("IN");
    expect(prompt).toContain('"decisions"');
    expect(prompt).toContain("Nations (2):");
  });

  it("evaluates cadence due status accurately", () => {
    expect(isBackgroundBatchDue(1, null, 12)).toBe(true);
    expect(isBackgroundBatchDue(10, 0, 12)).toBe(false);
    expect(isBackgroundBatchDue(12, 0, 12)).toBe(true);
    expect(isBackgroundBatchDue(25, 12, 12)).toBe(true);
    expect(isBackgroundBatchDue(20, 12, 12)).toBe(false);
  });
});
