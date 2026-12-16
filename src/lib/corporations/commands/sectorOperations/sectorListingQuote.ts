import type { Db } from "mongodb";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { getSectorHostFxRate } from "@/lib/currency/corporationCapital";
import { computeSectorListingValuation } from "@/lib/corporations/sectorValuation";
import { getGameState } from "@/lib/gameState";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";

/**
 * The listing quote: what a sector is worth and the price it would list at.
 * One function for the quote endpoint and the listing, so they cannot differ.
 */
export async function loadListingQuote(db: Db, sector: CorporateSector, corporation: Corporation) {
  const hostFxRate = await getSectorHostFxRate(db, sector, corporation);
  const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  const gameState = await getGameState(db);
  const listingTurn = gameState?.currentTurn ?? null;
  const valuation = computeSectorListingValuation(
    sector,
    corporation,
    hostFxRate,
    plantsEnabled,
    plantsEnabled
      ? {
          sector,
          currentYear: gameState?.currentYear,
          currentTurn: listingTurn,
          eraUnitScale: await loadWorldEraUnitScale(db),
        }
      : undefined
  );
  return { valuation, plantsEnabled, listingTurn, worldEpoch: gameState?.worldEpochId };
}
