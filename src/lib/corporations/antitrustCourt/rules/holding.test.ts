import { describe, expect, it } from "vitest";
import { namedHoldingRemaining } from "./holding";

describe("named holding divestiture", () => {
  const group = new Set(["parent", "subsidiary"]);

  it("includes controlled subsidiaries and debited sales still in escrow", () => {
    expect(
      namedHoldingRemaining(
        group,
        [
          { corporationId: "parent", shares: 4 },
          { corporationId: "subsidiary", shares: 3 },
          { corporationId: "outside", shares: 20 },
        ],
        [
          { corporationId: "parent", sharesRemaining: 2, sharesDebited: true },
          { corporationId: "subsidiary", sharesRemaining: 1, sharesDebited: false },
          { corporationId: "outside", sharesRemaining: 30, sharesDebited: true },
        ]
      )
    ).toBe(9);
  });

  it("clears when no shares or escrow remain in the group", () => {
    expect(namedHoldingRemaining(group, [{ corporationId: "outside", shares: 12 }], [])).toBe(0);
  });

  it("does not clear a malformed owned position", () => {
    expect(namedHoldingRemaining(group, [{ corporationId: "parent", shares: NaN }], [])).toBe(
      Infinity
    );
  });
});
