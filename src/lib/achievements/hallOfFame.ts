import { ObjectId } from "mongodb";
import { awardAchievement } from "./index";
import { logger } from "@/lib/observability/logger";

const HALL_OF_FAME_TTL_MS = 60 * 60 * 1000;

let cachedTop10UserIds = new Set<string>();
let cachedTop10UpdatedAt = 0;

/**
 * Check the in-memory Top 10 Hall of Fame set so profile SSR never needs to
 * run the heavy historical legacy leaderboard aggregation.
 */
export function isHallOfFameCachedTop10(userId: string): boolean {
  if (Date.now() - cachedTop10UpdatedAt > HALL_OF_FAME_TTL_MS) return false;
  return cachedTop10UserIds.has(userId);
}

/**
 * Record the current global all-time Hall of Fame Top 10 accounts and award
 * `hall_of_famer` to any account in that group. Safe to call after computing
 * the all-time score leaderboard.
 */
export async function syncHallOfFamerTop10(
  entries: ReadonlyArray<{ userId: string; scoringCharacterId: string; rank: number }>
): Promise<void> {
  const top10 = entries.filter((entry) => entry.rank >= 1 && entry.rank <= 10);
  if (top10.length === 0) return;

  cachedTop10UserIds = new Set(top10.map((entry) => entry.userId));
  cachedTop10UpdatedAt = Date.now();

  await Promise.all(
    top10.map(async (entry) => {
      if (!ObjectId.isValid(entry.userId)) return;
      const charId = ObjectId.isValid(entry.scoringCharacterId)
        ? new ObjectId(entry.scoringCharacterId)
        : undefined;
      try {
        await awardAchievement(new ObjectId(entry.userId), "hall_of_famer", charId);
      } catch (error) {
        logger.error("achievements", "hall_of_famer award failed", error);
      }
    })
  );
}
