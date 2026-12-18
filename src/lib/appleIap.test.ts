import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APPLE_IAP_BUNDLE_ID,
  APPLE_PRODUCT_TO_TIER,
  verifyAppleSignedTransaction,
} from "./appleIap";

describe("APPLE_PRODUCT_TO_TIER", () => {
  it("maps all three App Store supporter monthly product IDs to supporter tiers", () => {
    expect(APPLE_PRODUCT_TO_TIER["net.lakesidegames.ahdclient.supporter.monthly"]).toBe(
      "supporter"
    );
    expect(APPLE_PRODUCT_TO_TIER["net.lakesidegames.ahdclient.supporter_plus.monthly"]).toBe(
      "supporter-plus"
    );
    expect(APPLE_PRODUCT_TO_TIER["net.lakesidegames.ahdclient.champion.monthly"]).toBe(
      "supporter-plus-plus"
    );
  });

  it("uses the canonical iOS bundle identifier", () => {
    expect(APPLE_IAP_BUNDLE_ID).toBe("net.lakesidegames.ahdclient");
  });
});

describe("verifyAppleSignedTransaction", () => {
  it("rejects malformed JWS tokens", () => {
    expect(verifyAppleSignedTransaction("")).toEqual({ ok: false, reason: "malformed_jws" });
    expect(verifyAppleSignedTransaction("not-a-jwt-at-all-even-if-long-enough-for-check")).toEqual({
      ok: false,
      reason: "malformed_jws",
    });
  });

  it("rejects headers with non-ES256 algorithms or missing x5c chain", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ bundleId: APPLE_IAP_BUNDLE_ID })).toString(
      "base64url"
    );
    const sig = crypto.randomBytes(64).toString("base64url");
    expect(verifyAppleSignedTransaction(`${header}.${payload}.${sig}`)).toEqual({
      ok: false,
      reason: "invalid_header",
    });
  });
});
