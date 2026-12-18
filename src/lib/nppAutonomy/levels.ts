import type { NppAutonomyLevel } from "@/lib/db/types/gameState";

/**
 * Every NPP autonomy level recognized by rank checks and stored worlds, lowest
 * first. Adding a tier updates this list, the union in `gameState.ts`, and
 * `NPP_AUTONOMY_LEVEL_RANK`; the rank test fails if they disagree.
 */
export const NPP_AUTONOMY_LEVELS = [
  "off",
  "v0",
  "v1",
  "v2",
  "v3",
  "v4",
  "v5",
  "v6",
  "v7",
] as const satisfies readonly NppAutonomyLevel[];

/**
 * Supported NPP autonomy tiers offered to players and admins in selectors.
 * Intermediate legacy tiers (v0 to v3 and v5) are retired from new selection
 * while remaining valid on read for existing stored worlds.
 */
export const NPP_SELECTABLE_AUTONOMY_LEVELS = [
  "off",
  "v4",
  "v6",
  "v7",
] as const satisfies readonly NppAutonomyLevel[];

export type NppSelectableAutonomyLevel = (typeof NPP_SELECTABLE_AUTONOMY_LEVELS)[number];

/**
 * Canonical ordering of the autonomy levels. Lives in this dependency-free
 * module so `countryAccess` (which `featureFlag` imports) can read it without
 * an import cycle. A hand-kept copy there stopped at v4, so every world at v5
 * or v6 read as autonomy off and no country counted as NPP-governed.
 */
export const NPP_AUTONOMY_LEVEL_RANK: Record<NppAutonomyLevel, number> = {
  off: 0,
  v0: 1,
  v1: 2,
  v2: 3,
  v3: 4,
  v4: 5,
  v5: 6,
  v6: 7,
  v7: 8,
};

/**
 * Map a stored or requested autonomy tier onto the supported selectable set.
 * Retired intermediate tiers fold upward to the nearest surviving tier so
 * worlds never lose capability when normalized: v0 to v3 map to v4, and v5
 * maps to v6.
 */
export function normalizeSelectableAutonomyLevel(
  level: NppAutonomyLevel
): NppSelectableAutonomyLevel {
  if (level === "off" || level === "v4" || level === "v6" || level === "v7") {
    return level;
  }
  if (level === "v5") return "v6";
  return "v4";
}

/** True when a stored world uses a retired intermediate autonomy tier. */
export function isRetiredAutonomyLevel(level: NppAutonomyLevel): boolean {
  return level !== normalizeSelectableAutonomyLevel(level);
}
