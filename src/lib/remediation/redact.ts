import { createHash } from "crypto";
import { ObjectId } from "mongodb";

const WEBHOOK_URL_PREFIXES = [
  "https://discord.com/api/webhooks/",
  "http://discord.com/api/webhooks/",
  "https://discordapp.com/api/webhooks/",
  "http://discordapp.com/api/webhooks/",
  "https://ptb.discord.com/api/webhooks/",
  "https://canary.discord.com/api/webhooks/",
  "https://hooks.slack.com/services/",
];

const SECRET_TOKEN_KEYS = new Set([
  "token",
  "bottoken",
  "bot_token",
  "authtoken",
  "auth_token",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "apitoken",
  "api_token",
  "discordtoken",
  "discord_token",
  "bearertoken",
  "bearer_token",
  "oauthtoken",
  "oauth_token",
  "sessiontoken",
  "session_token",
  "authorization",
]);

const URL_TERMINATORS = new Set([
  " ",
  "\t",
  "\n",
  "\r",
  '"',
  "'",
  ")",
  "}",
  "]",
  ",",
  ";",
  "<",
  ">",
]);

/** Deterministic placeholder so plan hashing stays reproducible across plan/apply without printing secrets. */
export function redactSecretString(value: string): string {
  const digest = createHash("sha256").update(value).digest("hex").slice(0, 8);
  return `[REDACTED sha256:${digest}]`;
}

function segmentMatchesSecretKey(segment: string): boolean {
  const lower = segment.trim().toLowerCase();
  if (!lower) return false;
  if (lower.endsWith("ownerservice")) return false;
  if (
    lower.includes("webhook") ||
    lower.includes("secret") ||
    lower.includes("password") ||
    lower.includes("passwd") ||
    lower.includes("apikey") ||
    lower.includes("api_key") ||
    lower.includes("privatekey") ||
    lower.includes("private_key") ||
    lower.includes("signingkey") ||
    lower.includes("signing_key") ||
    lower.includes("authkey") ||
    lower.includes("auth_key")
  ) {
    return true;
  }
  return SECRET_TOKEN_KEYS.has(lower);
}

/** True when a dot-delimited field path or property key refers to a secret credential or webhook URL. */
export function isSecretKeyPath(keyPath: string): boolean {
  return keyPath.split(".").some(segmentMatchesSecretKey);
}

function redactEmbeddedUrls(text: string): string {
  let out = text;
  for (const prefix of WEBHOOK_URL_PREFIXES) {
    let cursor = 0;
    while (cursor < out.length) {
      const idx = out.toLowerCase().indexOf(prefix, cursor);
      if (idx === -1) break;
      let end = idx + prefix.length;
      while (end < out.length && !URL_TERMINATORS.has(out[end])) {
        end += 1;
      }
      const rawUrl = out.slice(idx, end);
      const placeholder = redactSecretString(rawUrl);
      out = out.slice(0, idx) + placeholder + out.slice(end);
      cursor = idx + placeholder.length;
    }
  }
  return out;
}

function redactStringValue(value: string, forceSecret: boolean): string {
  if (forceSecret) return redactSecretString(value);
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed.startsWith("bearer ") ||
    trimmed.startsWith("bot ") ||
    WEBHOOK_URL_PREFIXES.some((prefix) => trimmed.startsWith(prefix))
  ) {
    return redactSecretString(value);
  }
  return redactEmbeddedUrls(value);
}

/**
 * Recursively return a copy of `value` safe to store or print in remediation
 * plans, detect samples, query outputs, and audit history.
 */
export function redactRemediationValue<T>(value: T, insideSecretField = false): T {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return redactStringValue(value, insideSecretField) as T;
  }
  if (typeof value !== "object") return value;
  if (value instanceof Date || value instanceof ObjectId || Buffer.isBuffer(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactRemediationValue(item, insideSecretField)) as T;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const secretField = insideSecretField || isSecretKeyPath(k);
    out[k] = redactRemediationValue(v, secretField);
  }
  return out as T;
}

/** Redact an array of remediation notes or summary strings without mutating the input array. */
export function redactRemediationNotes(notes: string[]): string[] {
  return notes.map((note) => redactEmbeddedUrls(note));
}
