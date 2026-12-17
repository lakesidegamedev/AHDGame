import { afterEach, describe, expect, it } from "vitest";
import {
  TurnShutdownDrainError,
  beginActiveTurnDrainScope,
  getTurnShutdownDrainSignal,
  isTurnShutdownDrainRequested,
  requestTurnShutdownDrain,
  resetTurnShutdownDrainForTests,
  waitForActiveTurnDrain,
} from "./turnShutdownDrain";

describe("turnShutdownDrain", () => {
  afterEach(() => {
    resetTurnShutdownDrainForTests();
  });

  it("tracks the first shutdown signal requested", () => {
    expect(isTurnShutdownDrainRequested()).toBe(false);
    expect(getTurnShutdownDrainSignal()).toBeNull();

    requestTurnShutdownDrain("SIGTERM");
    requestTurnShutdownDrain("SIGINT");

    expect(isTurnShutdownDrainRequested()).toBe(true);
    expect(getTurnShutdownDrainSignal()).toBe("SIGTERM");
  });

  it("resolves waitForActiveTurnDrain immediately when no turn is active", async () => {
    await expect(waitForActiveTurnDrain(50)).resolves.toBe(true);
  });

  it("waits for an active turn scope to finish and returns true", async () => {
    const endScope = beginActiveTurnDrainScope();
    const waitPromise = waitForActiveTurnDrain(500);

    setTimeout(() => endScope(), 15);

    await expect(waitPromise).resolves.toBe(true);
  });

  it("returns false when an active turn does not finish within the timeout", async () => {
    const endScope = beginActiveTurnDrainScope();
    await expect(waitForActiveTurnDrain(20)).resolves.toBe(false);
    endScope();
  });

  it("formats TurnShutdownDrainError with signal and optional phase name", () => {
    const err = new TurnShutdownDrainError("SIGTERM", "bondTurn");
    expect(err.name).toBe("TurnShutdownDrainError");
    expect(err.signal).toBe("SIGTERM");
    expect(err.beforePhase).toBe("bondTurn");
    expect(err.message).toContain("SIGTERM");
    expect(err.message).toContain("bondTurn");
  });
});
