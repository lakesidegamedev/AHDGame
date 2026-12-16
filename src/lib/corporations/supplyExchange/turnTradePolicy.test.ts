import { describe, expect, it } from "vitest";
import { automatedTradePolicy, policyBeforeEdit } from "./turnTradePolicy";

describe("automated agreement turn policy", () => {
  it("keeps the start-of-turn policy through later edits and crash recovery", () => {
    const clock = {
      currentTurn: 9,
      isProcessing: true,
      processingKind: "turn" as const,
      processingTargetTurn: 10,
      worldEpochId: "world",
    };
    const first = policyBeforeEdit({ blockedTradeCorporationIds: [] }, clock);
    const edited = { blockedTradeCorporationIds: ["other"], inFlightTradePolicy: first };
    expect(automatedTradePolicy(edited, 10, "world")).toEqual([]);
    expect(automatedTradePolicy(edited, 11, "world")).toEqual(["other"]);
    expect(policyBeforeEdit(edited, clock)).toEqual(first);
    expect(automatedTradePolicy(edited, 10, "new-world")).toEqual(["other"]);
  });
  it("preserves policy when a failed turn releases its lock and later resumes", () => {
    const updatedAt = new Date("2026-01-01T00:00:00Z");
    const failed = {
      currentTurn: 9,
      isProcessing: false,
      processingKind: null,
      processingTargetTurn: 10,
      processingPhase: "fundGeneration",
      processingPhaseStatuses: {
        fundGeneration: {
          status: "completed" as const,
          startedAt: updatedAt,
          completedAt: updatedAt,
          updatedAt,
          reason: null,
          message: null,
        },
      },
      worldEpochId: "world",
    };
    const snapshot = policyBeforeEdit({ blockedTradeCorporationIds: [] }, failed);
    const edited = { blockedTradeCorporationIds: ["other"], inFlightTradePolicy: snapshot };
    expect(snapshot?.turn).toBe(10);
    expect(automatedTradePolicy(edited, 10, "world")).toEqual([]);
    expect(automatedTradePolicy(edited, 11, "world")).toEqual(["other"]);
  });

  it("treats a locked bootstrap with no target as the next in-flight turn", () => {
    expect(
      policyBeforeEdit(
        { blockedTradeCorporationIds: ["a"] },
        {
          currentTurn: 9,
          isProcessing: true,
          processingKind: "turn",
          processingTargetTurn: null,
        }
      )
    ).toEqual({ turn: 10, worldEpoch: null, blockedIds: ["a"] });
    expect(
      policyBeforeEdit(
        { blockedTradeCorporationIds: ["a"] },
        {
          currentTurn: 9,
          isProcessing: false,
          processingKind: null,
        }
      )
    ).toBeUndefined();
  });
});
