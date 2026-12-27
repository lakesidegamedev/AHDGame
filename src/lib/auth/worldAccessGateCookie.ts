import { getSessionCookieOptions } from "@/lib/auth/sessionCookie";
import { WORLD_ACCESS_GATE_COOKIE } from "./worldAccessGate";

interface CookieSetter {
  set(name: string, value: string, options: Record<string, unknown>): void;
}

/**
 * Set or clear the world-access hint cookie read by `src/proxy.ts`.
 * Shares the auth cookie's scope (host-only when `AHD_COOKIE_HOST_ONLY=true`).
 */
export async function setWorldAccessGateCookie(
  store: CookieSetter,
  needsAccess: boolean
): Promise<void> {
  const options = await getSessionCookieOptions();
  if (needsAccess) {
    store.set(WORLD_ACCESS_GATE_COOKIE, "1", options);
  } else {
    store.set(WORLD_ACCESS_GATE_COOKIE, "", { ...options, maxAge: 0 });
  }
}
