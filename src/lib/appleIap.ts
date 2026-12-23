import crypto from "node:crypto";
import type { PatreonTier } from "@/lib/db/types/patreon";

export const APPLE_IAP_BUNDLE_ID = "net.lakesidegames.ahdclient";

export const APPLE_PRODUCT_TO_TIER: Record<string, Exclude<PatreonTier, null>> = {
  "net.lakesidegames.ahdclient.supporter.monthly": "supporter",
  "net.lakesidegames.ahdclient.supporter_plus.monthly": "supporter-plus",
  "net.lakesidegames.ahdclient.champion.monthly": "supporter-plus-plus",
};

/**
 * Official Apple Root CA - G3 certificate (valid 2014-04-30 to 2039-04-30).
 * Pinned directly so forged self-signed chains claiming Apple's subject are rejected.
 */
const APPLE_ROOT_CA_G3_PEM = [
  "-----BEGIN CERTIFICATE-----",
  "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS",
  "QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u",
  "IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN",
  "MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS",
  "b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y",
  "aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49",
  "AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf",
  "TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517",
  "IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr",
  "MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA",
  "MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4",
  "at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM",
  "6BgD56KyKA==",
  "-----END CERTIFICATE-----",
].join("\n");

const APPLE_ROOT_CA_G3 = new crypto.X509Certificate(APPLE_ROOT_CA_G3_PEM);
const APPLE_ROOT_CA_G3_SHA256_BYTES = crypto.createHash("sha256").update(APPLE_ROOT_CA_G3.raw).digest();

export interface VerifiedAppleTransaction {
  tier: Exclude<PatreonTier, null>;
  productId: string;
  transactionId: string;
  originalTransactionId: string;
  appAccountToken: string | null;
  expiresAt: Date | null;
  signedDate: Date | null;
  environment: string;
  revoked: boolean;
}

export type AppleVerifyResult =
  { ok: true; transaction: VerifiedAppleTransaction } | { ok: false; reason: string };

/**
 * Deterministic UUID bound to one user account for StoreKit 2 appAccountToken.
 */
export function appleAppAccountTokenForUserId(userId: string): string {
  const hash = crypto.createHash("sha256").update(`ahd-apple-iap-v1:${userId}`).digest();
  const bytes = Buffer.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isPinnedAppleRootCert(cert: crypto.X509Certificate): boolean {
  const digest = crypto.createHash("sha256").update(cert.raw).digest();
  if (digest.length !== APPLE_ROOT_CA_G3_SHA256_BYTES.length) return false;
  return crypto.timingSafeEqual(digest, APPLE_ROOT_CA_G3_SHA256_BYTES);
}

export function validateAppleNotificationBundleId(
  data: Record<string, unknown> | null
): boolean {
  if (!data) return false;
  return data.bundleId === APPLE_IAP_BUNDLE_ID;
}

function decodeBase64Url(input: string): Buffer | null {
  if (!input || input.length > 65536) return null;
  try {
    return Buffer.from(input, "base64url");
  } catch {
    return null;
  }
}

function parseJsonObject(buf: Buffer): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(buf.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function derToCert(b64: string): crypto.X509Certificate | null {
  try {
    const der = Buffer.from(b64, "base64");
    if (der.length === 0) return null;
    return new crypto.X509Certificate(der);
  } catch {
    return null;
  }
}

function parseTimestampMs(value: unknown): Date | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return new Date(value);
}

function normalizeOptionalToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return trimmed;
}

export interface VerifyOptions {
  /** Skip pinned Apple Root CA check in unit tests using a self-signed test chain. */
  allowTestChain?: boolean;
  /** Override current time for deterministic tests. */
  now?: Date;
}

export type AppleJwsPayloadResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; reason: string };

/**
 * Verifies any Apple StoreKit 2 / App Store Server Notifications V2 JWS
 * (x5c certificate chain anchored to Apple Root CA - G3 + ES256 signature)
 * and returns its decoded JSON payload.
 */
export function verifyAppleSignedJwsPayload(
  jws: string,
  options: VerifyOptions = {}
): AppleJwsPayloadResult {
  if (typeof jws !== "string" || jws.length < 32 || jws.length > 65536) {
    return { ok: false, reason: "malformed_jws" };
  }
  const parts = jws.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "malformed_jws" };
  }
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const headerBuf = decodeBase64Url(headerPart);
  const payloadBuf = decodeBase64Url(payloadPart);
  const sigBuf = decodeBase64Url(sigPart);
  if (!headerBuf || !payloadBuf || !sigBuf) {
    return { ok: false, reason: "invalid_encoding" };
  }

  const header = parseJsonObject(headerBuf);
  if (!header || header.alg !== "ES256" || !Array.isArray(header.x5c) || header.x5c.length < 2) {
    return { ok: false, reason: "invalid_header" };
  }
  if (header.x5c.length > 5) {
    return { ok: false, reason: "invalid_chain" };
  }

  const certs: crypto.X509Certificate[] = [];
  for (const entry of header.x5c) {
    if (typeof entry !== "string") return { ok: false, reason: "invalid_chain" };
    const cert = derToCert(entry);
    if (!cert) return { ok: false, reason: "invalid_chain" };
    certs.push(cert);
  }

  const now = options.now ?? new Date();
  for (let i = 0; i < certs.length; i++) {
    const cert = certs[i]!;
    const from = Date.parse(cert.validFrom);
    const to = Date.parse(cert.validTo);
    if (!Number.isFinite(from) || now.getTime() < from) {
      return { ok: false, reason: "cert_not_yet_valid" };
    }
    if (!Number.isFinite(to) || now.getTime() > to) {
      return { ok: false, reason: "cert_expired" };
    }
    if (i + 1 < certs.length) {
      const issuer = certs[i + 1]!;
      if (!cert.verify(issuer.publicKey)) {
        return { ok: false, reason: "chain_verification_failed" };
      }
    }
  }

  const root = certs[certs.length - 1]!;
  if (!options.allowTestChain) {
    const pinnedExact = isPinnedAppleRootCert(root);
    const signedByPinned = pinnedExact || root.verify(APPLE_ROOT_CA_G3.publicKey);
    if (!signedByPinned) {
      return { ok: false, reason: "untrusted_root" };
    }
    if (!pinnedExact) {
      const rootFrom = Date.parse(APPLE_ROOT_CA_G3.validFrom);
      const rootTo = Date.parse(APPLE_ROOT_CA_G3.validTo);
      if (now.getTime() < rootFrom || now.getTime() > rootTo) {
        return { ok: false, reason: "cert_expired" };
      }
    }
  }

  const leaf = certs[0]!;
  const signedData = Buffer.from(`${headerPart}.${payloadPart}`, "utf8");
  const sigOk = crypto.verify(
    "sha256",
    signedData,
    { key: leaf.publicKey, dsaEncoding: "ieee-p1363" },
    sigBuf
  );
  if (!sigOk) {
    return { ok: false, reason: "invalid_signature" };
  }

  const payload = parseJsonObject(payloadBuf);
  if (!payload) {
    return { ok: false, reason: "invalid_payload" };
  }
  return { ok: true, payload };
}

/**
 * Verifies a StoreKit 2 JWS signed transaction (x5c certificate chain + ES256 signature)
 * and extracts the supporter tier, expiry, environment, and account token.
 */
export function verifyAppleSignedTransaction(
  jws: string,
  options: VerifyOptions = {}
): AppleVerifyResult {
  const verified = verifyAppleSignedJwsPayload(jws, options);
  if (!verified.ok) return verified;
  const payload = verified.payload;
  if (payload.bundleId !== APPLE_IAP_BUNDLE_ID) {
    return { ok: false, reason: "bundle_mismatch" };
  }
  const productId = typeof payload.productId === "string" ? payload.productId : "";
  const tier = APPLE_PRODUCT_TO_TIER[productId];
  if (!tier) {
    return { ok: false, reason: "unknown_product" };
  }
  const transactionId =
    typeof payload.transactionId === "string"
      ? payload.transactionId
      : String(payload.transactionId ?? "");
  const originalTransactionId =
    typeof payload.originalTransactionId === "string"
      ? payload.originalTransactionId
      : String(payload.originalTransactionId ?? "");
  if (!transactionId || !originalTransactionId) {
    return { ok: false, reason: "missing_transaction_id" };
  }

  const expiresAt = parseTimestampMs(payload.expiresDate);
  const signedDate = parseTimestampMs(payload.signedDate);
  const revoked =
    typeof payload.revocationDate === "number" && Number.isFinite(payload.revocationDate);
  const environment =
    payload.environment === "Sandbox" || payload.environment === "Xcode"
      ? payload.environment
      : "Production";
  const appAccountToken = normalizeOptionalToken(payload.appAccountToken);

  return {
    ok: true,
    transaction: {
      tier,
      productId,
      transactionId,
      originalTransactionId,
      appAccountToken,
      expiresAt,
      signedDate,
      environment,
      revoked,
    },
  };
}
