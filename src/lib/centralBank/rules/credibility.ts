/**
 * Central-bank credibility rewards a rate within half a point of the shared
 * policy target. The target depends on neutral rate, inflation, growth and
 * chair alignment; see stanceMatchesTaylorTarget.
 */
import type { ChairAlignment } from "@/lib/centralBank/chairAlignment";
import {
  computeNppChairActivityTarget,
  computeNppChairRateTarget,
  type ChairActivityInputs,
} from "@/lib/nppAutonomy/rules/chairRateTarget";

/** Existing corridor tolerance: 0.5 percentage points around policy target. */
const CREDIBILITY_TARGET_BAND = 0.5;

export function stanceMatchesTaylorTarget(params: {
  primeRate: number;
  neutralRate: number;
  inflation: number;
  targetInflation: number;
  gdpGrowth: number;
  alignment?: ChairAlignment | null;
  /** Present for AI-run national chairs: judge against the activity rule they follow. */
  activity?: ChairActivityInputs;
  /** Legislated central-bank mandate inflation weight multiplier (neutral 1). */
  cbInflationWeightMult?: number;
}): boolean {
  const targetRate = params.activity
    ? computeNppChairActivityTarget({
        neutralRate: params.neutralRate,
        inflationRate: params.inflation,
        targetInflation: params.targetInflation,
        activity: params.activity,
        alignment: params.alignment,
        cbInflationWeightMult: params.cbInflationWeightMult,
      })
    : computeNppChairRateTarget({
        neutralRate: params.neutralRate,
        inflationRate: params.inflation,
        targetInflation: params.targetInflation,
        gdpGrowth: params.gdpGrowth,
        alignment: params.alignment,
        cbInflationWeightMult: params.cbInflationWeightMult,
      });
  return Math.abs(params.primeRate - targetRate) < CREDIBILITY_TARGET_BAND;
}
