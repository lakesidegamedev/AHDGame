import { afterEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import type { TurnPhaseTelemetryMap } from "@/lib/db/types";
import { createTurnPhaseRuntime, runParallelPhases } from "./turnPhaseRuntime";
import { finalizeAbortedPhaseStatuses } from "./phaseTelemetry";
import { validateLockedResume } from "./turnResumeBootstrap";
import {
  TurnShutdownDrainError,
  requestTurnShutdownDrain,
  resetTurnShutdownDrainForTests,
} from "@/lib/turn/turnShutdownDrain";

vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

function makeDb() {
  const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
  const db = {
    collection: vi.fn(() => ({ updateOne })),
  } as unknown as Db;
  return { db, updateOne };
}

describe("turnPhaseRuntime graceful shutdown drain", () => {
  afterEach(() => {
    resetTurnShutdownDrainForTests();
  });

  it("finishes the in-flight phase, stops before the next phase, and resumes with zero hold", async () => {
    const { db } = makeDb();
    const phaseStatuses: TurnPhaseTelemetryMap = {};
    const currentPhaseRef = { current: null as string | null };
    const warnings: string[] = [];

    const runtime = createTurnPhaseRuntime({
      db,
      turn: 717,
      phaseStatuses,
      warnings,
      currentPhaseRef,
    });

    const firstRan = vi.fn(async () => {
      // Simulate Railway sending SIGTERM while bankingTurn is executing.
      requestTurnShutdownDrain("SIGTERM");
      return "done";
    });
    const secondRan = vi.fn(async () => "should-not-run");

    await expect(runtime.runPhase("bankingTurn", firstRan, { checkpoint: true })).resolves.toBe(
      "done"
    );
    await expect(runtime.runPhase("fiscalYear", secondRan, { checkpoint: true })).rejects.toThrow(
      TurnShutdownDrainError
    );

    expect(firstRan).toHaveBeenCalledOnce();
    expect(secondRan).not.toHaveBeenCalled();
    expect(phaseStatuses.bankingTurn?.status).toBe("completed");
    expect(phaseStatuses.fiscalYear).toBeUndefined();

    // Verify that the resulting persisted statuses resume cleanly at Stage 2 with zero hold.
    const finalized = finalizeAbortedPhaseStatuses(
      phaseStatuses,
      currentPhaseRef.current,
      new Date(),
      "shutdown drain"
    );
    const resume = validateLockedResume(
      {
        currentTurn: 716,
        processingTargetTurn: 717,
        processingPhase: currentPhaseRef.current,
        processingPhaseStatuses: finalized,
        processingPhaseResults: null,
      },
      717,
      new Set(),
      true,
      true
    );

    expect(resume).not.toBeNull();
    expect(resume!.appliedPhases.has("bankingTurn")).toBe(true);
    expect(resume!.appliedPhases.has("fiscalYear")).toBe(false);
    expect(resume!.interruptedMoneyMoving).toEqual([]);
  });

  it("stops before starting a phase wave when shutdown drain is requested", async () => {
    const { db } = makeDb();
    const phaseStatuses: TurnPhaseTelemetryMap = {};
    const runtime = createTurnPhaseRuntime({
      db,
      turn: 717,
      phaseStatuses,
      warnings: [],
      currentPhaseRef: { current: null },
    });

    requestTurnShutdownDrain("SIGTERM");
    const phaseA = vi.fn(async () => "a");
    const phaseB = vi.fn(async () => "b");

    await expect(
      runParallelPhases(runtime, ["phaseA", phaseA], ["phaseB", phaseB])
    ).rejects.toBeInstanceOf(TurnShutdownDrainError);

    expect(phaseA).not.toHaveBeenCalled();
    expect(phaseB).not.toHaveBeenCalled();
    expect(phaseStatuses.phaseA).toBeUndefined();
    expect(phaseStatuses.phaseB).toBeUndefined();
  });
});
