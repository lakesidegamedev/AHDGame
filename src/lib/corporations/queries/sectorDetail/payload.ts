import type { WithId } from "mongodb";
import { redactPrivateCorporation } from "@/lib/corporations/redaction";
import { sectorEconomicRevenue } from "@/lib/corporations/sectorRevenueBasis";
import { scaleSiteStatement } from "@/lib/corporations/rules/siteStatement";
import { sectorTariffBlendPercentages } from "@/lib/corporations/rules/sectorCommodityBalances";
import { buildDepositCapacityRows } from "@/lib/corporations/strategyRevenuePreview";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { isProspectingEnabled } from "@/lib/extraction/featureFlag";
import { roundOwnershipTerms } from "@/lib/nationalization/ownershipMarginTerms";
import type { SectorDetailContext } from "../sectorDetailContext";
import type { buildSectorDetailPlantsTier } from "../sectorDetailPlantsTier";
import { buildSectorStrategySection } from "../sectorDetailSections";
import { computeTechGrowthCostReductionPct } from "../sectorTechContext";
import type { loadSectorMarketActions } from "./actions";
import type { buildSectorDetailIdentity } from "./identity";
import type { SectorOperatingContext } from "./operations";

export async function buildSectorDetailPayload({
  corporation,
  sector,
  context,
  governorConfig,
  operating,
  identity,
  plantsTier,
  marketActions,
  isCeo,
  signedIn,
}: {
  corporation: Corporation;
  sector: WithId<CorporateSector>;
  context: SectorDetailContext;
  governorConfig: WithId<GameConfig> | null;
  operating: SectorOperatingContext;
  identity: Awaited<ReturnType<typeof buildSectorDetailIdentity>>;
  plantsTier: Awaited<ReturnType<typeof buildSectorDetailPlantsTier>>;
  marketActions: Awaited<ReturnType<typeof loadSectorMarketActions>>;
  isCeo: boolean;
  signedIn: boolean;
}) {
  const {
    sectorCountryId,
    commodityPrices,
    macroEcon,
    gameState,
    sectorAmountInCorpCurrency,
    sectorAmountAnchor,
    sectorHostLiquidCode,
    sectorHostFxRate,
    viewerCorporation,
    parentDirection,
    shouldRedact,
    publicFinancialFog,
    adminView,
  } = context;
  const {
    sectorType,
    sectorDetailPreset,
    currentTurn,
    effectiveRates,
    ownershipTerms,
    metrics,
    tariffBlend,
    recordedTax,
    sectorLaborCost,
    maintenanceNet,
    crisisEffects,
  } = operating;
  const { plantsEnabled, plants, ownSupplyByCommodity, freightState } = plantsTier;
  const { sectorAttackInfo, forSaleInfo } = marketActions;
  const { mods, profit, transitionProgress, strategyTransitionMod } = operating.margin;
  const { sectorFederalRate, sectorStateRate } = operating.tax;
  const { effectiveMarket, marketShare, competitors, attackExposure } = operating.market;
  const { globalBalances, nationalBalancesByCountry, stateBalances } = operating.balances;
  const { techTreesEnabled, techCurrentYear, techCorpView, legacyTech, strategyWorld } =
    operating.tech;
  const { supplies, demandsWithShortage, priceRealization, pricing, capital, throughput } =
    operating.commodities;
  const {
    stateResources,
    storedStateResources,
    seededStateResources,
    extractionRebalanceShare,
    countryEconScale,
    marketHeatByResource,
    strategyCapacityMultipliers,
    extractionDesiredByResource,
    extractionOpportunities,
  } = operating.extraction;
  const blendPct = sectorTariffBlendPercentages(tariffBlend);
  const crisisMarginPenalty = crisisEffects.marginPoints;
  const activeCrises = crisisEffects.rows.filter((row) => row.marginPoints !== 0);
  const r = (v: number | null) => (v != null ? Math.round(v * 10) / 10 : null);

  const payload = {
    ...identity,
    pricing,
    capital,
    plantsEnabled,
    plants: plants
      ? {
          ...plants,
          retailV2Enabled: governorConfig?.retailV2Enabled === true,
          ...(governorConfig?.retailV2Enabled !== true ? { stockStoreLedger: undefined } : {}),
        }
      : plants,
    commodities: {
      supplies,
      demands: demandsWithShortage.map((d) => {
        const ownSupply = ownSupplyByCommodity.get(d.commodity);
        return ownSupply ? { ...d, ownSupply } : d;
      }),
      ...(freightState ? { freightState } : {}),
      commodityMarginModifier: mods.commodityModifier,
      commoditySupplyDemandBlendPct: blendPct,
      priceRealization,
      throughput,
    },
    margins: {
      base: sector.profitMargin,
      ...mods,
      ...roundOwnershipTerms(ownershipTerms),
      effective: mods.effective,
      crisisMarginPenalty: Math.round(crisisMarginPenalty * 10) / 10,
      activeCrises,
      crisisEffects,
      commoditySupplyDemandBlendPct: blendPct,
      unemploymentRate: r(metrics.unemploymentRate),
      gridReliability: r(metrics.gridReliability),
      corruptionIndex: r(metrics.corruptionIndex),
      workforceSkill: r(metrics.workforceSkill),
      crimeRate: metrics.crimeRate != null ? Math.round(metrics.crimeRate) : null,
      broadbandAccess: r(metrics.broadbandAccess),
      roadCondition: r(metrics.roadCondition),
      carbonEmissions: r(metrics.carbonEmissions),
      costOfLiving: r(metrics.costOfLiving),
      inflationRate: r(macroEcon.inflationRate),
      debtToGdpRatio: r(macroEcon.debtToGdpRatio != null ? macroEcon.debtToGdpRatio * 100 : null),
      deficitToGdpPct: r(
        macroEcon.surplusToGdpRatio != null ? -macroEcon.surplusToGdpRatio * 100 : null
      ),
    },
    financials: {
      siteStatement: plants?.pnl.statement
        ? scaleSiteStatement(
            plants.pnl.statement,
            sectorAmountInCorpCurrency(1) / sectorAmountAnchor(1)
          )
        : null,
      revenue: Math.round(sectorAmountInCorpCurrency(sector.revenue)),
      realizedRevenue: Math.round(sectorAmountInCorpCurrency(sectorEconomicRevenue(sector))),
      embargoSuspended: sector.embargoSuspended ?? false,
      // Maintenance shown net of labour; the wage slice is broken out as `laborCost`.
      maintenance: Math.round(sectorAmountInCorpCurrency(maintenanceNet)),
      laborCost: Math.round(sectorAmountInCorpCurrency(sectorLaborCost)),
      growthCost: Math.round(sectorAmountInCorpCurrency(sector.currentGrowthCost)),
      techGrowthCostReductionPct: computeTechGrowthCostReductionPct({
        techTreesEnabled,
        techCurrentYear,
        techCorpView,
        legacyTech,
        sectorType: sector.sectorType,
      }),
      profit: Math.round(sectorAmountInCorpCurrency(profit)),
      federalTaxRate: recordedTax?.federalRate ?? sectorFederalRate,
      stateTaxRate: recordedTax?.stateRate ?? sectorStateRate,
      // Monetary tax figures require a recorded assessment.
      federalTaxApprox: recordedTax?.federalTax ?? null,
      taxAssessmentTurn: recordedTax?.turn ?? null,
      stateTaxApprox: recordedTax?.stateTax ?? null,
      corpOverheadShare: recordedTax?.overheadShare ?? null,
      taxableIncome: recordedTax?.taxableProfit ?? null,
    },
    market: {
      totalMarket: effectiveMarket,
      marketShare,
      competitors,
      // Splits need the plants economy; below it the server refuses every attempt.
      attackExposure: plantsEnabled ? attackExposure : null,
    },
    isCeo,
    parentDirection,
    labourEnabled: true,
    labourFullEnabled: true,
    prospectingEnabled: await isProspectingEnabled(governorConfig),
    stateResources: stateResources ?? null,
    extractionProspectingContext:
      sectorType === "extraction" && stateResources
        ? {
            storedStateResources: storedStateResources ?? {},
            seededStateResources,
            rebalanceShare: extractionRebalanceShare,
            econScale: countryEconScale,
            marketHeatByResource,
          }
        : null,
    // Negative headroom means the deposit is oversubscribed.
    extractionCapacity:
      sectorType === "extraction" && stateResources
        ? buildDepositCapacityRows(stateResources, extractionDesiredByResource)
        : null,
    extractionOpportunities,
    attackInfo: sectorAttackInfo
      ? {
          ...sectorAttackInfo,
          canAttack:
            plantsEnabled &&
            viewerCorporation?._id.toString() !== corporation._id.toString() &&
            !corporation.countryOwnerId &&
            !corporation.suspended,
        }
      : null,
    forSaleInfo,
    strategy: buildSectorStrategySection({
      corporationLiquidCode: resolveCorpLiquidCurrencyCode(corporation) ?? undefined,
      firstFundedTurn:
        gameState?.producerOpening &&
        gameState.producerOpening.worldEpoch === gameState.worldEpochId
          ? gameState.producerOpening.turn + 1
          : undefined,
      preset: sectorDetailPreset,
      sector,
      sectorType,
      effectiveRates,
      transitionProgress,
      strategyTransitionMod,
      currentTurn,
      sectorHostLiquidCode,
      sectorHostFxRate,
      commodityPrices,
      techCorpView,
      techCurrentYear,
      techTreesEnabled,
      strategyWorld,
      mediaOperatingModelsEnabled: governorConfig?.mediaOperatingModelsEnabled === true,
      shouldRedact,
      stateResources,
      strategyCapacityMultipliers,
      // Same market state the live sector's own modifier was computed from,
      // so each candidate strategy's projection is directly comparable to it.
      marginProjection: {
        globalBalances,
        nationalBalances: nationalBalancesByCountry.get(sectorCountryId) ?? new Map(),
        stateBalances,
        globalWeight: tariffBlend.globalWeight,
        nationalWeight: tariffBlend.nationalWeight,
        localWeight: tariffBlend.localWeight,
        currentCommodityModifier: mods.commodityModifier,
        currentRealization: priceRealization?.projected ?? null,
      },
      fundedStrategyBaseline:
        plants?.pnl && !shouldRedact
          ? {
              currentRevenuePerTurn:
                ((plants.pnl.statement?.revenue ?? plants.pnl.revenueAnchor) *
                  (sectorAmountInCorpCurrency(1) / sectorAmountAnchor(1))) /
                24,
              currentTotalCostPerTurn:
                (((plants.pnl.statement?.revenue ?? plants.pnl.revenueAnchor) -
                  (plants.pnl.statement?.profit ?? plants.pnl.profitAnchor)) *
                  (sectorAmountInCorpCurrency(1) / sectorAmountAnchor(1))) /
                24,
              currentInputCostPerTurn:
                (plants.pnl.inputsAnchor *
                  (sectorAmountInCorpCurrency(1) / sectorAmountAnchor(1))) /
                24,
              sectorCountryId,
              sectorStateId: sector.stateId,
              anchorToDisplay: sectorAmountInCorpCurrency(1) / sectorAmountAnchor(1),
            }
          : null,
    }),
  };

  if (!shouldRedact && !publicFinancialFog) {
    return {
      ...payload,
      financialVisibility: {
        hidden: false,
        reason: "visible",
        ...(adminView ? { adminView: true } : {}),
      },
    };
  }

  return {
    ...payload,
    sector: {
      ...payload.sector,
      revenue: null,
      currentGrowthCost: null,
      workers: null,
      workersDesired: null,
      labourStaffingFactor: null,
    },
    ...(shouldRedact
      ? { corporation: redactPrivateCorporation(payload.corporation), ceo: null }
      : {}),
    margins: null,
    financials: null,
    financialVisibility: {
      hidden: true,
      reason: signedIn ? (shouldRedact ? "private-corp" : "public-rival") : "signed-out",
    },
  };
}
