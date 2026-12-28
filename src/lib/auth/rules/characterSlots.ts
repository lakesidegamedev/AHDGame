export const STANDARD_CHARACTER_LIMIT = 1;
export const SECOND_PROFILE_CHARACTER_LIMIT = 2;
export const TEST_MODE_CHARACTER_LIMIT = 3;
export const SECOND_PROFILE_MIN_ACCOUNT_AGE_MS = 24 * 60 * 60 * 1000;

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

export type SecondProfileAgeGateResult =
  | { ok: true; unlockAt: null }
  | { ok: false; unlockAt: Date; remainingHours: number; error: string };

/**
 * Enforce the 24-hour waiting period before a non-admin player may found a
 * second character in another country. Anchors on the earliest valid existing
 * character creation timestamp, falling back to `accountCreatedAt`.
 */
export function validateSecondProfileAgeGate(
  input: CharacterLimitInput & {
    existingCharacterCreatedAts?: readonly (Date | null | undefined)[];
    accountCreatedAt?: Date | null;
    now: Date;
  }
): SecondProfileAgeGateResult {
  if (input.isAdmin || input.isTestMode || !input.secondProfileEnabled) {
    return { ok: true, unlockAt: null };
  }
  if (!input.existingCharacterCreatedAts || input.existingCharacterCreatedAts.length === 0) {
    return { ok: true, unlockAt: null };
  }
  let anchor: Date | null = null;
  for (const candidate of input.existingCharacterCreatedAts) {
    if (candidate instanceof Date && !Number.isNaN(candidate.getTime())) {
      if (!anchor || candidate.getTime() < anchor.getTime()) {
        anchor = candidate;
      }
    }
  }
  if (
    !anchor &&
    input.accountCreatedAt instanceof Date &&
    !Number.isNaN(input.accountCreatedAt.getTime())
  ) {
    anchor = input.accountCreatedAt;
  }
  if (!anchor) {
    return { ok: true, unlockAt: null };
  }
  const unlockAt = new Date(anchor.getTime() + SECOND_PROFILE_MIN_ACCOUNT_AGE_MS);
  const now = input.now;
  if (now.getTime() < unlockAt.getTime()) {
    const remainingHours = Math.max(1, Math.ceil((unlockAt.getTime() - now.getTime()) / 3_600_000));
    return {
      ok: false,
      unlockAt,
      remainingHours,
      error:
        "You can create a second character in another country in " +
        remainingHours +
        " hour(s) (24 hours after your first character).",
    };
  }
  return { ok: true, unlockAt: null };
}
