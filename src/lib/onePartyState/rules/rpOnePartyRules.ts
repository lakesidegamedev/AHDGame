/**
 * Pure One-Party State RP tuning, driver reconciliation, faction challenge
 * threshold, and reform action preview helpers.
 * Zero DB, network, async, Date.now, Math.random, or environment access.
 */

export type RegionMode = "full" | "rp";

export type OnePartyReformActionId =
  | "legalizeParty"
  | "reduceVoteMultipliers"
  | "holdHonestByElection"
  | "anticorruptionPurge"
  | "constitutionalAmendment";

export const FACTION_CHALLENGE_CONFIDENCE_THRESHOLD = 50;

const MIN_CONFIDENCE = 0;
const MAX_CONFIDENCE = 95;
const MIN_LEGITIMACY = 0;
const MAX_LEGITIMACY = 100;
const MIN_REFORM_COOLDOWN_TURNS = 6;

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Scale reform cooldowns by region mode.
 * RP mode compresses 168t -> 36t; full mode compresses 168t -> 72t.
 * One-time actions (baseTurns <= 0) stay 0; recurring actions floor at 6 turns.
 */
export function reformCooldownTurns(baseTurns: number, regionMode: RegionMode = "full"): number {
  if (!Number.isFinite(baseTurns) || baseTurns <= 0) return 0;
  const ratio = regionMode === "rp" ? 36 / 168 : 72 / 168;
  return Math.max(MIN_REFORM_COOLDOWN_TURNS, Math.round(baseTurns * ratio));
}

/**
 * Scale one-party leadership cycles by region mode.
 * RP mode compresses 240t -> 96t (2 years); full mode preserves baseTurns.
 */
export function onePartyLeadershipCycleTurns(
  baseTurns: number,
  regionMode: RegionMode = "full"
): number {
  if (!Number.isFinite(baseTurns) || baseTurns <= 0) return 0;
  if (regionMode === "rp") {
    return Math.max(12, Math.round(baseTurns * (96 / 240)));
  }
  return Math.round(baseTurns);
}

export interface DriverRow {
  label: string;
  delta: number;
  detail: string;
}

export interface DriverBreakdown {
  totalDeltaPerTurn: number;
  drivers: DriverRow[];
}

export interface ConfidenceDriverBreakdownInput {
  policyDelta?: number;
  purgeDelta?: number;
  popularBleedDelta?: number;
  reformNetDelta?: number;
  otherDrivers?: readonly DriverRow[];
}

/**
 * Reconciled per-turn intra-party confidence drift breakdown.
 * The sum of `drivers[].delta` always equals `totalDeltaPerTurn`.
 */
export function buildConfidenceDriverBreakdown(
  input: ConfidenceDriverBreakdownInput
): DriverBreakdown {
  const drivers: DriverRow[] = [];

  if (typeof input.policyDelta === "number" && input.policyDelta !== 0) {
    drivers.push({
      label: "Enacted policy alignment",
      delta: round2(input.policyDelta),
      detail:
        input.policyDelta > 0
          ? "Laws aligned with ruling-party priority axes."
          : "Laws conflicted with ruling-party priority axes.",
    });
  }
  if (typeof input.purgeDelta === "number" && input.purgeDelta !== 0) {
    drivers.push({
      label: "Purge backlash",
      delta: round2(input.purgeDelta),
      detail: "Unprocessed internal purges strained elite trust.",
    });
  }
  if (typeof input.popularBleedDelta === "number" && input.popularBleedDelta !== 0) {
    drivers.push({
      label: "Public mood spillover",
      delta: round2(input.popularBleedDelta),
      detail: "Low popular legitimacy leaked pressure into the ruling party.",
    });
  }
  if (typeof input.reformNetDelta === "number" && input.reformNetDelta !== 0) {
    drivers.push({
      label: "Reform concessions",
      delta: round2(input.reformNetDelta),
      detail: "Recent liberalization reforms spent intra-party confidence.",
    });
  }
  for (const extra of input.otherDrivers ?? []) {
    if (!Number.isFinite(extra.delta) || extra.delta === 0) continue;
    drivers.push({
      label: extra.label,
      delta: round2(extra.delta),
      detail: extra.detail,
    });
  }

  const totalDeltaPerTurn = round2(drivers.reduce((sum, row) => sum + row.delta, 0));
  return { totalDeltaPerTurn, drivers };
}

export interface LegitimacyDriverBreakdownInput {
  economyDelta?: number;
  repressionDelta?: number;
  internalRepressionDelta?: number;
  policyPopularityDelta?: number;
  electionShockDelta?: number;
  intraPartyBleedDelta?: number;
  naturalRecoveryDelta?: number;
  reformBoostDelta?: number;
  otherDrivers?: readonly DriverRow[];
}

/**
 * Reconciled per-turn popular legitimacy drift breakdown.
 * The sum of `drivers[].delta` always equals `totalDeltaPerTurn`.
 */
export function buildLegitimacyDriverBreakdown(
  input: LegitimacyDriverBreakdownInput
): DriverBreakdown {
  const drivers: DriverRow[] = [];

  if (typeof input.economyDelta === "number" && input.economyDelta !== 0) {
    drivers.push({
      label: "Economic performance",
      delta: round2(input.economyDelta),
      detail: "GDP growth, unemployment change, and inflation vs target.",
    });
  }
  if (typeof input.policyPopularityDelta === "number" && input.policyPopularityDelta !== 0) {
    drivers.push({
      label: "Popular policy reception",
      delta: round2(input.policyPopularityDelta),
      detail: "Recent enacted bills scored against public mood priorities.",
    });
  }
  if (typeof input.repressionDelta === "number" && input.repressionDelta !== 0) {
    drivers.push({
      label: "Crackdown penalties",
      delta: round2(input.repressionDelta),
      detail: "Coercive purge events eroded public approval.",
    });
  }
  if (typeof input.internalRepressionDelta === "number" && input.internalRepressionDelta !== 0) {
    drivers.push({
      label: "Internal repression",
      delta: round2(input.internalRepressionDelta),
      detail: "Suppressing shortages and grey markets carried a public cost.",
    });
  }
  if (typeof input.electionShockDelta === "number" && input.electionShockDelta !== 0) {
    drivers.push({
      label: "Election credibility shock",
      delta: round2(input.electionShockDelta),
      detail: "Heavy vote weighting triggered visible backlash on election turn.",
    });
  }
  if (typeof input.intraPartyBleedDelta === "number" && input.intraPartyBleedDelta !== 0) {
    drivers.push({
      label: "Elite fracture spillover",
      delta: round2(input.intraPartyBleedDelta),
      detail: "Severe party infighting below 30 confidence weighed on public mood.",
    });
  }
  if (typeof input.reformBoostDelta === "number" && input.reformBoostDelta !== 0) {
    drivers.push({
      label: "Active reform tailwind",
      delta: round2(input.reformBoostDelta),
      detail: "Ongoing public boost from recent liberalization actions.",
    });
  }
  if (typeof input.naturalRecoveryDelta === "number" && input.naturalRecoveryDelta !== 0) {
    drivers.push({
      label: "Baseline regression",
      delta: round2(input.naturalRecoveryDelta),
      detail: "Gradual drift back toward the long-run legitimacy baseline of 60.",
    });
  }
  for (const extra of input.otherDrivers ?? []) {
    if (!Number.isFinite(extra.delta) || extra.delta === 0) continue;
    drivers.push({
      label: extra.label,
      delta: round2(extra.delta),
      detail: extra.detail,
    });
  }

  const totalDeltaPerTurn = round2(drivers.reduce((sum, row) => sum + row.delta, 0));
  return { totalDeltaPerTurn, drivers };
}

export interface FactionChallengeEligibility {
  allowed: boolean;
  threshold: number;
  reason: string;
}

/**
 * Deterministic leadership challenge gate: no hidden RNG.
 * Ruling-party members may mount a faction challenge when confidence drops strictly below 50.
 */
export function canTriggerFactionLeadershipChallenge(
  confidence: number,
  isRulingPartyMember: boolean
): FactionChallengeEligibility {
  const threshold = FACTION_CHALLENGE_CONFIDENCE_THRESHOLD;
  if (!isRulingPartyMember) {
    return {
      allowed: false,
      threshold,
      reason: "Only ruling-party members can initiate an internal faction leadership challenge.",
    };
  }
  if (!Number.isFinite(confidence)) {
    return {
      allowed: false,
      threshold,
      reason: "Leader confidence data is unavailable.",
    };
  }
  if (confidence < threshold) {
    return {
      allowed: true,
      threshold,
      reason: `Confidence is ${round2(confidence)}, below the ${threshold} threshold. A faction leadership challenge is unlocked.`,
    };
  }
  return {
    allowed: false,
    threshold,
    reason: `Confidence is ${round2(confidence)}. A faction challenge unlocks strictly below ${threshold}.`,
  };
}

export interface ReformActionBaseSpec {
  id: OnePartyReformActionId;
  label: string;
  intraPartyCost: number;
  legitimacyGain: number;
  baseCooldownTurns: number;
  boostPerTurn?: number;
  boostDurationTurns?: number;
  oneTime?: boolean;
  summary: string;
}

export const REFORM_ACTION_BASE_SPEC: Record<OnePartyReformActionId, ReformActionBaseSpec> = {
  legalizeParty: {
    id: "legalizeParty",
    label: "Legalize banned party",
    intraPartyCost: -6,
    legitimacyGain: 8,
    baseCooldownTurns: 168,
    boostPerTurn: 0.2,
    boostDurationTurns: 120,
    summary: "Restores one banned party to approved status with a per-party cooldown.",
  },
  reduceVoteMultipliers: {
    id: "reduceVoteMultipliers",
    label: "Reduce vote multipliers",
    intraPartyCost: -4,
    legitimacyGain: 4,
    baseCooldownTurns: 240,
    boostPerTurn: 0.15,
    boostDurationTurns: 96,
    summary: "Steps ruling-party vote weight down one tier toward equal 1.0x weighting.",
  },
  holdHonestByElection: {
    id: "holdHonestByElection",
    label: "Honest by-election",
    intraPartyCost: -3,
    legitimacyGain: 5,
    baseCooldownTurns: 96,
    summary: "Runs the next scheduled by-election under equal 1.0x vote rules.",
  },
  anticorruptionPurge: {
    id: "anticorruptionPurge",
    label: "Anti-corruption purge",
    intraPartyCost: -2,
    legitimacyGain: 3,
    baseCooldownTurns: 72,
    summary: "Targeted discipline action that raises public trust without crackdown backlash.",
  },
  constitutionalAmendment: {
    id: "constitutionalAmendment",
    label: "Constitutional amendment",
    intraPartyCost: -8,
    legitimacyGain: 12,
    baseCooldownTurns: 0,
    boostPerTurn: 0.3,
    boostDurationTurns: 240,
    oneTime: true,
    summary: "One-time reform lowering future renewal confidence bumps from +5 to +2.",
  },
};

export interface ReformActionPreview {
  intraPartyCost: number;
  legitimacyGain: number;
  cooldownTurns: number;
  newConfidence: number;
  newLegitimacy: number;
}

/**
 * Exact pre-click preview of a reform action's cost, legitimacy gain, cooldown,
 * and resulting scalars.
 */
export function previewReformAction(
  actionId: OnePartyReformActionId,
  currentConfidence: number,
  currentLegitimacy: number,
  hasDiscount: boolean,
  regionMode: RegionMode = "full"
): ReformActionPreview {
  const spec = REFORM_ACTION_BASE_SPEC[actionId];
  const intraPartyCost = hasDiscount ? Math.round(spec.intraPartyCost * 0.5) : spec.intraPartyCost;
  const legitimacyGain = spec.legitimacyGain;
  const cooldownTurns = spec.oneTime ? 0 : reformCooldownTurns(spec.baseCooldownTurns, regionMode);
  const newConfidence = round2(
    clamp(currentConfidence + intraPartyCost, MIN_CONFIDENCE, MAX_CONFIDENCE)
  );
  const newLegitimacy = round2(
    clamp(currentLegitimacy + legitimacyGain, MIN_LEGITIMACY, MAX_LEGITIMACY)
  );

  return {
    intraPartyCost,
    legitimacyGain,
    cooldownTurns,
    newConfidence,
    newLegitimacy,
  };
}
