import { describe, expect, it } from "vitest";
import {
  openMonarchyTransition,
  oppositionAt,
  transitionApprovalEffects,
} from "./monarchyTransition";

const effectOf = (axis: number, turn: number, id: string) =>
  transitionApprovalEffects(openMonarchyTransition("abolished", axis, 100), turn).find(
    (effect) => effect.id === id
  )?.effect;

describe("monarchy transition", () => {
  it("costs a traditional country approval and pays a liberal one", () => {
    expect(effectOf(4, 100, "constitutional_settlement")).toBeLessThan(0);
    expect(effectOf(-4, 100, "constitutional_settlement")).toBeGreaterThan(0);
    expect(effectOf(-4, 100, "settlement_opposition")).toBeUndefined();
  });

  it("fades the first reaction in a year and halves the losing side in two", () => {
    const transition = openMonarchyTransition("abolished", 4, 100);
    expect(effectOf(4, 148, "constitutional_settlement")).toBeUndefined();
    expect(oppositionAt(transition, 196)).toBeCloseTo(transition.opposition / 2);
  });

  it("puts republicans on the losing side of a restoration", () => {
    const liberal = openMonarchyTransition("restored", -4, 1);
    const traditional = openMonarchyTransition("restored", 4, 1);
    expect(liberal.opposition).toBeGreaterThan(traditional.opposition);
    expect(transitionApprovalEffects(liberal, 1).at(-1)?.label).toBe("Republican opposition");
  });
});
