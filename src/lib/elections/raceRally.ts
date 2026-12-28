import { getFundMultiplier } from "@/lib/actions/rules";
import { NEUTRAL_STAT, type CharacterStats } from "@/lib/stats/statsConstants";

export const RACE_RALLY_BASE_FUNDS_ANCHOR = 50_000 as const;
export const RACE_RALLY_POP_REFERENCE = 5_000_000 as const;
export const RACE_RALLY_POP_SCALAR_MIN = 0.5 as const;
export const RACE_RALLY_POP_SCALAR_MAX = 3.0 as const;

export const RACE_RALLY_BASE_BACKFIRE_CHANCE = 0.14 as const;
export const RACE_RALLY_FATIGUE_WINDOW_TURNS = 3 as const;
export const RACE_RALLY_FATIGUE_STEP = 0.14 as const;
export const RACE_RALLY_MIN_BACKFIRE_CHANCE = 0.05 as const;
export const RACE_RALLY_MAX_BACKFIRE_CHANCE = 0.75 as const;

export const RACE_RALLY_BACKFIRE_SUPPORT_PENALTY = 6 as const;
export const RACE_RALLY_BACKFIRE_FAV_PENALTY = 2 as const;

/**
 * Tiered AP cost for holding a race rally based on current Support (0-100).
 * Pushing Support toward the ceiling costs progressively more AP.
 */
export function getRaceRallyActionCost(support: number): number {
  const s = Number.isFinite(support) ? support : 50;
  if (s >= 80) return 10;
  if (s >= 60) return 8;
  return 6;
}

export interface RaceRallyCostInputs {
  support: number;
  stateGdpMillions?: number | null;
  statePopulation?: number | null;
  countryId?: string;
  preset?: string;
  priceLevel?: number;
  nationalGdpPerCapita?: number;
  fxRate?: number;
}

export interface RaceRallyCostQuote {
  actionCost: number;
  fundsCostAnchor: number;
  fundsCostLocal: number;
}

/**
 * Quote AP and money cost for a direct race rally.
 * Scales by state population (0.5x small state up to 3.0x CA/NY),
 * state GDP per capita (via shared getFundMultiplier), era priceLevel, and FX.
 */
export function quoteRaceRallyCost(inputs: RaceRallyCostInputs): RaceRallyCostQuote {
  const actionCost = getRaceRallyActionCost(inputs.support);
  const pop =
    typeof inputs.statePopulation === "number" && inputs.statePopulation > 0
      ? inputs.statePopulation
      : RACE_RALLY_POP_REFERENCE;
  const popScalar = Math.max(
    RACE_RALLY_POP_SCALAR_MIN,
    Math.min(RACE_RALLY_POP_SCALAR_MAX, Math.sqrt(pop / RACE_RALLY_POP_REFERENCE))
  );

  const priceLevel =
    typeof inputs.priceLevel === "number" && inputs.priceLevel > 0 ? inputs.priceLevel : 1;
  const hasGdp = typeof inputs.stateGdpMillions === "number" && inputs.stateGdpMillions > 0;
  const gdpMult = hasGdp
    ? getFundMultiplier(
        0,
        inputs.stateGdpMillions!,
        pop,
        inputs.countryId ?? "US",
        inputs.preset,
        priceLevel,
        inputs.nationalGdpPerCapita
      )
    : priceLevel;

  const rawAnchor = RACE_RALLY_BASE_FUNDS_ANCHOR * popScalar * gdpMult;
  const fundsCostAnchor = Math.max(1_000, Math.round(rawAnchor / 1_000) * 1_000);
  const fxRate = typeof inputs.fxRate === "number" && inputs.fxRate > 0 ? inputs.fxRate : 1;
  const fundsCostLocal = Math.max(1, Math.round(fundsCostAnchor * fxRate));

  return { actionCost, fundsCostAnchor, fundsCostLocal };
}

export interface RaceRallyRiskInputs {
  stats?: Partial<CharacterStats> | null;
  currentTurn: number;
  lastRallyTurn?: number | null;
  rallyStreak?: number | null;
}

export interface RaceRallyRiskAssessment {
  backfireChance: number;
  backfireChancePct: number;
  effectiveStreak: number;
  nextStreak: number;
}

/**
 * Compute rolling backfire probability (0.05..0.75) for a race rally.
 * High charisma, debate, and energy lower risk; holding rallies within 3 turns
 * of the previous rally builds fatigue (+14% per consecutive rally).
 */
export function computeRaceRallyBackfireChance(
  inputs: RaceRallyRiskInputs
): RaceRallyRiskAssessment {
  const charisma =
    typeof inputs.stats?.charisma === "number" && Number.isFinite(inputs.stats.charisma)
      ? inputs.stats.charisma
      : NEUTRAL_STAT;
  const debate =
    typeof inputs.stats?.debate === "number" && Number.isFinite(inputs.stats.debate)
      ? inputs.stats.debate
      : NEUTRAL_STAT;
  const energy =
    typeof inputs.stats?.energy === "number" && Number.isFinite(inputs.stats.energy)
      ? inputs.stats.energy
      : NEUTRAL_STAT;

  const statOffset =
    (charisma - NEUTRAL_STAT) * -0.022 +
    (debate - NEUTRAL_STAT) * -0.01 +
    (energy - NEUTRAL_STAT) * -0.008;

  const recentRally =
    typeof inputs.lastRallyTurn === "number" &&
    inputs.currentTurn - inputs.lastRallyTurn <= RACE_RALLY_FATIGUE_WINDOW_TURNS;
  const effectiveStreak = recentRally ? Math.max(1, Math.floor(inputs.rallyStreak ?? 1)) : 0;
  const fatiguePenalty = effectiveStreak * RACE_RALLY_FATIGUE_STEP;

  const raw = RACE_RALLY_BASE_BACKFIRE_CHANCE + statOffset + fatiguePenalty;
  const backfireChance = Math.max(
    RACE_RALLY_MIN_BACKFIRE_CHANCE,
    Math.min(RACE_RALLY_MAX_BACKFIRE_CHANCE, raw)
  );

  return {
    backfireChance,
    backfireChancePct: Math.round(backfireChance * 100),
    effectiveStreak,
    nextStreak: effectiveStreak + 1,
  };
}

/** Pick a deterministic-friendly media wire headline for a rally backfire. */
export function rallyBackfireHeadline(
  candidateName: string,
  regionLabel: string,
  fatigueStreak: number
): string {
  if (fatigueStreak >= 2) {
    return `${candidateName}'s overbooked rally in ${regionLabel} falls flat to sparse crowds and media scrutiny.`;
  }
  return `${candidateName} stumbles on stage at ${regionLabel} rally, sparking backlash in local coverage.`;
}

/** Media wire headline for a successful direct race rally. */
export function rallySuccessHeadline(candidateName: string, regionLabel: string): string {
  return `${candidateName} energizes supporters at a packed ${regionLabel} campaign rally.`;
}
