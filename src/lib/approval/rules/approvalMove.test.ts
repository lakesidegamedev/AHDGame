import { describe, expect, it } from "vitest";
import { explainApprovalMove } from "./approvalMove";

const effect = (id: string, value: number) => ({ id, label: id, effect: value });

describe("explainApprovalMove", () => {
  it("names changed, new and ended effects and adds up to the move", () => {
    const move = explainApprovalMove(
      10,
      { approval: 50, regionalAverage: 48, effects: [effect("war", -4), effect("address", 6)] },
      {
        approval: 44.5,
        regionalAverage: 47.5,
        effects: [effect("war", -6), effect("shutdown", -5)],
      }
    );
    expect(move.total).toBe(-5.5);
    expect(Object.fromEntries(move.reasons.map((r) => [r.label, r.delta]))).toEqual({
      "Regional conditions": -0.5,
      war: -2,
      shutdown: -5,
      address: -6,
      "Limits and rounding": 8,
    });
  });

  it("says nothing when nothing moved", () => {
    const same = { approval: 50, regionalAverage: 50, effects: [effect("war", -1)] };
    expect(explainApprovalMove(2, same, same)).toEqual({ turn: 2, total: 0, reasons: [] });
  });
});
