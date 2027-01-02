import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  envUniversalTaxesEnabled,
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

  it("keeps absent world flags OFF for existing live worlds unless env or gameState opts in", async () => {
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    expect(envUniversalTaxesEnabled()).toBe(false);
    expect(resolveUniversalTaxesFromGameState(null)).toBe(false);
    expect(resolveUniversalTaxesFromGameState({ preset: "2027-default" })).toBe(false);
    expect(resolveUniversalTaxesFromGameState({ preset: "1991-default" })).toBe(false);

    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
    });
    await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(false);
  });

  it("honors explicit gameState booleans and AHD_UNIVERSAL_TAXES_ENABLED=true", async () => {
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    expect(resolveUniversalTaxesFromGameState({ universalTaxesEnabled: true })).toBe(true);
    expect(resolveUniversalTaxesFromGameState({ universalTaxesEnabled: false })).toBe(false);

    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "true");
    expect(envUniversalTaxesEnabled()).toBe(true);
    expect(resolveUniversalTaxesFromGameState({})).toBe(true);
    expect(resolveUniversalTaxesFromGameState({ universalTaxesEnabled: false })).toBe(false);

    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
      universalTaxesEnabled: true,
    });
    await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(true);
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
