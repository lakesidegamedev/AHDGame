import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  envUniversalTaxesEnabled,
  isTaxSuiteDefaultPreset,
  resolveUniversalTaxesEnabled,
  resolveUniversalTaxesFromGameState,
  runWithUniversalTaxesFlag,
  universalTaxesEnabled,
  withUniversalTaxesFlag,
} from "./taxSuiteFlag";

describe("taxSuiteFlag (decoupled universal taxes gate)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults ON for 2027 presets and unset worlds unless explicitly disabled", async () => {
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    expect(isTaxSuiteDefaultPreset("2027-default")).toBe(true);
    expect(isTaxSuiteDefaultPreset("2027")).toBe(true);
    expect(isTaxSuiteDefaultPreset("1991-default")).toBe(false);
    expect(envUniversalTaxesEnabled()).toBe(true);
    expect(resolveUniversalTaxesFromGameState(null)).toBe(true);
    expect(resolveUniversalTaxesFromGameState({ preset: "2027-default" })).toBe(true);
    expect(resolveUniversalTaxesFromGameState({ preset: "1991-default" })).toBe(true);

    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
    });
    await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(true);
  });

  it("honors explicit false in gameState or AHD_UNIVERSAL_TAXES_ENABLED=false", async () => {
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "false");
    expect(envUniversalTaxesEnabled()).toBe(false);
    expect(resolveUniversalTaxesFromGameState({})).toBe(false);
    expect(resolveUniversalTaxesFromGameState({ universalTaxesEnabled: true })).toBe(true);

    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "true");
    expect(resolveUniversalTaxesFromGameState({ universalTaxesEnabled: false })).toBe(false);

    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
      universalTaxesEnabled: false,
    });
    await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(false);
  });

  it("binds the scoped flag synchronously with zero extra DB reads", async () => {
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      universalTaxesEnabled: true,
    });

    await runWithUniversalTaxesFlag(false, async () => {
      expect(universalTaxesEnabled()).toBe(false);
      await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(false);
    });
    expect(db.collection("gameState").findOne).not.toHaveBeenCalled();

    const result = await withUniversalTaxesFlag(db as unknown as Db, async () => {
      const a = await resolveUniversalTaxesEnabled(db as unknown as Db);
      const b = universalTaxesEnabled();
      return [a, b];
    });
    expect(result).toEqual([true, true]);
    expect(db.collection("gameState").findOne).toHaveBeenCalledTimes(1);
  });
});
