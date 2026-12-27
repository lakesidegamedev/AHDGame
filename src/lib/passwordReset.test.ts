import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPasswordResetDeliveryUrl, sealPasswordResetDeliveryUrl } from "./passwordReset";

describe("passwordReset delivery URL sealing", () => {
  const prevSecret = process.env.AUTH_SECRET;

  beforeEach(() => {
    process.env.AUTH_SECRET = "test-secret-for-password-reset-sealing";
  });

  afterEach(() => {
    if (prevSecret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = prevSecret;
  });

  it("round-trips reset URLs without storing plaintext in the envelope", () => {
    const raw = "https://ahousedividedgame.com/reset-password?token=ahdr_secret123";
    const sealed = sealPasswordResetDeliveryUrl(raw);
    expect(sealed).not.toContain("ahdr_secret123");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(openPasswordResetDeliveryUrl(sealed)).toBe(raw);
  });

  it("returns null on tampered ciphertext or missing/changed secret", () => {
    const sealed = sealPasswordResetDeliveryUrl("https://example.com/reset?token=ahdr_xyz");
    const parts = sealed.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}A.${parts[3]}`;
    expect(openPasswordResetDeliveryUrl(tampered)).toBeNull();
    process.env.AUTH_SECRET = "different-secret-value-for-test";
    expect(openPasswordResetDeliveryUrl(sealed)).toBeNull();
    expect(openPasswordResetDeliveryUrl("not-an-envelope")).toBeNull();
    expect(openPasswordResetDeliveryUrl(null)).toBeNull();
  });
});
