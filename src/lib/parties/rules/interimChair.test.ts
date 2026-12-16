import { describe, expect, it } from "vitest";
import { hasActiveInterimChair, isEligibleInterimChair } from "./interimChair";

const party = {
  chairId: null,
  viceChairId: "vice",
  treasurerId: "treasurer",
  committeeIds: ["member", "vice", "treasurer"],
  interimChairId: null,
};

describe("interim chair selection", () => {
  it("requires committee membership and prevents a treasurer holding two offices", () => {
    expect(isEligibleInterimChair(party, "member")).toBe(true);
    expect(isEligibleInterimChair(party, "vice")).toBe(true);
    expect(isEligibleInterimChair(party, "treasurer")).toBe(false);
    expect(isEligibleInterimChair(party, "other")).toBe(false);
  });
  it("recognizes the chosen vice chair without taking the vice chair seat", () => {
    expect(hasActiveInterimChair({ ...party, interimChairId: "vice" })).toBe(true);
  });
  it("does not depend on continued committee membership and ignores a departed holder", () => {
    expect(
      hasActiveInterimChair({
        ...party,
        committeeIds: [],
        chairId: "member",
        interimChairId: "member",
      })
    ).toBe(true);
    expect(hasActiveInterimChair({ ...party, chairId: null, interimChairId: "member" })).toBe(
      false
    );
  });
});
