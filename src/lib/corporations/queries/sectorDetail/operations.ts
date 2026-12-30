import type { Db, WithId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { OperatingSectorType, StateMetricValues } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { buildSectorCommodityBalances } from "@/lib/corporations/rules/sectorCommodityBalances";
import { recordedSectorTax } from "@/lib/corporations/rules/sectorTaxes";
import { splitSectorMaintenance } from "@/lib/corporations/rules/sectorMaintenance";
import { loadSectorCrisisEffects } from "@/lib/crises/queries/sectorCrisisEffects";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { loadEconomicModelsByCountry } from "@/lib/economicModels/queries";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import { computeOwnershipMarginTerms } from "@/lib/nationalization/ownershipMarginTerms";
import { buildFtaCoverageLookup } from "@/lib/tariffs/ftaOverrides";
import {
  getTariffBlendWeights,
  buildSectorPresenceKeys,
  tariffRulesNeedSectorPresenceKeys,
} from "@/lib/tariffs/tariffEffects";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { loadReceiptLanePrices } from "../receiptLanePrices";
import { buildSectorCommoditySections } from "../sectorDetailCommodities";
import type { SectorDetailContext } from "../sectorDetailContext";
import {
  computeSectorMarginSection,
  computeSectorMarketPosition,
  computeSectorTaxSection,
} from "../sectorDetailSections";
import { loadSectorTechContext } from "../sectorTechContext";
import { loadSectorExtraction } from "./extraction";

export async function loadSectorOperatingContext({
  db,
  sector,
  corporation,
  context,
  governorConfig,
  isCeo,
  isOperationsOfficer = false,
}: {
  db: Db;
  sector: WithId<CorporateSector>;
  corporation: Corporation;
  context: SectorDetailContext;
  governorConfig: WithId<GameConfig> | null;
  isCeo: boolean;
  isOperationsOfficer?: boolean;
}) {
  const canManagePricing = isCeo || isOperationsOfficer || context.parentDirection != null;
  const {
    allTariffs,
    allSectorsRaw,
    corpByIdForLookup,
    activeFtaPairs,
    sectorCountryId,
    federalBudget,
    stateMetrics,
    gameState,
    state,
    siblingCorps,
    siblingsSectors,
    siblingFxByCurrency,
    allStates,
    commodityPrices,
    sectorAmountAnchor,
    politicalBaseModifiers,
    macroEcon,
    totalCorpSectors,
    activeSubsidies,
    allFederalBudgets,
    allSiblingStateBudgets,
    allCorpSectors,
    corporationFxRate,
  } = context;
  const blendPresenceKeys = tariffRulesNeedSectorPresenceKeys(allTariffs)
    ? buildSectorPresenceKeys(allSectorsRaw, corpByIdForLookup)
    : new Set<string>();
  const ftaCoverage = buildFtaCoverageLookup(allSectorsRaw, corpByIdForLookup, activeFtaPairs);

  const sectorType = sector.sectorType as OperatingSectorType;
  const ownerCountryId = corporation.countryOwnerId;
  const sectorDetailPreset = resolvePresetIdFromGameState(gameState);
  const sectorDetailUnitScale = getEraUnitScale(sectorDetailPreset);
  const currentTurn = gameState?.currentTurn ?? 0;

  // All independent operating reads (economic model, owner budget, tech, extraction,
  // receipt lane prices, crisis effects) run concurrently in one wave.
  const [
    economicModelByCountry,
    ownerBudget,
    tech,
    extraction,
    receiptLanePrices,
    crisisEffectsFor,
  ] = await Promise.all([
    loadEconomicModelsByCountry(db, [sectorCountryId]),
    ownerCountryId && ownerCountryId !== sectorCountryId
      ? federalBudgetCollection(db).findOne(
          { countryId: ownerCountryId },
          { projection: { stateOwnershipConcentration: 1 } }
        )
      : Promise.resolve(federalBudget),
    loadSectorTechContext(db, {
      gameState,
      corporation,
      sector,
      lane: sectorType,
      preset: sectorDetailPreset,
    }),
    loadSectorExtraction(db, sector, sectorType, currentTurn, governorConfig),
    // What buyers paid per book on the receipt's turn, for the unsold reason.
    // CEO only, and only when there is a fresh receipt to explain. Keyed by
    // the turn engine's own `${worldEpoch}:${turn}` id: the collection also
    // holds a per-epoch share doc and has no `turn` index.
    canManagePricing
      ? loadReceiptLanePrices(db, {
          worldEpochId: gameState?.worldEpochId,
          receiptTurn: sector.producerSettlement?.turn,
          currentTurn,
        })
      : Promise.resolve(undefined),
    loadSectorCrisisEffects(db, currentTurn),
  ]);

  const ownershipTerms = computeOwnershipMarginTerms({
    corporation,
    sector,
    sectorType,
    corruptionIndex: stateMetrics?.governance?.corruptionIndex?.value ?? null,
    governmentTransparency: stateMetrics?.governance?.governmentTransparency?.value ?? null,
    ownerSoci: ownerBudget?.stateOwnershipConcentration ?? 0,
    investorConfidence: federalBudget?.investorConfidence,
    economicModel: economicModelByCountry.get(sectorCountryId),
  });
  const metrics: StateMetricValues = {
    fullMetrics: stateMetrics ?? null,
    unemploymentRate: stateMetrics?.economic?.unemploymentRate?.value ?? null,
    gridReliability: stateMetrics?.infrastructure?.powerGridReliability?.value ?? null,
    corruptionIndex: stateMetrics?.governance?.corruptionIndex?.value ?? null,
    workforceSkill: stateMetrics?.education?.workforceSkill?.value ?? null,
    crimeRate: stateMetrics?.publicSafety?.crimeRate?.value ?? null,
    broadbandAccess: stateMetrics?.infrastructure?.broadbandAccess?.value ?? null,
    roadCondition: stateMetrics?.infrastructure?.roadCondition?.value ?? null,
    carbonEmissions: stateMetrics?.environment?.carbonEmissions?.value ?? null,
    costOfLiving: stateMetrics?.economic?.costOfLiving?.value ?? null,
  };

  const market = computeSectorMarketPosition({
    state,
    sector,
    sectorCountryId,
    corporation,
    siblingCorps,
    siblingsSectors,
    siblingFxByCurrency,
  });

  const balances = buildSectorCommodityBalances(
    commodityPrices,
    sector.stateId,
    sectorCountryId,
    new Map(allStates.map((s) => [String(s._id), s.countryId]))
  );
  const effectiveRates = getEffectiveStrategyRates(
    sectorType,
    sector.strategyId ?? "standard",
    sector.transitionFromStrategyId,
    sector.transitionStartTurn,
    currentTurn,
    sectorDetailPreset,
    gameState?.hardwareInputReliefStartTurn,
    // The funded turn buys advertising as a paid input; list it like the engine does.
    {
      advertisingInput:
        gameState?.producerOpening != null &&
        gameState.producerOpening.worldEpoch === gameState.worldEpochId,
    }
  );

  const tariffBlend = getTariffBlendWeights(
    allTariffs,
    sectorCountryId as CountryId,
    sectorType,
    blendPresenceKeys,
    ftaCoverage
  );

  const sectorRevenueAnchor = sectorAmountAnchor(sector.revenue);
  const sectorLaborCostAnchor =
    typeof sector.laborCost === "number" ? sectorAmountAnchor(sector.laborCost) : null;

  const commodities = await buildSectorCommoditySections({
    currentTurn,
    ...(receiptLanePrices ?? {}),
    sector,
    // Commodity flows run in ₳; normalize the sector's host-currency revenue
    // to ₳ at its host rate before passing in.
    sectorRevenueAnchor,
    sectorLaborCostAnchor,
    sectorType,
    sectorCountryId,
    eraUnitScale: sectorDetailUnitScale,
    corporation,
    isCeo: canManagePricing,
    commodityPrices,
    ...balances,
    tariffBlend,
    effectiveRates,
    stateResources: extraction.stateResources,
    thisSectorMultipliers: extraction.thisSectorMultipliers,
    governorCap: governorConfig?.marketGovernorCap,
    consumerShare: consumerEconomyShare(
      governorConfig?.producerConsumerEconomyStage,
      governorConfig?.producerConsumerEconomyStartTurn,
      currentTurn
    ),
  });

  // Crises affect operating profit as well as the displayed margin.
  const crisisEffects = crisisEffectsFor(sector, sectorCountryId);
  const margin = computeSectorMarginSection({
    sector,
    sectorType,
    sectorCountryId,
    corporation,
    state,
    stateMetrics,
    politicalBaseModifiers,
    gameState,
    metrics,
    macroEcon,
    currentTurn,
    totalCorpSectors,
    marketShare: market.marketShare,
    allTariffs,
    activeFtaPairs,
    ftaCoverage,
    activeSubsidies,
    tariffBlend,
    effectiveSupply: commodities.effectiveSupply,
    effectiveRates,
    ...balances,
    additionalMarginModifier: crisisEffects.marginPoints,
  });
  const { sectorLaborCost, maintenanceNet } = splitSectorMaintenance(
    margin.maintenance,
    sector.laborCost
  );

  const tax = computeSectorTaxSection({
    allFederalBudgets,
    allSiblingStateBudgets,
    corporation,
    allCorpSectors,
    sector,
    profit: margin.profit,
    sectorCountryId,
    fxByCurrency: siblingFxByCurrency,
  });

  const recordedTax = isCeo
    ? recordedSectorTax(
        sector.corporateTaxAssessment,
        TURNS_PER_DAY * (resolveCorpLiquidCurrencyCode(corporation) ? corporationFxRate : 1)
      )
    : null;

  return {
    sectorType,
    sectorDetailPreset,
    sectorDetailUnitScale,
    currentTurn,
    ownershipTerms,
    metrics,
    market,
    tech,
    effectiveRates,
    extraction,
    tariffBlend,
    balances,
    commodities,
    sectorRevenueAnchor,
    crisisEffects,
    margin,
    sectorLaborCost,
    maintenanceNet,
    tax,
    recordedTax,
  };
}

export type SectorOperatingContext = Awaited<ReturnType<typeof loadSectorOperatingContext>>;
