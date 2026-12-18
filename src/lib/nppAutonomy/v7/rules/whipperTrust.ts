import type { NPP, NppMemoryEvent } from "@/lib/db/types/npp";
import { memoryAffinityForActor } from "./politicalMemory";

/** Bounds on the v7 cross-pressure whip trust multiplier. */
export const V7_WHIP_TRUST_MULT_MIN = 0.45;
export const V7_WHIP_TRUST_MULT_MAX = 1.55;

/** Floor for v7 immediate whip compliance chance when ideology, district, and trust all clash. */
export const V7_WHIP_MIN_SUCCESS_CHANCE = 10;

/**
 * Ideological + district opposition threshold above which a forced hard-whip
 * flip leaves a `hard_whip_strain` memory event on the NPP.
 */
export const HARD_WHIP_STRAIN_OPPOSITION_THRESHOLD = 40;

export interface WhipTrustInput {
  npp: Pick<NPP, "party" | "personality" | "politicalMemory">;
  whipDirection: "for" | "against";
  /** Signed ideology force from cross-pressure (-100..+100; positive = FOR). */
  ideologyForce: number;
  /** Signed district force from cross-pressure (-100..+100; positive = FOR). */
  districtForce: number;
  /** Player relationship score with the whipping character (-100..+100), or null if NPP/unknown. */
  whipperRelationshipScore: number | null;
  /** Character ID of the person who issued the whip, if any. */
  whipperCharacterId: string | null;
  /** Current game turn for read-time memory decay. */
  currentTurn: number;
  /** Optional wing ideological distance from party median (0..10). */
  wingDivergence?: number;
}

export interface WhipTrustResult {
  /** Multiplier on cross-pressure whip force in [0.45, 1.55]. Neutral = 1.0. */
  crossPressureTrustMultiplier: number;
  /** Additive percentage-point adjustment to immediate whip roll [-35, +22]. */
  immediateWhipAdjustment: number;
  /** Signed opposition to the whip direction (>0 means ideology+district oppose the whip). */
  ideologyDistrictClash: number;
  /** Combined personal + party trust score used for diagnostics/UI. */
  personalTrustScore: number;
  /** Short human-readable explanation for UI forecasts. */
  reason: string | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Compute how personal trust in the whipper, party memory, and ideological/district
 * clash alter an NPP's willingness to obey a party whip (NPP engine 7).
 *
 * Example: a right-wing Southern Democrat whipped FOR a left-wing bill has a large
 * positive `ideologyDistrictClash` (ideology and home district both pull AGAINST),
 * so they resist the whip by default. If they strongly like/trust the person
 * whipping or hold strong positive party memory, personal trust can pull them
 * across on a close bill. If the whipper previously burned them or repeatedly
 * forced hard whips against their district, they defy the whip.
 */
export function computeWhipTrustContext(input: WhipTrustInput): WhipTrustResult {
  const whipSign = input.whipDirection === "for" ? 1 : -1;
  // Positive clash means ideology + district push OPPOSITE the whip direction.
  const alignedPull = (input.ideologyForce + input.districtForce) * whipSign;
  const ideologyDistrictClash = Math.max(0, -alignedPull);

  const relScore =
    typeof input.whipperRelationshipScore === "number" &&
    Number.isFinite(input.whipperRelationshipScore)
      ? clamp(input.whipperRelationshipScore, -100, 100)
      : 0;
  const whipperMemory = memoryAffinityForActor(
    input.npp.politicalMemory,
    "character",
    input.whipperCharacterId,
    input.currentTurn
  );
  const partyMemory = memoryAffinityForActor(
    input.npp.politicalMemory,
    "party",
    input.npp.party,
    input.currentTurn
  );

  // Personal + party trust bounded to [-100, +100]. Relationship alone caps at
  // +25% of trust impact so meeting-spam alone cannot erase deep ideological clash.
  const relationshipTerm = relScore * 0.35;
  const memoryTerm = whipperMemory * 0.9 + partyMemory * 0.5;
  const personalTrustScore = Math.round(clamp(relationshipTerm + memoryTerm, -100, 100));

  // Cross-pressure whip multiplier: trust boosts or undercuts whip pull;
  // strong ideological+district clash slightly dampens whip effectiveness unless
  // personal trust offsets it.
  const trustDelta = personalTrustScore / 200; // [-0.50, +0.50]
  const clashDamp =
    ideologyDistrictClash > 50 ? Math.min(0.2, (ideologyDistrictClash - 50) / 400) : 0;
  const crossPressureTrustMultiplier =
    Math.round(
      clamp(1 + trustDelta - clashDamp, V7_WHIP_TRUST_MULT_MIN, V7_WHIP_TRUST_MULT_MAX) * 100
    ) / 100;

  // Immediate whip compliance adjustment (percentage points):
  // - Steep ideology + district clash against the whip pulls compliance down sharply.
  // - Wing divergence adds modest extra friction when the party whips against a faction wing.
  // - Personal relationship and positive memory with the whipper/party pull compliance back up.
  const clashPenalty =
    ideologyDistrictClash >= 25 ? Math.min(34, Math.round((ideologyDistrictClash - 20) * 0.28)) : 0;
  const wingPenalty =
    (input.wingDivergence ?? 0) >= 1.5 && ideologyDistrictClash >= 25
      ? Math.min(8, Math.round(((input.wingDivergence ?? 0) - 1.5) * 3))
      : 0;
  const trustBonus = Math.round(clamp(personalTrustScore * 0.28, -22, 22));
  const immediateWhipAdjustment = clamp(trustBonus - clashPenalty - wingPenalty, -42, 22);

  let reason: string | null = null;
  if (ideologyDistrictClash >= 50 && personalTrustScore >= 20) {
    reason = "Strong ideological clash with the whip, softened by personal trust in leadership";
  } else if (ideologyDistrictClash >= 50) {
    reason = "Bill clashes sharply with ideology and home state, weakening party whip";
  } else if (personalTrustScore >= 25) {
    reason = "Personal trust in the whip strengthens party discipline";
  } else if (personalTrustScore <= -20) {
    reason = "Past grievances with leadership weaken party whip compliance";
  }

  return {
    crossPressureTrustMultiplier,
    immediateWhipAdjustment,
    ideologyDistrictClash,
    personalTrustScore,
    reason,
  };
}

/**
 * True when a hard whip successfully pulled an NPP into voting against a strong
 * combined ideology + district conviction, justifying a `hard_whip_strain` memory event.
 */
export function shouldRecordHardWhipStrain(input: {
  mode: "soft" | "hard";
  whipDirection: "for" | "against";
  ideologyForce: number;
  districtForce: number;
  resolvedVote: "for" | "against" | "abstain";
}): boolean {
  if (input.mode !== "hard") return false;
  if (input.resolvedVote !== input.whipDirection) return false;
  const whipSign = input.whipDirection === "for" ? 1 : -1;
  const opposition = -(input.ideologyForce + input.districtForce) * whipSign;
  return opposition >= HARD_WHIP_STRAIN_OPPOSITION_THRESHOLD;
}

/** Helper to construct a `hard_whip_strain` event for the whipper or party. */
export function buildHardWhipStrainEvent(args: {
  whipperCharacterId: string | null;
  partyId: string;
  billTitle: string;
  turn: number;
}): NppMemoryEvent {
  const shortTitle = args.billTitle.trim().slice(0, 60) || "a contentious bill";
  if (args.whipperCharacterId) {
    return {
      kind: "hard_whip_strain",
      actorKind: "character",
      actorId: args.whipperCharacterId,
      weight: -8,
      turn: args.turn,
      summary: `Hard-whipped against home district and convictions on ${shortTitle}`,
    };
  }
  return {
    kind: "hard_whip_strain",
    actorKind: "party",
    actorId: args.partyId,
    weight: -8,
    turn: args.turn,
    summary: `Hard-whipped by party against convictions on ${shortTitle}`,
  };
}
