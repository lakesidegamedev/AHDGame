import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  APPLE_IAP_BUNDLE_ID,
  APPLE_PRODUCT_TO_TIER,
  appleAppAccountTokenForUserId,
  isAppleIapEnvironmentAllowed,
  validateAppleNotificationBundleId,
  verifyAppleSignedTransaction,
} from "./appleIap";

function encodeDerLen(len: number): Buffer {
  if (len < 128) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derSeq(...items: Buffer[]): Buffer {
  const body = Buffer.concat(items);
  return Buffer.concat([Buffer.from([0x30]), encodeDerLen(body.length), body]);
}

function derSet(...items: Buffer[]): Buffer {
  const body = Buffer.concat(items);
  return Buffer.concat([Buffer.from([0x31]), encodeDerLen(body.length), body]);
}

function derTag(tag: number, body: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeDerLen(body.length), body]);
}

function derOid(bytes: number[]): Buffer {
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, "utf8"));
}

function derTime(date: Date): Buffer {
  const iso = date.toISOString();
  const s =
    iso.slice(2, 4) +
    iso.slice(5, 7) +
    iso.slice(8, 10) +
    iso.slice(11, 13) +
    iso.slice(14, 16) +
    iso.slice(17, 19) +
    "Z";
  return derTag(0x17, Buffer.from(s, "ascii"));
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function derInt(num: number): Buffer {
  return derTag(0x02, Buffer.from([num]));
}

function makeName(cn: string, org: string): Buffer {
  return derSeq(
    derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8(cn))),
    derSet(derSeq(derOid([0x55, 0x04, 0x0a]), derUtf8(org)))
  );
}

function makeEcCert(
  subject: Buffer,
  issuer: Buffer,
  publicKey: crypto.KeyObject,
  signerKey: crypto.KeyObject,
  serial: number,
  notBefore: Date,
  notAfter: Date
): string {
  const ecdsaSha256 = derSeq(derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]));
  const spki = publicKey.export({ format: "der", type: "spki" });
  const tbs = derSeq(
    derTag(0xa0, derInt(2)),
    derInt(serial),
    ecdsaSha256,
    issuer,
    derSeq(derTime(notBefore), derTime(notAfter)),
    subject,
    spki
  );
  const sig = crypto.sign("sha256", tbs, signerKey);
  return derSeq(tbs, ecdsaSha256, derBitString(sig)).toString("base64");
}

function makeSignedJws(payload: Record<string, unknown>, spoofAppleName = true) {
  const root = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const leaf = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const now = new Date("2026-12-23T00:00:00.000Z");
  const notBefore = new Date("2026-01-01T00:00:00.000Z");
  const notAfter = new Date("2028-01-01T00:00:00.000Z");
  const rootName = spoofAppleName
    ? makeName("Apple Root CA - G3", "Apple Inc.")
    : makeName("Test Root CA", "Example Org");
  const leafName = makeName("Leaf Signer", "Example Org");
  const rootB64 = makeEcCert(
    rootName,
    rootName,
    root.publicKey,
    root.privateKey,
    1,
    notBefore,
    notAfter
  );
  const leafB64 = makeEcCert(
    leafName,
    rootName,
    leaf.publicKey,
    root.privateKey,
    2,
    notBefore,
    notAfter
  );
  const headerPart = Buffer.from(
    JSON.stringify({ alg: "ES256", x5c: [leafB64, rootB64] })
  ).toString("base64url");
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.sign("sha256", Buffer.from(`${headerPart}.${payloadPart}`, "utf8"), {
    key: leaf.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return { jws: `${headerPart}.${payloadPart}.${sig.toString("base64url")}`, now };
}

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

describe("appleAppAccountTokenForUserId", () => {
  it("returns a stable UUID-shaped token per account", () => {
    const a = appleAppAccountTokenForUserId("507f1f77bcf86cd799439011");
    const b = appleAppAccountTokenForUserId("507f1f77bcf86cd799439011");
    const c = appleAppAccountTokenForUserId("507f1f77bcf86cd799439012");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.length).toBe(36);
    expect(a[8]).toBe("-");
    expect(a[13]).toBe("-");
    expect(a[18]).toBe("-");
    expect(a[23]).toBe("-");
  });
});

describe("validateAppleNotificationBundleId", () => {
  it("accepts only the canonical bundle identifier", () => {
    expect(validateAppleNotificationBundleId({ bundleId: APPLE_IAP_BUNDLE_ID })).toBe(true);
    expect(validateAppleNotificationBundleId({ bundleId: "com.other.app" })).toBe(false);
    expect(validateAppleNotificationBundleId(null)).toBe(false);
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

  it("rejects 2-cert chains when pinned Apple verification is required", () => {
    const { jws, now } = makeSignedJws(
      {
        bundleId: APPLE_IAP_BUNDLE_ID,
        productId: "net.lakesidegames.ahdclient.champion.monthly",
        transactionId: "1001",
        originalTransactionId: "1000",
        expiresDate: Date.parse("2099-01-01T00:00:00.000Z"),
        environment: "Production",
      },
      true
    );
    expect(verifyAppleSignedTransaction(jws, { now })).toEqual({
      ok: false,
      reason: "invalid_chain",
    });
  });

  it("rejects 3-cert chains whose intermediate is not a CA certificate", () => {
    const root = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const inter = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const leaf = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const now = new Date("2026-12-23T00:00:00.000Z");
    const notBefore = new Date("2026-01-01T00:00:00.000Z");
    const notAfter = new Date("2028-01-01T00:00:00.000Z");
    const rootName = makeName("Apple Root CA - G3", "Apple Inc.");
    const interName = makeName("Non-CA Dev Cert", "Example Org");
    const leafName = makeName("Forged Child", "Example Org");
    const rootB64 = makeEcCert(
      rootName,
      rootName,
      root.publicKey,
      root.privateKey,
      1,
      notBefore,
      notAfter
    );
    const interB64 = makeEcCert(
      interName,
      rootName,
      inter.publicKey,
      root.privateKey,
      2,
      notBefore,
      notAfter
    );
    const leafB64 = makeEcCert(
      leafName,
      interName,
      leaf.publicKey,
      inter.privateKey,
      3,
      notBefore,
      notAfter
    );
    const headerPart = Buffer.from(
      JSON.stringify({ alg: "ES256", x5c: [leafB64, interB64, rootB64] })
    ).toString("base64url");
    const payloadPart = Buffer.from(
      JSON.stringify({
        bundleId: APPLE_IAP_BUNDLE_ID,
        productId: "net.lakesidegames.ahdclient.champion.monthly",
        transactionId: "1002",
        originalTransactionId: "1002",
        environment: "Production",
      })
    ).toString("base64url");
    const sig = crypto.sign("sha256", Buffer.from(`${headerPart}.${payloadPart}`, "utf8"), {
      key: leaf.privateKey,
      dsaEncoding: "ieee-p1363",
    });
    const jws = `${headerPart}.${payloadPart}.${sig.toString("base64url")}`;
    expect(verifyAppleSignedTransaction(jws, { now })).toEqual({
      ok: false,
      reason: "chain_verification_failed",
    });
  });

  it("rejects non-Production environments in production unless explicitly allowed", () => {
    const prevEnv = process.env.SENTRY_ENVIRONMENT;
    const prevAllow = process.env.APPLE_IAP_ALLOW_SANDBOX;
    try {
      process.env.SENTRY_ENVIRONMENT = "production";
      delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      expect(isAppleIapEnvironmentAllowed("Production")).toBe(true);
      expect(isAppleIapEnvironmentAllowed("Sandbox")).toBe(false);
      expect(isAppleIapEnvironmentAllowed("Xcode")).toBe(false);
      expect(isAppleIapEnvironmentAllowed("Unknown")).toBe(false);

      process.env.APPLE_IAP_ALLOW_SANDBOX = "1";
      expect(isAppleIapEnvironmentAllowed("Sandbox")).toBe(true);
    } finally {
      if (prevEnv === undefined) delete process.env.SENTRY_ENVIRONMENT;
      else process.env.SENTRY_ENVIRONMENT = prevEnv;
      if (prevAllow === undefined) delete process.env.APPLE_IAP_ALLOW_SANDBOX;
      else process.env.APPLE_IAP_ALLOW_SANDBOX = prevAllow;
    }
  });

  it("extracts signedDate, environment, and normalized appAccountToken for a valid chain", () => {
    const token = appleAppAccountTokenForUserId("507f1f77bcf86cd799439011").toUpperCase();
    const { jws, now } = makeSignedJws({
      bundleId: APPLE_IAP_BUNDLE_ID,
      productId: "net.lakesidegames.ahdclient.supporter_plus.monthly",
      transactionId: "2002",
      originalTransactionId: "2000",
      expiresDate: Date.parse("2027-01-23T00:00:00.000Z"),
      signedDate: Date.parse("2026-12-23T00:00:00.000Z"),
      environment: "Sandbox",
      appAccountToken: token,
    });
    const res = verifyAppleSignedTransaction(jws, { allowTestChain: true, now });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.transaction.tier).toBe("supporter-plus");
      expect(res.transaction.environment).toBe("Sandbox");
      expect(res.transaction.appAccountToken).toBe(token.toLowerCase());
      expect(res.transaction.signedDate?.toISOString()).toBe("2026-12-23T00:00:00.000Z");
    }
  });
});
