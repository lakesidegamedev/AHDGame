export const MAX_NPC_SECTOR_PREMIUM_PERCENT = 30;

export function npcSectorOffer(basePriceAnchor: number, premiumPercent: number) {
  if (
    !Number.isSafeInteger(basePriceAnchor) ||
    basePriceAnchor <= 0 ||
    !Number.isInteger(premiumPercent) ||
    premiumPercent < 0 ||
    premiumPercent > MAX_NPC_SECTOR_PREMIUM_PERCENT
  ) {
    return null;
  }
  const priceAnchor = basePriceAnchor + Math.ceil((basePriceAnchor * premiumPercent) / 100);
  if (!Number.isSafeInteger(priceAnchor)) return null;
  return {
    basePriceAnchor,
    premiumPercent,
    priceAnchor,
    acceptancePercent: 25 + 2 * premiumPercent,
  };
}
