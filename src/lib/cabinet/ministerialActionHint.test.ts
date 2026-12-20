import { describe, expect, it } from "vitest";
import {
  MINISTERIAL_ACTION_RECHARGE_HINT,
  MINISTERIAL_ACTION_RESET_HINT,
  ministerialActionResetHint,
} from "./ministerialActionHint";

describe("ministerialActionResetHint", () => {
  it("uses the 24-turn recharge copy for cabinet v2", () => {
    expect(ministerialActionResetHint("v2")).toBe("Recharges 1 action every 24 turns, up to 4.");
    expect(MINISTERIAL_ACTION_RECHARGE_HINT).toBe(ministerialActionResetHint("v2"));
  });

  it("keeps the midnight refill copy for legacy cabinets and unknown versions", () => {
    expect(ministerialActionResetHint("v1")).toBe("Refills to 4 actions at midnight Eastern Time.");
    expect(ministerialActionResetHint(undefined)).toBe(MINISTERIAL_ACTION_RESET_HINT);
  });
});
