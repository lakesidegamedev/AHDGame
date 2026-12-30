import { describe, expect, it } from "vitest";
import {
  CABINET_APPROVAL_CAP,
  cabinetApprovalModifier,
  cabinetApprovalPoints,
} from "./approvalEffect";

const share = (id: string) => (id === "SCO" ? 0.1 : 0);

describe("cabinet effect on approval", () => {
  it("turns a national order into points and ignores other metrics", () => {
    expect(
      cabinetApprovalPoints(
        { national: { governmentApproval: 0.05, "social.publicTrust": 0.06 }, regional: {} },
        share
      )
    ).toBeCloseTo(1);
  });

  it("weighs a regional order by the people who live there", () => {
    expect(
      cabinetApprovalPoints(
        { national: {}, regional: { SCO: { governmentApproval: 0.05 } } },
        share
      )
    ).toBeCloseTo(0.1);
  });

  it("caps a full order book both ways", () => {
    const points = (v: number) =>
      cabinetApprovalPoints({ national: { governmentApproval: v }, regional: {} }, share);
    expect(points(3)).toBe(CABINET_APPROVAL_CAP);
    expect(points(-3)).toBe(-CABINET_APPROVAL_CAP);
  });

  it("shows a line only for a recent, visible effect", () => {
    expect(cabinetApprovalModifier({ approvalPoints: 1, turn: 9 }, 10)?.effect).toBe(1);
    expect(cabinetApprovalModifier({ approvalPoints: 0.04, turn: 10 }, 10)).toBeNull();
    expect(cabinetApprovalModifier({ approvalPoints: 1, turn: 2 }, 10)).toBeNull();
    expect(cabinetApprovalModifier({ turn: 10 }, 10)).toBeNull();
    expect(cabinetApprovalModifier(null, 10)).toBeNull();
  });
});
