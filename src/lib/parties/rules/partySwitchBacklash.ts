/**
 * Pure party-switching and identity-drift backlash rules (S#304).
 * Portable: no database, clock, rng, env, or network access.
 */

export interface IdeologyCoords {
  economicPosition: number;
  socialPosition: number;
}

export interface PartySwitchBacklash {
  favorabilityDelta: number;
  infamyDelta: number;
  politicalInfluenceDelta: number;
  ideologicalDistance: number;
  reason: "exempt" | "adjacent_switch" | "crossing_aisle" | "officeholder_defection";
}

function clampCoord(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(-5, Math.min(5, value));
}

export function ideologicalDistance(
  from: IdeologyCoords | null | undefined,
  to: IdeologyCoords | null | undefined
): number {
  if (!from || !to) return 0;
  const dx = clampCoord(to.economicPosition) - clampCoord(from.economicPosition);
  const dy = clampCoord(to.socialPosition) - clampCoord(from.socialPosition);
  return Math.round(Math.hypot(dx, dy) * 100) / 100;
}

/**
 * Computes bounded favorability, infamy, and political-influence penalties when
 * a character switches between two distinct parties. Joining from Independent,
 * spending the post-reset free move, or staff-override moves incur no penalty.
 */
export function computePartySwitchBacklash(input: {
  oldPartyId: string | null | undefined;
  newPartyId: string;
  oldPartyPos?: IdeologyCoords | null;
  newPartyPos?: IdeologyCoords | null;
  holdsOffice: boolean;
  consumeFreePartyMove?: boolean;
  isStaffOverride?: boolean;
}): PartySwitchBacklash {
  const { oldPartyId, newPartyId, holdsOffice, consumeFreePartyMove, isStaffOverride } = input;
  if (
    !oldPartyId ||
    oldPartyId === "independent" ||
    oldPartyId === newPartyId ||
    consumeFreePartyMove ||
    isStaffOverride
  ) {
    return {
      favorabilityDelta: 0,
      infamyDelta: 0,
      politicalInfluenceDelta: 0,
      ideologicalDistance: 0,
      reason: "exempt",
    };
  }

  const dist = ideologicalDistance(input.oldPartyPos, input.newPartyPos);
  const norm = Math.min(1, dist / 10);
  const favorabilityDelta = -Math.round((1.5 + norm * 4.5 + (holdsOffice ? 2 : 0)) * 10) / 10;
  const infamyDelta = Math.round((0.5 + norm * 2.5 + (holdsOffice ? 1.5 : 0)) * 10) / 10;
  const politicalInfluenceDelta = -Math.round((1 + norm * 3) * 10) / 10;

  const reason: PartySwitchBacklash["reason"] = holdsOffice
    ? "officeholder_defection"
    : dist >= 4
      ? "crossing_aisle"
      : "adjacent_switch";

  return {
    favorabilityDelta,
    infamyDelta,
    politicalInfluenceDelta,
    ideologicalDistance: dist,
    reason,
  };
}
