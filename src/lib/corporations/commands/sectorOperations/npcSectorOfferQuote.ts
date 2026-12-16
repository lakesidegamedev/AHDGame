import { createHash } from "node:crypto";
import type { Db } from "mongodb";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { hasProtectedConstructionProperty } from "@/lib/corporations/securedConstructionProperty";
import { npcSectorOffer } from "@/lib/corporations/rules/npcSectorOffer";
import { isNppAutoResolvableTarget } from "../acquisitions/rules";
import { loadListingQuote } from "./sectorListingQuote";

export function mayOfferForNpcSector(seller: Corporation, sector: CorporateSector): boolean {
  return (
    isNppAutoResolvableTarget(seller) &&
    !isStateOwned(seller) &&
    !seller.suspended &&
    getControllingCorporateParent(seller) === null &&
    !sector.forSale &&
    !sector.mothballed &&
    !hasProtectedConstructionProperty(sector) &&
    (!sector.constructionFinancing ||
      ["released", "cancelled"].includes(sector.constructionFinancing.status))
  );
}

export async function quoteNpcSectorOffer(
  db: Db,
  seller: Corporation,
  sector: CorporateSector,
  premiumPercent: number
) {
  if (!mayOfferForNpcSector(seller, sector)) return null;
  const { valuation, listingTurn, worldEpoch } = await loadListingQuote(db, sector, seller);
  if (listingTurn === null) return null;
  const offer = npcSectorOffer(valuation.priceAnchor, premiumPercent);
  if (!offer) return null;
  return {
    ...offer,
    quotedTurn: listingTurn,
    worldEpoch,
    listing: {
      listedAt: new Date(),
      priceAnchor: offer.priceAnchor,
      suggestedPriceAnchor: offer.basePriceAnchor,
      npvAnchor: valuation.npvAnchor,
    } satisfies NonNullable<CorporateSector["forSale"]>,
  };
}

export function npcSectorSellerAccepts(
  sectorId: string,
  quote: { worldEpoch?: string; quotedTurn: number; acceptancePercent: number }
): boolean {
  // The seller has one reservation price per site and day, shared by every buyer.
  const day = Math.floor(quote.quotedTurn / TURNS_PER_DAY);
  const roll = createHash("sha256")
    .update(JSON.stringify([quote.worldEpoch, sectorId, day]))
    .digest()
    .readUInt32BE();
  return roll / 0x1_0000_0000 < quote.acceptancePercent / 100;
}
