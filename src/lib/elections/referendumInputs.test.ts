import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { loadReferendumInputs, loadStateReferendumInputs } from "./referendumInputs";

describe("referendumInputs", () => {
  it("loads state referendum inputs from live macroMetrics rather than demolished stateMetrics", async () => {
    const db = createMockDb();
    db.collection("macroMetrics").findOne.mockResolvedValue({
      _id: "MI",
      economic: {
        unemploymentRate: { value: 7.4 },
        povertyRate: { value: 16.2 },
        wageGrowth: { value: 4.5 },
        costOfLiving: { value: 108 },
      },
    });
    db.collection("federalBudget").findOne.mockResolvedValue({
      _id: "US",
      economicFactors: { inflationRate: 3.1 },
    });

    const result = await loadStateReferendumInputs(db as unknown as Db, "US", "MI");
    expect(db.collectionMocks.macroMetrics?.findOne).toHaveBeenCalledOnce();
    expect(db.collectionMocks.stateMetrics).toBeUndefined();
    expect(result).toEqual({
      unemploymentRate: 7.4,
      povertyRate: 16.2,
      inflationRate: 3.1,
      costOfLiving: 108,
      realIncomeTrendPct: 4.5 - 3.1,
    });
  });

  it("falls back cleanly to neutral anchors when macroMetrics doc is absent", async () => {
    const db = createMockDb();
    db.collection("macroMetrics").findOne.mockResolvedValue(null);
    db.collection("federalBudget").findOne.mockResolvedValue(null);

    const stateResult = await loadStateReferendumInputs(db as unknown as Db, "US", "MISSING");
    const natResult = await loadReferendumInputs(db as unknown as Db, "US");
    expect(stateResult).toEqual({
      unemploymentRate: 6,
      povertyRate: 20,
      inflationRate: 2,
    });
    expect(natResult).toEqual(stateResult);
  });
});
