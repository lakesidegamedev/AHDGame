import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { appropriationsStartTurn } from "./config";
import {
  annualAppropriationsEnforcement,
  resolveAppropriationsFlagsFromGameState,
  runWithAppropriationsFlags,
  universalTaxesEnabled,
} from "./runtimeScope";
import {
  loadAppropriationsFlags,
  resolveAnnualAppropriationsEnforcement,
  resolveAppropriationsStartTurn,
  resolveUniversalTaxesEnabled,
  withAppropriationsFlags,
} from "./runtimeFlag";

describe("appropriations runtime flags", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults appropriations switches and universal taxes off when gameState flags and env vars are unset", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 42 });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
      universalTaxesEnabled: false,
    });
  });

  it("activates independently from the Admin Panel gameState toggles without env vars", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 48,
      appropriationsEnabled: true,
      appropriationsStartTurn: 45,
      universalTaxesEnabled: false,
      annualAppropriationsEnforcementEnabled: true,
    });

    await expect(resolveAppropriationsStartTurn(db as unknown as Db)).resolves.toBe(45);
    await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(false);
    await expect(resolveAnnualAppropriationsEnforcement(db as unknown as Db)).resolves.toBe(true);
  });

  it("falls back to currentTurn when appropriationsEnabled is true without an explicit start turn", () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    expect(
      resolveAppropriationsFlagsFromGameState({
        appropriationsEnabled: true,
        currentTurn: 19,
      })
    ).toEqual({
      startTurn: 19,
      enforceAnnualAppropriations: false,
      universalTaxesEnabled: false,
    });
  });

  it("lets explicit false in gameState override environment variables", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "true");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 12,
      appropriationsEnabled: false,
      universalTaxesEnabled: false,
      annualAppropriationsEnforcementEnabled: false,
    });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
      universalTaxesEnabled: false,
    });
  });

  it("falls back to environment variables when gameState flags are absent", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "7");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "true");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 12 });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: 7,
      enforceAnnualAppropriations: true,
      universalTaxesEnabled: true,
    });
  });

  it("serves scoped turn flags synchronously without extra MongoDB reads", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      appropriationsEnabled: false,
      universalTaxesEnabled: false,
    });

    await runWithAppropriationsFlags(
      { startTurn: 33, enforceAnnualAppropriations: true, universalTaxesEnabled: true },
      async () => {
        expect(appropriationsStartTurn()).toBe(33);
        expect(annualAppropriationsEnforcement()).toBe(true);
        expect(universalTaxesEnabled()).toBe(true);
        await expect(resolveAppropriationsStartTurn(db as unknown as Db)).resolves.toBe(33);
        await expect(resolveUniversalTaxesEnabled(db as unknown as Db)).resolves.toBe(true);
        await expect(resolveAnnualAppropriationsEnforcement(db as unknown as Db)).resolves.toBe(
          true
        );
      }
    );

    expect(db.collection("gameState").findOne).not.toHaveBeenCalled();
  });

  it("binds database flags once across multi-country refresh passes via withAppropriationsFlags", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 24,
      appropriationsEnabled: true,
      appropriationsStartTurn: 24,
      universalTaxesEnabled: true,
      annualAppropriationsEnforcementEnabled: true,
    });

    const observed = await withAppropriationsFlags(db as unknown as Db, async () => {
      const checks = await Promise.all([
        resolveAppropriationsStartTurn(db as unknown as Db),
        resolveUniversalTaxesEnabled(db as unknown as Db),
        resolveUniversalTaxesEnabled(db as unknown as Db),
        resolveAnnualAppropriationsEnforcement(db as unknown as Db),
      ]);
      return {
        syncStart: appropriationsStartTurn(),
        syncUniversal: universalTaxesEnabled(),
        syncEnforce: annualAppropriationsEnforcement(),
        checks,
      };
    });

    expect(observed).toEqual({
      syncStart: 24,
      syncUniversal: true,
      syncEnforce: true,
      checks: [24, true, true, true],
    });
    expect(db.collection("gameState").findOne).toHaveBeenCalledTimes(1);
  });

  it("enables annual appropriations and enforcement by default for 2027-default worlds while keeping universal taxes opt-in on absent flags", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
      currentTurn: 12,
    });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: 1,
      enforceAnnualAppropriations: true,
      universalTaxesEnabled: false,
    });
  });

  it("lets explicit false disable appropriations or enforcement in a 2027 world while explicit universalTaxesEnabled stays decoupled", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
      currentTurn: 12,
      appropriationsEnabled: false,
      annualAppropriationsEnforcementEnabled: false,
      universalTaxesEnabled: true,
    });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
      universalTaxesEnabled: true,
    });
  });

  it("keeps appropriations and absent universal taxes off in older eras unless opted in", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_UNIVERSAL_TAXES_ENABLED", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "1991-default",
      currentTurn: 12,
    });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
      universalTaxesEnabled: false,
    });
  });
});
