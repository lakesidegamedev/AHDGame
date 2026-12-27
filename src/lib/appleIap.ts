import crypto from "node:crypto";
import type { PatreonTier } from "@/lib/db/types/patreon";
import { servicesConfig } from "@/lib/config/services";

export const APPLE_IAP_BUNDLE_ID = "net.lakesidegames.ahdclient";
const APPLE_LEAF_STOREKIT_OID = "1.2.840.113635.100.6.11.1";
const APPLE_WWDR_INTERMEDIATE_OID = "1.2.840.113635.100.6.2.1";
const KEY_USAGE_OID = "2.5.29.15";
const KEY_USAGE_DIGITAL_SIGNATURE = 0x80;
const KEY_USAGE_KEY_CERT_SIGN = 0x04;

export const APPLE_PRODUCT_TO_TIER: Record<string, Exclude<PatreonTier, null>> = {
  "net.lakesidegames.ahdclient.supporter.monthly": "supporter",
  "net.lakesidegames.ahdclient.supporter_plus.monthly": "supporter-plus",
  "net.lakesidegames.ahdclient.champion.monthly": "supporter-plus-plus",
};

/**
 * Pinned Apple Root CA - G3 certificate; rejects forged self-signed chains claiming Apple's subject.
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
const APPLE_ROOT_CA_G3_SHA256_BYTES = crypto
  .createHash("sha256")
  .update(APPLE_ROOT_CA_G3.raw)
  .digest();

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

export function validateAppleNotificationBundleId(data: Record<string, unknown> | null): boolean {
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

interface DerElement {
  tag: number;
  valueStart: number;
  valueEnd: number;
  nextOffset: number;
}

function readDerElement(buf: Buffer, offset: number, limit: number): DerElement | null {
  if (offset + 2 > limit) return null;
  const tag = buf[offset]!;
  const lenByte = buf[offset + 1]!;
  let len = 0;
  let valueStart = offset + 2;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || valueStart + numOctets > limit) return null;
    for (let i = 0; i < numOctets; i++) {
      len = (len << 8) | buf[valueStart + i]!;
    }
    valueStart += numOctets;
  }
  const valueEnd = valueStart + len;
  if (valueEnd > limit || valueEnd < valueStart) return null;
  return { tag, valueStart, valueEnd, nextOffset: valueEnd };
}

function decodeDerOid(buf: Buffer, start: number, end: number): string | null {
  if (start >= end) return null;
  const first = buf[start]!;
  const parts: number[] = [];
  if (first < 40) {
    parts.push(0, first);
  } else if (first < 80) {
    parts.push(1, first - 40);
  } else {
    parts.push(2, first - 80);
  }
  let value = 0;
  let inArc = false;
  for (let i = start + 1; i < end; i++) {
    const b = buf[i]!;
    if (!inArc && b === 0x80) return null;
    inArc = true;
    if (value > 0x01ffffff) return null;
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(value);
      value = 0;
      inArc = false;
    }
  }
  if (inArc) return null;
  return parts.join(".");
}

interface ParsedCertExtensions {
  oids: Set<string>;
  keyUsageFirstByte: number | null;
}

function parseCertExtensions(cert: crypto.X509Certificate): ParsedCertExtensions | null {
  const raw = cert.raw;
  const outer = readDerElement(raw, 0, raw.length);
  if (!outer || outer.tag !== 0x30) return null;
  const tbs = readDerElement(raw, outer.valueStart, outer.valueEnd);
  if (!tbs || tbs.tag !== 0x30) return null;

  let cursor = tbs.valueStart;
  let extWrapper: DerElement | null = null;
  while (cursor < tbs.valueEnd) {
    const el = readDerElement(raw, cursor, tbs.valueEnd);
    if (!el) return null;
    if (el.tag === 0xa3) {
      extWrapper = el;
      break;
    }
    cursor = el.nextOffset;
  }
  const oids = new Set<string>();
  let keyUsageFirstByte: number | null = null;
  if (!extWrapper) return { oids, keyUsageFirstByte };

  const extSeq = readDerElement(raw, extWrapper.valueStart, extWrapper.valueEnd);
  if (!extSeq || extSeq.tag !== 0x30) return null;

  cursor = extSeq.valueStart;
  while (cursor < extSeq.valueEnd) {
    const ext = readDerElement(raw, cursor, extSeq.valueEnd);
    if (!ext || ext.tag !== 0x30) return null;
    const oidEl = readDerElement(raw, ext.valueStart, ext.valueEnd);
    if (!oidEl || oidEl.tag !== 0x06) return null;
    const oid = decodeDerOid(raw, oidEl.valueStart, oidEl.valueEnd);
    if (!oid) return null;
    oids.add(oid);

    const nextEl = readDerElement(raw, oidEl.nextOffset, ext.valueEnd);
    if (!nextEl) return null;
    const valueEl =
      nextEl.tag === 0x01 ? readDerElement(raw, nextEl.nextOffset, ext.valueEnd) : nextEl;
    if (!valueEl || valueEl.tag !== 0x04) return null;

    if (oid === KEY_USAGE_OID) {
      const bitString = readDerElement(raw, valueEl.valueStart, valueEl.valueEnd);
      if (bitString && bitString.tag === 0x03 && bitString.valueEnd - bitString.valueStart >= 2) {
        keyUsageFirstByte = raw[bitString.valueStart + 1]!;
      }
    }
    cursor = ext.nextOffset;
  }

  return { oids, keyUsageFirstByte };
}

export function isAppleIapEnvironmentAllowed(environment: string): boolean {
  if (environment === "Production") return true;
  if (servicesConfig.appleIapAllowSandbox()) return true;
  return servicesConfig.sentryEnvironment() !== "production";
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
  if (!options.allowTestChain && header.x5c.length !== 3) {
    return { ok: false, reason: "invalid_chain" };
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
      if (!options.allowTestChain && (!issuer.ca || !cert.checkIssued(issuer))) {
        return { ok: false, reason: "chain_verification_failed" };
      }
    }
  }

  const root = certs[certs.length - 1]!;
  if (!options.allowTestChain) {
    const leaf = certs[0]!;
    const intermediate = certs[1]!;
    if (!isPinnedAppleRootCert(root)) {
      return { ok: false, reason: "untrusted_root" };
    }
    if (leaf.ca || !intermediate.ca || !root.ca) {
      return { ok: false, reason: "invalid_chain" };
    }
    const leafExt = parseCertExtensions(leaf);
    const interExt = parseCertExtensions(intermediate);
    if (!leafExt || !interExt) {
      return { ok: false, reason: "invalid_chain" };
    }
    if (
      leafExt.keyUsageFirstByte !== null &&
      (leafExt.keyUsageFirstByte & KEY_USAGE_DIGITAL_SIGNATURE) === 0
    ) {
      return { ok: false, reason: "invalid_chain" };
    }
    if (
      interExt.keyUsageFirstByte === null ||
      (interExt.keyUsageFirstByte & KEY_USAGE_KEY_CERT_SIGN) === 0
    ) {
      return { ok: false, reason: "invalid_chain" };
    }
    if (
      !leafExt.oids.has(APPLE_LEAF_STOREKIT_OID) ||
      !interExt.oids.has(APPLE_WWDR_INTERMEDIATE_OID)
    ) {
      return { ok: false, reason: "invalid_apple_oid" };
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
    typeof payload.environment === "string" && payload.environment.length > 0
      ? payload.environment
      : "Unknown";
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
