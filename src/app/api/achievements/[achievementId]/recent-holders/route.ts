import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { CharacterAchievement } from "@/lib/db/types/achievement";
import type { User } from "@/lib/db/types/user";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { usersCollection } from "@/lib/db/repositories/users";
import { characterAchievementsCollection } from "@/lib/db/repositories/characterAchievements";
import { normalizeEarnedAsName } from "@/lib/achievements/earnedAs";

interface RouteParams {
  params: Promise<{ achievementId: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { achievementId } = await params;
    if (!ObjectId.isValid(achievementId)) {
      return errorResponse(400, "Invalid achievement ID");
    }
    const db = await getDb();
    const awards = await characterAchievementsCollection(db)
      .find({ achievementId: new ObjectId(achievementId) })
      .sort({ earnedAt: -1 })
      .limit(5)
      .toArray();
    // Character-scoped awards (seeded and pre-multi-character grants) carry a
    // characterId with no userId, so neither id can be assumed present.
    const userIds = awards.flatMap((award) => (award.userId ? [award.userId] : []));
    const characterIds = awards.flatMap((award) => (award.characterId ? [award.characterId] : []));
    const [users, characters] = await Promise.all([
      usersCollection(db)
        .find({ _id: { $in: userIds } })
        .toArray(),
      charactersCollection(db)
        .find({ _id: { $in: characterIds } }, { projection: { _id: 1, name: 1 } })
        .toArray(),
    ]);
    const userNames = new Map(
      users.map((user) => [user._id.toString(), user.displayName || user.username])
    );
    const characterNames = new Map(
      characters.map((character) => [character._id.toString(), character.name])
    );

    return NextResponse.json({
      holders: awards.map((award) => ({
        // The name the award was earned under comes first, so awards from
        // retired or replaced characters keep that character's name.
        name:
          normalizeEarnedAsName(award.characterName) ??
          (award.characterId ? characterNames.get(award.characterId.toString()) : undefined) ??
          (award.userId ? userNames.get(award.userId.toString()) : undefined) ??
          "Player",
        earnedAt: (award.earnedAt instanceof Date ? award.earnedAt : new Date(0)).toISOString(),
      })),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
