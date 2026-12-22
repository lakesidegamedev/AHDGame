import { describe, it, expect } from "vitest";
import { detectTurnEvents, nextPollDelay } from "./useGameEvents";

const FUTURE = new Date(Date.now() + 3_600_000).toISOString();

describe("detectTurnEvents", () => {
  it("emits nothing on first poll when prevTurn is null", () => {
    const status = {
      currentTurn: 100,
      isActive: true,
      isProcessing: false,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(null, status)).toEqual([]);
  });

  it("emits turn_complete when currentTurn has increased", () => {
    const status = {
      currentTurn: 101,
      isActive: true,
      isProcessing: false,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(100, status)).toEqual(["turn_complete"]);
  });

  it("emits nothing when currentTurn is unchanged and not processing", () => {
    const status = {
      currentTurn: 100,
      isActive: true,
      isProcessing: false,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(100, status)).toEqual([]);
  });

  it("emits nothing when game is paused", () => {
    const status = {
      currentTurn: 101,
      isActive: false,
      isProcessing: false,
      nextScheduledTurn: null,
    };
    expect(detectTurnEvents(100, status)).toEqual([]);
  });

  it("emits turn_start when isProcessing flag is set and turn hasn't changed", () => {
    const status = {
      currentTurn: 100,
      isActive: true,
      isProcessing: true,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(100, status)).toEqual(["turn_start"]);
  });

  it("emits nothing on first poll even when isProcessing is set", () => {
    const status = {
      currentTurn: 100,
      isActive: true,
      isProcessing: true,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(null, status)).toEqual([]);
  });

  it("emits turn_complete (not turn_start) when turn incremented even if isProcessing still set", () => {
    const status = {
      currentTurn: 101,
      isActive: true,
      isProcessing: true,
      nextScheduledTurn: FUTURE,
    };
    expect(detectTurnEvents(100, status)).toEqual(["turn_complete"]);
  });
});

describe("nextPollDelay", () => {
  it("doubles polling backoff in Low-RAM mode without breaking turn tracking", () => {
    const midWindow = new Date("2026-12-20T00:06:00.000Z");
    const farWindow = new Date("2026-12-20T00:01:00.000Z");
    const status = {
      currentTurn: 100,
      isActive: true,
      isProcessing: false,
      nextScheduledTurn: "2026-12-20T00:50:00.000Z",
    };
    expect(nextPollDelay(status, midWindow, false)).toBe(60_000);
    expect(nextPollDelay(status, midWindow, true)).toBe(120_000);
    expect(nextPollDelay(status, farWindow, false)).toBe(120_000);
    expect(nextPollDelay(status, farWindow, true)).toBe(300_000);

    const processingStatus = { ...status, isProcessing: true };
    expect(nextPollDelay(processingStatus, midWindow, false)).toBe(1_500);
    expect(nextPollDelay(processingStatus, midWindow, true)).toBe(3_000);
  });
});
