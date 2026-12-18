import crypto from "node:crypto";
import type { PatreonTier } from "@/lib/db/types/patreon";

export const APPLE_IAP_BUNDLE_ID = "net.lakesidegames.ahdclient";

export const APPLE_PRODUCT_TO_TIER: Record<string, Exclude<PatreonTier, null>> = {
  "net.lakesidegames.ahdclient.supporter.monthly": "supporter",
  "net.lakesidegames.ahdclient.supporter_plus.monthly": "supporter-plus",
  "net.lakesidegames.ahdclient.champion.monthly": "supporter-plus-plus",
};

export interface VerifiedAppleTransaction {
  tier: Exclude<PatreonTier, null>;
  productId: string;
  transactionId: string;
  originalTransactionId: string;
  expiresAt: Date | null;
  environment: string;
  revoked: boolean;
}

export type AppleVerifyResult =
  { ok: true; transaction: VerifiedAppleTransaction } | { ok: false; reason: string };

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

function isAppleRootSubject(subject: string): boolean {
  return subject.includes("Apple Root CA") && subject.includes("Apple Inc.");
}

export interface VerifyOptions {
  /** Skip Apple Root CA subject check in unit tests using a self-signed test chain. */
  allowTestChain?: boolean;
  /** Override current time for deterministic tests. */
  now?: Date;
}

export type AppleJwsPayloadResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; reason: string };

/**
 * Verifies any Apple StoreKit 2 / App Store Server Notifications V2 JWS
 * (x5c certificate chain + ES256 signature) and returns its decoded JSON payload.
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
    if (Number.isFinite(from) && now.getTime() < from) {
      return { ok: false, reason: "cert_not_yet_valid" };
    }
    if (Number.isFinite(to) && now.getTime() > to) {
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
  if (!options.allowTestChain && !isAppleRootSubject(root.subject)) {
    return { ok: false, reason: "untrusted_root" };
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
 * and extracts the supporter tier and expiry.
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

  const expiresDateMs = typeof payload.expiresDate === "number" ? payload.expiresDate : null;
  const expiresAt =
    expiresDateMs !== null && Number.isFinite(expiresDateMs) ? new Date(expiresDateMs) : null;
  const revoked =
    typeof payload.revocationDate === "number" && Number.isFinite(payload.revocationDate);
  const environment = typeof payload.environment === "string" ? payload.environment : "Production";

  return {
    ok: true,
    transaction: {
      tier,
      productId,
      transactionId,
      originalTransactionId,
      expiresAt,
      environment,
      revoked,
    },
  };
}
