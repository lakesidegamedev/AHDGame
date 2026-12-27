import { loginIdentifierFilter } from "@/lib/auth/accountFields/rules";
import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { createHash, randomBytes, randomUUID } from "crypto";
import { getDb } from "@/lib/mongodb";
import { SignJWT } from "jose";
import { cookies } from "next/headers";
import { getJwtSecret, getSessionCookieOptions, getTrackingCookieOptions } from "@/lib/auth";
import { needsCharacterHint } from "@/lib/auth/characterGate";
import { setCharacterGateCookie } from "@/lib/auth/characterGateCookie";
import { resolveReauthIssuedAt } from "@/lib/auth/sessionIssue";
import { authMigrationFenceAbsentFilter, isAuthMigrationFenced } from "@/lib/auth/sourceFence";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { getClientIp, getBaseUrl } from "@/lib/utils/network";
import { AUTH_LIMITS, rateLimitResponse } from "@/lib/api/rateLimit";
import { durableRateLimit } from "@/lib/api/rateLimit.mongo";
import { parseJsonBody } from "@/lib/api/validate";
import { loginBodySchema } from "@/lib/api/schemas/auth";
import { handleRouteError, internalError, errorResponse } from "@/lib/api/errors";
import { classifyDevice } from "@/lib/utils/userAgent";
import { checkIpFireAndForget } from "@/lib/ip/ipteoh";
import { getCfFingerprint, isEmptyCfFingerprint } from "@/lib/utils/cfFingerprint";

import { recordAudit } from "@/lib/audit/recordAudit";
import type { ActionAuditNet } from "@/lib/db/types/actionAuditLog";
import {
  isUnifiedMigrationCohort,
  migratePasswordLoginToUnified,
} from "@/lib/auth/unifiedMigration";
import { issueUnifiedGameSession } from "@/lib/auth/unifiedGameSession";
import { recordIdentitySignals } from "@/lib/identityHistory/recordObservation";
import { authConfig } from "@/lib/config/auth";
import {
  centralCheckPassword,
  centralHealUnknownAccount,
  decideCentralLogin,
  getCentralLoginModeFor,
  isLongPasswordForCentral,
  recordLoginFallback,
  recordLongPasswordLogin,
  shadowCheckPassword,
} from "@/lib/auth/centralLogin";
import { decideSupersededLogin, SIGN_IN_UNAVAILABLE_MESSAGE } from "@/lib/auth/accountFields/rules";
import { startLakesideHop } from "@/lib/auth/centralLogin/hop";
import { loginDestination } from "@/lib/auth/lakesideLoginReturn";
import { usersCollection } from "@/lib/db/repositories/users";
import { refreshNotificationSummaryIfStale } from "@/lib/notifications/summaryService";
import type { Document } from "mongodb";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { activityLogCollection } from "@/lib/db/repositories/activityLog";

// One random, unused hash per process gives unknown accounts a real bcrypt
// comparison at the same cost as account registration, without a stored credential.
const dummyPasswordHash = bcrypt.hashSync(randomBytes(32).toString("base64url"), 12);

/** Partially redact an IP for display in forensic surfaces — never store the
 * raw address in `actionAuditLog.net` (plan §3.1 "net" doc-comment). */
function maskIp(ip: string): string {
  if (!ip || ip === "unknown") return "unknown";
  if (ip.includes(":")) {
    const parts = ip.split(":");
    return `${parts.slice(0, 3).join(":")}::`;
  }
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.xxx` : "unknown";
}

/** One-way hash so alt-detection can still match "same IP" across rows
 * without a second copy of the raw address anywhere in the audit spine. */
function hashIp(ip: string): string | undefined {
  if (!ip || ip === "unknown") return undefined;
  return createHash("sha256").update(ip).digest("hex").slice(0, 32);
}

// POST /api/auth/login — Authenticates a user with email/username and password, sets an HTTP-only JWT cookie.
// Auth: public
// Errors: 400, 401, 403, 429
export async function POST(request: Request) {
  try {
    if (authConfig.brokerSsoOnly()) {
      return errorResponse(
        403,
        "Sign in with your A House Divided account to play on this server."
      );
    }
    const clientIp = await getClientIp();
    const limit = await durableRateLimit(
      `login:${clientIp}`,
      AUTH_LIMITS.maxRequests,
      AUTH_LIMITS.windowMs
    );
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, loginBodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { email, password, fingerprint, deviceKey, fingerprintComponents, returnTo } =
      parsed.data;

    // Built once and reused for every outcome below — masked/hashed IP,
    // pass-through fingerprint/deviceKey (already opaque client-side
    // identifiers, never raw PII), and the device class. `trackingId` is
    // read (not minted) here so failed attempts still carry it.
    const netBase: ActionAuditNet = {
      ipMasked: maskIp(clientIp),
      ipHash: hashIp(clientIp),
      fingerprint: fingerprint || undefined,
      deviceKey: deviceKey || undefined,
      trackingId: (await cookies()).get("__ahd_track")?.value,
      uaClass: classifyDevice(request.headers.get("user-agent")),
    };

    const db = await getDb();
    const usersCollectionHandle = usersCollection<Document>(db);

    // Find user by email or username
    const user = await usersCollectionHandle.findOne(loginIdentifierFilter(email));

    if (!user) {
      // Perform dummy bcrypt compare to prevent timing-based username enumeration
      await bcrypt.compare(password, dummyPasswordHash);
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", name: email.toLowerCase() },
        net: netBase,
        outcome: "rejected",
        reason: "invalid_credentials",
      });
      return errorResponse(401, "Invalid credentials");
    }

    // Check if user is banned
    if (user.isBanned) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", id: user._id, name: user.username },
        net: netBase,
        outcome: "rejected",
        reason: "banned",
      });
      return errorResponse(403, "banned", {
        extra: { reason: user.banReason || "Violation of rules" },
      });
    }

    // Fenced accounts never authenticate via legacy password login. Same
    // 401 body as a bad password so fenced vs unknown is indistinguishable.
    // The exact migration cohort may use the retained digest only to redrive
    // its already fenced operation. This path never grants a legacy session.
    if (isAuthMigrationFenced(user)) {
      const isRecoveryCohort =
        authConfig.unifiedCohortEnabled() && isUnifiedMigrationCohort(user._id.toString());
      const isRecoveryPassword =
        isRecoveryCohort && user.password && (await bcrypt.compare(password, user.password));
      if (isRecoveryPassword) {
        const target = await migratePasswordLoginToUnified(user._id.toString(), password);
        const cookieStore = await cookies();
        const sessionUser = await issueUnifiedGameSession({
          db,
          cookieStore,
          sourceId: user._id.toString(),
          issuerSubject: target.userId,
          user,
        });
        return NextResponse.json({
          message: "Login successful",
          user: sessionUser,
        });
      }
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", id: user._id, name: user.username },
        net: netBase,
        outcome: "rejected",
        reason: "invalid_credentials",
      });
      return errorResponse(401, "Invalid credentials");
    }

    // Verify password — reject OAuth-only accounts that have no password set
    const userKey = user._id.toString();
    const centralMode = getCentralLoginModeFor(userKey);
    let isValidPassword: boolean;
    if (!user.password && user.passwordSupersededAt && centralMode === "central") {
      // The password lives centrally and no local copy exists, so an outage cannot fall back.
      const superseded = isLongPasswordForCentral(password)
        ? "reject"
        : decideSupersededLogin(await centralCheckPassword(userKey, password));
      if (superseded === "unavailable") {
        recordAudit({
          source: "api",
          category: "auth",
          action: "auth.login",
          subject: { type: "user", id: user._id, name: user.username },
          net: netBase,
          outcome: "rejected",
          reason: "central_unavailable",
        });
        return errorResponse(503, SIGN_IN_UNAVAILABLE_MESSAGE, {
          headers: { "Cache-Control": "private, no-store" },
        });
      }
      isValidPassword = superseded === "accept";
    } else if (centralMode === "central" && user.password && !isLongPasswordForCentral(password)) {
      const central = await centralCheckPassword(userKey, password);
      const decision = decideCentralLogin(central);
      if (decision.action === "fallback-local") {
        isValidPassword = await bcrypt.compare(password, user.password);
        recordLoginFallback(userKey, isValidPassword ? "ok" : "wrong", central);
      } else if (decision.action === "heal-local") {
        isValidPassword = await bcrypt.compare(password, user.password);
        void centralHealUnknownAccount(user, isValidPassword ? "ok" : "wrong");
      } else {
        isValidPassword = decision.action === "accept";
      }
    } else {
      isValidPassword = Boolean(user.password && (await bcrypt.compare(password, user.password)));
      if (centralMode !== "off" && user.password) {
        const local = isValidPassword ? "ok" : "wrong";
        // Too long to hold centrally: the local copy decides and no bridge call is made.
        if (isLongPasswordForCentral(password)) recordLongPasswordLogin(userKey, local);
        else shadowCheckPassword(userKey, password, local);
      }
    }

    if (!isValidPassword) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", id: user._id, name: user.username },
        net: netBase,
        outcome: "rejected",
        reason: "invalid_credentials",
      });
      return errorResponse(401, "Invalid credentials");
    }

    if (authConfig.unifiedCohortEnabled() && isUnifiedMigrationCohort(user._id.toString())) {
      const target = await migratePasswordLoginToUnified(user._id.toString(), password);
      const cookieStore = await cookies();
      const sessionUser = await issueUnifiedGameSession({
        db,
        cookieStore,
        sourceId: user._id.toString(),
        issuerSubject: target.userId,
        user,
      });
      return NextResponse.json({
        message: "Login successful",
        user: sessionUser,
      });
    }

    // Persistent tracking cookie for anti-fraud duplicate detection.
    // Re-use existing value so the ID survives across logins; generate a new one only on first visit.
    const cookieStore = await cookies();
    const existingTrack = cookieStore.get("__ahd_track")?.value;
    const trackingId = existingTrack || randomUUID();

    const device = classifyDevice(request.headers.get("user-agent"));

    // Server-side Cloudflare edge fingerprint — mirrors the fingerprint
    // components backfill below: always refresh `lastCf`, and backfill
    // `registrationCf` only when this account never captured one (legacy
    // accounts created before this field existed).
    const cf = getCfFingerprint(request.headers);

    // Update last login, IP, token identifier, fingerprint, and tracking ID.
    // Each identity signal carries its own `*At` stamp so staleness can be
    // judged per signal (src/lib/auth/identitySignals.ts) — `lastLogin` is not
    // a valid proxy for signals written conditionally below.
    const observedAt = new Date();
    const issued = await resolveReauthIssuedAt(user.authRevokedAt);
    if (!issued.ok) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", id: user._id, name: user.username },
        net: netBase,
        outcome: "rejected",
        reason: "invalid_credentials",
      });
      return errorResponse(401, "Invalid credentials");
    }
    const token = await new SignJWT({
      userId: user._id.toString(),
      email: user.email,
      username: user.username,
      role: user.role,
      isAdmin: user.isAdmin || false,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(issued.iat)
      .setExpirationTime("7d")
      .sign(getJwtSecret());

    const updateFields: Record<string, unknown> = {
      lastLogin: observedAt,
      lastKnownIp: clientIp,
      lastKnownIpAt: observedAt,
      lastAuthToken: token.slice(-12), // Store last 12 chars of token for identification
      trackingId,
      trackingIdAt: observedAt,
      lastDevice: device,
    };

    if (!isEmptyCfFingerprint(cf)) {
      updateFields.lastCf = cf;
      if (user.registrationCf == null) {
        updateFields.registrationCf = cf;
      }
    }

    // Stamps live INSIDE these guards on purpose: a login from a browser with
    // cleared/blocked localStorage refreshes `lastLogin` without re-observing
    // the device key, so stamping unconditionally would make a year-old key
    // read as fresh forever.
    if (fingerprint) {
      updateFields.lastFingerprint = fingerprint;
      updateFields.lastFingerprintAt = observedAt;
    }
    if (deviceKey) {
      updateFields.deviceKey = deviceKey;
      updateFields.deviceKeyAt = observedAt;
    }
    if (fingerprintComponents) {
      updateFields.lastFingerprintComponents = fingerprintComponents;
    }

    // Keep authRevokedAt. Conditional match on the snapshot plus current
    // password/ban so a concurrent reset/logout/ban cannot be overwritten by
    // a login that already verified the old credential.
    const updateResult = await usersCollectionHandle.updateOne(
      {
        _id: user._id,
        isBanned: { $ne: true },
        password: user.password,
        ...issued.snapshotFilter,
        ...authMigrationFenceAbsentFilter(),
      },
      {
        $set: updateFields,
        // Add fingerprint to history if it's new
        ...(fingerprint ? { $addToSet: { fingerprintHistory: fingerprint } } : {}),
      }
    );

    if (updateResult.matchedCount !== 1) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.login",
        subject: { type: "user", id: user._id, name: user.username },
        net: netBase,
        outcome: "rejected",
        reason: "invalid_credentials",
      });
      return errorResponse(401, "Invalid credentials");
    }

    cookieStore.set(AUTH_COOKIE_NAME, token, await getSessionCookieOptions());

    // Seed the character-creation hint cookie so a player with no character is
    // redirected to /create-character from their first navigation (the /api/auth/me
    // self-healer reconciles it against DB truth thereafter). hasCompletedSetup is
    // the existing proxy the post-login client redirect already keys off of.
    await setCharacterGateCookie(
      cookieStore,
      needsCharacterHint({
        role: user.role,
        isAdmin: user.isAdmin === true,
        hasCharacter: user.hasCompletedSetup ?? true,
      })
    );

    if (!existingTrack) {
      cookieStore.set("__ahd_track", trackingId, await getTrackingCookieOptions());
    }

    // Fire-and-forget: log the login event for admin activity tracking.
    // If this insert fails, the login itself is unaffected.
    activityLogCollection<Document>(db)
      .insertOne({
        type: "login",
        timestamp: new Date(),
        userId: user._id,
        username: user.username as string,
        ipAddress: clientIp ?? undefined,
        userAgent: request.headers.get("user-agent") ?? undefined,
        fingerprint: fingerprint || undefined,
        trackingId,
        deviceKey: deviceKey || undefined,
      })
      .catch(() => {});

    // Identity history runs. A login is the best-sourced observation there is,
    // so it records both tracks. Fire-and-forget, like the activityLog insert
    // above: history is evidence, never part of the login contract.
    recordIdentitySignals(db, {
      userId: user._id,
      ip: clientIp,
      fingerprint,
      observedAt,
      source: "login",
    });

    // Refresh the 6-hour DeepSeek notification briefing if stale on login.
    void refreshNotificationSummaryIfStale(db, user._id, {
      now: observedAt,
      reason: "login",
    }).catch(() => {});

    recordAudit({
      source: "api",
      category: "auth",
      action: "auth.login",
      subject: { type: "user", id: user._id, name: user.username },
      net: { ...netBase, trackingId, uaClass: device },
      outcome: "ok",
    });

    // Fire-and-forget: backfill IP details for users missing them.
    // Only runs if ipDetectionEnabled is on and this user has no ipDetails yet.
    if (!user.ipDetails) {
      gameConfigCollection(db)
        .findOne({ _id: "default" }, { projection: { ipDetectionEnabled: 1 } })
        .then((config) => {
          if (config?.ipDetectionEnabled) {
            checkIpFireAndForget(clientIp).then((ipDetails) => {
              if (ipDetails) {
                usersCollectionHandle
                  .updateOne({ _id: user._id }, { $set: { ipDetails } })
                  .catch(() => {});
              }
            });
          }
        })
        .catch(() => {});
    }

    // Central mode only: a successful sign-in also opens a Lakeside session.
    const lakesideHop =
      centralMode === "central"
        ? await startLakesideHop({
            userId: userKey,
            destination: loginDestination(returnTo, {
              role: user.role,
              isAdmin: user.isAdmin === true,
              hasCompletedSetup: user.hasCompletedSetup ?? true,
            }),
            cookieStore,
            fallbackOrigin: getBaseUrl(request),
          })
        : null;

    return NextResponse.json({
      message: "Login successful",
      ...(lakesideHop ? { lakesideHop } : {}),
      user: {
        id: user._id.toString(),
        email: user.email,
        username: user.username,
        displayName: user.displayName,
        role: user.role,
        hasCompletedSetup: user.hasCompletedSetup ?? true, // Default true for admins/legacy users
        isAdmin: user.isAdmin || false,
      },
    });
  } catch (error) {
    return handleRouteError(error instanceof Error ? internalError("Login failed", error) : error);
  }
}
