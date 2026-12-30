/**
 * Post-rejection sovereignty crisis state machine rules.
 * Replaces silent referendum cancellation when a player-held government faces
 * a failed consent bill or deadlocked exit negotiation. Pure.
 */
export type NationalCrisisChoice =
  | "return_to_talks"
  | "special_autonomy_settlement"
  | "funding_freeze_pressure"
  | "constitutional_court_referral"
  | "authorize_confirming_ballot";

export type RegionalCrisisChoice =
  | "return_to_talks"
  | "accept_autonomy_settlement"
  | "tax_withholding_protest"
  | "unilateral_declaration_vote"
  | "call_general_strike_appeal";

export type CrisisResponseChoice = NationalCrisisChoice | RegionalCrisisChoice;

export interface SovereigntyCrisisState {
  trigger: "consent_bill_rejected" | "negotiation_deadlock";
  openedTurn: number;
  deadlineTurn: number;
  escalationLevel: number;
  nationalChoice?: NationalCrisisChoice;
  regionalChoice?: RegionalCrisisChoice;
  responses: Array<{
    side: "national" | "regional";
    choice: CrisisResponseChoice;
    turn: number;
    actorCharacterId: string | null;
  }>;
  resolvedOutcome?: CrisisOutcomeKind;
}

export type CrisisOutcomeKind =
  "reopen_negotiation" | "autonomy_settlement" | "confirming_ballot" | "escalated" | "pending";

export const SOVEREIGNTY_CRISIS_WINDOW_TURNS = 24;
export const SOVEREIGNTY_CRISIS_SETTLED_COOLDOWN = 192;

export function isNationalCrisisChoice(value: unknown): value is NationalCrisisChoice {
  return (
    value === "return_to_talks" ||
    value === "special_autonomy_settlement" ||
    value === "funding_freeze_pressure" ||
    value === "constitutional_court_referral" ||
    value === "authorize_confirming_ballot"
  );
}

export function isRegionalCrisisChoice(value: unknown): value is RegionalCrisisChoice {
  return (
    value === "return_to_talks" ||
    value === "accept_autonomy_settlement" ||
    value === "tax_withholding_protest" ||
    value === "unilateral_declaration_vote" ||
    value === "call_general_strike_appeal"
  );
}

const MAX_AUTOMATED_ROUNDS = 5;

/** A government run by the game looks for the way out that matches the other side. */
export function automatedCrisisChoice(
  side: "national" | "regional",
  crisis: Pick<SovereigntyCrisisState, "escalationLevel" | "nationalChoice" | "regionalChoice">,
  rounds: number
): CrisisResponseChoice {
  if (side === "national") {
    if (crisis.regionalChoice === "accept_autonomy_settlement")
      return "special_autonomy_settlement";
    // Parliament has turned the deal down often enough that more talks will not help.
    if (rounds > MAX_AUTOMATED_ROUNDS) return "special_autonomy_settlement";
    return crisis.escalationLevel >= 70 ? "authorize_confirming_ballot" : "return_to_talks";
  }
  return crisis.nationalChoice === "special_autonomy_settlement"
    ? "accept_autonomy_settlement"
    : "return_to_talks";
}

export interface CrisisPairResolution {
  outcome: CrisisOutcomeKind;
  nextEscalation: number;
  desireDelta: number;
  bondSpreadBps: number;
  regionalApprovalDelta: number;
  triggersCrisisV2: boolean;
  summary: string;
}

export function resolveCrisisPair(args: {
  nationalChoice?: NationalCrisisChoice;
  regionalChoice?: RegionalCrisisChoice;
  currentEscalation: number;
}): CrisisPairResolution {
  const esc = Math.max(0, Math.min(100, args.currentEscalation));
  const nat = args.nationalChoice;
  const reg = args.regionalChoice;
  if (!nat || !reg) {
    return {
      outcome: "pending",
      nextEscalation: esc,
      desireDelta: 0,
      bondSpreadBps: 0,
      regionalApprovalDelta: 0,
      triggersCrisisV2: false,
      summary: "Awaiting response from the other government.",
    };
  }

  if (nat === "return_to_talks" && reg === "return_to_talks") {
    return {
      outcome: "reopen_negotiation",
      nextEscalation: Math.max(0, esc - 15),
      desireDelta: -2,
      bondSpreadBps: -10,
      regionalApprovalDelta: 2,
      triggersCrisisV2: false,
      summary: "Both governments agreed to reopen exit negotiations with a fresh 24-turn clock.",
    };
  }

  if (nat === "special_autonomy_settlement" && reg === "accept_autonomy_settlement") {
    return {
      outcome: "autonomy_settlement",
      nextEscalation: Math.max(0, esc - 35),
      desireDelta: -25,
      bondSpreadBps: -25,
      regionalApprovalDelta: 6,
      triggersCrisisV2: false,
      summary: "A special autonomy compact resolved the standoff and lowered separation desire.",
    };
  }

  if (nat === "authorize_confirming_ballot") {
    return {
      outcome: "confirming_ballot",
      nextEscalation: Math.max(0, esc - 20),
      desireDelta: 0,
      bondSpreadBps: 15,
      regionalApprovalDelta: 3,
      triggersCrisisV2: false,
      summary: "A confirmatory ballot was authorized on the disputed terms.",
    };
  }

  const natHard =
    nat === "funding_freeze_pressure" ? 25 : nat === "constitutional_court_referral" ? 10 : 0;
  const regHard =
    reg === "unilateral_declaration_vote"
      ? 30
      : reg === "tax_withholding_protest"
        ? 22
        : reg === "call_general_strike_appeal"
          ? 18
          : 0;
  const nextEscalation = Math.min(100, esc + natHard + regHard);
  const triggersCrisisV2 = nextEscalation >= 85;
  return {
    outcome: "escalated",
    nextEscalation,
    desireDelta: Math.min(15, Math.round((natHard + regHard) / 4)),
    bondSpreadBps: Math.min(150, (natHard + regHard) * 2),
    regionalApprovalDelta: -Math.min(10, Math.round((natHard + regHard) / 6)),
    triggersCrisisV2,
    summary: triggersCrisisV2
      ? "Constitutional standoff escalated into a full national sovereignty crisis."
      : "Unresolved standoff raised tensions, borrowing spreads, and separation desire.",
  };
}
