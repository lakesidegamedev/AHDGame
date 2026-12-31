import { SignJWT } from "jose";
import { getJwtSecret, verifyAuthToken } from "@/lib/auth";
import { authConfig } from "@/lib/config/auth";
import { errorResponse } from "@/lib/api/errors";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import type { User } from "@/lib/db/types/user";
import type { NextResponse } from "next/server";

export const SUPPORT_PREVIEW_DEFAULT_TTL_SECONDS = 600;
export const SUPPORT_PREVIEW_MIN_TTL_SECONDS = 60;
export const SUPPORT_PREVIEW_MAX_TTL_SECONDS = 600;
export const SUPPORT_PREVIEW_MIN_SECRET_LENGTH = 32;
export const READ_ONLY_PREVIEW_CODE = "READ_ONLY_PREVIEW";
export const READ_ONLY_PREVIEW_MESSAGE =
  "Read-only support preview cannot modify data or access admin endpoints.";
const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
};

export type SupportPreviewAuthResult = "ok" | "unconfigured" | "unauthorized";

export function verifySupportPreviewServiceAuth(request: Request): SupportPreviewAuthResult {
  const expected = authConfig.supportPreviewToken()?.trim() ?? "";
  if (expected.length < SUPPORT_PREVIEW_MIN_SECRET_LENGTH) {
    return "unconfigured";
  }
  const header = request.headers.get("authorization") ?? "";
  if (header.length <= 7 || header.slice(0, 7).toLowerCase() !== "bearer ") {
    return "unauthorized";
  }
  const presented = header.slice(7).trim();
  if (!presented) return "unauthorized";
  return timingSafeCompare(presented, expected) ? "ok" : "unauthorized";
}

export function requireSupportPreviewServiceAuth(request: Request): NextResponse | null {
  const auth = verifySupportPreviewServiceAuth(request);
  if (auth === "unconfigured") {
    return errorResponse(503, "Support preview is not configured.", {
      headers: NO_STORE_HEADERS,
    });
  }
  if (auth !== "ok") {
    return errorResponse(401, "Unauthorized", { headers: NO_STORE_HEADERS });
  }
  return null;
}

/** Private to the account holder. A seat preview shows the game, never these. */
const SEAT_PREVIEW_PRIVATE_PATHS = [
  "/api/ask-drawer",
  "/api/auth",
  "/api/client/account",
  "/api/client/link-session",
  "/api/feedback",
  "/api/mail",
  "/api/mobile",
  "/api/moderator",
  "/api/notifications",
  "/api/push",
  "/api/settings",
  "/client",
  "/control",
  "/feedback",
  "/notifications",
  "/settings",
];
const SEAT_PREVIEW_ALLOWED_PATHS = ["/api/auth/logout", "/api/auth/me", "/api/auth/session"];

function isUnder(path: string, roots: readonly string[]): boolean {
  return roots.some((root) => path === root || path.startsWith(`${root}/`));
}

export function isReadOnlyPreviewBlocked(
  method: string,
  pathname: string,
  seatPreview = false
): boolean {
  const upper = method.toUpperCase();
  const trimmed = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const lower = trimmed.toLowerCase();
  if (lower === "/api/admin" || lower.startsWith("/api/admin/")) {
    return true;
  }
  if (
    seatPreview &&
    isUnder(lower, SEAT_PREVIEW_PRIVATE_PATHS) &&
    !isUnder(lower, SEAT_PREVIEW_ALLOWED_PATHS)
  ) {
    return true;
  }
  if (upper === "GET" || upper === "HEAD" || upper === "OPTIONS") {
    return false;
  }
  if (upper === "POST" && lower === "/api/auth/logout") {
    return false;
  }
  return true;
}

export async function isReadOnlyPreviewToken(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const payload = await verifyAuthToken(token).catch(() => null);
  return payload?.readOnlyPreview === true;
}

export async function mintSupportPreviewToken(params: {
  user: Pick<User, "_id" | "email" | "username">;
  actor: string;
  /** The ticket the player filed. Leave out for a seat preview, which hides private pages. */
  ticketNumber?: number;
  ttlSeconds?: number;
  nowMs?: number;
}): Promise<{ token: string; expiresAt: string; ttlSeconds: number }> {
  const requested = params.ttlSeconds ?? SUPPORT_PREVIEW_DEFAULT_TTL_SECONDS;
  const ttlSeconds = Math.min(
    SUPPORT_PREVIEW_MAX_TTL_SECONDS,
    Math.max(SUPPORT_PREVIEW_MIN_TTL_SECONDS, Math.trunc(requested))
  );
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const expSec = nowSec + ttlSeconds;

  const token = await new SignJWT({
    userId: params.user._id.toString(),
    email: params.ticketNumber === undefined ? "" : params.user.email,
    username: params.user.username,
    role: "player",
    isAdmin: false,
    readOnlyPreview: true,
    previewActor: params.actor,
    ...(params.ticketNumber === undefined
      ? { previewSeat: true }
      : { previewTicket: params.ticketNumber }),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(nowSec)
    .setExpirationTime(expSec)
    .sign(getJwtSecret());

  return {
    token,
    expiresAt: new Date(expSec * 1000).toISOString(),
    ttlSeconds,
  };
}
