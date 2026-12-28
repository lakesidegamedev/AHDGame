import type { LivingConflictState } from "../types";

export type BackerEconomyMode = "npp" | "background" | "unavailable";

/** Plain-data live economic and military snapshot for the primary backer. */
export interface BackerLiveStateSnapshot {
  mode: BackerEconomyMode;
  treasuryPctGdp?: number;
  debtToGdpRatio?: number;
  gdpGrowthPct?: number;
  inflationRatePct?: number;
  militaryReadiness?: number;
  domesticStability?: number;
  macroOutputFactor?: number;
}

export interface WarEconomyCouplingResult {
  observedStrain: number;
  fiscalStress: number;
  macroStress: number;
  militaryStress: number;
  trackDeltas: Record<string, number>;
}

const clamp = (value: number, min = 0, max = 100): number =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;

const clampDelta = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Couple russia_ukraine_security tracks with the live macro, fiscal, and
 * military state of the primary backer. Works identically whether the backer
 * runs as a full-sim NPP country or as a Tier-2 background macro country.
 */
export function evaluateWarEconomyCoupling(
  state: LivingConflictState,
  snapshot: BackerLiveStateSnapshot
): WarEconomyCouplingResult {
  if (
    !state.hasOpened ||
    state.status === "closed" ||
    state.status === "dormant" ||
    snapshot.mode === "unavailable"
  ) {
    return {
      observedStrain: clamp(state.tracks?.russianEconomicStrain ?? 0),
      fiscalStress: 0,
      macroStress: 0,
      militaryStress: 0,
      trackDeltas: {},
    };
  }

  const sanctions = clamp(state.tracks?.sanctionsPressure ?? 0);
  const weariness = clamp(state.tracks?.warWeariness ?? 0);
  const westernAid = clamp(state.tracks?.westernAid ?? 0);
  const coercive = clamp(state.tracks?.coercivePressure ?? 0);

  let fiscalStress: number;
  let macroStress: number;
  let militaryStress: number;

  if (snapshot.mode === "npp") {
    const treasury = snapshot.treasuryPctGdp ?? 0;
    const debt = snapshot.debtToGdpRatio ?? 0.3;
    const gdpGrowth = snapshot.gdpGrowthPct ?? 0;
    const inflation = snapshot.inflationRatePct ?? 4;
    const readiness = clamp(snapshot.militaryReadiness ?? 55);
    const stability = clamp(snapshot.domesticStability ?? 55);

    fiscalStress = clamp(
      (treasury < 0 ? Math.min(45, Math.abs(treasury) * 200) : Math.max(0, 10 - treasury * 50)) +
        Math.max(0, (debt - 0.35) * 65) +
        sanctions * 0.25
    );
    macroStress = clamp(
      Math.max(0, (2 - gdpGrowth) * 8) +
        Math.max(0, (inflation - 4) * 3.5) +
        sanctions * 0.35 +
        (100 - stability) * 0.15
    );
    militaryStress = clamp((100 - readiness) * 0.65 + westernAid * 0.25 + weariness * 0.2);
  } else {
    const stability = clamp(snapshot.domesticStability ?? 55);
    const outputFactor = Number.isFinite(snapshot.macroOutputFactor)
      ? Math.max(0.3, Math.min(1.5, snapshot.macroOutputFactor ?? 1))
      : 1;
    const gdpGrowth = snapshot.gdpGrowthPct ?? 0;
    const fiscalCapacity = snapshot.treasuryPctGdp ?? 0.25;

    fiscalStress = clamp(
      Math.max(0, (0.35 - fiscalCapacity) * 110) + sanctions * 0.35 + coercive * 0.1
    );
    macroStress = clamp(
      Math.max(0, (1 - outputFactor) * 120) +
        Math.max(0, (2 - gdpGrowth) * 8) +
        sanctions * 0.35 +
        (100 - stability) * 0.25
    );
    militaryStress = clamp(weariness * 0.35 + westernAid * 0.3 + (100 - stability) * 0.2);
  }

  const observedStrain = round1(
    clamp(fiscalStress * 0.35 + macroStress * 0.4 + militaryStress * 0.25)
  );
  const currentStrain = clamp(state.tracks?.russianEconomicStrain ?? 0);
  const strainDelta = round1(clampDelta(observedStrain - currentStrain, -6, 8));
  const trackDeltas: Record<string, number> = {};
  if (strainDelta !== 0) trackDeltas.russianEconomicStrain = strainDelta;

  if (state.phaseLevel === 5 && state.status === "active") {
    if (observedStrain >= 65) {
      trackDeltas.warWeariness = 3;
      trackDeltas.coercivePressure = -2;
    } else if (observedStrain <= 35) {
      trackDeltas.coercivePressure = 2;
      trackDeltas.warWeariness = -1;
    }
  }

  return {
    observedStrain,
    fiscalStress: round1(fiscalStress),
    macroStress: round1(macroStress),
    militaryStress: round1(militaryStress),
    trackDeltas,
  };
}
