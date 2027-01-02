import { sitePricingSetting } from "@/lib/corporations/rules/companyControls";
import { primaryOutputCommodity } from "@/lib/corporations/rules/primaryOutput";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getAuthUser, type AuthUser } from "@/lib/auth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { loadSectorMarketActions } from "./sectorDetail/actions";
import { buildSectorDetailIdentity } from "./sectorDetail/identity";
import { loadSectorOperatingContext } from "./sectorDetail/operations";
import { buildSectorDetailPayload } from "./sectorDetail/payload";
import { loadSectorDetailContext } from "./sectorDetailContext";
import { effectiveNppListingPrice } from "@/lib/corporations/rules/nppListingFloor";
import { isCorporateOfficer } from "@/lib/corporations/rules/corporateOfficers";
import { buildSectorDetailPlantsTier } from "./sectorDetailPlantsTier";
import { RUN_REPORT_STAGE_PROJECTION } from "./sectorRunReport";
import { loadCorporateOperatingLimits } from "@/lib/corporations/foreignOperations/operatingLimits";
import { operatingLimitForSite } from "@/lib/corporations/rules/corporateOperatingLimits";

interface RouteParams {
  params: Promise<{ id: string; sectorId: string }>;
}

/**
 * GET /api/corporations/[id]/sectors/[sectorId]
 * Full sector detail with margin modifier breakdown and market context.
 */
export function getCorporationSectorDetail(request: Request, route: RouteParams) {
  return sectorDetailForViewer(request, route, () => getAuthUser().catch(() => null));
}

export type CorporationSectorDetailLoadResult =
  { ok: true; payload: Record<string, unknown> } | { ok: false; response: NextResponse };

/**
 * Load the sector detail payload shared by GET /api/corporations/[id]/sectors/[sectorId],
 * support views, and the /corporation/[id]/sector/[sectorId] Server Component.
 */
export async function loadCorporationSectorDetailPayload(
  id: string,
  sectorId: string,
  options?: {
    modView?: boolean;
    npcPremiumPercent?: number;
    readViewer?: () => Promise<AuthUser | null>;
  }
): Promise<CorporationSectorDetailLoadResult> {
  const db = await getDb();
  const readViewer = options?.readViewer ?? (() => getAuthUser().catch(() => null));

  // Stage 1: corporation, config flags, world turn state, and viewer auth are independent.
  const [resolved, governorConfig, user, preloadedGameState] = await Promise.all([
    resolveCorporation(db, id),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          marketGovernorCap: 1,
          marketGovernorRampTurns: 1,
          marketGovernorGlideStartTurn: 1,
          marketGovernorGlideTurns: 1,
          marketGovernorGlideMode: 1,
          marketGovernorGlideFloor: 1,
          explicitPlantCostsEnabled: 1,
          plantBuildPriceScale: 1,
          managementOverheadPpPerDoubling: 1,
          strengthUpkeepStage: 1,
          mediaEditorialEnabled: 1,
          mediaOperatingModelsEnabled: 1,
          retailV2Enabled: 1,
          commandEconomyEnabled: 1,
          privateBankingEnabled: 1,
          bankConstructionFinanceEnabled: 1,
          treasuryCashLedgerEnabled: 1,
          minimumWageLawStage: 1,
          producerMarketLiveFromTurn: 1,
          producerConsumerEconomyStage: 1,
          producerConsumerEconomyStartTurn: 1,
          prospectingEnabled: 1,
          extractionOutputScaleEnabled: 1,
          producerExtractionRebalanceStage: 1,
          producerExtractionRebalanceStartTurn: 1,
          producerExtractionCapacityRebasedTurn: 1,
          capexLiveBomStage: 1,
          capexLiveBomStartTurn: 1,
          materialCapexStage: 1,
          ...RUN_REPORT_STAGE_PROJECTION,
        },
      }
    ),
    readViewer(),
    gameStateCollection(db).findOne({ _id: "current" }),
  ]);
  if (!resolved.ok) return { ok: false, response: resolved.response };
  const { corporation } = resolved;

  if (!ObjectId.isValid(sectorId)) {
    return { ok: false, response: errorResponse(400, "Invalid sector ID") };
  }

  // Stage 2: target sector lookup (exits early with 404 when missing).
  const sector = await corporateSectorsCollection(db).findOne({
    _id: new ObjectId(sectorId),
    corporationId: corporation._id,
  });

  if (!sector) {
    return { ok: false, response: errorResponse(404, "Sector not found") };
  }

  const isCeo = !!user && requireCeo(corporation, user) === null;
  const isOperationsOfficer = !!user && isCorporateOfficer(corporation, user, "operations");

  // Stage 3: editorial stance (when media-editorial is enabled) + full world/sibling context.
  // Start editorialStance before loadSectorDetailContext for deterministic lookup order.
  const editorialStancePromise =
    governorConfig?.mediaEditorialEnabled === true && sector.sectorType === "media"
      ? corporationsCollection(db)
          .findOne({ _id: corporation._id }, { projection: { editorialStance: 1 } })
          .then((doc) => doc?.editorialStance ?? { economic: 0, social: 0 })
      : Promise.resolve(undefined);

  const [editorialStance, context] = await Promise.all([
    editorialStancePromise,
    loadSectorDetailContext({
      user,
      modView: options?.modView === true,
      isCeo,
      isOperationsOfficer,
      corporation,
      db,
      sector,
      gameState: preloadedGameState,
    }),
  ]);

  // Stage 4: operating context (tech, extraction, commodities, margin, tax).
  const operating = await loadSectorOperatingContext({
    db,
    sector,
    corporation,
    context,
    governorConfig,
    isCeo,
    isOperationsOfficer,
  });
  const { tech, market, commodities, balances, margin, tax, extraction } = operating;

  if (commodities.pricing && context.isInsider)
    commodities.pricing.setting = sitePricingSetting(sector, primaryOutputCommodity(sector) ?? "");

  // Stage 5: plants tier, market actions, and identity are independent given operating context.
  const plantsEnabled = marketAtLeast(await getMarketSystemMode(), "plants");
  const effectiveForSale = sector.forSale
    ? (() => {
        const repriced = effectiveNppListingPrice({
          seller: corporation,
          sector,
          hostFxRate: context.sectorHostFxRate,
          plantsEnabled,
        });
        return repriced.repriced
          ? {
              ...sector.forSale,
              priceAnchor: repriced.priceAnchor,
              suggestedPriceAnchor: Math.max(
                sector.forSale.suggestedPriceAnchor ?? 0,
                repriced.priceAnchor
              ),
              npvAnchor: repriced.npvAnchor,
            }
          : sector.forSale;
      })()
    : sector.forSale;
  const displaySector =
    effectiveForSale !== sector.forSale ? { ...sector, forSale: effectiveForSale } : sector;
  const hostCountryId =
    context.allStates.find((state) => state._id === sector.stateId)?.countryId ??
    context.sectorCountryId;
  const [plantsTier, marketActions, identity, operatingLimits] = await Promise.all([
    buildSectorDetailPlantsTier({
      shouldRedact: context.shouldRedact,
      publicFinancialFog: context.publicFinancialFog,
      db,
      isCeo,
      corporation,
      sector: displaySector,
      allCorpSectors: context.allCorpSectors,
      governorConfig,
      currentTurn: operating.currentTurn,
      demandsWithShortage: commodities.demandsWithShortage,
      allStates: context.allStates,
      commodityPrices: context.commodityPrices,
      allSectorsRaw: context.allSectorsRaw,
      siblingFxByCurrency: context.siblingFxByCurrency,
      pricing: commodities.pricing,
      sectorCountryId: context.sectorCountryId,
      ceo: context.ceo,
      techTreesEnabled: tech.techTreesEnabled,
      techCorpView: tech.techCorpView,
      legacyTech: tech.legacyTech,
      sectorType: operating.sectorType,
      techCurrentYear: tech.techCurrentYear,
      effectiveSupply: commodities.effectiveSupply,
      stateBalances: balances.stateBalances,
      globalBalances: balances.globalBalances,
      corpByIdForLookup: context.corpByIdForLookup,
      sectorDetailPreset: operating.sectorDetailPreset,
      effectiveRates: operating.effectiveRates,
      gameState: context.gameState,
      enginePnl: margin.enginePnl,
      corpLevelCosts: tax.corpLevelCosts,
      corporationFxRate: context.corporationFxRate,
      strategyWorld: tech.strategyWorld,
      stateResources: extraction.stateResources,
      sectorDetailUnitScale: operating.sectorDetailUnitScale,
      profit: margin.profit,
      sectorAmountAnchor: context.sectorAmountAnchor,
      marketShare: market.marketShare,
      siblingsSectors: context.siblingsSectors,
      metrics: operating.metrics,
      sectorRevenueAnchor: operating.sectorRevenueAnchor,
      thisRevenueShare: tax.thisRevenueShare,
      sectorFederalRate: tax.sectorFederalRate,
      sectorStateRate: tax.sectorStateRate,
      maintenanceNet: operating.maintenanceNet,
      sectorLaborCost: operating.sectorLaborCost,
      mods: margin.mods,
      ownershipTerms: operating.ownershipTerms,
      crisisMarginPenalty: operating.crisisEffects.marginPoints,
      thisSectorMultipliers: extraction.thisSectorMultipliers,
      centralBanks: context.centralBanks,
    }),
    loadSectorMarketActions({
      db,
      corporation,
      sector: displaySector,
      context,
      user,
      isCeo,
      mods: margin.mods,
      plantsEnabled,
      npcPremiumPercent: options?.npcPremiumPercent ?? 0,
    }),
    buildSectorDetailIdentity({
      db,
      corporation,
      sector: displaySector,
      context,
      governorConfig,
      editorialStance,
      operating,
    }),
    plantsEnabled && hostCountryId !== corporation.countryId
      ? loadCorporateOperatingLimits(db, operating.currentTurn, hostCountryId)
      : [],
  ]);
  const operatingLimit = operatingLimitForSite(
    operatingLimits,
    {
      corporationId: corporation._id.toHexString(),
      headquartersCountryId: corporation.countryId,
      hostCountryId,
      sectorType: sector.sectorType,
    },
    operating.currentTurn
  );
  if (plantsTier.plants && operatingLimit) {
    plantsTier.plants.operatingLimit = {
      ...(operatingLimit.billId ? { billId: operatingLimit.billId } : {}),
      ...(operatingLimit.headquartersCountryId ? { sanctions: true } : {}),
      percent: operatingLimit.capacityPercent,
      expiresTurn: operatingLimit.expiresTurn,
    };
  }

  const payload: Record<string, unknown> = await buildSectorDetailPayload({
    corporation,
    sector,
    context,
    governorConfig,
    operating,
    identity,
    plantsTier,
    marketActions,
    isCeo,
    signedIn: !!user,
  });
  return { ok: true, payload: { ...payload, isOperationsOfficer } };
}

export async function sectorDetailForViewer(
  request: Request,
  { params }: RouteParams,
  readViewer: () => Promise<AuthUser | null>
) {
  try {
    const { id, sectorId } = await params;
    const url = new URL(request.url);
    const result = await loadCorporationSectorDetailPayload(id, sectorId, {
      modView: url.searchParams.get("modView") === "1",
      npcPremiumPercent: Number(url.searchParams.get("npcPremiumPercent") ?? 0),
      readViewer,
    });
    if (!result.ok) return result.response;
    return NextResponse.json(result.payload);
  } catch (error) {
    return handleRouteError(error);
  }
}
