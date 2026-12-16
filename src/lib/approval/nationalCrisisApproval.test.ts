import { describe, expect, it } from "vitest";
import { nationalCrisisApprovalSnapshot } from "./nationalCrisisApproval";

describe("national crisis approval", () => {
  const effects = {
    authored_crisis: [{ delta: -1.5, startsAtTurn: 40, expiresAtTurn: 41 }],
    settlement_crisis: [
      { delta: -4, holderId: "old-head", holderTurn: 38, startsAtTurn: 40, expiresAtTurn: 88 },
      { delta: 2, holderId: "new-head", holderTurn: 39, startsAtTurn: 40, expiresAtTurn: 88 },
    ],
  };

  it("uses only the current turn's pressure and the sitting leader's settlement", () => {
    const current = nationalCrisisApprovalSnapshot(effects, 40, {
      key: "npp:new-head",
      sinceTurn: 39,
    });
    expect(current.modifiers.map(({ effect }) => effect)).toEqual([-1.5, 2]);
    const next = nationalCrisisApprovalSnapshot(effects, 41, {
      key: "npp:new-head",
      sinceTurn: 39,
    });
    expect(next.modifiers.map(({ effect }) => effect)).toEqual([2]);
    expect(next.expired).toEqual({ "nationalCrisisApproval.authored_crisis": "" });
  });

  it("excludes settlements from a previous tenure and expires them at the deadline", () => {
    expect(
      nationalCrisisApprovalSnapshot(effects, 41, { key: "old-head", sinceTurn: 39 }).modifiers
    ).toEqual([]);
    const later = nationalCrisisApprovalSnapshot(effects, 88, {
      key: "new-head",
      sinceTurn: 39,
    });
    expect(later.modifiers).toEqual([]);
    expect(Object.keys(later.expired)).toHaveLength(2);
  });
});
