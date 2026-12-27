/**
 * Pure modifier helpers translating a background country's latest bulk AI
 * policy outlook into bounded macro and foreign-policy deltas.
 */

export const BACKGROUND_OUTLOOK_FRESHNESS_TURNS = 48;

export interface BackgroundPolicyOutlookInput {
  tradeStance: string;
  fiscalStance: string;
  alignmentTilt: number;
  updatedTurn: number;
}

export interface BackgroundOutlookModifiers {
  active: boolean;
  tradeExposureDelta: number;
  tariffBias: number;
  growthDelta: number;
  stabilityDelta: number;
  blocTiltDelta: number;
}

const NEUTRAL_MODIFIERS: BackgroundOutlookModifiers = {
  active: false,
  tradeExposureDelta: 0,
  tariffBias: 0,
  growthDelta: 0,
  stabilityDelta: 0,
  blocTiltDelta: 0,
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(max, Math.max(min, value));
}

function tradeDeltas(stance: string): { tradeExposureDelta: number; tariffBias: number } {
  switch (stance) {
    case "open":
      return { tradeExposureDelta: 0.03, tariffBias: -0.02 };
    case "protectionist":
      return { tradeExposureDelta: -0.03, tariffBias: 0.03 };
    case "balanced":
    default:
      return { tradeExposureDelta: 0, tariffBias: 0 };
  }
}

function fiscalDeltas(stance: string): { growthDelta: number; stabilityDelta: number } {
  switch (stance) {
    case "stimulus":
    case "expansionary":
      return { growthDelta: 0.004, stabilityDelta: -0.005 };
    case "austerity":
      return { growthDelta: -0.003, stabilityDelta: 0.006 };
    case "neutral":
    default:
      return { growthDelta: 0, stabilityDelta: 0 };
  }
}

/**
 * Compute bounded macro and foreign-policy nudges from a country's latest
 * background policy outlook. Returns neutral zeroes when missing or stale.
 */
export function computeBackgroundOutlookModifiers(
  outlook: BackgroundPolicyOutlookInput | null | undefined,
  currentTurn: number
): BackgroundOutlookModifiers {
  if (!outlook || !Number.isFinite(currentTurn) || !Number.isFinite(outlook.updatedTurn)) {
    return { ...NEUTRAL_MODIFIERS };
  }
  if (currentTurn - outlook.updatedTurn > BACKGROUND_OUTLOOK_FRESHNESS_TURNS) {
    return { ...NEUTRAL_MODIFIERS };
  }
  const trade = tradeDeltas(outlook.tradeStance);
  const fiscal = fiscalDeltas(outlook.fiscalStance);
  const alignmentTilt = clamp(outlook.alignmentTilt, -1, 1);

  return {
    active: true,
    tradeExposureDelta: trade.tradeExposureDelta,
    tariffBias: trade.tariffBias,
    growthDelta: fiscal.growthDelta,
    stabilityDelta: fiscal.stabilityDelta,
    blocTiltDelta: alignmentTilt * 0.04,
  };
}
