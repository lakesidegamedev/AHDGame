import type { ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import type { CoalitionPriority } from "@/lib/db/types/coalition";

/**
 * Deterministic, rule-based caretaker chair for a party with no human chair.
 *
 * The caretaker is an NPP already sitting in the party. It never occupies
 * `party.chairId`: the chair seat stays vacant and its election keeps
 * running. It acts on live decisions (proposals, coalition invites, priority
 * votes, disband votes) and, inside a short post-election window, may start a
 * coalition with an aligned partner. It never spends money, never raises
 * proposals, and never changes a default party's identity.
 */

export type CaretakerPartySeats = Pick<
  PoliticalParty,
  | "chairId"
  | "viceChairId"
  | "treasurerId"
  | "committeeIds"
  | "interimChair"
  | "caretakerChair"
  | "isDefunct"
>;

export interface CaretakerPositions {
  economic: number;
  social: number;
}

/** Max per-axis gap for a caretaker to join a coalition or accept an invite. */
export const CARETAKER_COALITION_MAX_GAP = 2;
/** Max per-axis gap for a caretaker to vote yes on a merger. */
export const CARETAKER_MERGER_MAX_GAP = 1;
/** Turns after a national election in which a caretaker may start a coalition. */
export const CARETAKER_COALITION_WINDOW_TURNS = 24;
/** Minimum turns between caretaker-led coalition changes for one party. */
export const CARETAKER_COALITION_COOLDOWN_TURNS = 168;
/** Minimum turns a caretaker coalition must stand before any change. */
export const CARETAKER_COALITION_MIN_STAY_TURNS = 72;

/**
 * Theme axes for deterministic priority votes. Positive economic leans
 * right/free-market, positive social leans traditional. A missing entry or
 * `null` (anti-corruption) falls back to following the priority's stance.
 */
const POLICY_THEME_AXIS: Record<string, { axis: "economic" | "social"; sign: 1 | -1 } | null> = {
  economic_growth: { axis: "economic", sign: 1 },
  tax_relief: { axis: "economic", sign: 1 },
  labor_rights: { axis: "economic", sign: -1 },
  public_services: { axis: "economic", sign: -1 },
  industrial_policy: { axis: "economic", sign: -1 },
  immigration: { axis: "social", sign: 1 },
  defense: { axis: "social", sign: 1 },
  climate: { axis: "social", sign: -1 },
  civil_liberties: { axis: "social", sign: -1 },
  anti_corruption: null,
};

/**
 * True only when a caretaker is actually standing in: no chair, no vice-chair
 * (an active interim chair is seated in one of those two seats), party not
 * defunct, and a caretaker NPP recorded.
 */
export function isCaretakerChairActive(party: CaretakerPartySeats): boolean {
  if (party.isDefunct) return false;
  if (party.chairId || party.viceChairId) return false;
  return Boolean(party.caretakerChair?.nppId);
}

/** The caretaker NPP id when standing in, otherwise null. */
export function caretakerChairNppId(party: CaretakerPartySeats): ObjectId | null {
  return isCaretakerChairActive(party) ? (party.caretakerChair!.nppId ?? null) : null;
}

export interface IdeologyGap {
  economic: number;
  social: number;
}

export function ideologyGap(a: CaretakerPositions, b: CaretakerPositions): IdeologyGap {
  return {
    economic: Math.abs(a.economic - b.economic),
    social: Math.abs(a.social - b.social),
  };
}

/** Parties are aligned enough for a coalition when both axes are within the gap. */
export function isAlignedForCoalition(a: CaretakerPositions, b: CaretakerPositions): boolean {
  const gap = ideologyGap(a, b);
  return gap.economic <= CARETAKER_COALITION_MAX_GAP && gap.social <= CARETAKER_COALITION_MAX_GAP;
}

export type CaretakerInviteDecision = "accept" | "decline";

/** A caretaker joins a coalition only when the lead party is close on both axes. */
export function chooseCaretakerInviteResponse(
  party: CaretakerPositions,
  coalitionLeadParty: CaretakerPositions
): CaretakerInviteDecision {
  return isAlignedForCoalition(party, coalitionLeadParty) ? "accept" : "decline";
}

export type CaretakerProposalVote = "yes" | "no";

type ProposalRuleParty = CaretakerPositions & {
  isDefault?: boolean;
  renewalOrigin?: PoliticalParty["renewalOrigin"];
};

type ProposalRuleTarget = CaretakerPositions & {
  isDefault?: boolean;
  renewalOrigin?: PoliticalParty["renewalOrigin"];
  chairId?: ObjectId | null;
};

/**
 * Deterministic caretaker vote for a committee proposal.
 *
 * Returns null when the caretaker should leave the question to people:
 * funding/personnel/election-rule changes, default-party identity, and
 * mergers touching a renewable party.
 */
export function chooseCaretakerProposalVote(
  party: ProposalRuleParty,
  proposal: Pick<CommitteeProposal, "type" | "positionShift" | "merge">,
  nppPositions: CaretakerPositions,
  options?: { targetParty?: ProposalRuleTarget | null }
): CaretakerProposalVote | null {
  switch (proposal.type) {
    case "rename":
      return party.isDefault ? null : "yes";
    case "positionShift": {
      const shift = proposal.positionShift;
      if (!shift) return null;
      if (shift.axis !== "economic" && shift.axis !== "social") return null;
      const axis = shift.axis;
      const current = axis === "economic" ? party.economic : party.social;
      const nppStance = axis === "economic" ? nppPositions.economic : nppPositions.social;
      const next = Math.max(-5, Math.min(5, current + shift.direction));
      return Math.abs(next - nppStance) < Math.abs(current - nppStance) ? "yes" : "no";
    }
    case "merge": {
      const target = options?.targetParty;
      if (!target) return null;
      if (party.isDefault || target.isDefault) return null;
      if (party.renewalOrigin || target.renewalOrigin) return null;
      // A caretaker only merges with a party that has a human chair to carry it on.
      if (!target.chairId) return "no";
      const gap = ideologyGap(party, target);
      return gap.economic <= CARETAKER_MERGER_MAX_GAP && gap.social <= CARETAKER_MERGER_MAX_GAP
        ? "yes"
        : "no";
    }
    case "removeOfficeHolder":
    case "expelMember":
      // Caretakers never remove members or officers.
      return "no";
    default:
      // Money, campaigners, election rules, unbanning, interim-chair seat
      // filling and funding votes belong to people.
      return null;
  }
}

export type CaretakerPriorityVoteDecision = "support" | "oppose" | "abstain";

/** Vote a coalition priority by platform direction, or abstain on a tie. */
export function chooseCaretakerPriorityVote(
  party: CaretakerPositions,
  priority: Pick<CoalitionPriority, "type" | "policyThemeKey" | "stance">
): CaretakerPriorityVoteDecision {
  if (priority.type === "policy_theme" && priority.policyThemeKey) {
    const mapping = POLICY_THEME_AXIS[priority.policyThemeKey] ?? null;
    if (mapping) {
      const axisValue = mapping.axis === "economic" ? party.economic : party.social;
      if (axisValue === 0) return "abstain";
      const effectiveSign = mapping.sign * (priority.stance === "support" ? 1 : -1);
      return Math.sign(axisValue) === effectiveSign ? "support" : "oppose";
    }
  }
  // Bills, leadership goals and neutral themes follow the priority's stance.
  return priority.stance === "support" ? "support" : "oppose";
}

export interface CaretakerCoalitionPartnerCandidate extends CaretakerPositions {
  chairId?: ObjectId | null;
  viceChairId?: ObjectId | null;
}

/**
 * Pick the closest aligned, human-chaired partner for a caretaker-started
 * coalition. Returns the candidate object or null when none qualifies.
 */
export function pickCaretakerCoalitionPartner<T extends CaretakerCoalitionPartnerCandidate>(
  party: CaretakerPositions,
  candidates: readonly T[]
): T | null {
  const eligible = candidates
    .filter((candidate) => Boolean(candidate.chairId || candidate.viceChairId))
    .filter((candidate) => isAlignedForCoalition(party, candidate))
    .map((candidate) => ({ candidate, gap: ideologyGap(party, candidate) }))
    .sort((a, b) => {
      const totalA = a.gap.economic + a.gap.social;
      const totalB = b.gap.economic + b.gap.social;
      if (totalA !== totalB) return totalA - totalB;
      return a.gap.economic - b.gap.economic;
    });
  return eligible[0]?.candidate ?? null;
}

/** Whether a national election resolved recently enough to open the window. */
export function caretakerCoalitionWindowOpen(
  latestResolvedElectionTurn: number | null | undefined,
  currentTurn: number
): boolean {
  if (latestResolvedElectionTurn == null) return false;
  const elapsed = currentTurn - latestResolvedElectionTurn;
  return elapsed >= 0 && elapsed <= CARETAKER_COALITION_WINDOW_TURNS;
}

/** Whether a party's previous coalition action is far enough behind it. */
export function caretakerCoalitionCooldownElapsed(
  lastCoalitionChangeTurn: number | null | undefined,
  currentTurn: number
): boolean {
  if (lastCoalitionChangeTurn == null) return true;
  return currentTurn - lastCoalitionChangeTurn >= CARETAKER_COALITION_COOLDOWN_TURNS;
}

/**
 * Pick the policy theme that best matches a caretaker party's own platform.
 * Prefers the axis with the larger absolute position; falls back to
 * anti-corruption when the party sits at the centre on both axes.
 */
export function preferredPolicyThemeKey(party: CaretakerPositions): string {
  const ranked: Array<{ key: string; strength: number; order: number }> = [];
  Object.entries(POLICY_THEME_AXIS).forEach(([key, mapping], order) => {
    if (!mapping) return;
    const axisValue = mapping.axis === "economic" ? party.economic : party.social;
    if (axisValue * mapping.sign > 0) {
      ranked.push({ key, strength: Math.abs(axisValue), order });
    }
  });
  ranked.sort((a, b) => (b.strength !== a.strength ? b.strength - a.strength : a.order - b.order));
  return ranked[0]?.key ?? "anti_corruption";
}
