import { authConfig } from "@/lib/config/auth";

export const BROKER_STATE_COOKIE = "ahd-broker-state";

/** True when all required broker SSO settings are configured. */
export function isBrokerSsoConfigured(): boolean {
  if (!authConfig.brokerSsoEnabled()) return false;
  const origin = authConfig.brokerOrigin();
  const internalUrl = authConfig.brokerInternalUrl();
  const internalToken = authConfig.brokerInternalToken();
  if (!origin || !internalUrl || !internalToken) return false;
  try {
    const parsedOrigin = new URL(origin);
    const parsedInternal = new URL(internalUrl);
    if (parsedOrigin.protocol !== "https:") return false;
    if (parsedInternal.protocol !== "http:" && parsedInternal.protocol !== "https:") return false;
    return true;
  } catch {
    return false;
  }
}

/** Allow only safe relative return paths starting with a single slash. */
export function sanitizeReturnPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  if (trimmed.includes("\\")) return null;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return null;
  }
  return trimmed;
}

/** Hex-only 24-character ObjectId check without regular expressions. */
export function isHexObjectId(value: string): boolean {
  if (value.length !== 24) return false;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    const isDigit = c >= 48 && c <= 57;
    const isUpperHex = c >= 65 && c <= 70;
    const isLowerHex = c >= 97 && c <= 102;
    if (!isDigit && !isUpperHex && !isLowerHex) return false;
  }
  return true;
}

/** Parse comma-separated AHD user IDs that receive admin access on broker sign-in. */
export function parseBrokerAdminIds(): ReadonlySet<string> {
  const raw = authConfig.brokerAdminUserIds();
  const ids = new Set<string>();
  if (!raw) return ids;
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (isHexObjectId(id)) ids.add(id.toLowerCase());
  }
  return ids;
}
