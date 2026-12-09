import { ObjectId, type Collection, type Db } from "mongodb";
import type { MoneyFlowReceipt } from "@/lib/db/nonAtomicMoneyFlow";
import { nonAtomicMoneyFlowReceiptsCollection } from "@/lib/db/repositories/nonAtomicMoneyFlowReceipts";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";
import { shareOffersCollection } from "@/lib/db/repositories/shareOffers";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import type { ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";
import type { ShareFillAuditPlan } from "./shareFillAuditRows";

export type ShareFillReceipt = MoneyFlowReceipt & { shareFillPlan?: ShareFillAuditPlan };

export function shareFillReceipts(db: Db): Collection<ShareFillReceipt> {
  return nonAtomicMoneyFlowReceiptsCollection<ShareFillReceipt>(db);
}

export function shareFillTargetCollection(db: Db, targetKind: ShareFillAuditPlan["targetKind"]) {
  return targetKind === "listing"
    ? shareListingsCollection<ShareOrder | ShareListing>(db)
    : shareOrdersCollection<ShareOrder | ShareListing>(db);
}

/**
 * Record the money commit on the receipt, pinning post-debit values the
 * recovery rebuild needs (filler balance-after). Runs after the last money
 * write and before the first audit insert: only rows committed here may be
 * recovered, so recovery can never fabricate audit for unmoved money.
 */
export async function markShareFillMoneyCommitted(
  db: Db,
  key: string,
  fillerBalanceAfter?: number
): Promise<void> {
  const set: Record<string, unknown> = {
    "shareFillPlan.moneyCommitted": true,
    updatedAt: new Date(),
  };
  if (fillerBalanceAfter !== undefined) {
    set["shareFillPlan.fillerBalanceAfter"] = fillerBalanceAfter;
  }
  await shareFillReceipts(db).updateOne({ _id: key }, { $set: set });
  const receipt = await shareFillReceipts(db).findOne({ _id: key });
  if (receipt?.shareFillPlan?.claimSnapshot) {
    const plan = receipt.shareFillPlan;
    if (plan.targetKind === "listing" && plan.offerIdHex)
      await shareOffersCollection(db).updateOne(
        { _id: new ObjectId(plan.offerIdHex), acceptFillKey: key },
        { $set: { status: "accepted" } }
      );
    await shareFillTargetCollection(db, plan.targetKind).updateOne(
      { _id: new ObjectId(plan.orderIdHex), activeShareFillKey: key },
      { $unset: { activeShareFillKey: "" } }
    );
  }
}

/** Only the owning claim can restore its frozen escrow and inventory snapshot. */
export async function restoreFailedShareFillClaim(db: Db, key: string): Promise<void> {
  const receipt = await shareFillReceipts(db).findOne({ _id: key });
  const plan = receipt?.shareFillPlan;
  if (!plan?.claimSnapshot) return;
  const before = plan.claimSnapshot;
  await shareFillTargetCollection(db, plan.targetKind).updateOne(
    { _id: new ObjectId(plan.orderIdHex), activeShareFillKey: key },
    {
      $set: {
        sharesRemaining: plan.preClaimRemaining,
        ...(plan.targetKind !== "listing" ? { escrowAmount: before.escrowAmount } : {}),
        status: "open",
        updatedAt: new Date(),
        ...(before.escrowAnchor !== undefined ? { escrowAnchor: before.escrowAnchor } : {}),
        ...(before.holdingTerms ? { holdingTerms: before.holdingTerms } : {}),
        ...(before.previousFillKey ? { lastShareFillKey: before.previousFillKey } : {}),
      },
      $unset: {
        activeShareFillKey: "",
        ...(!before.previousFillKey ? { lastShareFillKey: "" as const } : {}),
        ...(before.escrowAnchor === undefined ? { escrowAnchor: "" as const } : {}),
        ...(!before.holdingTerms ? { holdingTerms: "" as const } : {}),
      },
    }
  );
  if (plan.targetKind === "listing" && plan.offerIdHex)
    await shareOffersCollection(db).updateOne(
      { _id: new ObjectId(plan.offerIdHex), status: "accepted", acceptFillKey: key },
      { $set: { status: "pending" }, $unset: { acceptFillKey: "" } }
    );
}
