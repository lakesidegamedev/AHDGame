import { NextResponse } from "next/server";
import { withNoStore } from "@/lib/api/withNoStore";
import { ObjectId } from "mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError } from "@/lib/api/errors";
import {
  dedupeAccountAchievements,
  getAccountAchievements,
  getAchievementRarityMap,
} from "@/lib/achievements";

// GET /api/settings/achievements/list — Returns account-level achievements (no character required)
// Auth: requireBasicAuth
// Errors: 401
async function handleGET() {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const userId = new ObjectId(auth.user.userId);

    const [earned, rarityMap] = await Promise.all([
      getAccountAchievements(userId),
      getAchievementRarityMap(),
    ]);

    const items = dedupeAccountAchievements(earned).map(
      ({ achievement, earnedAt, characterName }) => ({
        id: achievement._id.toString(),
        slug: achievement.slug,
        name: achievement.name,
        description: achievement.description,
        icon: achievement.icon,
        category: achievement.category,
        earnedAt: earnedAt.toISOString(),
        earnedBy: characterName ?? null,
        rarity: rarityMap.get(achievement._id.toString()) ?? 0,
      })
    );

    return NextResponse.json({
      achievements: items,
      totalEarned: items.length,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export const GET = withNoStore(handleGET);
