import { describe, expect, it } from "vitest";
import {
  BACKGROUND_OUTLOOK_FRESHNESS_TURNS,
  computeBackgroundOutlookModifiers,
} from "./backgroundOutlookEffects";

describe("computeBackgroundOutlookModifiers", () => {
  it("returns neutral zeroes when outlook is missing", () => {
    expect(computeBackgroundOutlookModifiers(null, 100)).toEqual({
      active: false,
      tradeExposureDelta: 0,
      tariffBias: 0,
      growthDelta: 0,
      stabilityDelta: 0,
      blocTiltDelta: 0,
    });
    expect(computeBackgroundOutlookModifiers(undefined, 100).active).toBe(false);
  });

  it("returns neutral zeroes when outlook is stale beyond freshness window", () => {
    const stale = computeBackgroundOutlookModifiers(
      {
        tradeStance: "open",
        fiscalStance: "stimulus",
        alignmentTilt: 0.8,
        updatedTurn: 10,
      },
      10 + BACKGROUND_OUTLOOK_FRESHNESS_TURNS + 1
    );
    expect(stale).toEqual({
      active: false,
      tradeExposureDelta: 0,
      tariffBias: 0,
      growthDelta: 0,
      stabilityDelta: 0,
      blocTiltDelta: 0,
    });
  });

  it("remains active right at the freshness boundary", () => {
    const edge = computeBackgroundOutlookModifiers(
      {
        tradeStance: "open",
        fiscalStance: "neutral",
        alignmentTilt: 0,
        updatedTurn: 10,
      },
      10 + BACKGROUND_OUTLOOK_FRESHNESS_TURNS
    );
    expect(edge.active).toBe(true);
    expect(edge.tradeExposureDelta).toBe(0.03);
    expect(edge.tariffBias).toBe(-0.02);
  });

  it("maps open and protectionist trade stances and balanced neutral", () => {
    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "open", fiscalStance: "neutral", alignmentTilt: 0, updatedTurn: 50 },
        50
      )
    ).toMatchObject({
      active: true,
      tradeExposureDelta: 0.03,
      tariffBias: -0.02,
      growthDelta: 0,
      stabilityDelta: 0,
      blocTiltDelta: 0,
    });

    expect(
      computeBackgroundOutlookModifiers(
        {
          tradeStance: "protectionist",
          fiscalStance: "neutral",
          alignmentTilt: 0,
          updatedTurn: 50,
        },
        50
      )
    ).toMatchObject({
      active: true,
      tradeExposureDelta: -0.03,
      tariffBias: 0.03,
    });

    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "neutral", alignmentTilt: 0, updatedTurn: 50 },
        50
      )
    ).toMatchObject({
      active: true,
      tradeExposureDelta: 0,
      tariffBias: 0,
    });
  });

  it("maps stimulus, expansionary, and austerity fiscal stances", () => {
    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "stimulus", alignmentTilt: 0, updatedTurn: 20 },
        24
      )
    ).toMatchObject({ growthDelta: 0.004, stabilityDelta: -0.005 });

    expect(
      computeBackgroundOutlookModifiers(
        {
          tradeStance: "balanced",
          fiscalStance: "expansionary",
          alignmentTilt: 0,
          updatedTurn: 20,
        },
        24
      )
    ).toMatchObject({ growthDelta: 0.004, stabilityDelta: -0.005 });

    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "austerity", alignmentTilt: 0, updatedTurn: 20 },
        24
      )
    ).toMatchObject({ growthDelta: -0.003, stabilityDelta: 0.006 });
  });

  it("clamps alignmentTilt to [-1, 1] and scales blocTiltDelta by 0.04", () => {
    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "neutral", alignmentTilt: 3, updatedTurn: 10 },
        12
      ).blocTiltDelta
    ).toBeCloseTo(0.04, 8);

    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "neutral", alignmentTilt: -2.5, updatedTurn: 10 },
        12
      ).blocTiltDelta
    ).toBeCloseTo(-0.04, 8);

    expect(
      computeBackgroundOutlookModifiers(
        { tradeStance: "balanced", fiscalStance: "neutral", alignmentTilt: 0.5, updatedTurn: 10 },
        12
      ).blocTiltDelta
    ).toBeCloseTo(0.02, 8);
  });
});
