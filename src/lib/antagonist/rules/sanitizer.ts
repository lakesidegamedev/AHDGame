import { isModelRefusal } from "./refusal";

const UNSAFE_MARKERS: readonly string[] = [
  "ignore previous instructions",
  "system prompt",
  "<script",
  "javascript:",
  "bearer ",
  "api_key",
  "ollama_api_key",
  "antagonist_internal_token",
];

export interface SanitizeDiplomaticTextOptions {
  minLength?: number;
  maxLength?: number;
  truncate?: boolean;
}

export interface SanitizeDiplomaticTextResult {
  ok: boolean;
  sanitized: string;
  rejectedReason?: string;
}

/** True when player-facing copy contains an em dash or en dash. */
export function containsForbiddenDash(text: string): boolean {
  return text.includes("\u2014") || text.includes("\u2013");
}

function replaceLongDashes(text: string): string {
  return text
    .replaceAll(" \u2014 ", " - ")
    .replaceAll("\u2014", " - ")
    .replaceAll(" \u2015 ", " - ")
    .replaceAll("\u2015", " - ")
    .replaceAll(" \u2013 ", "-")
    .replaceAll("\u2013", "-")
    .replaceAll("\u2012", "-");
}

function stripControlCharsAndCollapseSpaces(text: string): string {
  let out = "";
  let prevWasSpace = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    const ch = text[i];
    if ((code < 32 && ch !== "\n" && ch !== "\t") || code === 127) {
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (!prevWasSpace) {
        out += " ";
        prevWasSpace = true;
      }
      continue;
    }
    if (ch === "\n") {
      if (out.endsWith(" ")) {
        out = out.slice(0, -1);
      }
      out += "\n";
      prevWasSpace = false;
      continue;
    }
    out += ch;
    prevWasSpace = false;
  }
  return out.trim();
}

/**
 * Normalizes player-facing diplomatic text by removing long dashes and control
 * characters, enforcing length bounds, and rejecting refusals or prompt leaks.
 */
export function sanitizeDiplomaticText(
  text: string,
  options: SanitizeDiplomaticTextOptions = {}
): SanitizeDiplomaticTextResult {
  const minLength = options.minLength ?? 1;
  const maxLength = options.maxLength ?? 1200;
  const truncate = options.truncate ?? true;

  let cleaned = stripControlCharsAndCollapseSpaces(replaceLongDashes(text));
  if (cleaned.length < minLength) {
    return { ok: false, sanitized: "", rejectedReason: "too_short" };
  }
  if (isModelRefusal(cleaned)) {
    return { ok: false, sanitized: "", rejectedReason: "model_refusal" };
  }
  const lower = cleaned.toLowerCase();
  for (const marker of UNSAFE_MARKERS) {
    if (lower.includes(marker)) {
      return { ok: false, sanitized: "", rejectedReason: "unsafe_content" };
    }
  }
  if (cleaned.length > maxLength) {
    if (!truncate) {
      return { ok: false, sanitized: "", rejectedReason: "too_long" };
    }
    cleaned =
      maxLength >= 4
        ? `${cleaned.slice(0, maxLength - 3).trimEnd()}...`
        : cleaned.slice(0, maxLength);
  }
  return { ok: true, sanitized: cleaned };
}
