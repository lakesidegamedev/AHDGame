import type { EvilKeirAggression, EvilKeirConfig } from "@/lib/db/types/gameState";

export const ANTAGONIST_ACTION_KINDS = [
  "vote_org_yes",
  "vote_org_no",
  "propose_fta",
  "propose_sanctions",
  "propose_aid",
  "endorse_country",
  "condemn_country",
  "raise_tariff",
  "lower_tariff",
  "impose_embargo",
  "lift_embargo",
  "support_war",
  "join_war",
  "conduct_war",
  "seek_peace",
  "cyber_op",
  "crisis_lever",
  "peace_offer_create",
  "peace_offer_accept",
  "peace_offer_reject",
  "peace_offer_counter",
  "state_announcement",
  "wire_communique",
  "send_diplomatic_thread",
  "respond_diplomatic_thread",
  "propose_lend_lease",
  "impose_secondary_sanction",
  "attach_vote_speech",
  "propose_org_amendment",
  "org_enforcement_action",
  "host_org_summit",
  "nationalize_foreign_asset",
  "set_legislative_agenda",
  "sponsor_european_treaty",
  "set_strategic_goal",
  "send_diplomatic_note",
  "nuclear_strike",
  "no_action",
] as const;

export type AntagonistActionKind = (typeof ANTAGONIST_ACTION_KINDS)[number];

export const ANTAGONIST_ROLLING_WINDOW_TURNS = 24;

export interface AggressionProfileRule {
  capFactor: number;
  cooldownFactor: number;
  warMinReadiness: number;
  warMaxDebtToGdp: number;
  warMinApproval: number;
}

export const AGGRESSION_PROFILE_RULES: Readonly<Record<EvilKeirAggression, AggressionProfileRule>> =
  Object.freeze({
    cautious: {
      capFactor: 0.75,
      cooldownFactor: 1.5,
      warMinReadiness: 65,
      warMaxDebtToGdp: 100,
      warMinApproval: 50,
    },
    opportunistic: {
      capFactor: 1.0,
      cooldownFactor: 1.0,
      warMinReadiness: 55,
      warMaxDebtToGdp: 120,
      warMinApproval: 40,
    },
    hawkish: {
      capFactor: 1.25,
      cooldownFactor: 0.75,
      warMinReadiness: 45,
      warMaxDebtToGdp: 140,
      warMinApproval: 30,
    },
  });

const BASE_COOLDOWN_TURNS: Readonly<Record<AntagonistActionKind, number>> = Object.freeze({
  vote_org_yes: 0,
  vote_org_no: 0,
  peace_offer_accept: 0,
  peace_offer_reject: 0,
  no_action: 0,
  raise_tariff: 12,
  lower_tariff: 12,
  impose_embargo: 12,
  lift_embargo: 12,
  cyber_op: 12,
  join_war: 6,
  conduct_war: 6,
  support_war: 6,
  propose_fta: 6,
  propose_sanctions: 6,
  propose_aid: 6,
  endorse_country: 6,
  condemn_country: 6,
  seek_peace: 24,
  peace_offer_create: 6,
  peace_offer_counter: 6,
  crisis_lever: 4,
  state_announcement: 4,
  wire_communique: 4,
  send_diplomatic_thread: 4,
  respond_diplomatic_thread: 0,
  propose_lend_lease: 12,
  impose_secondary_sanction: 12,
  attach_vote_speech: 0,
  propose_org_amendment: 4,
  org_enforcement_action: 6,
  host_org_summit: 12,
  nationalize_foreign_asset: 24,
  set_legislative_agenda: 6,
  sponsor_european_treaty: 12,
  set_strategic_goal: 2,
  send_diplomatic_note: 2,
  nuclear_strike: 48,
});

/** Active war/crisis actions stay exempt from the diplomacy cap so notes cannot starve them. */
const CAP_EXEMPT_ACTIONS: ReadonlySet<AntagonistActionKind> = new Set([
  "conduct_war",
  "crisis_lever",
]);

const WAR_ESCALATION_ACTIONS: ReadonlySet<AntagonistActionKind> = new Set([
  "join_war",
  "conduct_war",
  "support_war",
]);

function actionCooldownFamily(kind: string): string | null {
  if (
    kind === "vote_org_yes" ||
    kind === "vote_org_no" ||
    kind === "peace_offer_accept" ||
    kind === "peace_offer_reject" ||
    kind === "respond_diplomatic_thread" ||
    kind === "attach_vote_speech" ||
    kind === "no_action"
  ) {
    return null;
  }
  if (kind === "raise_tariff" || kind === "lower_tariff") return "tariff";
  if (kind === "impose_embargo" || kind === "lift_embargo") return "embargo";
  if (kind === "propose_aid" || kind === "support_war") return "aid";
  if (kind === "endorse_country" || kind === "condemn_country") return "statement";
  if (kind === "seek_peace" || kind === "peace_offer_create" || kind === "peace_offer_counter") {
    return "peace_offer";
  }
  if (kind === "state_announcement" || kind === "wire_communique") return "communique";
  if (kind === "set_legislative_agenda") return "agenda";
  if (kind === "set_strategic_goal") return "strategic_goal";
  if (kind === "send_diplomatic_note") return "diplomatic_note";
  return kind;
}

export interface AntagonistDecisionHistoryEntry {
  turn: number;
  actionKind: string;
  targetCountryId?: string;
  conflictId?: string;
  organizationId?: string;
  acted: boolean;
  source?: string;
}

export interface AntagonistGuardrailInput {
  config: EvilKeirConfig;
  currentTurn: number;
  actionKind: AntagonistActionKind;
  targetCountryId?: string;
  conflictId?: string;
  organizationId?: string;
  recentDecisions: readonly AntagonistDecisionHistoryEntry[];
  militaryReadiness?: number;
  debtToGdpRatio?: number;
  approvalRating?: number;
  isNuclearAction?: boolean;
  /** Active embargo or living-conflict tension pressure around this country. */
  pressureActive?: boolean;
  /** Alias for pressureActive kept for external callers. */
  hasEmbargoOrTensionPressure?: boolean;
}

export type AntagonistGuardrailBlockReason =
  | "nuclear_lockout"
  | "nuclear_disallowed_by_bridge"
  | "daily_action_cap_reached"
  | "action_cooldown_active"
  | "war_readiness_below_threshold"
  | "war_debt_above_threshold"
  | "war_approval_below_threshold"
  | "nationalization_requires_aggression_or_pressure";

export interface AntagonistGuardrailResult {
  allowed: boolean;
  reason?: AntagonistGuardrailBlockReason;
  effectiveCap: number;
  usedInWindow: number;
  remainingActionsInWindow: number;
  cooldownRemainingTurns: number;
}

/** Scales the configured daily action cap by the country's aggression profile. */
export function effectiveDailyActionCap(config: EvilKeirConfig): number {
  const profile = AGGRESSION_PROFILE_RULES[config.aggression];
  const scaled = Math.round(config.dailyActionCap * profile.capFactor);
  return Math.min(24, Math.max(1, scaled));
}

/** Computes escalation cooldown turns for an action kind under an aggression profile. */
export function cooldownTurnsForAction(
  actionKind: AntagonistActionKind,
  aggression: EvilKeirAggression
): number {
  const base = BASE_COOLDOWN_TURNS[actionKind];
  if (base <= 0) return 0;
  const profile = AGGRESSION_PROFILE_RULES[aggression];
  return Math.max(1, Math.round(base * profile.cooldownFactor));
}

/** Counts acted Evil Keir actions in the rolling 24-turn window ending on currentTurn. */
export function countActionsInRollingWindow(
  recentDecisions: readonly AntagonistDecisionHistoryEntry[],
  currentTurn: number
): number {
  const windowStart = currentTurn - ANTAGONIST_ROLLING_WINDOW_TURNS + 1;
  let used = 0;
  for (const decision of recentDecisions) {
    if (decision.source !== "evil-keir") continue;
    if (!decision.acted) continue;
    if (decision.actionKind === "no_action") continue;
    if (decision.turn >= windowStart && decision.turn <= currentTurn) {
      used += 1;
    }
  }
  return used;
}

/** Evaluates rolling caps, cooldowns, war thresholds, and nuclear locks before execution. */
export function evaluateAntagonistGuardrails(
  input: AntagonistGuardrailInput
): AntagonistGuardrailResult {
  const effectiveCap = effectiveDailyActionCap(input.config);
  const usedInWindow = countActionsInRollingWindow(input.recentDecisions, input.currentTurn);
  const remainingActionsInWindow = Math.max(0, effectiveCap - usedInWindow);

  if (input.actionKind === "no_action") {
    return {
      allowed: true,
      effectiveCap,
      usedInWindow,
      remainingActionsInWindow,
      cooldownRemainingTurns: 0,
    };
  }

  if (input.actionKind === "nuclear_strike" || input.isNuclearAction) {
    return {
      allowed: false,
      reason:
        input.currentTurn < input.config.nukeLockoutTurn
          ? "nuclear_lockout"
          : "nuclear_disallowed_by_bridge",
      effectiveCap,
      usedInWindow,
      remainingActionsInWindow,
      cooldownRemainingTurns: Math.max(0, input.config.nukeLockoutTurn - input.currentTurn),
    };
  }

  if (usedInWindow >= effectiveCap && !CAP_EXEMPT_ACTIONS.has(input.actionKind)) {
    return {
      allowed: false,
      reason: "daily_action_cap_reached",
      effectiveCap,
      usedInWindow,
      remainingActionsInWindow: 0,
      cooldownRemainingTurns: 0,
    };
  }

  const pressureActive =
    input.pressureActive === true || input.hasEmbargoOrTensionPressure === true;
  if (
    input.actionKind === "nationalize_foreign_asset" &&
    input.config.aggression === "cautious" &&
    !pressureActive
  ) {
    return {
      allowed: false,
      reason: "nationalization_requires_aggression_or_pressure",
      effectiveCap,
      usedInWindow,
      remainingActionsInWindow,
      cooldownRemainingTurns: 0,
    };
  }

  const cooldown = cooldownTurnsForAction(input.actionKind, input.config.aggression);
  const family = actionCooldownFamily(input.actionKind);
  if (cooldown > 0 && family !== null) {
    let maxRemaining = 0;
    for (const decision of input.recentDecisions) {
      if (decision.source !== "evil-keir" || !decision.acted) continue;
      if (actionCooldownFamily(decision.actionKind) !== family) continue;
      if (decision.targetCountryId !== input.targetCountryId) continue;
      if (family !== "aid" && decision.conflictId !== input.conflictId) continue;
      if (decision.organizationId !== input.organizationId) continue;
      const elapsed = input.currentTurn - decision.turn;
      if (elapsed >= 0 && elapsed < cooldown) {
        maxRemaining = Math.max(maxRemaining, cooldown - elapsed);
      }
    }
    if (maxRemaining > 0) {
      return {
        allowed: false,
        reason: "action_cooldown_active",
        effectiveCap,
        usedInWindow,
        remainingActionsInWindow,
        cooldownRemainingTurns: maxRemaining,
      };
    }
  }

  if (WAR_ESCALATION_ACTIONS.has(input.actionKind)) {
    const profile = AGGRESSION_PROFILE_RULES[input.config.aggression];
    if (
      input.militaryReadiness === undefined ||
      input.militaryReadiness < profile.warMinReadiness
    ) {
      return {
        allowed: false,
        reason: "war_readiness_below_threshold",
        effectiveCap,
        usedInWindow,
        remainingActionsInWindow,
        cooldownRemainingTurns: 0,
      };
    }
    if (input.debtToGdpRatio === undefined || input.debtToGdpRatio > profile.warMaxDebtToGdp) {
      return {
        allowed: false,
        reason: "war_debt_above_threshold",
        effectiveCap,
        usedInWindow,
        remainingActionsInWindow,
        cooldownRemainingTurns: 0,
      };
    }
    if (input.approvalRating === undefined || input.approvalRating < profile.warMinApproval) {
      return {
        allowed: false,
        reason: "war_approval_below_threshold",
        effectiveCap,
        usedInWindow,
        remainingActionsInWindow,
        cooldownRemainingTurns: 0,
      };
    }
  }

  return {
    allowed: true,
    effectiveCap,
    usedInWindow,
    remainingActionsInWindow,
    cooldownRemainingTurns: 0,
  };
}
