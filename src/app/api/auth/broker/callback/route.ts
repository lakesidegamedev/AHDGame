import { timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { SignJWT } from "jose";
import { ObjectId, type Document } from "mongodb";
import { authConfig } from "@/lib/config/auth";
import { runtimeConfig } from "@/lib/config/runtime";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import { getJwtSecret, getSessionCookieOptions } from "@/lib/auth";
import { resolveReauthIssuedAt } from "@/lib/auth/sessionIssue";
import { needsCharacterHint } from "@/lib/auth/characterGate";
import { setCharacterGateCookie } from "@/lib/auth/characterGateCookie";
import {
  BROKER_STATE_COOKIE,
  isBrokerSsoConfigured,
  isHexObjectId,
  parseBrokerAdminIds,
  sanitizeReturnPath,
} from "@/lib/auth/brokerSso";
import { applyPendingWorldAccessGrant, isUserAdmittedToWorld } from "@/lib/auth/worldAccess";
import { needsWorldAccessHint } from "@/lib/auth/worldAccessGate";
import { setWorldAccessGateCookie } from "@/lib/auth/worldAccessGateCookie";
import { getDb } from "@/lib/mongodb";
import { usersCollection } from "@/lib/db/repositories/users";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { getBaseUrl } from "@/lib/utils/network";

const PRIVATE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/** GET /api/auth/broker/callback: redeem broker handoff and start a host-only session. */
export async function GET(request: Request) {
  const baseUrl = trimTrailingSlashes(runtimeConfig.publicBaseUrl() || getBaseUrl(request));
  const redirectTo = (path: string) =>
    NextResponse.redirect(new URL(path, baseUrl), { headers: PRIVATE_HEADERS });

  if (!isBrokerSsoConfigured()) {
    return redirectTo("/login?error=broker_unavailable");
  }

  const cookieStore = await cookies();
  const clearStateCookie = (response: NextResponse) => {
    response.cookies.set(BROKER_STATE_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: runtimeConfig.nodeEnv() === "production" || baseUrl.startsWith("https://"),
      path: "/api/auth/broker/callback",
      maxAge: 0,
    });
    return response;
  };

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const rawStateCookie = cookieStore.get(BROKER_STATE_COOKIE)?.value;
  if (!code || !state || !rawStateCookie) {
    return clearStateCookie(redirectTo("/login?error=broker_state"));
  }

  let storedState = "";
  let returnTo: string | null = null;
  try {
    const parsed = JSON.parse(rawStateCookie) as { state?: unknown; returnTo?: unknown };
    storedState = typeof parsed.state === "string" ? parsed.state : "";
    returnTo = sanitizeReturnPath(typeof parsed.returnTo === "string" ? parsed.returnTo : null);
  } catch {
    return clearStateCookie(redirectTo("/login?error=broker_state"));
  }

  if (!storedState || !safeEqualString(storedState, state)) {
    return clearStateCookie(redirectTo("/login?error=broker_state"));
  }

  const brokerInternalUrl = trimTrailingSlashes(authConfig.brokerInternalUrl()!);
  const brokerInternalToken = authConfig.brokerInternalToken()!;
  let redeemBody: unknown;
  try {
    const res = await fetch(`${brokerInternalUrl}/internal/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${brokerInternalToken}`,
      },
      body: JSON.stringify({ code }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      return clearStateCookie(redirectTo("/login?error=broker_exchange"));
    }
    redeemBody = await res.json();
  } catch {
    return clearStateCookie(redirectTo("/login?error=broker_unavailable"));
  }

  const identity = (redeemBody as { identity?: unknown } | null)?.identity as
    { provider?: unknown; id?: unknown; username?: unknown; email?: unknown } | undefined;
  if (
    !identity ||
    identity.provider !== "ahd" ||
    typeof identity.id !== "string" ||
    !isHexObjectId(identity.id) ||
    typeof identity.username !== "string" ||
    !identity.username.trim()
  ) {
    return clearStateCookie(redirectTo("/login?error=broker_identity"));
  }

  const userIdStr = identity.id.toLowerCase();
  const userOid = new ObjectId(userIdStr);
  const displayName = identity.username.trim();
  const usernameLower = displayName.toLowerCase();
  const fallbackEmail = `${userIdStr}@accounts.local`;
  const incomingEmail =
    typeof identity.email === "string" && identity.email.trim()
      ? identity.email.trim().toLowerCase()
      : fallbackEmail;
  const isConfiguredAdmin = parseBrokerAdminIds().has(userIdStr);

  const db = await getDb();
  const users = usersCollection<Document>(db);
  const now = new Date();

  let userDoc: Document | null = await users.findOne({ _id: userOid });
  if (userDoc?.isBanned === true) {
    const reason = encodeURIComponent(
      typeof userDoc.banReason === "string" && userDoc.banReason
        ? userDoc.banReason
        : "Violation of rules"
    );
    return clearStateCookie(redirectTo(`/banned?reason=${reason}`));
  }

  // Handle prod username or email renames without failing sign-in on unique index clashes.
  const freeConflictingField = async (field: "username" | "email", value: string) => {
    const conflict = await users.findOne({ _id: { $ne: userOid }, [field]: value });
    if (!conflict) return;
    const suffix = String(conflict._id).slice(-6);
    const replacement =
      field === "username"
        ? `${value}_old_${suffix}`
        : `renamed_${String(conflict._id)}@accounts.local`;
    await users.updateOne(
      { _id: conflict._id },
      { $set: { [field]: replacement, updatedAt: now } }
    );
  };

  if (userDoc) {
    const updateSet: Record<string, unknown> = {
      displayName,
      lastLogin: now,
      updatedAt: now,
    };
    if (userDoc.username !== usernameLower) {
      await freeConflictingField("username", usernameLower);
      updateSet.username = usernameLower;
    }
    if (incomingEmail !== fallbackEmail && userDoc.email !== incomingEmail) {
      await freeConflictingField("email", incomingEmail);
      updateSet.email = incomingEmail;
    }
    if (isConfiguredAdmin) {
      updateSet.isAdmin = true;
      updateSet.role = "admin";
    }
    await users.updateOne({ _id: userOid }, { $set: updateSet });
    userDoc = { ...userDoc, ...updateSet };
  } else {
    await freeConflictingField("username", usernameLower);
    await freeConflictingField("email", incomingEmail);
    const newDoc: Document = {
      _id: userOid,
      username: usernameLower,
      displayName,
      email: incomingEmail,
      emailVerifiedAt: now,
      role: isConfiguredAdmin ? "admin" : "player",
      isAdmin: isConfiguredAdmin,
      hasCompletedSetup: false,
      activeCharacterCount: 0,
      createdAt: now,
      updatedAt: now,
      lastLogin: now,
    };
    try {
      await users.insertOne(newDoc);
      userDoc = newDoc;
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      userDoc = await users.findOne({ _id: userOid });
      if (!userDoc) throw error;
    }
  }

  const activeUserDoc = await applyPendingWorldAccessGrant(db, userDoc);

  const effectiveRole = typeof activeUserDoc.role === "string" ? activeUserDoc.role : "player";
  const effectiveIsAdmin = activeUserDoc.isAdmin === true || effectiveRole === "admin";
  const hasWorldAccess = isUserAdmittedToWorld({
    role: effectiveRole,
    isAdmin: effectiveIsAdmin,
    worldAccessGrantedAt: activeUserDoc.worldAccessGrantedAt as Date | null | undefined,
  });

  const existingChar = await charactersCollection(db).findOne(
    activeUserDoc.activeCharacterId
      ? { _id: activeUserDoc.activeCharacterId, userId: userOid }
      : { userId: userOid },
    { projection: { _id: 1 } }
  );
  const hasCharacter = Boolean(existingChar);

  const issued = await resolveReauthIssuedAt(
    activeUserDoc.authRevokedAt instanceof Date ? activeUserDoc.authRevokedAt : undefined
  );
  if (!issued.ok) {
    return clearStateCookie(redirectTo("/login?error=broker_exchange"));
  }

  const token = await new SignJWT({
    userId: userIdStr,
    email: typeof activeUserDoc.email === "string" ? activeUserDoc.email : incomingEmail,
    username: typeof activeUserDoc.username === "string" ? activeUserDoc.username : usernameLower,
    role: effectiveRole,
    isAdmin: effectiveIsAdmin,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(issued.iat)
    .setExpirationTime("7d")
    .sign(getJwtSecret());

  const gateEnabled = authConfig.worldAccessGateEnabled();
  const needsWorldAccess = needsWorldAccessHint({
    gateEnabled,
    role: effectiveRole,
    isAdmin: effectiveIsAdmin,
    hasWorldAccess,
  });
  let destination = hasCharacter ? "/profile" : "/create-character";
  if (needsWorldAccess) {
    destination =
      returnTo && (returnTo === "/access" || returnTo.startsWith("/access?"))
        ? returnTo
        : "/access";
  } else if (returnTo && returnTo !== "/login" && returnTo !== "/register") {
    destination = returnTo;
  }

  const response = clearStateCookie(redirectTo(destination));
  response.cookies.set(AUTH_COOKIE_NAME, token, await getSessionCookieOptions());
  await setCharacterGateCookie(
    response.cookies,
    needsCharacterHint({
      role: effectiveRole,
      isAdmin: effectiveIsAdmin,
      hasCharacter,
    })
  );
  await setWorldAccessGateCookie(response.cookies, needsWorldAccess);
  return response;
}
