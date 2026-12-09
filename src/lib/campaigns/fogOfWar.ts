import { getDb } from "@/lib/mongodb";
import type { Campaign, CampaignFogOfWar } from "@/lib/db/types/campaign";
import { getMaxLevel } from "./upgradeCosts";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { logger } from "@/lib/observability/logger";

/**
 * Applies ± variance jitter, then clamps to [0, max].
 * Clamping matters because opponent views showed impossible levels (e.g. 8 for
 * categories capped at 5), making rival campaigns appear to have different caps
 * than the viewer's own campaign.
 */
export function applyFog(actualLevel: number, variance: number, max: number): number {
  const offset = Math.floor(Math.random() * (variance * 2 + 1)) - variance;
  const raw = actualLevel + offset;
  return Math.max(0, Math.min(max, raw));
}

export async function updateCampaignFogOfWar(): Promise<void> {
  try {
    const db = await getDb();
    // Only the four level fields are read below. activityHistory is never
    // touched here, and a campaign now keeps 200 entries rather than 10, so
    // pulling it would make this sweep twenty times heavier for nothing.
    const campaigns = await campaignsCollection(db)
      .find({}, { projection: { activityHistory: 0 } })
      .toArray();

    if (campaigns.length === 0) {
      return; // No campaigns to update
    }

    const now = new Date();
    const updates = [];

    const maxFundraising = getMaxLevel("fundraising");
    const maxOpposition = getMaxLevel("oppositionResearch");
    const maxGroundGame = getMaxLevel("groundGame");
    const maxMedia = getMaxLevel("mediaSpending");

    for (const campaign of campaigns) {
      try {
        const publicFogOfWar: CampaignFogOfWar = {
          fundraisingLevel: applyFog(campaign.fundraisingLevel, 3, maxFundraising),
          oppositionResearchLevel: applyFog(campaign.oppositionResearchLevel, 3, maxOpposition),
          groundGameLevel: applyFog(campaign.groundGameLevel, 3, maxGroundGame),
          mediaSpendingLevel: applyFog(campaign.mediaSpendingLevel, 3, maxMedia),
          lastUpdated: now,
        };

        const partyFogOfWar: CampaignFogOfWar = {
          fundraisingLevel: applyFog(campaign.fundraisingLevel, 1, maxFundraising),
          oppositionResearchLevel: applyFog(campaign.oppositionResearchLevel, 1, maxOpposition),
          groundGameLevel: applyFog(campaign.groundGameLevel, 1, maxGroundGame),
          mediaSpendingLevel: applyFog(campaign.mediaSpendingLevel, 1, maxMedia),
          lastUpdated: now,
        };

        updates.push({
          updateOne: {
            filter: { _id: campaign._id },
            update: {
              $set: {
                publicFogOfWar,
                partyFogOfWar,
                updatedAt: now,
              },
            },
          },
        });
      } catch (error) {
        logger.error("Fog Update", "Error preparing campaign fog", error, {
          campaignId: String(campaign._id),
        });
        // Continue with other campaigns
      }
    }

    // Bulk write all updates at once
    if (updates.length > 0) {
      await campaignsCollection(db).bulkWrite(updates);
      logger.info("Fog Update", "Updated campaign fog of war", { campaignCount: updates.length });
    }
  } catch (error) {
    logger.error("Fog Update", "Fatal error updating campaign fog", error);
    throw error; // Re-throw fatal errors
  }
}
