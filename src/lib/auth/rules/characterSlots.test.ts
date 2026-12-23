import { describe, expect, it } from "vitest";
import {
  SECOND_PROFILE_CHARACTER_LIMIT,
  STANDARD_CHARACTER_LIMIT,
  TEST_MODE_CHARACTER_LIMIT,
  canCreateAdditionalCharacter,
  requiresDistinctCountryForSecondProfile,
  resolveCharacterLimit,
  validateCharacterCountrySlot,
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
});
