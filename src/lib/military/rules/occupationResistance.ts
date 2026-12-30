import type { Side } from "../occupation";

export type OccupierPosture = "civil_admin" | "garrison" | "counterinsurgency";
export type ResistanceBudgetLevel = 1 | 2 | 3;

export interface FundedResistanceEntry {
  fundedTurn: number;
  expiresTurn: number;
  budgetLevel: ResistanceBudgetLevel;
  fundedByCountry: string;
}

export interface ConflictOccupationState {
  resistanceLevel: number;
  occupierPosture?: OccupierPosture;
  fundedResistanceBySide?: Partial<Record<Side, FundedResistanceEntry>>;
  civilianLossIndex?: number;
  lastStepTurn?: number;
}

export const OCCUPATION_RESISTANCE_MIN_DEPTH_PCT = 15;
export const RESISTANCE_FUNDING_DURATION_TURNS = 12;

export const OCCUPIER_POSTURE_CONFIG: Record<
  OccupierPosture,
  {
    label: string;
    description: string;
    growthMult: number;
    decayPerTurn: number;
    supplyUpkeepPct: number;
    infamyPerTurn: number;
    civilianLossDelta: number;
  }
> = {
  civil_admin: {
    label: "Civil Administration",
    description: "Light footprint that limits backlash and civilian harm, with slower suppression.",
    growthMult: 0.7,
    decayPerTurn: 0.8,
    supplyUpkeepPct: 0.02,
    infamyPerTurn: 0,
    civilianLossDelta: 0.1,
  },
  garrison: {
    label: "Garrison Control",
    description: "Standard military policing with balanced resistance suppression and upkeep.",
    growthMult: 1.0,
    decayPerTurn: 1.6,
    supplyUpkeepPct: 0.05,
    infamyPerTurn: 0.15,
    civilianLossDelta: 0.4,
  },
  counterinsurgency: {
    label: "Counterinsurgency Sweep",
    description:
      "Aggressive crackdown that suppresses cells quickly at high supply, infamy, and civilian cost.",
    growthMult: 1.2,
    decayPerTurn: 3.4,
    supplyUpkeepPct: 0.1,
    infamyPerTurn: 0.5,
    civilianLossDelta: 1.1,
  },
};

/** `treasuryShare` is the slice of the annual defense line each funding round costs. */
export const RESISTANCE_FUNDING_TIERS: Record<
  ResistanceBudgetLevel,
  { label: string; treasuryShare: number; monthlyBoost: number }
> = {
  1: { label: "Light Arms Cells", treasuryShare: 0.002, monthlyBoost: 2.5 },
  2: { label: "Coordinated Underground", treasuryShare: 0.005, monthlyBoost: 5.0 },
  3: { label: "Full Partisan Network", treasuryShare: 0.01, monthlyBoost: 8.0 },
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

export function isOccupierPosture(value: unknown): value is OccupierPosture {
  return value === "civil_admin" || value === "garrison" || value === "counterinsurgency";
}

export function canFundResistance(depthPct: number): boolean {
  return Number.isFinite(depthPct) && depthPct >= OCCUPATION_RESISTANCE_MIN_DEPTH_PCT;
}

export interface StepResistanceInput {
  current: ConflictOccupationState | undefined;
  /** Occupation depth in [0, 100] inside the occupied party's soil. */
  depthPct: number;
  /** Side being occupied (receives funding), or null when front sits at the border. */
  occupiedSide: Side | null;
  currentTurn: number;
  /** Extra suppression multiplier from rear_garrison front orders (default 1.0). */
  frontSuppressionMult?: number;
}

export interface StepResistanceResult {
  nextState: ConflictOccupationState;
  supplyDrainPct: number;
  advancePenaltyPct: number;
  readinessAttrition: number;
  infamyDelta: number;
}

export function stepOccupationResistance(input: StepResistanceInput): StepResistanceResult {
  const posture: OccupierPosture = input.current?.occupierPosture ?? "garrison";
  const cfg = OCCUPIER_POSTURE_CONFIG[posture];
  const prevResistance = clamp(input.current?.resistanceLevel ?? 0, 0, 100);
  const prevCivilian = clamp(input.current?.civilianLossIndex ?? 0, 0, 100);
  const suppressionMult = Math.max(0.5, Math.min(2, input.frontSuppressionMult ?? 1));

  if (!input.occupiedSide || input.depthPct <= 0) {
    const cooled = Math.max(0, prevResistance - 4);
    const cooledCiv = Math.max(0, prevCivilian - 0.5);
    return {
      nextState: {
        resistanceLevel: Math.round(cooled * 100) / 100,
        occupierPosture: posture,
        fundedResistanceBySide: {},
        civilianLossIndex: Math.round(cooledCiv * 100) / 100,
        lastStepTurn: input.currentTurn,
      },
      supplyDrainPct: 0,
      advancePenaltyPct: 0,
      readinessAttrition: 0,
      infamyDelta: 0,
    };
  }

  const depthFactor = clamp(input.depthPct / 100, 0, 1);
  const funding = input.current?.fundedResistanceBySide?.[input.occupiedSide];
  const fundingActive = funding != null && input.currentTurn < funding.expiresTurn;
  const fundingBoost = fundingActive
    ? RESISTANCE_FUNDING_TIERS[funding.budgetLevel].monthlyBoost
    : 0;

  const naturalGrowth = (0.6 + 3.8 * depthFactor * depthFactor) * cfg.growthMult;
  const suppression = cfg.decayPerTurn * suppressionMult;
  const nextResistance = clamp(prevResistance + naturalGrowth + fundingBoost - suppression, 0, 100);
  const nextCivilian = clamp(prevCivilian + cfg.civilianLossDelta * depthFactor, 0, 100);

  const resFraction = nextResistance / 100;
  const supplyDrainPct = Math.min(0.25, cfg.supplyUpkeepPct * depthFactor + resFraction * 0.18);
  const advancePenaltyPct = Math.min(0.3, 0.05 * depthFactor + resFraction * 0.25);
  const readinessAttrition = Math.round(resFraction * 2.5 * 100) / 100;

  const retainedFunding: Partial<Record<Side, FundedResistanceEntry>> = {};
  if (fundingActive && funding) retainedFunding[input.occupiedSide] = funding;

  return {
    nextState: {
      resistanceLevel: Math.round(nextResistance * 100) / 100,
      occupierPosture: posture,
      fundedResistanceBySide: retainedFunding,
      civilianLossIndex: Math.round(nextCivilian * 100) / 100,
      lastStepTurn: input.currentTurn,
    },
    supplyDrainPct: Math.round(supplyDrainPct * 10000) / 10000,
    advancePenaltyPct: Math.round(advancePenaltyPct * 10000) / 10000,
    readinessAttrition,
    infamyDelta: Math.round(cfg.infamyPerTurn * depthFactor * 100) / 100,
  };
}
