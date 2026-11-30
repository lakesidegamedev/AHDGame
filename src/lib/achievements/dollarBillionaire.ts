import type { Db, ObjectId } from "mongodb";
import { loadFxRatesByCurrency } from "@/lib/currency/corporationCapital";
import { achievementsCollection } from "@/lib/db/repositories/achievements";
import { invalidateDefinitionsCache } from "@/lib/achievements/cache";
import { awardAchievement } from "@/lib/achievements";
import { DOLLAR_BILLIONAIRE_ACHIEVEMENT } from "./dollarBillionaireDefinition";

export async function liveDollarRate(db: Db): Promise<number | undefined> {
  return (await loadFxRatesByCurrency(db)).get("USD");
}

export function isDollarBillionaire(netAnchor: number, usdPerAnchor: number | undefined): boolean {
  return (
    Number.isFinite(netAnchor) &&
    typeof usdPerAnchor === "number" &&
    Number.isFinite(usdPerAnchor) &&
    usdPerAnchor > 0 &&
    netAnchor * usdPerAnchor >= 1_000_000_000
  );
}

/** Provision the definition for existing worlds only when it is needed. */
export async function maybeAwardDollarBillionaire(
  db: Db,
  userId: ObjectId,
  characterId: ObjectId,
  netAnchor: number,
  usdPerAnchor: number | undefined
): Promise<void> {
  if (!isDollarBillionaire(netAnchor, usdPerAnchor)) return;
  const now = new Date();
  const result = await achievementsCollection(db).updateOne(
    { slug: DOLLAR_BILLIONAIRE_ACHIEVEMENT.slug },
    { $setOnInsert: { ...DOLLAR_BILLIONAIRE_ACHIEVEMENT, createdAt: now, updatedAt: now } },
    { upsert: true }
  );
  if (result.upsertedCount) invalidateDefinitionsCache();
  await awardAchievement(userId, DOLLAR_BILLIONAIRE_ACHIEVEMENT.slug, characterId);
}
