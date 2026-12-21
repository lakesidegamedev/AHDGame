import { NextResponse } from "next/server";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { requireBotToken } from "@/lib/api/requireBotToken";
import { checkRateLimit, rateLimitResponse, BOT_READ_LIMITS } from "@/lib/api/rateLimit";
import { lookupBotCharacter } from "@/lib/discord/botCharacterLookup";
import { dedupeAccountAchievements, getAccountAchievements } from "@/lib/achievements";
import { earnedAsName } from "@/lib/achievements/earnedAs";

// GET /api/discord-bot/achievements - Returns all earned achievements for the looked-up player account, including earning character and date.
// Auth: requireAdminOrApiKey
// Errors: 400, 401
export async function GET(request: Request) {
  try {
    if (!requireBotToken(request)) {
      return errorResponse(401, "Unauthorized");
    }

    const rateLimit = checkRateLimit(
      "discord-bot:achievements",
      BOT_READ_LIMITS.maxRequests,
      BOT_READ_LIMITS.windowMs
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const lookup = await lookupBotCharacter(request);
    if (!lookup.ok) return lookup.response;
    const { character } = lookup;

    if (!character) {
      return NextResponse.json({ found: false, achievements: [] });
    }

    const accountEarned = await getAccountAchievements(character.userId);
    const deduped = dedupeAccountAchievements(accountEarned, character._id);

    const highlightedIds = new Set(
      (character.highlightedAchievementIds ?? []).map((id) => id.toString())
    );

    const achievements = deduped
      .slice()
      .sort((a, b) => new Date(b.earnedAt).getTime() - new Date(a.earnedAt).getTime())
      .map(({ achievement, earnedAt, characterName }) => ({
        id: achievement._id.toString(),
        slug: achievement.slug,
        name: achievement.name,
        description: achievement.description,
        icon: achievement.icon,
        category: achievement.category,
        isHidden: achievement.isHidden,
        isHighlighted: highlightedIds.has(achievement._id.toString()),
        earnedAt: earnedAt instanceof Date ? earnedAt.toISOString() : String(earnedAt),
        earnedBy: characterName ?? null,
        earnedAs: earnedAsName(characterName, character.name),
      }));

    return NextResponse.json({
      found: true,
      characterId: character._id.toString(),
      characterName: character.name,
      totalEarned: achievements.length,
      achievements,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
