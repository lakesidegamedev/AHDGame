/**
 * Crisis displacement reduces available labour; damaged infrastructure reduces
 * potential growth. Recovery releases those constraints without creating people
 * or money. Stored exposure limits abrupt workforce changes and repeat turns.
 */
import { arabEconomicTarget } from "./arabRegional";
import { proxyInfrastructureDamage } from "./capacityDestruction";
import type { LivingConflictState } from "../types";

export interface CrisisEconomicExposure {
  turn: number;
  displacedShare: number;
  hostingShare: number;
  infrastructureDamage: number;
}

const bounded = (value: number | undefined, max = 1) =>
  Number.isFinite(value) ? Math.max(0, Math.min(max, value ?? 0)) : 0;
const approach = (previous: number, target: number, turns: number) =>
  previous + Math.max(-0.0005 * turns, Math.min(0.0005 * turns, target - previous));

export function crisisEconomicExposure(
  conflict: LivingConflictState | readonly LivingConflictState[] | null,
  region: { _id: string; countryId: string },
  previous: CrisisEconomicExposure | undefined,
  turn: number,
  elapsedTurns = 1
): CrisisEconomicExposure {
  if (previous?.turn === turn) return previous;
  const steps = Math.max(1, Math.min(6, elapsedTurns));
  const conflicts: readonly LivingConflictState[] = !conflict
    ? []
    : Array.isArray(conflict)
      ? conflict
      : [conflict as LivingConflictState];
  let displaced = 0;
  let hosted = 0;
  let infrastructureDamage = 0;
  for (const current of conflicts) {
    if (!current.hasOpened || current.status === "closed") continue;
    if (current.defKey === "arab_uprisings") {
      const target = arabEconomicTarget(current, region.countryId);
      displaced += target.displacedShare;
      hosted += target.hostingShare;
      infrastructureDamage += target.infrastructureDamage;
      continue;
    }
    const ukraine = current.defKey === "russia_ukraine_security";
    const origin = ukraine ? "UKR" : "YU";
    const local =
      region.countryId === origin ||
      region._id.startsWith(`${origin}_`) ||
      current.representedActors?.some(
        (actor) =>
          actor.regionIds.includes(region._id) ||
          (actor.countryId === region.countryId &&
            (!actor.representsCountryId || actor.representsCountryId === actor.countryId))
      );
    // Yugoslav reception uses actual transferred residents and service obligations.
    // Fixed host penalties would charge a country even when its leader closed the border.
    const host = !local && ukraine && ["PL", "RO", "HU", "TR", "DE"].includes(region.countryId);
    const displacement = bounded(current.tracks?.displacement, 100) / 100;
    // Track points an outcome already destroyed as real capital stock are not
    // charged again here; the proxy keeps only the unrealized remainder.
    const damage =
      bounded(
        proxyInfrastructureDamage(
          current.tracks?.infrastructureDamage,
          current.realizedInfrastructureDamage
        ),
        100
      ) / 100;
    const reconstruction = bounded(current.tracks?.reconstruction, 100) / 100;
    displaced += local ? displacement * 0.1 : 0;
    hosted += host ? displacement * 0.005 : 0;
    infrastructureDamage += local ? damage * (1 - reconstruction) : 0;
  }
  return {
    turn,
    // At the extreme, at most a tenth of local civilian labour is displaced.
    // Movement per turn is capped at 0.05 percentage points of the population.
    displacedShare: approach(
      bounded(previous?.displacedShare, 0.1),
      bounded(displaced, 0.1),
      steps
    ),
    hostingShare: approach(bounded(previous?.hostingShare, 0.005), bounded(hosted, 0.005), steps),
    infrastructureDamage: bounded(infrastructureDamage),
  };
}

export function crisisParticipationMultiplier(exposure: CrisisEconomicExposure): number {
  return 1 - bounded(exposure.displacedShare, 0.1) - bounded(exposure.hostingShare, 0.005);
}

export function crisisPotentialGrowthPenalty(exposure: CrisisEconomicExposure): number {
  // Annual percentage points, a standing supply constraint rather than a new
  // cumulative debit on every crisis response window.
  return 2 * bounded(exposure.infrastructureDamage);
}

/** Held macro output loses at most 20% to damaged infrastructure. */
export function crisisMacroOutputMultiplier(exposure: CrisisEconomicExposure): number {
  return (
    crisisParticipationMultiplier(exposure) * (1 - 0.2 * bounded(exposure.infrastructureDamage))
  );
}

const RUSSIA_UKRAINE_BACKER_A = new Set(["RU"]);
const RUSSIA_UKRAINE_NATO_EXPOSED = new Set(["PL", "RO", "HU", "TR", "UK", "DE", "FR", "IT"]);

export interface RussiaUkraineEconomicImpact {
  potentialGrowthPenalty: number;
  macroOutputMultiplier: number;
  fiscalDrainShare: number;
  militaryReadinessDrag: number;
  spilloverGrowthPenalty: number;
}

const ZERO_RU_IMPACT: RussiaUkraineEconomicImpact = {
  potentialGrowthPenalty: 0,
  macroOutputMultiplier: 1,
  fiscalDrainShare: 0,
  militaryReadinessDrag: 0,
  spilloverGrowthPenalty: 0,
};

function conflictList(
  conflict: LivingConflictState | readonly LivingConflictState[] | null | undefined
): readonly LivingConflictState[] {
  if (!conflict) return [];
  return Array.isArray(conflict) ? conflict : [conflict as LivingConflictState];
}

function statusScale(status: LivingConflictState["status"]): number {
  if (status === "closed" || status === "dormant") return 0;
  if (status === "settled") return 0.25;
  if (status === "ceasefire") return 0.55;
  return 1;
}

/**
 * Pure economic coupling from russia_ukraine_security tracks to the principal
 * backer (RU) macro, budget, and readiness state, and to European spillover when
 * NATO red lines are breached.
 */
export function russiaUkraineEconomicImpact(
  conflict: LivingConflictState | readonly LivingConflictState[] | null | undefined,
  countryId: string
): RussiaUkraineEconomicImpact {
  const current = conflictList(conflict).find(
    (item) =>
      item.defKey === "russia_ukraine_security" && item.hasOpened && item.status !== "closed"
  );
  if (!current) return ZERO_RU_IMPACT;
  const scale = statusScale(current.status);
  if (scale <= 0) return ZERO_RU_IMPACT;
  const activeWar = current.phaseLevel >= 5 ? 1 : 0.45;
  const sanctions = bounded(current.tracks?.sanctionsPressure, 100) / 100;
  const weariness = bounded(current.tracks?.warWeariness, 100) / 100;
  const westernAid = bounded(current.tracks?.westernAid, 100) / 100;
  const coercion = bounded(current.tracks?.coercivePressure, 100) / 100;
  const spillover = bounded(current.tracks?.natoSpillover, 100) / 100;

  if (RUSSIA_UKRAINE_BACKER_A.has(countryId)) {
    const pressure =
      (sanctions * 0.4 + weariness * 0.25 + westernAid * 0.15 + coercion * 0.2) * scale * activeWar;
    const clampedPressure = bounded(pressure, 1);
    return {
      potentialGrowthPenalty: Math.round(clampedPressure * 3.5 * 100) / 100,
      macroOutputMultiplier: Math.round((1 - clampedPressure * 0.22) * 10000) / 10000,
      fiscalDrainShare: Math.round(clampedPressure * 0.2 * 10000) / 10000,
      militaryReadinessDrag: Math.round(clampedPressure * 8 * 100) / 100,
      spilloverGrowthPenalty: 0,
    };
  }

  if (RUSSIA_UKRAINE_NATO_EXPOSED.has(countryId) && spillover > 0) {
    const spill = bounded(spillover * scale, 1);
    return {
      potentialGrowthPenalty: 0,
      macroOutputMultiplier: Math.round((1 - spill * 0.04) * 10000) / 10000,
      fiscalDrainShare: 0,
      militaryReadinessDrag: 0,
      spilloverGrowthPenalty: Math.round(spill * 0.75 * 100) / 100,
    };
  }

  return ZERO_RU_IMPACT;
}

/** Convenience multiplier applied to Tier-2 macro country shockModifier. */
export function russiaUkraineMacroMultiplier(
  conflict: LivingConflictState | readonly LivingConflictState[] | null | undefined,
  countryId: string
): number {
  return russiaUkraineEconomicImpact(conflict, countryId).macroOutputMultiplier;
}
