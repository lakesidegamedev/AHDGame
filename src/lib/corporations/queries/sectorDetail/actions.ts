import type { Db, WithId } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import { requireCeo } from "@/lib/api/corporations/resolveQuery";
import {
  anchorToCorpLiquidCapital,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import { isPrivateEnterpriseBlocked } from "@/lib/economy/queries/privateEnterpriseGate";
import type { SectorDetailContext } from "../sectorDetailContext";
import { buildSectorAttackInfo, buildSectorForSaleInfo } from "../sectorDetailSections";
import { quoteNpcSectorOffer } from "../../commands/sectorOperations/npcSectorOfferQuote";

export async function loadSectorMarketActions({
  db,
  corporation,
  sector,
  context,
  user,
  isCeo,
  mods,
  plantsEnabled,
  npcPremiumPercent,
}: {
  db: Db;
  corporation: Corporation;
  sector: WithId<CorporateSector>;
  context: SectorDetailContext;
  user: AuthUser | null;
  isCeo: boolean;
  mods: Parameters<typeof buildSectorAttackInfo>[0]["mods"];
  plantsEnabled: boolean;
  npcPremiumPercent: number;
}) {
  const {
    viewerCorporation,
    viewerCorpFxRate,
    sectorHostFxRate,
    sectorHostLiquidCode,
    gameState,
    sectorCountryId,
    corporationFxRate,
  } = context;
  const needCommandEconomyCheck = !!viewerCorporation && !gameState?.corporationActionsPaused;
  const canRequestPurchase =
    !!user &&
    !!viewerCorporation &&
    !isCeo &&
    requireCeo(viewerCorporation, user) === null &&
    !gameState?.corporationActionsPaused;
  const npcQuote = canRequestPurchase
    ? await quoteNpcSectorOffer(db, corporation, sector, npcPremiumPercent)
    : null;

  const [blockedCountries, forSaleInfo, privateEnterpriseBlocked] = await Promise.all([
    needCommandEconomyCheck
      ? loadCommandEconomyBlockedCountries(db, [sectorCountryId])
      : Promise.resolve(new Set<string>()),
    buildSectorForSaleInfo(db, {
      sector: npcQuote ? { ...sector, forSale: npcQuote.listing } : sector,
      viewerCorporation,
      isCeo,
      viewerCorpFxRate,
      seller: corporation,
      sellerCurrency: resolveCorpLiquidCurrencyCode(corporation),
      sellerFxRate: corporationFxRate,
    }),
    canRequestPurchase && (sector.forSale || npcQuote)
      ? isPrivateEnterpriseBlocked(db, sectorCountryId)
      : Promise.resolve(false),
  ]);

  const marketActionsAvailable = needCommandEconomyCheck && !blockedCountries.has(sectorCountryId);
  const sectorAttackInfo =
    marketActionsAvailable && viewerCorporation
      ? buildSectorAttackInfo({
          viewerCorporation,
          defenderMarketingStrength: corporation.marketingStrength ?? 0,
          viewerCorpFxRate,
          sectorHostFxRate,
          sectorHostLiquidCode,
          sector,
          sectorCountryId,
          mods,
          plantsMode: plantsEnabled,
        })
      : null;
  if (forSaleInfo) {
    const outerBlock =
      !user || !viewerCorporation || requireCeo(viewerCorporation, user) !== null
        ? ("not_ceo" as const)
        : gameState?.corporationActionsPaused
          ? ("actions_paused" as const)
          : privateEnterpriseBlocked
            ? ("state_controlled" as const)
            : null;
    if (outerBlock && !forSaleInfo.blockReason) forSaleInfo.blockReason = outerBlock;
    forSaleInfo.eligible = forSaleInfo.blockReason === null;
  }

  if (!forSaleInfo || !npcQuote || !viewerCorporation) return { sectorAttackInfo, forSaleInfo };

  const sectorValueLocal = Math.round(
    anchorToCorpLiquidCapital(npcQuote.basePriceAnchor, viewerCorporation, viewerCorpFxRate)
  );
  const offeredLocal = Math.round(
    anchorToCorpLiquidCapital(npcQuote.priceAnchor, viewerCorporation, viewerCorpFxRate)
  );
  const purchaseLocal = forSaleInfo.conversion?.purchaseLocal ?? forSaleInfo.priceInViewerCapital;
  return {
    sectorAttackInfo,
    forSaleInfo: {
      ...forSaleInfo,
      npcOffer: {
        premiumPercent: npcQuote.premiumPercent,
        priceAnchor: npcQuote.priceAnchor,
        acceptancePercent: npcQuote.acceptancePercent,
        quotedTurn: npcQuote.quotedTurn,
        worldEpoch: npcQuote.worldEpoch,
        sectorValueLocal,
        premiumLocal: offeredLocal - sectorValueLocal,
        currencyFeeLocal: purchaseLocal - offeredLocal,
      },
    },
  };
}
