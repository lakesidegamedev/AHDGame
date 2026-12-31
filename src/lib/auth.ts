import { isTokenRevokedByCutoff } from "@/lib/auth/revocationCutoff";
import type { StaffRole } from "@/lib/staff/rules";
import { cache } from "react";
import { cookies } from "next/headers";
import { jwtVerify, SignJWT, errors as joseErrors } from "jose";
import { ObjectId, type Db } from "mongodb";
import { z } from "zod";
import * as Sentry from "@sentry/nextjs";
import { getDb } from "@/lib/mongodb";
import { getCharactersCollection, getUsersCollection } from "@/lib/db/collections";
import {
  getCachedUser,
  hasAccountDeletion,
  invalidateCachedUser,
  setCachedUser,
} from "@/lib/auth/userDocCache";
import { isAuthMigrationFenced } from "@/lib/auth/sourceFence";
import type { Character } from "@/lib/db/types/character";
import type { User } from "@/lib/db/types/user";
import { getValidatedEnv } from "@/lib/config/validatedEnv";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { getSessionCookieOptions } from "@/lib/auth/sessionCookie";
import { CHARACTER_GATE_COOKIE } from "@/lib/auth/characterGate";
import { WORLD_ACCESS_GATE_COOKIE } from "@/lib/auth/worldAccessGate";
import { unifiedSessionIsCurrent } from "@/lib/auth/unifiedSession";
import { authConfig } from "@/lib/config/auth";
import { runtimeConfig } from "@/lib/config/runtime";

export { getSessionCookieOptions } from "@/lib/auth/sessionCookie";

export function getJwtSecret(): Uint8Array {
  const secret =
    runtimeConfig.nodeEnv() === "test"
      ? authConfig.authSecretForTests()
      : getValidatedEnv().AUTH_SECRET;

  return new TextEncoder().encode(secret);
}

/** OAuth flow cookie options (state, mode, returnUrl) — same domain as auth cookies. */
export async function getOAuthStateCookieOptions(maxAge: number = 300) {
  return getSessionCookieOptions({ maxAge });
}

/** Compatibility cookie read only by desktop clients at their account endpoint. */
export async function getDesktopLinkCookieOptions() {
  return getSessionCookieOptions({ path: "/api/client/account" });
}

/** Shared tracking cookie options - use for all `__ahd_track` cookie sets. */
export async function getTrackingCookieOptions() {
  return getSessionCookieOptions({ maxAge: 60 * 60 * 24 * 180 }); // ~6 months
}

/** Shape enforced after JWT verification - rejects malformed or unexpected claim objects. */
export const userPayloadSchema = z.object({
  userId: z.string(),
  email: z.string(),
  username: z.string(),
  role: z.string(),
  isAdmin: z.boolean().optional(),
  authSource: z.literal("unified").optional(),
  sid: z.string().uuid().optional(),
  iat: z.number().optional(),
  readOnlyPreview: z.literal(true).optional(),
  previewActor: z.string().min(1).max(64).optional(),
  previewTicket: z.number().int().positive().optional(),
  previewSeat: z.literal(true).optional(),
});

export type UserPayload = z.infer<typeof userPayloadSchema>;

function isAuthTokenRevoked(user: User, payload: UserPayload): boolean {
  return isTokenRevokedByCutoff(user.authRevokedAt, payload.iat);
}

// A valid session whose account unexpectedly vanished warrants an error-tracker
// warning. Ban enforcement, account deletion and logout are expected cleanup;
// retain their breadcrumbs without raising separate issues.
const SUSPICIOUS_AUTH_CLEAR_REASONS = new Set(["auth_me:user_not_found"]);

/**
 * Clear the auth-token cookie.
 *
 * `reason` is required for diagnostic instrumentation. It is always recorded as
 * a Sentry breadcrumb (so the session-clear shows up in the trail before any
 * subsequent auth error), and *suspicious* reasons additionally raise a
 * warning-level event. Use a stable identifier like `route_path:condition`
 * (e.g. `client_nav:user_lookup_null`) so tag-based filters group cleanly.
 */
export async function clearAuthCookie(reason: string) {
  // Breadcrumb (not an event): forensic context that survives into the next
  // captured error in this scope, without creating its own error issue.
  Sentry.addBreadcrumb({
    category: "auth",
    type: "info",
    level: "info",
    message: `Auth cookie cleared (${reason})`,
    data: { reason },
  });
  // Only genuinely anomalous clears become their own event.
  if (SUSPICIOUS_AUTH_CLEAR_REASONS.has(reason)) {
    Sentry.captureMessage(`Suspicious auth cookie clear (${reason})`, {
      level: "warning",
      tags: { component: "auth", action: "cookie_cleared", reason },
    });
  }
  try {
    const cookieStore = await cookies();
    if (typeof cookieStore.set !== "function") return;
    const expired = await getSessionCookieOptions({ maxAge: 0 });
    cookieStore.set(AUTH_COOKIE_NAME, "", expired);
    // Tear down the character-creation and world-access hint cookies alongside
    // the session so a logged-out browser is never redirected on stale hints.
    cookieStore.set(CHARACTER_GATE_COOKIE, "", expired);
    cookieStore.set(WORLD_ACCESS_GATE_COOKIE, "", expired);
  } catch {
    // Some tests and utility-only invocations run without an active request scope.
    // In those contexts we still want the auth guard to fail closed rather than
    // turning a 401/403 path into a 500 while attempting cookie cleanup.
  }
}

function mapUserToAuthUser(user: User, payload: UserPayload): AuthUser {
  if (payload.readOnlyPreview === true) {
    return {
      userId: payload.userId,
      username: payload.username,
      email: payload.email,
      role: "player",
      isAdmin: false,
      isModerator: false,
      isBanned: user.isBanned === true,
      activeCharacterId: user.activeCharacterId ? user.activeCharacterId.toString() : null,
      ...(user.experimentalFeatures === true ? { experimentalFeatures: true } : {}),
      ...(user.vpnWhitelisted === true ? { vpnWhitelisted: true } : {}),
      readOnlyPreview: true,
    };
  }
  // Privilege derives from the current DB account record only. The verified
  // JWT claims are identity (which account this session is for); a correctly
  // signed but stale token minted before a demotion must never re-grant
  // staff access, and a stale player-claim token must never mask a promotion.
  const isAdmin = user.isAdmin === true || user.role === "admin";
  // junior_dev is read-only staff. It is deliberately NOT isModerator: every
  // gameplay bypass keyed on isModerator stays closed to it.
  const isJuniorDev = !isAdmin && user.role === "junior_dev";
  return {
    userId: payload.userId,
    username: payload.username,
    email: payload.email,
    role: user.role,
    isAdmin,
    isModerator: isAdmin || user.role === "moderator",
    ...(isJuniorDev ? { isJuniorDev: true } : {}),
    isBanned: user.isBanned === true,
    activeCharacterId: user.activeCharacterId ? user.activeCharacterId.toString() : null,
    // Only present when opted in, so the rest of the auth shape is unchanged.
    ...(user.experimentalFeatures === true ? { experimentalFeatures: true } : {}),
    ...(user.vpnWhitelisted === true ? { vpnWhitelisted: true } : {}),
  };
}

export interface AuthUser {
  userId: string;
  username: string;
  email: string;
  role: string;
  isAdmin?: boolean;
  isModerator?: boolean;
  /** Read-only staff. Never implies isAdmin or isModerator. */
  isJuniorDev?: boolean;
  /** True when the underlying user has been banned. Read directly from the DB
   * record on every auth resolution so banned accounts with stale JWTs are
   * caught immediately without waiting for cookie expiry. */
  isBanned?: boolean;
  /** Multi-profile aware: the user's currently-active character id (hex) or null. */
  activeCharacterId?: string | null;
  /** Opt-in to experimental features, read from the account record. */
  experimentalFeatures?: boolean;
  /** Staff granted this account VPN access; it is never VPN-gated. */
  vpnWhitelisted?: boolean;
  /** Read-only support preview session; staff privileges are stripped and mutations are blocked. */
  readOnlyPreview?: boolean;
}

export interface AuthUserWithCharacter extends AuthUser {
  hasCharacter: boolean;
  character?: Character;
  actionsViewMode?: User["actionsViewMode"];
}

/**
 * Verify JWT token and return user payload
 * Returns null if token is invalid or missing
 *
 * Low-level JWT check only: signature, expiry, and claim shape. It performs
 * no DB access and grants no privilege. Use getAuthUser(),
 * getAuthUserWithCharacter(), or getAuthUserFromToken() for the DB-bound
 * principal whose role/isAdmin/isModerator come from the current account
 * record; stale claims in the payload are identity only.
 */
export async function verifyAuthToken(token: string): Promise<UserPayload | null> {
  // `jose` throws `JOSEError` (or a subclass like `JWTExpired`,
  // `JWSSignatureVerificationFailed`) when the token itself is bad. Those
  // map to "log this user out" — return null. Anything else (env validation
  // hiccup, unexpected SDK error, etc.) is a transient failure and MUST
  // propagate so the caller returns 5xx without clearing the auth cookie;
  // previously a bare `catch { return null }` here let any transient throw
  // log users out at random.
  let payload: unknown;
  try {
    // Pin the algorithm and require both time claims. Every signing path
    // (password, Discord/Google OAuth, offline singleplayer proxy, silent
    // refresh) issues HS256 with iat+exp, so anything else is foreign.
    // `requiredClaims` rejects missing iat/exp as a JOSE failure (null).
    // jose does not check iat range or exp-vs-iat ordering without
    // maxTokenAge (deliberately unused: sliding expiry has no total cap),
    // so those are enforced below.
    ({ payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ["HS256"],
      requiredClaims: ["iat", "exp"],
    }));
  } catch (err) {
    if (err instanceof joseErrors.JOSEError) {
      Sentry.addBreadcrumb({
        category: "auth.verify",
        level: "info",
        message: `verifyAuth: JOSE error (${err.name})`,
        data: { name: err.name, joseMessage: err.message },
      });
      return null;
    }
    throw err;
  }

  const parsed = userPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    Sentry.addBreadcrumb({
      category: "auth.verify",
      level: "info",
      message: "verifyAuth: payload schema rejected",
      data: { issues: parsed.error.issues.slice(0, 3) },
    });
    return null;
  }
  // JOSE requires both claims above. The shared payload type also serves
  // utility callers, so it remains optional while verified values are checked
  // here for finite ranges and ordering.
  const raw = payload as Record<string, unknown>;
  const nowSec = Math.floor(Date.now() / 1000);
  const reject = (reason: string, data: Record<string, unknown>) => {
    Sentry.addBreadcrumb({
      category: "auth.verify",
      level: "info",
      message: `verifyAuth: ${reason}`,
      data,
    });
    return null;
  };
  const { iat } = parsed.data;
  if (iat !== undefined) {
    if (!Number.isSafeInteger(iat) || iat < 0 || iat > nowSec) {
      return reject("time claim rejected (iat)", { iat });
    }
  }
  const { exp } = raw;
  if (exp !== undefined) {
    if (typeof exp !== "number" || !Number.isFinite(exp)) {
      return reject("time claim rejected (exp)", { exp: typeof exp });
    }
    if (iat !== undefined && !(exp > iat)) {
      return reject("time claim rejected (exp not after iat)", { iat, exp });
    }
  }
  if (parsed.data.readOnlyPreview === true) {
    if (iat === undefined || typeof exp !== "number" || exp - iat > 600) {
      return reject("read-only preview lifetime rejected", { iat, exp });
    }
  }
  return parsed.data;
}

export async function verifyAuth(): Promise<UserPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(AUTH_COOKIE_NAME)?.value;

  if (!token) {
    Sentry.addBreadcrumb({
      category: "auth.verify",
      level: "info",
      message: "verifyAuth: no auth-token cookie",
    });
    return null;
  }
  return verifyAuthToken(token);
}

/**
 * A session is a staff candidate when the verified JWT still carries a staff
 * claim or the cached DB record still shows staff. Either signal forces an
 * uncached account read before any grant below, so a demotion denies on the
 * next request even though the process cache still holds the stale record.
 */
function isStaffCandidate(payload: UserPayload, cached: User | undefined): boolean {
  return (
    payload.isAdmin === true ||
    payload.role === "admin" ||
    payload.role === "moderator" ||
    payload.role === "junior_dev" ||
    cached?.isAdmin === true ||
    cached?.role === "admin" ||
    cached?.role === "moderator" ||
    cached?.role === "junior_dev"
  );
}

async function resolveUserDoc(db: Db, userId: string, payload: UserPayload): Promise<User | null> {
  const cached = getCachedUser(userId);
  const users = await getUsersCollection(db);
  const filter = { _id: new ObjectId(userId) };

  if (cached && !isStaffCandidate(payload, cached)) {
    // Deletion reservations, bans, revocations, role changes, and character
    // switches must take effect on every replica immediately.
    const admission = await users.findOne(filter, {
      projection: {
        accountDeletion: 1,
        isBanned: 1,
        authRevokedAt: 1,
        activeCharacterId: 1,
        role: 1,
        isAdmin: 1,
      },
      readPreference: "primary",
    });
    if (
      admission &&
      !hasAccountDeletion(admission) &&
      admission.isBanned !== true &&
      (admission.authRevokedAt?.getTime() ?? null) === (cached.authRevokedAt?.getTime() ?? null) &&
      (admission.activeCharacterId?.toString() ?? null) ===
        (cached.activeCharacterId?.toString() ?? null) &&
      (admission.role ?? null) === (cached.role ?? null) &&
      (admission.isAdmin === true) === (cached.isAdmin === true)
    ) {
      return cached;
    }
    invalidateCachedUser(userId);
    if (!admission || hasAccountDeletion(admission) || admission.isBanned === true) return null;
  }

  const user = await users.findOne(filter, { readPreference: "primary" });
  if (!user || hasAccountDeletion(user)) {
    invalidateCachedUser(userId);
    return null;
  }
  setCachedUser(userId, user);
  return user;
}

/**
 * Resolve a DB-bound principal from a raw session token.
 *
 * This wrapper owns the DB role checks: role/isAdmin/isModerator on the
 * returned principal always reflect the current account record, never the
 * token claims. Returns null for bad tokens, deleted/banned accounts, and
 * revoked tokens; throws (no grant) when the account read itself fails.
 */
export async function getAuthUserFromToken(
  token: string,
  preVerifiedPayload?: UserPayload
): Promise<AuthUser | null> {
  const payload = preVerifiedPayload ?? (await verifyAuthToken(token));
  if (!payload) return null;
  const user = await resolveUserDoc(await getDb(), payload.userId, payload);
  if (!user || user.isBanned === true) return null;
  if (
    !payload.readOnlyPreview &&
    isAuthMigrationFenced(user) &&
    !(await unifiedSessionIsCurrent(await getDb(), payload))
  )
    return null;
  if (isAuthTokenRevoked(user, payload)) return null;
  return mapUserToAuthUser(user, payload);
}

/**
 * Get authenticated user from JWT token
 * Returns null if not authenticated or user no longer exists in database
 *
 * Wrapped in React `cache()` so repeated calls within a single server render
 * (a page that resolves the viewer in several components) share one resolution.
 */
export const getAuthUser = cache(async (): Promise<AuthUser | null> => {
  const payload = await verifyAuth();
  if (!payload) return null;

  // Verify user still exists in database (handles case where user was deleted)
  const user = await resolveUserDoc(await getDb(), payload.userId, payload);

  if (!user) return null;
  if (user.isBanned === true) return null;
  if (
    !payload.readOnlyPreview &&
    isAuthMigrationFenced(user) &&
    !(await unifiedSessionIsCurrent(await getDb(), payload))
  )
    return null;
  if (isAuthTokenRevoked(user, payload)) return null;

  return mapUserToAuthUser(user, payload);
});

/**
 * Get authenticated user and check if they have a character
 * Returns null if not authenticated
 */
export const getAuthUserWithCharacter = cache(async (): Promise<AuthUserWithCharacter | null> => {
  const payload = await verifyAuth();
  if (!payload) return null;

  // Single DB handle for user + character lookups (avoids nested getAuthUser -> getDb + getDb).
  const db = await getDb();
  const user = await resolveUserDoc(db, payload.userId, payload);

  if (!user) return null;
  if (user.isBanned === true) return null;
  if (
    !payload.readOnlyPreview &&
    isAuthMigrationFenced(user) &&
    !(await unifiedSessionIsCurrent(db, payload))
  )
    return null;
  if (isAuthTokenRevoked(user, payload)) return null;

  const authUser = mapUserToAuthUser(user, payload);
  const characters = await getCharactersCollection(db);
  // Resolve active character by activeCharacterId if set (multi-character support for admins),
  // falling back to userId lookup for regular players. The userId check in the activeCharacterId
  // path prevents a user from pointing to another user's character.
  const characterQuery = user.activeCharacterId
    ? { _id: user.activeCharacterId, userId: new ObjectId(authUser.userId) }
    : { userId: new ObjectId(authUser.userId) };
  const character = await characters.findOne(characterQuery);

  return {
    ...authUser,
    hasCharacter: !!character,
    character: character || undefined,
    ...(user.actionsViewMode && { actionsViewMode: user.actionsViewMode }),
  };
});

/**
 * Get authenticated admin user
 * Returns null if not authenticated or not admin
 */
export async function getAuthAdmin(): Promise<AuthUserWithCharacter | null> {
  const user = await getAuthUserWithCharacter();
  if (!user || user.readOnlyPreview || !user.isAdmin) return null;

  return user;
}

/**
 * Get authenticated moderator or admin user.
 * Returns null if not authenticated or not at least moderator role.
 */
export async function getAuthModerator(): Promise<AuthUserWithCharacter | null> {
  const user = await getAuthUserWithCharacter();
  if (!user || user.readOnlyPreview || !user.isModerator) return null;

  return user;
}

/**
 * Get an authenticated junior dev (read-only staff). Returns null for anyone
 * else, admins included: callers use this only as the read-only fallback after
 * the admin or moderator check has already failed.
 */
export async function getAuthJuniorDev(): Promise<AuthUserWithCharacter | null> {
  const user = await getAuthUserWithCharacter();
  if (!user || user.readOnlyPreview || !user.isJuniorDev) return null;

  return user;
}

/**
 * Get an authenticated staff member of any role (admin, moderator, junior
 * dev) with the role resolved. Returns null for everyone else. Page loaders
 * use this; API routes use requireAdmin / requireModerator.
 */
export async function getAuthStaff(): Promise<
  (AuthUserWithCharacter & { staffRole: StaffRole }) | null
> {
  const user = await getAuthUserWithCharacter();
  if (!user || user.readOnlyPreview) return null;
  const staffRole: StaffRole | null = user.isAdmin
    ? "admin"
    : user.isModerator
      ? "moderator"
      : user.isJuniorDev
        ? "junior_dev"
        : null;
  return staffRole ? { ...user, staffRole } : null;
}

/**
 * Silent session refresh extends cookie expiry only. It keeps the original
 * verified sign-in iat and is not a reauthentication.
 */

export type SilentRefreshClaims = {
  userId: string;
  email: string;
  username: string;
  role: string;
  isAdmin: boolean;
};

export type SilentRefreshResult =
  { ok: true; token: string; iat: number } | { ok: false; reason: "not_due" | "invalid_iat" };

/** Match the existing client-nav window: refresh when fewer than 24h remain. */
const REFRESH_WITHIN_SECONDS = 60 * 60 * 24;

function isUsableIssuedAt(iat: unknown, nowSec: number): iat is number {
  return typeof iat === "number" && Number.isSafeInteger(iat) && iat >= 0 && iat <= nowSec;
}

function readVerifiedSession(
  payload: unknown
): { userId: string; iat: unknown; exp: unknown } | null {
  if (!payload || typeof payload !== "object") return null;
  const { userId, iat, exp } = payload as Record<string, unknown>;
  if (typeof userId !== "string" || userId.length === 0) return null;
  return { userId, iat, exp };
}

/**
 * Re-sign a still-valid session JWT, copying the verified iat. Missing,
 * non-integer, or future iat fails closed (no new cookie).
 */
export async function refreshSessionPreservingIssuedAt(
  token: string,
  claims: SilentRefreshClaims,
  secret: Uint8Array,
  nowMs: number = Date.now()
): Promise<SilentRefreshResult> {
  if (!Number.isFinite(nowMs)) return { ok: false, reason: "invalid_iat" };
  const nowSec = Math.floor(nowMs / 1000);
  if (!Number.isSafeInteger(nowSec)) return { ok: false, reason: "invalid_iat" };

  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(token, secret, { algorithms: ["HS256"] }));
  } catch {
    return { ok: false, reason: "invalid_iat" };
  }

  const session = readVerifiedSession(payload);
  if (!session || session.userId !== claims.userId) {
    return { ok: false, reason: "invalid_iat" };
  }
  // Re-signing would drop what makes these sessions what they are: a look-only
  // session stays look-only until it ends, and a Lakeside one is tied to its record.
  const { readOnlyPreview, authSource } = payload as Record<string, unknown>;
  if (readOnlyPreview !== undefined || authSource !== undefined) {
    return { ok: false, reason: "not_due" };
  }

  if (!isUsableIssuedAt(session.iat, nowSec)) {
    return { ok: false, reason: "invalid_iat" };
  }

  const { exp } = session;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp - nowSec >= REFRESH_WITHIN_SECONDS) {
    return { ok: false, reason: "not_due" };
  }

  const freshToken = await new SignJWT({
    userId: claims.userId,
    email: claims.email,
    username: claims.username,
    role: claims.role,
    isAdmin: claims.isAdmin,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(session.iat)
    .setExpirationTime("7d")
    .sign(secret);

  return { ok: true, token: freshToken, iat: session.iat };
}
