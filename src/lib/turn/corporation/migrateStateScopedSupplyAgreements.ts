import type { Collection } from "mongodb";
import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import type { SupplyListing } from "@/lib/db/types/supplyListing";

/**
 * Move every live state-scoped supply contract to the corporation-wide scope.
 *
 * Domestic services settle on one national book per country, so an agreement
 * no longer names a fulfillment state. Pending, active and cancelling
 * agreements keep their volume cap, price and term; the state tag is removed
 * and the contract draws on, and settles against, the whole corporation.
 * Live listings lose the stale state too, and AI state-split listings are
 * removed so the next refresh republishes one corporation-wide offer.
 */
export async function migrateStateScopedSupplyAgreements(args: {
  agreements: Collection<SupplyAgreement>;
  listings?: Collection<SupplyListing>;
  turn: number;
  now: Date;
}): Promise<{ converted: number; listingsConverted: number; noticeExpired: number }> {
  const converted = await args.agreements.updateMany(
    {
      status: { $in: ["pending", "active", "cancelling"] },
      stateId: { $exists: true },
    },
    { $unset: { stateId: "" }, $set: { updatedAt: args.now } }
  );
  let listingsConverted = 0;
  if (args.listings) {
    const removedAi = await args.listings.deleteMany({
      aiListed: true,
      stateId: { $exists: true },
    });
    const stripped = await args.listings.updateMany(
      { stateId: { $exists: true } },
      { $unset: { stateId: "" }, $set: { updatedAt: args.now } }
    );
    listingsConverted = stripped.modifiedCount + removedAi.deletedCount;
  }
  const expired = await args.agreements.updateMany(
    { status: "cancelling", cancelEffectiveTurn: { $lte: args.turn } },
    { $set: { status: "cancelled", updatedAt: args.now } }
  );
  return {
    converted: converted.modifiedCount,
    listingsConverted,
    noticeExpired: expired.modifiedCount,
  };
}
