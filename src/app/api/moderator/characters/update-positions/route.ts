import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireModerator } from "@/lib/api/requireModerator";
import { parseJsonBody } from "@/lib/api/validate";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { createModAuditLog } from "@/lib/modAuditLog";
import { z } from "zod";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import type { Document } from "mongodb";

const positionValue = z.number().int().min(-5).max(5);

const updatePositionsSchema = z.object({
  characterId: z.string().refine((v) => ObjectId.isValid(v), "Invalid characterId"),
  economic: positionValue.optional(),
  social: positionValue.optional(),
});

// PATCH /api/moderator/characters/update-positions — Update a character's economic and social policy positions.
// Auth: requireModerator
// Errors: 400, 403, 404
export async function PATCH(request: Request) {
  try {
    const auth = await requireModerator();
    if (!auth.ok) return auth.response;
    const { user: moderator } = auth;

    const parsed = await parseJsonBody(request, updatePositionsSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { characterId, economic, social } = parsed.data;

    if (economic === undefined && social === undefined) {
      return errorResponse(400, "At least one of economic or social must be provided");
    }

    const db = await getDb();

    const character = await charactersCollection(db).findOne(
      { _id: new ObjectId(characterId) },
      { projection: { _id: 1, userId: 1, name: 1, "policies.economic": 1, "policies.social": 1 } }
    );
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    // Resolve the linked account for the admin-account guard and audit-log
    // attribution (NPCs may have no linked user).
    const user = character.userId
      ? await usersCollection<Document>(db).findOne({ _id: character.userId })
      : null;
    if (user?.role === "admin") {
      return errorResponse(403, "Cannot perform actions on admin accounts");
    }

    const oldEconomic = character.policies.economic;
    const oldSocial = character.policies.social;

    const nextEconomic = economic !== undefined ? economic : oldEconomic;
    const nextSocial = social !== undefined ? social : oldSocial;

    if (oldEconomic === nextEconomic && oldSocial === nextSocial) {
      return NextResponse.json({
        success: true,
        message: `${character.name}'s positions are already set to economic ${nextEconomic}, social ${nextSocial} — no change made`,
      });
    }

    const $set: Record<string, unknown> = { updatedAt: new Date() };
    if (economic !== undefined) $set["policies.economic"] = economic;
    if (social !== undefined) $set["policies.social"] = social;

    await charactersCollection(db).updateOne({ _id: character._id }, { $set });

    const detailsParts: string[] = [];
    if (economic !== undefined) detailsParts.push(`economic ${oldEconomic} → ${economic}`);
    if (social !== undefined) detailsParts.push(`social ${oldSocial} → ${social}`);

    await createModAuditLog({
      moderatorId: moderator.userId,
      moderatorName: moderator.username,
      action: "update_character_positions",
      targetUserId: user?._id.toString() ?? character.userId?.toString(),
      targetUsername: user?.username ?? character.name,
      details: `Updated ${character.name}'s positions: ${detailsParts.join(", ")}`,
    });

    return NextResponse.json({
      success: true,
      message: `${character.name}'s positions updated`,
      character: {
        name: character.name,
        oldEconomic,
        newEconomic: nextEconomic,
        oldSocial,
        newSocial: nextSocial,
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
