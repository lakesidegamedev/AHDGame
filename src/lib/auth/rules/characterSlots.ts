export const STANDARD_CHARACTER_LIMIT = 1;
export const SECOND_PROFILE_CHARACTER_LIMIT = 2;
export const TEST_MODE_CHARACTER_LIMIT = 3;

export interface CharacterLimitInput {
  isAdmin: boolean;
  isTestMode: boolean;
  secondProfileEnabled: boolean;
}

/**
 * Maximum concurrent active characters an account may hold.
 * Admins are unlimited; test mode allows 3; second-profile mode allows 2;
 * standard play allows 1.
 */
export function resolveCharacterLimit(input: CharacterLimitInput): number {
  if (input.isAdmin) return Number.POSITIVE_INFINITY;
  if (input.isTestMode) return TEST_MODE_CHARACTER_LIMIT;
  if (input.secondProfileEnabled) return SECOND_PROFILE_CHARACTER_LIMIT;
  return STANDARD_CHARACTER_LIMIT;
}

/** True when an account has room to create another active character. */
export function canCreateAdditionalCharacter(
  input: CharacterLimitInput & { activeCharacterCount: number }
): boolean {
  const limit = resolveCharacterLimit(input);
  if (!Number.isFinite(limit)) return true;
  return input.activeCharacterCount < limit;
}

/**
 * Second-profile mode in production requires each character on an account to
 * live in a distinct country so players do not double-vote or self-deal inside
 * one nation. Admins and test mode remain unrestricted for testing.
 */
export function requiresDistinctCountryForSecondProfile(
  input: CharacterLimitInput & { existingCountryIds: readonly string[] }
): boolean {
  if (input.isAdmin || input.isTestMode) return false;
  if (!input.secondProfileEnabled) return false;
  return input.existingCountryIds.length > 0;
}

export type CountrySlotValidationResult = { ok: true } | { ok: false; error: string };

/** Validate that a newly created character's country obeys slot isolation rules. */
export function validateCharacterCountrySlot(
  input: CharacterLimitInput & {
    existingCountryIds: readonly string[];
    targetCountryId: string;
  }
): CountrySlotValidationResult {
  if (!requiresDistinctCountryForSecondProfile(input)) {
    return { ok: true };
  }
  const normalizedTarget = input.targetCountryId.trim().toUpperCase();
  const occupied = new Set(input.existingCountryIds.map((c) => c.trim().toUpperCase()));
  if (occupied.has(normalizedTarget)) {
    return {
      ok: false,
      error: "Your second profile must be in a different country from your existing character.",
    };
  }
  return { ok: true };
}
