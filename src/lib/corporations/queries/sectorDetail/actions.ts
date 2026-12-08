import type { Db, WithId } from "mongodb";
import type { AuthUser } from "@/lib/auth";
import { requireCeo } from "@/lib/api/corporations/resolveQuery";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import { isPrivateEnterpriseBlocked } from "@/lib/economy/queries/privateEnterpriseGate";
import type { SectorDetailContext } from "../sectorDetailContext";
import { buildSectorAttackInfo, buildSectorForSaleInfo } from "../sectorDetailSections";

export async function loadSectorMarketActions({
  db,
  corporation,
  sector,
  context,
  user,
  isCeo,
  mods,
  plantsEnabled,
}: {
  db: Db;
  corporation: Corporation;
  sector: WithId<CorporateSector>;
  context: SectorDetailContext;
  user: AuthUser | null;
  isCeo: boolean;
  mods: Parameters<typeof buildSectorAttackInfo>[0]["mods"];
  plantsEnabled: boolean;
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
  const marketActionsAvailable =
    !!viewerCorporation &&
    !gameState?.corporationActionsPaused &&
    !(await loadCommandEconomyBlockedCountries(db, [sectorCountryId])).has(sectorCountryId);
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
  const forSaleInfo = await buildSectorForSaleInfo(db, {
    sector,
    viewerCorporation,
    isCeo,
    viewerCorpFxRate,
    seller: corporation,
    sellerCurrency: resolveCorpLiquidCurrencyCode(corporation),
    sellerFxRate: corporationFxRate,
  });
  if (forSaleInfo) {
    const outerBlock =
      !user || !viewerCorporation || requireCeo(viewerCorporation, user) !== null
        ? ("not_ceo" as const)
        : gameState?.corporationActionsPaused
          ? ("actions_paused" as const)
          : (await isPrivateEnterpriseBlocked(db, sectorCountryId))
            ? ("state_controlled" as const)
            : null;
    if (outerBlock && !forSaleInfo.blockReason) forSaleInfo.blockReason = outerBlock;
    forSaleInfo.eligible = forSaleInfo.blockReason === null;
  }

  return { sectorAttackInfo, forSaleInfo };
}
