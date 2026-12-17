import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import {
  resumeAbandonedTurnOnStartup,
  shouldResumeAbandonedTurnOnStartup,
  type StartupResumeLockView,
} from "./turnStartupResume";

function makeDb(state: Partial<StartupResumeLockView> | null) {
  const findOne = vi.fn().mockResolvedValue(state);
  const db = {
    collection: vi.fn(() => ({ findOne })),
  } as unknown as Db;
  return { db, findOne };
}

const abandonedTurn: StartupResumeLockView = {
  isActive: true,
  isProcessing: true,
  processingKind: "turn",
  processingAbandonedAt: new Date("2026-12-17T19:00:10Z"),
  processingHoldReason: null,
  processingTargetTurn: 718,
  processingPhase: "bankingTurn",
};

describe("shouldResumeAbandonedTurnOnStartup", () => {
  it("returns true for an active, abandoned, unheld turn lock", () => {
    expect(shouldResumeAbandonedTurnOnStartup(abandonedTurn)).toBe(true);
  });

  it("returns false when held for manual repair", () => {
    expect(
      shouldResumeAbandonedTurnOnStartup({
        ...abandonedTurn,
        processingHoldReason: "held for repair",
      })
    ).toBe(false);
  });

  it("returns false when not abandoned, paused, idle, or non-turn", () => {
    expect(shouldResumeAbandonedTurnOnStartup(null)).toBe(false);
    expect(shouldResumeAbandonedTurnOnStartup({ ...abandonedTurn, isActive: false })).toBe(false);
    expect(shouldResumeAbandonedTurnOnStartup({ ...abandonedTurn, isProcessing: false })).toBe(
      false
    );
    expect(
      shouldResumeAbandonedTurnOnStartup({ ...abandonedTurn, processingAbandonedAt: null })
    ).toBe(false);
    expect(
      shouldResumeAbandonedTurnOnStartup({ ...abandonedTurn, processingKind: "economyReset" })
    ).toBe(false);
  });
});

describe("resumeAbandonedTurnOnStartup", () => {
  it("calls processTurn once when an abandoned turn lock is present", async () => {
    const { db, findOne } = makeDb(abandonedTurn);
    const processTurn = vi.fn().mockResolvedValue({
      success: true,
      turn: 718,
      message: "Turn 718 processed successfully.",
    });

    await expect(resumeAbandonedTurnOnStartup({ db, processTurn })).resolves.toBe(true);
    expect(findOne).toHaveBeenCalledOnce();
    expect(processTurn).toHaveBeenCalledOnce();
  });

  it("skips resuming when stopping is already true", async () => {
    const { db, findOne } = makeDb(abandonedTurn);
    const processTurn = vi.fn();

    await expect(
      resumeAbandonedTurnOnStartup({ db, processTurn, isStopping: () => true })
    ).resolves.toBe(false);
    expect(findOne).not.toHaveBeenCalled();
    expect(processTurn).not.toHaveBeenCalled();
  });

  it("does not call processTurn when lock is healthy or held", async () => {
    const { db } = makeDb({ ...abandonedTurn, processingAbandonedAt: null });
    const processTurn = vi.fn();

    await expect(resumeAbandonedTurnOnStartup({ db, processTurn })).resolves.toBe(false);
    expect(processTurn).not.toHaveBeenCalled();
  });
});
