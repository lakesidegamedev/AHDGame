import type { ObjectId } from "mongodb";

export interface RoleSelectableCharacter {
  _id: ObjectId;
  createdAt?: Date | string | null;
}

function createdAtMs(value: Date | string | null | undefined): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  }
  if (typeof value === "string" && value) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : Number.POSITIVE_INFINITY;
  }
  return Number.POSITIVE_INFINITY;
}

/** Sort a user's active characters oldest-first with deterministic ObjectId tie-breaking. */
export function sortCharactersByCreation<T extends RoleSelectableCharacter>(
  characters: readonly T[]
): T[] {
  return [...characters].sort((a, b) => {
    const diff = createdAtMs(a.createdAt) - createdAtMs(b.createdAt);
    if (diff !== 0) return diff;
    const idA = a._id.toString();
    const idB = b._id.toString();
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}

/**
 * Pick the single character that drives Discord auto-role sync for a user.
 * Honors `preferredCharacterId` when it matches one of the user's active
 * characters; otherwise defaults deterministically to the first (oldest) profile.
 */
export function selectDiscordRoleCharacter<T extends RoleSelectableCharacter>(
  characters: readonly T[],
  preferredCharacterId?: ObjectId | string | null
): T | null {
  if (characters.length === 0) return null;
  if (preferredCharacterId) {
    const target = preferredCharacterId.toString();
    const preferred = characters.find((character) => character._id.toString() === target);
    if (preferred) return preferred;
  }
  return sortCharactersByCreation(characters)[0] ?? null;
}
