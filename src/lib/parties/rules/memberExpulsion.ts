import {
  PARTY_PURGE_ENABLED,
  PURGE_CHAIR_INFAMY_COST_BASE,
  PURGE_CHAIR_INFAMY_ESCALATION,
  PURGE_CHAIR_INFAMY_MAX,
  PURGE_COOLDOWN_TURNS,
} from "@/lib/constants/partyActions";

/**
 * Resolves whether Chair instant purge is enabled for this world. An explicit
 * boolean on `gameState.partyPurgeEnabled` wins; otherwise falls back to
 * `PARTY_PURGE_ENABLED`.
 */
export function resolvePartyPurgeEnabled(
  gameState: { partyPurgeEnabled?: boolean } | null | undefined
): boolean {
  if (typeof gameState?.partyPurgeEnabled === "boolean") {
    return gameState.partyPurgeEnabled;
  }
  return PARTY_PURGE_ENABLED;
}

/** Maximum character length for an optional expulsion reason shown to members and the expelled player. */
export const EXPULSION_REASON_MAX_LENGTH = 200;

export type ExpelEligibilityCode = "self" | "not_member" | "leadership" | "committee";

export type ExpelEligibilityResult =
  { ok: true } | { ok: false; code: ExpelEligibilityCode; error: string };

export interface ExpelMemberCheckInput {
  partyId: string;
  partyCountryId: string;
  chairId: string | null;
  viceChairId: string | null;
  treasurerId: string | null;
  committeeIds: readonly string[];
  targetId: string;
  targetPartyId: string | null | undefined;
  targetCountryId: string | null | undefined;
  actorId?: string | null;
}

/**
 * Pure eligibility rule for expelling a member from a party (via Chair purge
 * or National Committee vote). Regular members (including Campaigners) are
 * eligible; leadership and seated National Committee members must be removed
 * from office first.
 */
export function canExpelMember(input: ExpelMemberCheckInput): ExpelEligibilityResult {
  if (input.actorId && input.targetId === input.actorId) {
    return {
      ok: false,
      code: "self",
      error: "You cannot expel yourself from the party.",
    };
  }

  if (
    input.targetPartyId !== input.partyId ||
    (input.targetCountryId ?? "US") !== input.partyCountryId
  ) {
    return {
      ok: false,
      code: "not_member",
      error: "That character is not a member of this party.",
    };
  }

  if (
    input.targetId === input.chairId ||
    input.targetId === input.viceChairId ||
    input.targetId === input.treasurerId
  ) {
    return {
      ok: false,
      code: "leadership",
      error: "Leadership roles cannot be expelled directly. Remove them from office first.",
    };
  }

  if (input.committeeIds.includes(input.targetId)) {
    return {
      ok: false,
      code: "committee",
      error:
        "National committee members cannot be expelled during their term. Remove them from the committee first.",
    };
  }

  return { ok: true };
}

export interface IdLikeEntry {
  characterId: string | { toString(): string };
}

/** Returns the permanent ban entry for a character on a party, if present. */
export function findExpelledMemberEntry<T extends IdLikeEntry>(
  expelledMembers: readonly T[] | undefined,
  characterId: string | { toString(): string }
): T | undefined {
  if (!expelledMembers || expelledMembers.length === 0) return undefined;
  const target = String(characterId);
  return expelledMembers.find((entry) => String(entry.characterId) === target);
}

/** True when the character has an active permanent ban from rejoining this party. */
export function isPermanentlyBannedFromParty(
  expelledMembers: readonly IdLikeEntry[] | undefined,
  characterId: string | { toString(): string }
): boolean {
  return findExpelledMemberEntry(expelledMembers, characterId) !== undefined;
}

/** Trim and normalize an optional expulsion reason; returns undefined when blank. */
export function normalizeExpulsionReason(raw: string | null | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, EXPULSION_REASON_MAX_LENGTH);
}

export interface ChairPurgeCostInput {
  currentTurn: number;
  lastPurgeAtTurn?: number;
  purgeCount?: number;
  targetPartyInfluence?: number;
}

export interface ChairPurgeCostResult {
  cooldownActive: boolean;
  turnsRemaining: number;
  influenceCost: number;
  infamyCost: number;
  nextPurgeCount: number;
}

/**
 * Pure cost and cooldown calculation for a Chair-initiated instant purge.
 * Shared between the purge API route and the Chair Office modal preview.
 */
export function computeChairPurgeCosts(input: ChairPurgeCostInput): ChairPurgeCostResult {
  const { currentTurn, lastPurgeAtTurn, targetPartyInfluence } = input;
  const elapsed = lastPurgeAtTurn !== undefined ? currentTurn - lastPurgeAtTurn : Infinity;
  const cooldownActive = lastPurgeAtTurn !== undefined && elapsed < PURGE_COOLDOWN_TURNS;
  const turnsRemaining = cooldownActive ? Math.max(0, PURGE_COOLDOWN_TURNS - elapsed) : 0;

  const influenceCost = Math.floor(Math.max(0, targetPartyInfluence ?? 0) / 2);

  // Escalating infamy resets once the party cooldown window has elapsed.
  const effectivePurgeCount =
    lastPurgeAtTurn !== undefined && elapsed >= PURGE_COOLDOWN_TURNS
      ? 0
      : Math.max(0, input.purgeCount ?? 0);
  const infamyCost = Math.min(
    PURGE_CHAIR_INFAMY_MAX,
    Math.floor(
      PURGE_CHAIR_INFAMY_COST_BASE * Math.pow(PURGE_CHAIR_INFAMY_ESCALATION, effectivePurgeCount)
    )
  );

  return {
    cooldownActive,
    turnsRemaining,
    influenceCost,
    infamyCost,
    nextPurgeCount: effectivePurgeCount + 1,
  };
}
