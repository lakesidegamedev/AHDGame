import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { appropriationsStartTurn } from "./config";
import {
  annualAppropriationsEnforcement,
  resolveAppropriationsFlagsFromGameState,
  runWithAppropriationsFlags,
} from "./runtimeScope";
import {
  loadAppropriationsFlags,
  resolveAnnualAppropriationsEnforcement,
  resolveAppropriationsStartTurn,
  withAppropriationsFlags,
} from "./runtimeFlag";

describe("appropriations runtime flags", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults off when both gameState flags and env vars are unset", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 42 });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
    });
  });

  it("activates from the Admin Panel gameState toggle without env vars", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 48,
      appropriationsEnabled: true,
      appropriationsStartTurn: 45,
      annualAppropriationsEnforcementEnabled: true,
    });

    await expect(resolveAppropriationsStartTurn(db as unknown as Db)).resolves.toBe(45);
    await expect(resolveAnnualAppropriationsEnforcement(db as unknown as Db)).resolves.toBe(true);
  });

  it("falls back to currentTurn when appropriationsEnabled is true without an explicit start turn", () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    expect(
      resolveAppropriationsFlagsFromGameState({
        appropriationsEnabled: true,
        currentTurn: 19,
      })
    ).toEqual({
      startTurn: 19,
      enforceAnnualAppropriations: false,
    });
  });

  it("lets explicit false in gameState override environment variables", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 12,
      appropriationsEnabled: false,
      annualAppropriationsEnforcementEnabled: false,
    });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: null,
      enforceAnnualAppropriations: false,
    });
  });

  it("falls back to environment variables when gameState flags are absent", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "7");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({ _id: "current", currentTurn: 12 });

    await expect(loadAppropriationsFlags(db as unknown as Db)).resolves.toEqual({
      startTurn: 7,
      enforceAnnualAppropriations: true,
    });
  });

  it("serves scoped turn flags synchronously without extra MongoDB reads", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      appropriationsEnabled: false,
    });

    await runWithAppropriationsFlags(
      { startTurn: 33, enforceAnnualAppropriations: true },
      async () => {
        expect(appropriationsStartTurn()).toBe(33);
        expect(annualAppropriationsEnforcement()).toBe(true);
        await expect(resolveAppropriationsStartTurn(db as unknown as Db)).resolves.toBe(33);
        await expect(resolveAnnualAppropriationsEnforcement(db as unknown as Db)).resolves.toBe(
          true
        );
      }
    );

    expect(db.collection("gameState").findOne).not.toHaveBeenCalled();
  });

  it("binds database flags across an async request via withAppropriationsFlags", async () => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      currentTurn: 24,
      appropriationsEnabled: true,
      appropriationsStartTurn: 24,
      annualAppropriationsEnforcementEnabled: true,
    });

    const observed = await withAppropriationsFlags(db as unknown as Db, async () => ({
      syncStart: appropriationsStartTurn(),
      syncEnforce: annualAppropriationsEnforcement(),
      nestedStart: await resolveAppropriationsStartTurn(db as unknown as Db),
    }));

    expect(observed).toEqual({
      syncStart: 24,
      syncEnforce: true,
      nestedStart: 24,
    });
    expect(db.collection("gameState").findOne).toHaveBeenCalledTimes(1);
  });
});
