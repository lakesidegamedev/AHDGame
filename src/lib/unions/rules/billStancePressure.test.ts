import { describe, expect, it } from "vitest";
import { MAX_UNION_BILL_PULL, unionBillPull, unionPullOnNpp } from "./billStancePressure";

const backed = { approval: 100 };

describe("union pull on a bill", () => {
  it("adds endorsements and subtracts opposition, scaled by member approval", () => {
    expect(unionBillPull([{ stance: "endorse", union: backed }])).toBe(10);
    expect(
      unionBillPull([
        { stance: "endorse", union: backed },
        { stance: "oppose", union: { approval: 50 } },
      ])
    ).toBe(5);
  });

  it("ignores banned unions and caps the total", () => {
    expect(unionBillPull([{ stance: "endorse", union: { approval: 100, suspended: true } }])).toBe(
      0
    );
    expect(
      unionBillPull(Array.from({ length: 9 }, () => ({ stance: "oppose" as const, union: backed })))
    ).toBe(-MAX_UNION_BILL_PULL);
  });

  it("moves left-leaning politicians more than right-leaning ones", () => {
    expect(unionPullOnNpp(10, -5)).toBe(15);
    expect(unionPullOnNpp(10, undefined)).toBe(10);
    expect(unionPullOnNpp(10, 5)).toBe(5);
  });
});
