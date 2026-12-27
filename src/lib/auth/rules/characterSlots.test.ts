import { describe, expect, it } from "vitest";
import {
  SECOND_PROFILE_CHARACTER_LIMIT,
  SECOND_PROFILE_MIN_ACCOUNT_AGE_MS,
  STANDARD_CHARACTER_LIMIT,
  TEST_MODE_CHARACTER_LIMIT,
  canCreateAdditionalCharacter,
  requiresDistinctCountryForSecondProfile,
  resolveCharacterLimit,
  validateCharacterCountrySlot,
  validateSecondProfileAgeGate,
} from "./characterSlots";

describe("characterSlots rules", () => {
  it("resolves character limits across standard, second-profile, test mode, and admin", () => {
    expect(
      resolveCharacterLimit({ isAdmin: false, isTestMode: false, secondProfileEnabled: false })
    ).toBe(STANDARD_CHARACTER_LIMIT);
    expect(
      resolveCharacterLimit({ isAdmin: false, isTestMode: false, secondProfileEnabled: true })
    ).toBe(SECOND_PROFILE_CHARACTER_LIMIT);
    expect(
      resolveCharacterLimit({ isAdmin: false, isTestMode: true, secondProfileEnabled: false })
    ).toBe(TEST_MODE_CHARACTER_LIMIT);
    expect(
      resolveCharacterLimit({ isAdmin: false, isTestMode: true, secondProfileEnabled: true })
    ).toBe(TEST_MODE_CHARACTER_LIMIT);
    expect(
      resolveCharacterLimit({ isAdmin: true, isTestMode: false, secondProfileEnabled: false })
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it("checks whether an account can create another character", () => {
    expect(
      canCreateAdditionalCharacter({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        activeCharacterCount: 1,
      })
    ).toBe(true);
    expect(
      canCreateAdditionalCharacter({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        activeCharacterCount: 2,
      })
    ).toBe(false);
    expect(
      canCreateAdditionalCharacter({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: false,
        activeCharacterCount: 1,
      })
    ).toBe(false);
  });

  it("enforces distinct countries for non-admin second profiles", () => {
    expect(
      requiresDistinctCountryForSecondProfile({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
      })
    ).toBe(true);

    expect(
      validateCharacterCountrySlot({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "us",
      })
    ).toEqual({
      ok: false,
      error: "Your second profile must be in a different country from your existing character.",
    });

    expect(
      validateCharacterCountrySlot({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "UK",
      })
    ).toEqual({ ok: true });

    // Admins and test mode are unrestricted.
    expect(
      validateCharacterCountrySlot({
        isAdmin: true,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "US",
      })
    ).toEqual({ ok: true });
    expect(
      validateCharacterCountrySlot({
        isAdmin: false,
        isTestMode: true,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "US",
      })
    ).toEqual({ ok: true });
  });

  it("enforces the 24-hour waiting period before founding a second character", () => {
    const base = new Date("2026-12-27T12:00:00.000Z");
    const tenHoursLater = new Date(base.getTime() + 10 * 3_600_000);
    const twentyFourHoursLater = new Date(base.getTime() + SECOND_PROFILE_MIN_ACCOUNT_AGE_MS);

    expect(
      validateSecondProfileAgeGate({
        isAdmin: true,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCharacterCreatedAts: [base],
        now: tenHoursLater,
      })
    ).toEqual({ ok: true, unlockAt: null });

    expect(
      validateSecondProfileAgeGate({
        isAdmin: false,
        isTestMode: true,
        secondProfileEnabled: true,
        existingCharacterCreatedAts: [base],
        now: tenHoursLater,
      })
    ).toEqual({ ok: true, unlockAt: null });

    expect(
      validateSecondProfileAgeGate({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: false,
        existingCharacterCreatedAts: [base],
        now: tenHoursLater,
      })
    ).toEqual({ ok: true, unlockAt: null });

    expect(
      validateSecondProfileAgeGate({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCharacterCreatedAts: [],
        accountCreatedAt: base,
        now: tenHoursLater,
      })
    ).toEqual({ ok: true, unlockAt: null });

    const locked = validateSecondProfileAgeGate({
      isAdmin: false,
      isTestMode: false,
      secondProfileEnabled: true,
      existingCharacterCreatedAts: [base, twentyFourHoursLater],
      now: tenHoursLater,
    });
    expect(locked.ok).toBe(false);
    if (!locked.ok) {
      expect(locked.remainingHours).toBe(14);
      expect(locked.unlockAt.getTime()).toBe(twentyFourHoursLater.getTime());
      expect(locked.error).toContain("14 hour(s)");
    }

    const fallbackLocked = validateSecondProfileAgeGate({
      isAdmin: false,
      isTestMode: false,
      secondProfileEnabled: true,
      existingCharacterCreatedAts: [null],
      accountCreatedAt: base,
      now: tenHoursLater,
    });
    expect(fallbackLocked.ok).toBe(false);
    if (!fallbackLocked.ok) {
      expect(fallbackLocked.remainingHours).toBe(14);
    }

    expect(
      validateSecondProfileAgeGate({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCharacterCreatedAts: [base],
        now: twentyFourHoursLater,
      })
    ).toEqual({ ok: true, unlockAt: null });
  });
});
