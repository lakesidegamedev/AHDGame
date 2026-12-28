/**
 * Pure world-access gate logic shared by proxy middleware and Node routes.
 *
 * This module must stay free of Node-only and database imports so `src/proxy.ts`
 * can import it directly.
 */

export const WORLD_ACCESS_GATE_COOKIE = "ahd-needs-world-access";

const ALLOWLIST_EXACT = new Set<string>(["/"]);

const ALLOWLIST_PREFIXES = [
  "/api",
  "/_next",
  "/access",
  "/login",
  "/register",
  "/logout",
  "/auth",
  "/banned",
  "/maintenance",
  "/unauthorized",
  "/about",
  "/terms",
  "/privacy",
  "/contact",
  "/faq",
  "/changelog",
  "/guides",
  "/wiki",
];

/**
 * True when a signed-in account without world access should be redirected to
 * `/access` from this path. Public pages, auth routes, `/access`, and static
 * assets stay open.
 */
export function isWorldAccessGatedPath(pathname: string): boolean {
  if (ALLOWLIST_EXACT.has(pathname)) return false;

  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  if (lastSegment.includes(".")) return false;

  for (const prefix of ALLOWLIST_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return false;
  }

  return true;
}

/**
 * True when the world-access hint cookie should be set for this account.
 * Admins and moderators bypass the invite gate automatically.
 */
export function needsWorldAccessHint(args: {
  gateEnabled: boolean;
  role: string;
  isAdmin?: boolean;
  hasWorldAccess: boolean;
}): boolean {
  if (!args.gateEnabled) return false;
  if (args.isAdmin === true || args.role === "admin" || args.role === "moderator") return false;
  return !args.hasWorldAccess;
}
