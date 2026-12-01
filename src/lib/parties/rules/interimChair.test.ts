import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { hasActiveInterimChair, isEligibleInterimChair } from "./interimChair";

const member = new ObjectId();
const vice = new ObjectId();
const treasurer = new ObjectId();
const vacancyId = new ObjectId();
const electionId = new ObjectId();
const party = {
  chairId: null,
  viceChairId: vice,
  treasurerId: treasurer,
  committeeIds: [member, vice, treasurer],
  interimChair: null,
};

describe("interim chair selection", () => {
  it("requires committee membership and prevents a treasurer holding two offices", () => {
    expect(isEligibleInterimChair(party, member)).toBe(true);
    expect(isEligibleInterimChair(party, vice)).toBe(true);
    expect(isEligibleInterimChair(party, treasurer)).toBe(false);
    expect(isEligibleInterimChair(party, new ObjectId())).toBe(false);
  });
  it("recognizes the chosen vice chair without taking the vice chair seat", () => {
    expect(
      hasActiveInterimChair({
        ...party,
        interimChair: { characterId: vice, vacancyId, electionId },
      })
    ).toBe(true);
  });
  it("does not depend on continued committee membership and ignores a departed holder", () => {
    const interimChair = { characterId: member, vacancyId, electionId };
    expect(
      hasActiveInterimChair({ ...party, committeeIds: [], chairId: member, interimChair })
    ).toBe(true);
    expect(hasActiveInterimChair({ ...party, chairId: null, interimChair })).toBe(false);
  });
});
