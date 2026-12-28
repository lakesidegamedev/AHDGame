import { NextResponse } from "next/server";
import { forbidden } from "@/lib/api/errors";
import { runtimeConfig } from "@/lib/config/runtime";

/**
 * Origin/Referer validation for state-changing, human-only endpoints.
 *
 * This is defense-in-depth alongside the `sameSite: lax` auth cookie (which
 * already blocks most cross-site cookie use) and an anti-automation signal: a
 * script driving the site from another origin will be rejected.
 *
 * Policy:
 *   - No Origin/Referer header → allow. Browsers omit Origin on same-origin
 *     GETs, and same-site navigations may carry neither; the cookie's sameSite
 *     attribute is the backstop there. We do not block header-less requests.
 *   - Origin host equals the request Host -> allow (same-origin, covers every
 *     deployment, staging, and localhost with no hardcoding).
 *   - Origin host in the explicit allowlist (NEXT_PUBLIC_BASE_URL + the
 *     comma-separated ALLOWED_ORIGINS env) → allow.
 *   - Otherwise → 403.
 */
function hostOf(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  try {
    return new URL(trimmed).host.toLowerCase();
  } catch {
    return null;
  }
}

function allowedOriginHosts(): Set<string> {
  const hosts = new Set<string>();
  const base = hostOf(runtimeConfig.publicBaseUrl() ?? null);
  if (base) hosts.add(base);
  for (const raw of (runtimeConfig.allowedOrigins() ?? "").split(",")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Accept either a bare host or a full URL.
    hosts.add((hostOf(trimmed) ?? trimmed).toLowerCase());
  }
  return hosts;
}

function rejectCrossOrigin(): NextResponse {
  return NextResponse.json(forbidden("Cross-origin request rejected.").toJson(), { status: 403 });
}

export interface AssertSameOriginOptions {
  /** Reject requests carrying neither Origin nor Referer unless Sec-Fetch-Site is same-origin. */
  requireHeader?: boolean;
}

/**
 * Returns a 403 response if the request's Origin/Referer is cross-origin and
 * not allowlisted, or `null` if the request may proceed.
 */
export function assertSameOrigin(
  request: Request,
  options?: AssertSameOriginOptions
): NextResponse | null {
  const rawOrigin = request.headers.get("origin");
  const rawReferer = request.headers.get("referer");

  let claimedHost: string | null = null;
  if (rawOrigin !== null) {
    claimedHost = hostOf(rawOrigin);
    if (!claimedHost) return rejectCrossOrigin();
  } else if (rawReferer !== null) {
    claimedHost = hostOf(rawReferer);
    if (!claimedHost) return rejectCrossOrigin();
  } else if (options?.requireHeader) {
    const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
    return fetchSite === "same-origin" ? null : rejectCrossOrigin();
  } else {
    return null;
  }

  const host = request.headers.get("host")?.trim().toLowerCase();
  if (host && claimedHost === host) return null;

  if (allowedOriginHosts().has(claimedHost)) return null;

  return rejectCrossOrigin();
}
