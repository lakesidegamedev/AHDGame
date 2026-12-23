// GET / PATCH — Switches the active character for any authenticated account
// Auth: requireBasicAuth
// Errors: 401 (unauthenticated), 404 (character not found or not owned)

import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { recordAudit } from "@/lib/audit/recordAudit";
import { getClientIp } from "@/lib/utils/network";
import { createHash } from "crypto";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

const schema = z.object({
  characterId: schemas.objectId,
});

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

/** Resolve the public origin behind reverse proxies so redirects stay absolute. */
function resolvePublicOrigin(request: Request): string {
  const reqUrl = new URL(request.url);
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = forwardedHost || request.headers.get("host")?.trim() || reqUrl.host;
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const rawProto = forwardedProto || reqUrl.protocol.replace(":", "");
  const proto = rawProto === "https" || rawProto === "http" ? rawProto : "https";
  return `${proto}://${host}`;
}

function resolveSwitchRedirectTarget(request: Request): string {
  const origin = resolvePublicOrigin(request);
  const fallback = new URL("/profile", origin).toString();
  const referer = request.headers.get("referer");
  if (!referer) return fallback;
  try {
    const refUrl = new URL(referer);
    const originHost = new URL(origin).host;
    if (
      refUrl.host === originHost &&
      !refUrl.pathname.startsWith("/api/") &&
      !refUrl.pathname.startsWith("/create-character")
    ) {
      return refUrl.toString();
    }
  } catch {
    return fallback;
  }
  return fallback;
}

// GET — Switch active character via URL (used by navbar and native dock links)
async function handleGET(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const switchId = url.searchParams.get("switch");
    if (!switchId || !ObjectId.isValid(switchId)) {
      return errorResponse(400, "Invalid character ID");
    }

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const characterId = new ObjectId(switchId);
    const clientIp = await getClientIp();
    const net = { ipMasked: maskIp(clientIp), ipHash: hashIp(clientIp) };
    const actorKind = auth.user.isAdmin ? "admin" : "player";

    const character = await charactersCollection(db).findOne(
      { _id: characterId, userId },
      { projection: { name: 1 } }
    );
    if (!character) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.switch_character",
        subject: { type: "character", id: characterId },
        actor: { kind: actorKind, userId, name: auth.user.username },
        net,
        outcome: "rejected",
        reason: "character_not_found",
      });
      return errorResponse(404, "Character not found");
    }

    await usersCollection<Document>(db).updateOne(
      { _id: userId },
      { $set: { activeCharacterId: characterId, activeCharacterType: "character" } }
    );

    recordAudit({
      source: "api",
      category: "auth",
      action: "auth.switch_character",
      subject: { type: "character", id: characterId, name: character.name },
      actor: { kind: actorKind, userId, name: auth.user.username },
      net,
      outcome: "ok",
    });

    // Redirect back to wherever they were — same-origin only; a raw referer
    // redirect is an open redirect for anyone who can get a user to click a
    // cross-site link to this URL. Always redirect to an absolute URL so
    // NextResponse.redirect never rejects a bare relative path.
    return NextResponse.redirect(resolveSwitchRedirectTarget(request));
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);

export async function PATCH(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonBody(request, schema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const userId = new ObjectId(auth.user.userId);
    const characterId = new ObjectId(parsed.data.characterId);
    const clientIp = await getClientIp();
    const net = { ipMasked: maskIp(clientIp), ipHash: hashIp(clientIp) };
    const actorKind = auth.user.isAdmin ? "admin" : "player";

    // Verify the character belongs to this account
    const character = await charactersCollection(db).findOne(
      { _id: characterId, userId },
      { projection: { name: 1 } }
    );
    if (!character) {
      recordAudit({
        source: "api",
        category: "auth",
        action: "auth.switch_character",
        subject: { type: "character", id: characterId },
        actor: { kind: actorKind, userId, name: auth.user.username },
        net,
        outcome: "rejected",
        reason: "character_not_found",
      });
      return errorResponse(404, "Character not found");
    }

    await usersCollection<Document>(db).updateOne(
      { _id: userId },
      { $set: { activeCharacterId: characterId, activeCharacterType: "character" } }
    );

    recordAudit({
      source: "api",
      category: "auth",
      action: "auth.switch_character",
      subject: { type: "character", id: characterId, name: character.name },
      actor: { kind: actorKind, userId, name: auth.user.username },
      net,
      outcome: "ok",
    });

    return NextResponse.json({ success: true, characterName: character.name });
  } catch (error) {
    return handleRouteError(error);
  }
}
