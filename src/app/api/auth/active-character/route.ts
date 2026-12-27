// PATCH — Switches the active character for any authenticated account.
// Switching has no GET handler: a GET switch link (or its prefetch) would
// change the active character without the player choosing to.
// Auth: requireBasicAuth
// Errors: 401 (unauthenticated), 404 (character not found or not owned)

import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { assertSameOrigin } from "@/lib/api/assertSameOrigin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody, schemas } from "@/lib/api/validate";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { recordAudit } from "@/lib/audit/recordAudit";
import { getClientIp } from "@/lib/utils/network";
import { createHash } from "crypto";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { invalidateCachedUser } from "@/lib/auth/userDocCache";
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

async function handlePATCH(request: Request) {
  try {
    const originError = assertSameOrigin(request);
    if (originError) return originError;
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
    invalidateCachedUser(auth.user.userId);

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

export const PATCH = withNoStore(handlePATCH);
