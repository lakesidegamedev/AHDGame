import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { resolveRelatedParty } from "@/lib/corporations/supplyExchange/relatedParty";
import {
  resolveControllingCorporateParent,
  loadReservedCorporatePositions,
  corporationWithReservedHoldings,
} from "@/lib/corporations/reservedCorporateHoldings";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/** Resolve actual voting control, including reserved sell orders, without scanning the world. */
async function controllerChain(db: Db, start: Corporation): Promise<Set<string> | null> {
  const seen = new Set<string>();
  let current = start;
  for (let depth = 0; depth < 32; depth++) {
    const id = current._id.toString();
    if (seen.has(id)) return null;
    seen.add(id);
    const parent = await resolveControllingCorporateParent(db, current);
    if (!parent) return seen;
    const next = await corporationsCollection(db).findOne({ _id: parent.corporationId });
    if (!next) return null;
    current = next;
  }
  return null;
}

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
  const [sellerReserved, buyerReserved] = await Promise.all([
    loadReservedCorporatePositions(db, seller._id),
    loadReservedCorporatePositions(db, buyer._id),
  ]);
  if (
    resolveRelatedParty(
      corporationWithReservedHoldings(seller, sellerReserved),
      corporationWithReservedHoldings(buyer, buyerReserved)
    )
  )
    return "Related corporations can buy this sector only at its suggested listing price.";
  const [a, b] = await Promise.all([controllerChain(db, seller), controllerChain(db, buyer)]);
  if (!a || !b) return "Could not verify the corporations' control. Try again later.";
  if ([...a].some((id) => b.has(id)))
    return "Related corporations can buy this sector only at its suggested listing price.";
  return null;
}
