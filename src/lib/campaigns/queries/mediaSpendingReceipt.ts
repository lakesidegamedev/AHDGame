import type { Db, ObjectId } from "mongodb";
import type { CampaignMediaSpendingReceipt } from "@/lib/campaigns/dto/campaignView";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { politicalMediaFillRatio } from "@/lib/politicalMedia/rules";
import {
  politicalMediaOrderKey,
  politicalMediaRefundAnchor,
  type PoliticalMediaOrderRecord,
} from "@/lib/politicalMedia/settlementMoves";

export async function latestMediaSpendingReceipt(
  db: Db,
  campaignId: ObjectId
): Promise<CampaignMediaSpendingReceipt | undefined> {
  // The anchored prefix bounds the primary-key scan to this campaign.
  const prefix = politicalMediaOrderKey(`campaign-media-${campaignId.toHexString()}-`);
  const record = await bankMoneyMovesCollection<{
    _id: string;
    politicalMediaOrder: PoliticalMediaOrderRecord;
  }>(db).findOne(
    {
      _id: { $regex: `^${prefix}` },
      "politicalMediaOrder.status": "settled",
      "politicalMediaOrder.identity.source": "campaign_maintenance",
    },
    { sort: { "politicalMediaOrder.identity.createdTurn": -1 } }
  );
  const order = record?.politicalMediaOrder;
  if (!order?.settlementPlan) return undefined;

  const { identity, settlementPlan } = order;
  const fillRatio = politicalMediaFillRatio(
    settlementPlan.deliveredAnchor,
    identity.requestedAnchor
  );
  const refunded =
    politicalMediaRefundAnchor(identity.requestedAnchor, settlementPlan) *
    identity.payer.localPerAnchor;
  const effect = identity.details.effect as { kind?: unknown; amount?: unknown } | undefined;
  return {
    orderTurn: identity.createdTurn,
    currencyCode: identity.payer.currencyCode,
    requested: identity.payer.amountLocal,
    paid: Math.max(0, identity.payer.amountLocal - refunded),
    refunded,
    fillRatio,
    fallback: (settlementPlan.fallbackSpend?.amountAnchor ?? 0) > 0,
    favorabilityPoints:
      effect?.kind === "favorability" && typeof effect.amount === "number"
        ? order.effectApplied
          ? effect.amount * fillRatio
          : null
        : 0,
  };
}
