import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { requireModerator } from "@/lib/api/requireModerator";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { createModAuditLog } from "@/lib/modAuditLog";
import { z } from "zod";
import { awardAchievement } from "@/lib/achievements";
import { EARNED_AS_NAME_MAX_LENGTH } from "@/lib/achievements/earnedAs";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { achievementsCollection } from "@/lib/db/repositories/achievements";
import type { Document } from "mongodb";

const grantSchema = z.object({
  characterId: z.string().refine((s) => ObjectId.isValid(s), "Invalid character ID"),
  achievementSlug: z.string().min(1),
  /** Optional name to show the award under, for awards earned by an earlier character. */
  earnedAs: z.string().trim().max(EARNED_AS_NAME_MAX_LENGTH).optional(),
});

// POST /api/moderator/achievements/grant — Grant achievement to a character.
// Auth: requireModerator
// Errors: 400, 403, 404
export async function POST(request: Request) {
  try {
    const auth = await requireModerator();
    if (!auth.ok) return auth.response;
    const { user: moderator } = auth;

    const parsed = await parseJsonBody(request, grantSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const { characterId, achievementSlug } = parsed.data;
    const earnedAs = parsed.data.earnedAs || undefined;
    const db = await getDb();

    const character = await charactersCollection(db).findOne(
      { _id: new ObjectId(characterId) },
      { projection: { userId: 1, name: 1 } }
    );
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const achievement = await achievementsCollection<Document>(db).findOne({
      slug: achievementSlug,
    });
    if (!achievement) {
      return errorResponse(404, "Achievement not found");
    }

    const granted = await awardAchievement(
      character.userId,
      achievementSlug,
      new ObjectId(characterId),
      moderator.character?._id,
      { characterName: earnedAs }
    );

    if (granted) {
      await createModAuditLog({
        moderatorId: moderator.userId,
        moderatorName: moderator.username,
        action: "grant_achievement",
        targetUserId: character.userId.toString(),
        details: `Granted achievement "${achievementSlug}" to ${character.name}${
          earnedAs ? ` (earned as ${earnedAs})` : ""
        }`,
      });
    }

    return NextResponse.json({
      success: true,
      granted,
      message: granted
        ? `Achievement "${achievementSlug}" granted to ${character.name}${
            earnedAs ? ` (earned as ${earnedAs})` : ""
          }.`
        : "Character already had this achievement.",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
