import { describe, expect, it } from "vitest";
import { accountPairMayTrade } from "./accountPairRules";

describe("accountPairMayTrade", () => {
  const blocked = new Map([["a", new Set(["b"])]]);

  it("blocks both directions only for the named pair", () => {
    expect(accountPairMayTrade(blocked, "a", "b")).toBe(false);
    expect(accountPairMayTrade(blocked, "b", "a")).toBe(false);
    expect(accountPairMayTrade(blocked, "a", "c")).toBe(true);
    expect(accountPairMayTrade(blocked, "b", "c")).toBe(true);
  });

  it("preserves internal deliveries and existing signed agreements", () => {
    expect(accountPairMayTrade(blocked, "a", "a")).toBe(true);
    expect(accountPairMayTrade(blocked, "a", "b", true)).toBe(true);
    expect(accountPairMayTrade(blocked, "b", "a", true)).toBe(true);
  });
});
