import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import {
  dedupeAccountAchievements,
  getAccountAchievements,
  getAchievementRarityMap,
  getAllAchievements,
} from "@/lib/achievements";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { getAchievementProgressMap } from "@/lib/achievements/progress";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { campaignLocalRate, loadCampaignCurrencyRates } from "@/lib/campaigns/campaignCurrency";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { earnedAsName } from "@/lib/achievements/earnedAs";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * GET /api/characters/[id]/achievements
 * Returns account-wide earned achievements (showing which character earned each
 * and when) along with progress and rarity across the full catalog.
 */
// Auth: public
// Errors: 400, 404
export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) {
      return errorResponse(400, "Invalid character ID");
    }

    const characterId = new ObjectId(id);
    const db = await getDb();

    const character = await charactersCollection(db).findOne(
      { _id: characterId },
      {
        projection: {
          _id: 1,
          userId: 1,
          name: 1,
          createdAt: 1,
          countryId: 1,
          highlightedAchievementIds: 1,
          funds: 1,
          "currencyBalances.campaign": 1,
        },
      }
    );
    if (!character) {
      return errorResponse(404, "Character not found");
    }

    const [accountEarned, rarityMap, allAchievements] = await Promise.all([
      getAccountAchievements(character.userId),
      getAchievementRarityMap(),
      getAllAchievements(),
    ]);

    const earned = dedupeAccountAchievements(accountEarned, character._id);

    const highlights = character.highlightedAchievementIds ?? [];
    const highlightSet = new Set(highlights.map((h) => h.toString()));

    const items = earned.map(({ achievement, earnedAt, characterName }) => ({
      id: achievement._id.toString(),
      slug: achievement.slug,
      name: achievement.name,
      description: achievement.description,
      icon: achievement.icon,
      category: achievement.category,
      earnedAt: earnedAt.toISOString(),
      earnedBy: characterName ?? null,
      earnedAs: earnedAsName(characterName, character.name),
      rarity: rarityMap.get(achievement._id.toString()) ?? 0,
      isHighlighted: highlightSet.has(achievement._id.toString()),
    }));

    const highlightedItems = items.filter((i) => i.isHighlighted);
    const highlightedOrder = highlights.map((h) => h.toString());
    const sortedHighlights = highlightedOrder
      .map((hid) => highlightedItems.find((i) => i.id === hid))
      .filter((x): x is NonNullable<(typeof items)[number]> => Boolean(x));

    const [forexEnabled, campaignRates, preset] = await Promise.all([
      isForexEnabled(),
      loadCampaignCurrencyRates(db),
      getGameStatePreset(db),
    ]);
    const campaignRate = forexEnabled
      ? campaignLocalRate(character.countryId ?? "US", campaignRates, preset)
      : 1;

    const earnedMap = new Map(earned.map((entry) => [entry.achievement._id.toString(), entry]));
    const progressMap = await getAchievementProgressMap(
      db,
      character,
      allAchievements.filter((a) => !earnedMap.has(a._id.toString())),
      { campaignRate }
    );

    const allItems = allAchievements.map((a) => {
      const earnedEntry = earnedMap.get(a._id.toString());
      return {
        id: a._id.toString(),
        slug: a.slug,
        name: a.name,
        description: a.description,
        icon: a.icon,
        category: a.category,
        isHidden: a.isHidden,
        order: a.order,
        earned: !!earnedEntry,
        earnedAt: earnedEntry ? earnedEntry.earnedAt.toISOString() : null,
        earnedBy: earnedEntry ? (earnedEntry.characterName ?? null) : null,
        earnedAs: earnedEntry ? earnedAsName(earnedEntry.characterName, character.name) : null,
        rarity: rarityMap.get(a._id.toString()) ?? 0,
        isHighlighted: highlightSet.has(a._id.toString()),
        progress: progressMap.get(a._id.toString()) ?? null,
      };
    });

    return NextResponse.json({
      achievements: items,
      highlighted: sortedHighlights,
      allAchievements: allItems,
      totalEarned: items.length,
      accountTotalEarned: items.length,
      totalAchievements: allAchievements.length,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
