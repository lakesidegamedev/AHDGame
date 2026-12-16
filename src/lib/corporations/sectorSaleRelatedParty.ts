import type { Db, ObjectId } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";
import { resolveRelatedParty } from "@/lib/corporations/supplyExchange/relatedParty";
import { getControllingCorporateParent } from "./corporateOwnership";
import { shareholderVotingPower, totalVotingPower } from "./superShares";
import {
  reservedCorporatePositions,
  corporationWithReservedHoldings,
} from "./reservedCorporateHoldings";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";

async function withOpenSellPositions(db: Db, corporation: Corporation): Promise<Corporation> {
  const [orders, listings] = await Promise.all([
    shareOrdersCollection(db)
      .find({
        corporationId: corporation._id,
        type: "sell",
        status: "open",
        sharesDebitedAtCreation: true,
      })
      .project<
        Pick<
          ShareOrder,
          | "corporationId"
          | "type"
          | "status"
          | "placerCorporationId"
          | "characterId"
          | "sharesRemaining"
        >
      >({
        corporationId: 1,
        type: 1,
        status: 1,
        placerCorporationId: 1,
        characterId: 1,
        sharesRemaining: 1,
      })
      .toArray(),
    shareListingsCollection(db)
      .find({
        corporationId: corporation._id,
        status: "open",
      })
      .project<
        Pick<
          ShareListing,
          | "corporationId"
          | "status"
          | "sellerCorporationId"
          | "sellerCharacterId"
          | "sharesRemaining"
        >
      >({
        corporationId: 1,
        status: 1,
        sellerCorporationId: 1,
        sellerCharacterId: 1,
        sharesRemaining: 1,
      })
      .toArray(),
  ]);
  const restored = corporationWithReservedHoldings(
    corporation,
    reservedCorporatePositions(orders, listings, corporation._id)
  );
  const shareholders = [...(restored.shareholders ?? [])];
  const add = (characterId: ObjectId | undefined, shares: number) => {
    if (!characterId || !(shares > 0)) return;
    const index = shareholders.findIndex((holder) => holder.characterId?.equals(characterId));
    if (index < 0) {
      shareholders.push({ characterId, shares });
    } else {
      const holder = shareholders[index];
      shareholders[index] = { ...holder, shares: holder.shares + shares };
    }
  };
  for (const order of orders) {
    if (!order.placerCorporationId) add(order.characterId, order.sharesRemaining);
  }
  for (const listing of listings) {
    if (!listing.sellerCorporationId) add(listing.sellerCharacterId, listing.sharesRemaining);
  }
  return { ...restored, shareholders };
}

/** Resolve actual voting control, including reserved sell positions. */
async function controllerChain(db: Db, start: Corporation): Promise<Set<string> | null> {
  const seen = new Set<string>();
  let current = start;
  for (let depth = 0; depth < 32; depth++) {
    const id = `corp:${current._id.toString()}`;
    if (seen.has(id)) return null;
    seen.add(id);
    const parent = getControllingCorporateParent(current);
    if (!parent) {
      const half = totalVotingPower(current) / 2;
      for (const holder of current.shareholders ?? []) {
        if (shareholderVotingPower(current, holder) <= half) continue;
        if (holder.characterId) seen.add(`character:${holder.characterId.toString()}`);
        if (holder.imperialCharacterId)
          seen.add(`imperial:${holder.imperialCharacterId.toString()}`);
        if (holder.nppId) seen.add(`npp:${holder.nppId.toString()}`);
        if (holder.fundId) seen.add(`fund:${holder.fundId.toString()}`);
      }
      return seen;
    }
    const next = await corporationsCollection(db).findOne({ _id: parent.corporationId });
    if (!next) return null;
    current = await withOpenSellPositions(db, next);
  }
  return null;
}

const RELATED_PRICE_MESSAGE =
  "Related corporations can buy this sector only at its suggested listing price.";

/** Custom prices between related corporations must equal the recorded suggested quote. */
export async function sectorSalePriceRefusal(
  db: Db,
  seller: Corporation,
  buyer: Corporation,
  listing: { priceAnchor: number; suggestedPriceAnchor?: number }
): Promise<string | null> {
  // Old listings were created exclusively at the system price.
  if (listing.suggestedPriceAnchor === undefined) return null;
  const suggested = listing.suggestedPriceAnchor;
  if (!Number.isSafeInteger(suggested) || suggested <= 0)
    return "The listing reference price is invalid; ask the seller to relist.";
  if (listing.priceAnchor === suggested) return null;
  const [adjustedSeller, adjustedBuyer] = await Promise.all([
    withOpenSellPositions(db, seller),
    withOpenSellPositions(db, buyer),
  ]);
  if (resolveRelatedParty(adjustedSeller, adjustedBuyer)) return RELATED_PRICE_MESSAGE;
  const [a, b] = await Promise.all([
    controllerChain(db, adjustedSeller),
    controllerChain(db, adjustedBuyer),
  ]);
  if (!a || !b) return "Could not verify the corporations' control. Try again later.";
  return [...a].some((id) => b.has(id)) ? RELATED_PRICE_MESSAGE : null;
}
