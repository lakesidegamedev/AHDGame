import { describe, it, expect } from "vitest";
import { ObjectId } from "mongodb";
import { SYSTEM_USER_ID, hasHumanOwner, caretakerStashHasOwner } from "./ownerIdentity";

describe("hasHumanOwner", () => {
  it("counts a real user id as an owner", () => {
    expect(hasHumanOwner(new ObjectId())).toBe(true);
  });

  it("counts the system sentinel as no owner", () => {
    // Ownerless corps store the all-zero user id rather than null.
    expect(hasHumanOwner(new ObjectId(SYSTEM_USER_ID))).toBe(false);
    expect(hasHumanOwner(SYSTEM_USER_ID)).toBe(false);
  });

  it("counts a missing user id as no owner", () => {
    expect(hasHumanOwner(null)).toBe(false);
    expect(hasHumanOwner(undefined)).toBe(false);
  });
});

describe("caretakerStashHasOwner", () => {
  it("is false with no stash", () => {
    expect(caretakerStashHasOwner(undefined)).toBe(false);
    expect(caretakerStashHasOwner(null)).toBe(false);
  });

  it("is true for a stash naming a real user", () => {
    expect(caretakerStashHasOwner({ underlyingUserId: new ObjectId(), appointedTurn: 5 })).toBe(
      true
    );
  });

  it("treats a stash naming the system sentinel as no owner", () => {
    // #1995: the auto-installer once wrote this stash for an ownerless corp.
    expect(
      caretakerStashHasOwner({
        underlyingUserId: new ObjectId(SYSTEM_USER_ID),
        appointedTurn: 495,
        appointmentSource: "vacancy",
      })
    ).toBe(false);
  });

  it("keeps the old reading for a stash with no underlying user id", () => {
    expect(caretakerStashHasOwner({ appointedTurn: 5, mandate: "active" })).toBe(true);
  });
});
