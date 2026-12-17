import { describe, expect, it } from "vitest";
import { isShareOrderExpired, SHARE_ORDER_TTL_MS } from "./shareOrderExpiry";

describe("isShareOrderExpired", () => {
  const now = new Date("2026-12-04T19:00:00Z");

  it("keeps fresh orders open", () => {
    const recent = new Date(now.getTime() - SHARE_ORDER_TTL_MS + 60_000);
    expect(isShareOrderExpired(recent, now)).toBe(false);
    expect(isShareOrderExpired(undefined, now)).toBe(false);
  });

  it("expires orders at or past the 7-day TTL", () => {
    const exact = new Date(now.getTime() - SHARE_ORDER_TTL_MS);
    const old = new Date(now.getTime() - SHARE_ORDER_TTL_MS - 3_600_000);
    expect(isShareOrderExpired(exact, now)).toBe(true);
    expect(isShareOrderExpired(old, now)).toBe(true);
  });
});
