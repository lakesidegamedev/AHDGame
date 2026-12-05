import { afterEach, describe, expect, it, vi } from "vitest";
import type { TurnPhaseTelemetryMap } from "@/lib/db/types";
import { recordRoundTrip, resetRoundTripProfiler } from "@/lib/observability/mongoRoundTrips";
import { TURN_LOCK_HEARTBEAT_MS } from "@/lib/turn/processingLock";
import { setTurnLockFence, TurnLockLostError } from "@/lib/turn/turnLockHolder";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { accountForSteps } from "./turnCompletion";
import { readCrashedTurnPhaseState } from "./turnPhaseResumeResults";
import { createTurnPhaseRuntime, runParallelPhases } from "./turnPhaseRuntime";

vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));

function fixture(resumed?: ReturnType<typeof readCrashedTurnPhaseState>) {
  const phaseStatuses: TurnPhaseTelemetryMap = {};
  const durable: TurnPhaseTelemetryMap = {};
  const warnings: string[] = [];
  const updateOne = vi.fn(async (_filter: unknown, update: { $set: Record<string, unknown> }) => {
    for (const [path, value] of Object.entries(update.$set)) {
      if (!path.startsWith("processingPhaseStatuses.")) continue;
      const name = path.slice("processingPhaseStatuses.".length);
      durable[name] = structuredClone(value) as TurnPhaseTelemetryMap[string];
    }
    return { matchedCount: 1 };
  });
  const runtime = createTurnPhaseRuntime({
    db: { collection: vi.fn().mockReturnValue({ updateOne }) },
    phaseStatuses,
    warnings,
    currentPhaseRef: { current: null },
    resumed,
  });
  return { runtime, updateOne, durable, warnings, phaseStatuses };
}

afterEach(() => {
  setTurnLockFence(null);
  resetRoundTripProfiler();
  vi.useRealTimers();
});

describe("parallel turn phases", () => {
  it("overlaps work and retains each phase's result, budget and durable checkpoint", async () => {
    const { runtime, durable, phaseStatuses, updateOne } = fixture();
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<number>();
    const left = vi.fn(async () => {
      recordRoundTrip("firstCollection");
      return first.promise;
    });
    const right = vi.fn(async () => {
      recordRoundTrip("secondCollection");
      recordRoundTrip("secondCollection");
      return second.promise;
    });

    const batch = runParallelPhases(runtime, ["first", left], ["second", right]);
    await vi.waitFor(() => {
      expect(left).toHaveBeenCalledOnce();
      expect(right).toHaveBeenCalledOnce();
    });
    expect(durable.first?.status).toBe("running");
    expect(durable.second?.status).toBe("running");
    second.resolve(2);
    first.resolve("one");

    await expect(batch).resolves.toEqual(["one", 2]);
    expect(durable.first).toMatchObject({ status: "completed", roundTrips: 1 });
    expect(durable.second).toMatchObject({ status: "completed", roundTrips: 2 });
    expect(accountForSteps(phaseStatuses).ran).toEqual(["first", "second"]);
    for (const [, update] of updateOne.mock.calls) {
      expect(update.$set).not.toHaveProperty("processingPhaseStatuses");
      expect(
        Object.keys(update.$set).filter((key) => key.startsWith("processingPhaseStatuses."))
      ).toHaveLength(1);
    }
  });

  it("skips completed and interrupted siblings on resume and runs pending work", async () => {
    const original = fixture();
    const hold = Promise.withResolvers<number>();
    const batch = runParallelPhases(
      original.runtime,
      ["completed", async () => 1],
      [
        "failed",
        async () => {
          throw new Error("partial write");
        },
      ],
      ["running", () => hold.promise]
    );
    await vi.waitFor(() => {
      expect(original.durable.completed?.status).toBe("completed");
      expect(original.durable.failed?.status).toBe("failed");
      expect(original.durable.running?.status).toBe("running");
    });
    expect(original.warnings).toEqual(["failed: partial write"]);

    const resumed = fixture(readCrashedTurnPhaseState(original.durable, undefined));
    hold.resolve(3);
    await expect(batch).resolves.toEqual([1, null, 3]);

    const alreadyApplied = vi.fn(async () => -1);
    await expect(
      runParallelPhases(
        resumed.runtime,
        ["completed", alreadyApplied],
        ["failed", alreadyApplied],
        ["running", alreadyApplied],
        ["pending", async () => 4]
      )
    ).resolves.toEqual([null, null, null, 4]);
    expect(alreadyApplied).not.toHaveBeenCalled();
    expect(accountForSteps(resumed.phaseStatuses)).toMatchObject({
      ran: ["pending"],
      skippedAlreadyDone: ["completed"],
      interruptedNotRerun: ["failed", "running"],
    });
  });

  it("waits for a sibling checkpoint before propagating a retryable failure", async () => {
    const { runtime, durable } = fixture();
    const inFlight = Promise.withResolvers<number>();
    const error = new TurnMustStopError("mustSucceed", "try again");
    const ended = vi.fn();
    const batch = runParallelPhases(
      runtime,
      [
        "mustSucceed",
        async () => {
          throw error;
        },
      ],
      ["sibling", () => inFlight.promise]
    ).finally(ended);
    const rejected = expect(batch).rejects.toBe(error);

    await vi.waitFor(() => expect(durable.mustSucceed?.reason).toBe("mustStop"));
    expect(durable.sibling?.status).toBe("running");
    expect(ended).not.toHaveBeenCalled();
    inFlight.resolve(1);
    await rejected;

    const crashed = readCrashedTurnPhaseState(durable, undefined);
    expect([...crashed.completed]).toEqual(["sibling"]);
    expect(crashed.interrupted.size).toBe(0);
  });

  it("keeps a phase interrupted when its completion checkpoint cannot match", async () => {
    const { runtime, updateOne, durable, phaseStatuses } = fixture();
    const inFlight = Promise.withResolvers<number>();
    const batch = runParallelPhases(runtime, ["first", () => inFlight.promise]);
    const rejected = expect(batch).rejects.toThrow("Could not persist the completion of first.");

    await vi.waitFor(() => expect(durable.first?.status).toBe("running"));
    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    inFlight.resolve(1);
    await rejected;

    expect(phaseStatuses.first?.status).toBe("running");
    expect(readCrashedTurnPhaseState(durable, undefined).interrupted.has("first")).toBe(true);
  });

  it("stops every sibling when one phase discovers lock loss", async () => {
    vi.useFakeTimers();
    setTurnLockFence("test-holder");
    const { runtime, updateOne, durable } = fixture();
    const inFlight = Promise.withResolvers<number>();
    const batch = runParallelPhases(
      runtime,
      ["first", () => inFlight.promise],
      ["second", () => inFlight.promise]
    );
    const rejected = expect(batch).rejects.toBeInstanceOf(TurnLockLostError);
    await vi.advanceTimersByTimeAsync(0);
    expect(durable.first?.status).toBe("running");
    expect(durable.second?.status).toBe("running");
    updateOne.mockResolvedValueOnce({ matchedCount: 0 });
    await vi.advanceTimersByTimeAsync(TURN_LOCK_HEARTBEAT_MS);
    await rejected;

    const writesAtLoss = updateOne.mock.calls.length;
    inFlight.resolve(1);
    await vi.advanceTimersByTimeAsync(0);
    const downstream = vi.fn(async () => 1);
    await expect(runtime.runPhase("downstream", downstream)).rejects.toBeInstanceOf(
      TurnLockLostError
    );
    expect(downstream).not.toHaveBeenCalled();
    expect(updateOne).toHaveBeenCalledTimes(writesAtLoss);
  });
});
