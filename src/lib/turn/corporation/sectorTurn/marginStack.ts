/**
 * Margin-modifier accumulation: tariffs, subsidies, supply scaling, and the
 * policy stack.
 *
 * Pure computation split out of processSector. All modifiers are additive
 * percentage-point adjustments to sector.profitMargin; the total is
 * soft-capped by softCapEffectiveMargin (negative effective margins are
 * intentional). The disaster split gates tonnage via disasterOutputFactor
 * while the not-yet-ramped remainder stays a margin hit
 * (disasterPhysicalDeferred). No reads or writes here, only the turn inputs.
 */

import {
  getSustainedNegativeProductionPenalty,
  getExpropriationRiskMarginModifier,
  getHomeLocationMarginBonus,
  getStateSectorSpecializationMarginBonus,
  getSectorTypeMatchModifier,
  getSprawlModifier,
  isSprawlExemptSectorType,
  sprawlScaleForSectorType,
  softCapEffectiveMargin,
  TYPE_SWITCH_MARGIN_PENALTY,
  TYPE_SWITCH_PENALTY_TURNS,
} from "@/lib/constants/corporations";
import {
  STRATEGY_TRANSITION_TURNS,
  STRATEGY_TRANSITION_MARGIN_PENALTY,
} from "@/lib/constants/sectorStrategies";
import { computeBlendedMarginModifiers } from "@/lib/constants/commodities";
import {
  getForeignTariffMarginModifier,
  type getTariffBlendWeights,
} from "@/lib/tariffs/tariffEffects";
import { getSubsidyMarginModifier } from "@/lib/subsidies/subsidyEffects";
import { politicalSoeInputs } from "@/lib/politicalLegislation/marginAdapter";
import { computeExportPremium } from "@/lib/trade/exportPremium";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import {
  computeDisasterPenaltySplit,
  disasterProductionFactor,
} from "@/lib/crises/disasterMarginPenalty";
import { computeSoeEfficiencyPenalty } from "@/lib/nationalization/soeEfficiency";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { managementOverheadPpForCorp } from "../managementOverhead";
import { appliedDominanceMarginPenalty } from "@/lib/corporations/rules/dominanceRunningCost";
import { capSizeCosts } from "@/lib/corporations/rules/sizeCostCap";
import type { RevenueEffectLegs } from "@/lib/corporations/rules/revenueEffects";
import { dominanceCostPct, monopolyChargePct } from "@/lib/corporations/rules/dominanceCharges";
import { groupRestructuringMarginPenalty } from "@/lib/corporations/subsidiaries/rules/restructuring";
import { resolveSectorMandate } from "@/lib/nationalization/soeMandates";
import { corpAlignmentModifier } from "@/lib/economicModels/effects";
import type { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import type { CountryId } from "@/lib/constants/countries";
import type { CorporateSector, Corporation } from "@/lib/db/types";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import type { CorporationLookups } from "../types";
import type { CommodityType } from "@/lib/constants/commodities";
import {
  createFundedRevenueLocation,
  fundedMacroMargins,
  type SectorTurnSharedCache,
} from "../sectorTurnSharedCache";
import {
  resolveEnergyCostMarginPp,
  resolveRegulatoryCostPp,
  resolveSectorLawMarginPp,
  resolveSoeLawEfficiencyPp,
} from "../lawLeverLookups";
import type { getSectorTurnCache } from "./turnCache";

export interface MarginStackInput {
  corp: Pick<
    Corporation,
    | "_id"
    | "countryId"
    | "headquartersState"
    | "type"
    | "secondaryType"
    | "typeSwitchTurn"
    | "groupRestructuringPenalty"
    | "countryOwnerId"
    | "logisticsStrength"
    | "soeMandate"
  >;
  sector: Pick<
    CorporateSector,
    | "_id"
    | "stateId"
    | "sectorType"
    | "strategyId"
    | "transitionFromStrategyId"
    | "transitionStartTurn"
    | "countryId"
    | "profitMargin"
    | "soeMandate"
  >;
  lookups: CorporationLookups;
  sectorId: string;
  corpId: string;
  tariffMarket: {
    tariffs: CorporationLookups["allTariffs"];
    weights: ReturnType<typeof getTariffBlendWeights>;
    domesticMalus: number;
  };
  subsidies?: CorporationLookups["activeSubsidies"];
  strategySupply: Partial<Record<CommodityType, number>> | undefined;
  strategyDemand: Partial<Record<CommodityType, number>> | undefined;
  strategyIsTransitioning: boolean;
  techEffects: ReturnType<typeof getSectorTechEffects>;
  sectorMarketSharePct: number;
  nationalDominanceSharePct: number;
  sectorCountryId: CountryId;
  corpCountry: CountryId;
  turn: number | undefined;
  currentTurn: number;
  plantsEnabled: boolean;
  isFunded?: boolean;
  skipLegacyMargin?: boolean;
  plantsRampLambda: number;
  newNegativeProductionTurns: number;
  newPolicyLevel: number;
  embargoTradeExposureActive: boolean;
  soeConcentrationMultiplier: number;
  corpSectorCount: number;
  /** Production leg from the shared labour resolution, consumed as margin here. */
  strikeMarginModifier: number;
  wideCommodityBalances: CorporationLookups["globalCommodityBalances"];
  /** Raw political board for playable regions; also feeds labour headcount. */
  politicalBoard: Record<PoliticalMetricId, number> | undefined;
  /**
   * Flat margin charge (pp) for this turn. Resolved by the phase once from
   * `lookups.marginLevelTrimPp` and the recovery stage, so the stack never has
   * to copy the whole lookups object per sector.
   */
  marginLevelTrimPp: number;
  sharedCache?: SectorTurnSharedCache;
  disasterPenalty?: ReturnType<typeof computeDisasterPenaltySplit>;
  turnCache?: Pick<
    ReturnType<typeof getSectorTurnCache>,
    "stateMetricMarginFor" | "exportPremiumFor" | "managementOverheadFor"
  >;
}

export interface MarginStackResult {
  disasterPenalty: ReturnType<typeof computeDisasterPenaltySplit>;
  disasterPhysicalRamped: number;
  disasterPhysicalDeferred: number;
  disasterOutputFactor: number;
  foreignTariffMod: number;
  domesticTariffMod: number;
  subsidyMod: number;
  effectiveDemand: Partial<Record<CommodityType, number>> | undefined;
  commodityMod: number;
  surplusMod: number;
  exportPremiumMod: number;
  homeLocationMod: number;
  stateSectorSpecializationMod: number;
  sectorTypeMatchMod: number;
  sprawlMod: number;
  managementOverheadMod: number;
  inflationMod: number;
  debtToGdpMod: number;
  deficitMod: number;
  sovereignDefaultMod: number;
  transitionProgress: number;
  strategyMarginMod: number;
  stateMetricMargin: ReturnType<typeof computeStateMetricMarginTotals>;
  typeSwitchMod: number;
  dominanceMarginPenalty: number;
  /**
   * Size legs a funded producer turn charges: the same cap, with the plants
   * fade complete. The ramp only keeps the legacy flip turn identical; a
   * funded sector has no flip to match, so it pays the running share alone.
   */
  fundedSizeLegs: { sprawl: number; overhead: number; dominance: number };
  /**
   * Legs a funded turn applies as a share of sold revenue (points, signed).
   * Empty when revenue effects are off. Economy-wide legs are never here:
   * funded pricing already carries them.
   */
  revenueEffectLegs: RevenueEffectLegs;
  /** Percent the site's operating costs rise by state dominance. 0 when off. */
  dominanceCostPct: number;
  negativeProductionMarginPenalty: number;
  expropriationRiskMod: number;
  economicModelAlignmentMod: number;
  disasterMarginMod: number;
  regionalConditionMarginMod: number;
  regulatoryClimateMod: number;
  energyCostMarginMod: number;
  sectorPolicyMarginMod: number;
  soeLawEfficiencyMod: number;
  strikeMarginMod: number;
  totalMarginMod: number;
  nationalizedMarginPenalty: number;
  effectiveMargin: number;
}

/** Multiply selected commodity rates by per-commodity multipliers (new map). */
function scaleCommodityRates<T extends Partial<Record<string, number>>>(
  rates: T,
  mult: Record<string, number>
): T {
  if (!mult) return rates;
  let out: Record<string, number | undefined> | undefined;
  for (const commodity in mult) {
    if (!Object.hasOwn(mult, commodity)) continue;
    const rate = rates[commodity];
    const multiplier = mult[commodity];
    if (rate == null || multiplier === 1) continue;
    out ??= { ...rates };
    out[commodity] = rate * multiplier;
  }
  return out ? (out as T) : rates;
}

function sectorMarginSupply({ sector, lookups, strategySupply, techEffects }: MarginStackInput) {
  const { sectorType, stateId } = sector;
  const supply = strategySupply ?? EMPTY_RATES;
  return scaleCommodityRates(
    sectorType === "extraction"
      ? applyExtractionResourceCapacityToSupply(
          sectorType,
          supply,
          lookups.stateResourceCapacityByState.get(stateId)
        )
      : supply,
    techEffects.outputRateMult
  );
}

const EMPTY_BALANCES: CorporationLookups["globalCommodityBalances"] = new Map();
const EMPTY_RATES: Partial<Record<CommodityType, number>> = {};
const FUNDED_COMMODITY_MODIFIERS = { inputMod: 0, surplusMod: 0 };

function sectorSizeMargins(input: MarginStackInput, stateOwned: boolean) {
  const {
    corp,
    corpId,
    sector,
    sectorId,
    lookups,
    corpSectorCount,
    sectorMarketSharePct,
    nationalDominanceSharePct,
    techEffects,
    plantsEnabled,
    plantsRampLambda,
  } = input;
  const operatingSectorType = sector.sectorType;
  const revenueEffects = lookups.revenueEffects;
  // Logistical sprawl: -0.5% per 2 sectors over 15 for a single-type corp
  // (-1.0% per pair if dual-type). Logistics spending raises the threshold
  // (15 at LS 0, 30 at LS 200) and halves the rate at LS 200. SOEs are exempt
  // - they accumulate sectors by nationalization. Logistics sectors are exempt
  // on their own margin but still count toward corpSectorCount.
  // With gameConfig.soeSizeCostScale on, an SOE pays sprawl on its country's
  // total state sector count instead.
  const effectiveSprawlCount =
    lookups.corpSectorSprawlWeightByCorpId?.get(corpId) ?? corpSectorCount;
  const rawSprawlMod = isSprawlExemptSectorType(operatingSectorType)
    ? 0
    : stateOwned
      ? (lookups.soeSizeCostByCorpId?.get(corpId)?.sprawlPp ?? 0)
      : getSprawlModifier(effectiveSprawlCount, corp.logisticsStrength ?? 0, !!corp.secondaryType) *
        sprawlScaleForSectorType(operatingSectorType);
  // Management overhead grows with total plant count (the whole control group's
  // once groupSizeCostsStage is on); SOEs are exempt like sprawl.
  const rawManagementOverheadMod = -(
    input.turnCache?.managementOverheadFor(corp) ?? managementOverheadPpForCorp(corp, lookups)
  );
  // Dominance margin penalty: 0 at <=50% share, scales to -15pp at 100%.
  // Models regulatory pressure, customer backlash, and political risk that
  // accumulate as a sector tightens its grip on its (state, sectorType).
  // SOEs are exempt (a nationalized industry is a state monopoly by design).
  // Under plants, dominance is charged once at build time as a multiplier on
  // capacity price (`computeBuildCost`); this permanent margin penalty is
  // faded out over `plantsRampLambda` so it does not triple-charge the same
  // condition alongside the revenue tax. Non-plants worlds are unchanged.
  // Running dominance cost (gameConfig.dominanceRunningCostScale): on plants
  // worlds a group keeps paying a share of the penalty while it holds the
  // market, measured on the control group's combined share.
  const running = lookups.dominanceRunningCost;
  const dominanceShares = running
    ? {
        local: Math.max(sectorMarketSharePct, running.localShareBySectorId.get(sectorId) ?? 0),
        national: Math.max(
          nationalDominanceSharePct,
          running.nationalShareBySectorId.get(sectorId) ?? 0
        ),
      }
    : { local: sectorMarketSharePct, national: nationalDominanceSharePct };
  const rawDominanceMarginPenalty = stateOwned
    ? 0
    : appliedDominanceMarginPenalty({
        localSharePct: dominanceShares.local,
        nationalSharePct: dominanceShares.national,
        shield: techEffects.dominanceShield,
        plantsEnabled,
        plantsRampLambda,
        runningScale: running?.scale ?? 0,
      });
  // Size costs together never take more than SIZE_COST_CAP_PP margin points.
  const cappedSize = capSizeCosts({
    sprawl: rawSprawlMod,
    overhead: rawManagementOverheadMod,
    dominance: rawDominanceMarginPenalty,
  });
  const sprawlMod = cappedSize.sprawl;
  const managementOverheadMod = cappedSize.overhead;
  const dominanceMarginPenalty = cappedSize.dominance;
  const sharesInput = {
    localSharePct: dominanceShares.local,
    nationalSharePct: dominanceShares.national,
    shield: techEffects.dominanceShield,
    stateOwned,
  };
  // Monopoly charge: a revenue cut that follows the control group's shares.
  const monopolyChargePp =
    revenueEffects?.monopolyCharge === true
      ? -monopolyChargePct(sharesInput) *
        (lookups.monopolyChargeScaleByCountry?.get(sector.countryId) ?? 1)
      : 0;
  // Dominance cost: extra operating cost in a state the group dominates.
  const dominanceCostPctValue =
    revenueEffects?.dominanceCost === true ? dominanceCostPct(sharesInput) : 0;
  const fundedDominance =
    stateOwned || revenueEffects?.dominanceCost === true
      ? 0
      : !plantsEnabled || plantsRampLambda === 1
        ? rawDominanceMarginPenalty
        : appliedDominanceMarginPenalty({
            localSharePct: dominanceShares.local,
            nationalSharePct: dominanceShares.national,
            shield: techEffects.dominanceShield,
            plantsEnabled,
            plantsRampLambda: 1,
            runningScale: running?.scale ?? 0,
          });
  const fundedSprawl = stateOwned ? rawSprawlMod : 0;
  const fundedOverhead =
    stateOwned || (lookups.fundedOverheadStage ?? 0) >= 1 ? rawManagementOverheadMod : 0;
  const fundedSizeLegs =
    fundedSprawl === rawSprawlMod &&
    fundedOverhead === rawManagementOverheadMod &&
    Object.is(fundedDominance, rawDominanceMarginPenalty)
      ? cappedSize
      : capSizeCosts({
          sprawl: fundedSprawl,
          overhead: fundedOverhead,
          dominance: fundedDominance,
        });
  return {
    sprawlMod,
    managementOverheadMod,
    dominanceMarginPenalty,
    monopolyChargePp,
    dominanceCostPctValue,
    fundedSizeLegs,
  };
}

function stateMetricMarginFor(
  input: MarginStackInput,
  transitionProgress: number,
  totalsOnly = false
) {
  const { sector, lookups, sectorCountryId } = input;
  const operatingSectorType = sector.sectorType;
  const stateMetricInput = () => ({
    sectorType: operatingSectorType,
    strategyId: sector.strategyId ?? "standard",
    transitionFromStrategyId: sector.transitionFromStrategyId,
    transitionProgress,
    stateMetrics: lookups.stateMetricsByState?.get(sector.stateId) ?? null,
    countryId: sectorCountryId,
    // Live year for the era existence gate; null while the flag is off.
    year: lookups.eraYear ?? null,
    // SP4 §4a: political margin overlay for playable regions.
    politicalBaseModifiers: lookups.politicalBaseModifiersByState?.get(sector.stateId) ?? null,
  });
  if (totalsOnly)
    return (
      input.sharedCache?.stateMetricTotalsFor(sector, sectorCountryId, stateMetricInput) ??
      computeStateMetricMarginTotals(stateMetricInput(), true)
    );
  return input.turnCache
    ? input.turnCache.stateMetricMarginFor(sector.stateId, operatingSectorType, stateMetricInput())
    : computeStateMetricMarginTotals(stateMetricInput());
}

export function fundedInlineMargins(input: MarginStackInput) {
  const { corp, corpId, sector, lookups, sectorCountryId, plantsRampLambda } = input;
  const stateOwned = isStateOwned(corp);
  const { sprawlMod, monopolyChargePp, fundedSizeLegs, dominanceCostPctValue } = sectorSizeMargins(
    input,
    stateOwned
  );
  const transitionProgress =
    input.strategyIsTransitioning && sector.transitionStartTurn != null
      ? Math.min(
          1,
          Math.max(0, ((input.turn ?? 0) - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
        )
      : 0;
  const disaster =
    input.disasterPenalty ??
    computeDisasterPenaltySplit(
      lookups.activeDisasterEffectsByState.get(sector.stateId) ?? [],
      { sectorType: sector.sectorType, strategyId: sector.strategyId ?? null },
      input.currentTurn,
      input.plantsEnabled
    );
  const disasterPhysicalRamped = disaster.productionPenalty * plantsRampLambda;
  const revenueEffectLegs: RevenueEffectLegs = {};
  let subsidyMod = 0;
  let exportPremiumMod = 0;
  if (lookups.revenueEffects?.enabled === true) {
    const { sectorType, stateId } = sector;
    const location =
      input.sharedCache?.fundedRevenueLocationFor(sectorCountryId, stateId, sectorType) ??
      createFundedRevenueLocation(lookups, sectorCountryId, stateId, sectorType);
    const exportIntensity = input.embargoTradeExposureActive
      ? undefined
      : lookups.exportIntensityByCountry.get(sectorCountryId);
    if (exportIntensity?.size) {
      const supply = () => sectorMarginSupply(input);
      exportPremiumMod =
        input.turnCache?.exportPremiumFor(
          sectorCountryId,
          sector,
          input.techEffects,
          input.strategyIsTransitioning,
          supply
        ) ?? computeExportPremium(supply(), exportIntensity);
    }
    const strategy = input.strategyIsTransitioning
      ? sector.transitionStartTurn != null
        ? transitionProgress * STRATEGY_TRANSITION_MARGIN_PENALTY
        : STRATEGY_TRANSITION_MARGIN_PENALTY
      : 0;
    Object.assign(revenueEffectLegs, {
      stateSpecialization: location.stateSpecialization,
      sectorTypeMatch: stateOwned
        ? 0
        : getSectorTypeMatchModifier(sectorType, corp.type, corp.secondaryType),
      homeLocation: getHomeLocationMarginBonus(
        stateId,
        corp.headquartersState,
        sector.countryId,
        corp.countryId
      ),
      economicModel: location.economicModel,
      strategy,
      typeSwitch:
        corp.typeSwitchTurn != null &&
        input.turn != null &&
        input.turn - corp.typeSwitchTurn < TYPE_SWITCH_PENALTY_TURNS
          ? TYPE_SWITCH_MARGIN_PENALTY
          : 0,
    });
    if (!lookups.fundedTariffs) {
      revenueEffectLegs.domesticTariff =
        sectorCountryId === input.corpCountry ? input.tariffMarket.domesticMalus : 0;
      revenueEffectLegs.foreignTariff =
        getForeignTariffMarginModifier(
          input.tariffMarket.tariffs,
          sectorCountryId,
          sectorType,
          input.corpCountry,
          corp._id,
          lookups.activeFtaPairs
        ) *
        (1 - input.techEffects.tariffShield);
    }
    Object.assign(revenueEffectLegs, {
      exportPremium: exportPremiumMod,
      expropriationRisk: stateOwned ? 0 : location.expropriationRisk,
      disaster: disaster.marginPenalty + (disaster.productionPenalty - disasterPhysicalRamped),
      sovereignDefault: lookups.sovereignDefaultMarginByCorpId.get(corpId) ?? 0,
      regionalCondition: location.regionalCondition,
      strike: input.strikeMarginModifier,
    });
    subsidyMod = location.subsidyFor(
      input.subsidies ?? lookups.activeSubsidies,
      corp.headquartersState,
      input.corpCountry,
      sector.strategyId
    );
  }
  const countryLevers = lookups.lawLeversByCountry?.get(sectorCountryId);
  const stateLevers = lookups.lawLeversByState?.get(sector.stateId);
  const regulatoryClimateMod = resolveRegulatoryCostPp(countryLevers, stateLevers);
  const energyCostMarginMod = resolveEnergyCostMarginPp(
    sector.sectorType,
    countryLevers,
    stateLevers
  );
  const sectorLawMargin = resolveSectorLawMarginPp(
    sector.sectorType,
    sector.strategyId,
    countryLevers,
    stateLevers
  );
  const sectorPolicyMarginMod = sectorLawMargin.totalPp;
  const soeLawEfficiencyMod = stateOwned
    ? resolveSoeLawEfficiencyPp(countryLevers, stateLevers)
    : 0;
  if (lookups.revenueEffects?.enabled === true) {
    if (regulatoryClimateMod !== 0) revenueEffectLegs.regulatoryClimate = regulatoryClimateMod;
    if (energyCostMarginMod !== 0) revenueEffectLegs.energyPolicyCost = energyCostMarginMod;
    if (sectorLawMargin.agriculturePp !== 0)
      revenueEffectLegs.agriculturePolicy = sectorLawMargin.agriculturePp;
    if (sectorLawMargin.mediaPp !== 0) revenueEffectLegs.mediaPolicy = sectorLawMargin.mediaPp;
    if (sectorLawMargin.defensePp !== 0)
      revenueEffectLegs.defenseExportPolicy = sectorLawMargin.defensePp;
    if (sectorLawMargin.pharmaPp !== 0) revenueEffectLegs.pharmaPolicy = sectorLawMargin.pharmaPp;
    if (soeLawEfficiencyMod !== 0) revenueEffectLegs.soeGovernancePolicy = soeLawEfficiencyMod;
  }
  if (monopolyChargePp !== 0) revenueEffectLegs.regulatoryBurden = monopolyChargePp;
  const macro =
    input.sharedCache?.fundedMacroMarginsFor(sectorCountryId) ??
    fundedMacroMargins(lookups, sectorCountryId);
  return {
    sprawlMod,
    fundedSizeLegs,
    revenueEffectLegs,
    dominanceCostPct: dominanceCostPctValue,
    disasterOutputFactor: disasterProductionFactor(disasterPhysicalRamped),
    inflationMod: macro.inflationMod,
    debtToGdpMod: macro.debtToGdpMod,
    deficitMod: macro.deficitMod,
    stateMetricMargin: stateMetricMarginFor(input, transitionProgress, true),
    effectiveDemand: input.strategyDemand ?? EMPTY_RATES,
    exportPremiumMod,
    commodityMod: 0,
    surplusMod: 0,
    sectorTypeMatchMod: 0,
    regulatoryClimateMod,
    energyCostMarginMod,
    sectorPolicyMarginMod,
    soeLawEfficiencyMod,
    totalMarginMod: 0,
    disasterMarginMod: 0,
    nationalizedMarginPenalty: 0,
    effectiveMargin: 0,
    dominanceMarginPenalty: 0,
    subsidyMod,
  };
}

export function accumulateMarginModifiers(input: MarginStackInput): MarginStackResult {
  const {
    corp,
    sector,
    lookups,
    corpId,
    tariffMarket,
    strategyDemand,
    strategyIsTransitioning,
    techEffects,
    sectorCountryId,
    corpCountry,
    turn,
    currentTurn,
    plantsEnabled,
    isFunded,
    skipLegacyMargin,
    plantsRampLambda,
    newNegativeProductionTurns,
    newPolicyLevel,
    embargoTradeExposureActive,
    soeConcentrationMultiplier,
    strikeMarginModifier,
    wideCommodityBalances,
    politicalBoard,
    marginLevelTrimPp,
  } = input;
  const operatingSectorType = sector.sectorType;
  const revenueEffects = lookups.revenueEffects;
  const revenueEffectsOn = revenueEffects?.enabled === true;
  const skipFundedMarginSupply = isFunded && !revenueEffectsOn;
  const needsRevenueMargin = !skipLegacyMargin || revenueEffectsOn;
  const stateOwned = isStateOwned(corp);

  // P3.5 SEAM - active-disaster penalties are split at their source
  // (disasterMarginPenalty.ts) into a financial leg and a physical leg.
  // The physical leg gates TONNAGE: pre-P3.5 a blackout shipped a full load
  // at a thinner margin. The financial leg is consumed unchanged below in
  // `totalMarginMod`.
  // FLIP IDENTITY: below plants, and for any crisis effect with no
  // `physicality` (i.e. every crisis spawned before P3.5), the split puts the
  // whole penalty in `marginPenalty` and `disasterProductionFactor` returns
  // exactly 1.
  const disasterPenalty =
    input.disasterPenalty ??
    computeDisasterPenaltySplit(
      lookups.activeDisasterEffectsByState.get(sector.stateId) ?? [],
      { sectorType: operatingSectorType, strategyId: sector.strategyId ?? null },
      currentTurn,
      plantsEnabled
    );
  // FLIP-DAY HANDOVER. Fade the physical leg in on `plantsRampLambda`, same
  // rule as every other plants leg. A partition, not a duplication: λ of the
  // penalty drives tonnage, (1 - λ) stays in the margin stack, and the two
  // always sum to the pre-P3.5 total. At λ = 0 that is `productionPenalty x 0
  // === 0` and `marginPenalty + productionPenalty` - the old number, exactly.
  // At λ = 1 the whole physical penalty is tonnage, which is the wave's intent.
  const disasterPhysicalRamped = disasterPenalty.productionPenalty * plantsRampLambda;
  const disasterPhysicalDeferred = disasterPenalty.productionPenalty - disasterPhysicalRamped;
  const disasterOutputFactor = disasterProductionFactor(disasterPhysicalRamped);

  // Tariff modifiers: foreign corps pay a rate-proportional margin penalty;
  // domestic corps absorb a smaller supply-chain friction malus from broad tariffs.
  // Blend weights shift toward local commodity data when tariffs are in effect,
  // reflecting that import costs push buyers toward domestic alternatives.
  const foreignTariffMod =
    (!needsRevenueMargin || (isFunded && lookups.fundedTariffs)
      ? 0
      : getForeignTariffMarginModifier(
          tariffMarket.tariffs,
          sectorCountryId,
          operatingSectorType,
          corpCountry,
          corp._id,
          lookups.activeFtaPairs
        )) *
    (1 - techEffects.tariffShield);
  const domesticTariffMod =
    !needsRevenueMargin || (isFunded && lookups.fundedTariffs)
      ? 0
      : sectorCountryId === corpCountry
        ? tariffMarket.domesticMalus
        : 0;
  // Subsidy bonus: +7.5pp of margin per qualifying active subsidy (federal and state stack freely)
  const subsidies = input.subsidies ?? lookups.activeSubsidies;
  const subsidyMod =
    !needsRevenueMargin || subsidies.length === 0
      ? 0
      : getSubsidyMarginModifier(
          subsidies,
          corp.headquartersState,
          operatingSectorType,
          sector.stateId,
          sector.strategyId,
          sectorCountryId,
          corpCountry
        );
  const { globalWeight, nationalWeight, localWeight } = tariffMarket.weights;
  // Commodity shortage modifier: logarithmic penalty for input shortages.
  // The blended modifier uses `strategyRates` so it reflects what the sector
  // actually produces/consumes on its current strategy - without that
  // override, sectors on non-standard strategies would be priced against
  // SECTOR_DEMAND/SECTOR_SUPPLY (the "standard" recipe).
  const exportIntensity =
    skipFundedMarginSupply || embargoTradeExposureActive
      ? undefined
      : lookups.exportIntensityByCountry.get(sectorCountryId);
  const resolveSupply = () => sectorMarginSupply(input);
  const effectiveSupply = isFunded ? undefined : resolveSupply();
  const effectiveDemand = isFunded
    ? (strategyDemand ?? EMPTY_RATES)
    : scaleCommodityRates(strategyDemand ?? EMPTY_RATES, techEffects.inputRateMult);
  const { inputMod: commodityMod, surplusMod } = isFunded
    ? FUNDED_COMMODITY_MODIFIERS
    : computeBlendedMarginModifiers(
        operatingSectorType,
        wideCommodityBalances,
        lookups.nationalCommodityBalancesByCountry.get(sectorCountryId) ?? EMPTY_BALANCES,
        lookups.rawStateBalances.get(sector.stateId) ?? EMPTY_BALANCES,
        globalWeight,
        nationalWeight,
        localWeight,
        effectiveSupply!,
        effectiveDemand
      );
  // Export reward: margin premium for commodities this country exports into foreign deficits (export intensity from prior turn's trade snapshot, one-turn lag). Empty map before first trade turn means 0.
  // Under the trade-exposure embargo, remaining sales are domestic, so no export-reward premium.
  const exportPremiumMod = !exportIntensity?.size
    ? 0
    : (input.turnCache?.exportPremiumFor(
        sectorCountryId,
        sector,
        techEffects,
        strategyIsTransitioning,
        effectiveSupply ? () => effectiveSupply : resolveSupply
      ) ?? computeExportPremium(effectiveSupply ?? resolveSupply(), exportIntensity));
  // Home state +5%, home nation +2.5%, international 0%
  const homeLocationMod = needsRevenueMargin
    ? getHomeLocationMarginBonus(
        sector.stateId,
        corp.headquartersState,
        sector.countryId,
        corp.countryId
      )
    : 0;
  const stateSectorSpecializationMod = needsRevenueMargin
    ? getStateSectorSpecializationMarginBonus(
        lookups.stateSectorSpecializationByState.get(sector.stateId),
        operatingSectorType
      )
    : 0;
  // SOEs are exempt: a NatCorp is a diversified state holding company, not a
  // specialized private firm.
  const sectorTypeMatchMod =
    stateOwned || !needsRevenueMargin
      ? 0
      : getSectorTypeMatchModifier(operatingSectorType, corp.type, corp.secondaryType);
  // National-level macroeconomic modifiers (inflation, debt-to-GDP, deficit)
  const inflationMod = lookups.macroInflationByCountry.get(sectorCountryId) ?? 0;
  const debtToGdpMod = lookups.macroDebtToGdpByCountry.get(sectorCountryId) ?? 0;
  const deficitMod = lookups.macroDeficitByCountry.get(sectorCountryId) ?? 0;
  // Sovereign-default sector margin penalty (Phase 7) - local + global contagion
  // already aggregated per-corp in buildLookups. Defaults to 0 outside a crisis.
  const sovereignDefaultMod = skipLegacyMargin
    ? 0
    : (lookups.sovereignDefaultMarginByCorpId.get(corpId) ?? 0);
  // Operating strategy: −5% margin penalty while transitioning between strategies.
  // Penalty scales with progress: no disruption at turn 0, full −5% at turn 12.
  // Falls back to full penalty if transitionStartTurn is missing (legacy safety).
  const transitionProgress =
    strategyIsTransitioning && sector.transitionStartTurn != null
      ? Math.min(
          1,
          Math.max(0, ((turn ?? 0) - sector.transitionStartTurn) / STRATEGY_TRANSITION_TURNS)
        )
      : 0;
  const strategyMarginMod = strategyIsTransitioning
    ? sector.transitionStartTurn != null
      ? transitionProgress * STRATEGY_TRANSITION_MARGIN_PENALTY
      : STRATEGY_TRANSITION_MARGIN_PENALTY
    : 0;
  const stateMetricMargin = stateMetricMarginFor(input, transitionProgress);
  // Type switch penalty: -10% for 24 turns after switching primary/secondary type
  const typeSwitchPenaltyActive =
    corp.typeSwitchTurn != null &&
    turn != null &&
    turn - corp.typeSwitchTurn < TYPE_SWITCH_PENALTY_TURNS;
  const typeSwitchMod =
    (typeSwitchPenaltyActive ? TYPE_SWITCH_MARGIN_PENALTY : 0) +
    groupRestructuringMarginPenalty(corp.groupRestructuringPenalty, turn);
  const {
    sprawlMod,
    managementOverheadMod,
    dominanceMarginPenalty,
    monopolyChargePp,
    dominanceCostPctValue,
    fundedSizeLegs,
  } = sectorSizeMargins(input, stateOwned);
  // Sustained-negative-production margin penalty: counter-driven, see
  // `getSustainedNegativeProductionPenalty`. Punishes long-term parking at
  // negative production levels without preventing tactical short-term use.
  const negativeProductionMarginPenalty = skipLegacyMargin
    ? 0
    : getSustainedNegativeProductionPenalty(newNegativeProductionTurns, newPolicyLevel);
  // ── Margin modifier accumulation ──────────────────────────────────────────────
  // All modifiers are additive percentage-point adjustments to sector.profitMargin.
  // Positive = boost to profitability; negative = drag.
  // The total is uncapped here; effectiveMargin below clamps the result to ≤100,
  // but negative effective margins are intentional - loss-making sectors drain cash.
  // See docs/design/corporations.md for modifier magnitudes and balance rationale.
  // Expropriation-risk drag (spec §12.4 feed 1): low investor confidence drags
  // PRIVATE corp margins; SOEs are exempt (the state cannot expropriate itself).
  const expropriationRiskMod =
    stateOwned || !needsRevenueMargin
      ? 0
      : getExpropriationRiskMarginModifier(
          lookups.investorConfidenceByCountry?.get(sectorCountryId) ?? null
        );
  // §6.2 (P7b): corp alignment to the country's (lagged) economic model -
  // favored sectors earn higher margins, off-model a mild penalty. 0 when no
  // named model / mixed (parity). Applies to SOEs too: the state's identity favors its
  // own strategic sectors.
  const economicModelAlignmentMod = needsRevenueMargin
    ? corpAlignmentModifier(
        lookups.economicModelByCountry?.get(sectorCountryId),
        operatingSectorType
      )
    : 0;
  // P3.5: financial leg only. The physical leg was consumed above as a
  // production haircut (`disasterOutputFactor`); adding it here too would
  // charge the same disaster twice. `disasterPhysicalDeferred` is the part of
  // the physical leg the plants ramp has not taken over yet (all of it on the
  // flip turn, none of it once λ reaches 1) - it stays a margin hit so the two
  // legs partition the penalty instead of dropping a slice of it.
  const disasterMarginMod = disasterPenalty.marginPenalty + disasterPhysicalDeferred;
  const regionalConditionMarginMod =
    lookups.regionalConditionMarginByState?.get(sector.stateId) ?? 0;
  const countryLevers = lookups.lawLeversByCountry?.get(sectorCountryId);
  const stateLevers = lookups.lawLeversByState?.get(sector.stateId);
  const regulatoryClimateMod = resolveRegulatoryCostPp(countryLevers, stateLevers);
  const energyCostMarginMod = resolveEnergyCostMarginPp(
    operatingSectorType,
    countryLevers,
    stateLevers
  );
  const sectorLawMargin = resolveSectorLawMarginPp(
    operatingSectorType,
    sector.strategyId,
    countryLevers,
    stateLevers
  );
  const sectorPolicyMarginMod = sectorLawMargin.totalPp;
  const soeLawEfficiencyMod = stateOwned
    ? resolveSoeLawEfficiencyPp(countryLevers, stateLevers)
    : 0;
  // v3 Phase 6: margin hit while a strike is active. The production leg was
  // already consumed through the shared labour output factor above.
  const strikeMarginMod = strikeMarginModifier;
  const revenueEffectLegs: RevenueEffectLegs = revenueEffectsOn
    ? {
        stateSpecialization: stateSectorSpecializationMod,
        sectorTypeMatch: sectorTypeMatchMod,
        homeLocation: homeLocationMod,
        economicModel: economicModelAlignmentMod,
        strategy: strategyMarginMod,
        typeSwitch: typeSwitchMod,
        exportPremium: exportPremiumMod,
        expropriationRisk: expropriationRiskMod,
        disaster: disasterMarginMod,
        sovereignDefault: sovereignDefaultMod,
        regionalCondition: regionalConditionMarginMod,
        strike: strikeMarginMod,
      }
    : {};
  if (revenueEffectsOn && !lookups.fundedTariffs) {
    revenueEffectLegs.domesticTariff = domesticTariffMod;
    revenueEffectLegs.foreignTariff = foreignTariffMod;
  }
  if (revenueEffectsOn && regulatoryClimateMod !== 0) {
    revenueEffectLegs.regulatoryClimate = regulatoryClimateMod;
  }
  if (revenueEffectsOn && energyCostMarginMod !== 0) {
    revenueEffectLegs.energyPolicyCost = energyCostMarginMod;
  }
  if (revenueEffectsOn) {
    if (sectorLawMargin.agriculturePp !== 0) {
      revenueEffectLegs.agriculturePolicy = sectorLawMargin.agriculturePp;
    }
    if (sectorLawMargin.mediaPp !== 0) {
      revenueEffectLegs.mediaPolicy = sectorLawMargin.mediaPp;
    }
    if (sectorLawMargin.defensePp !== 0) {
      revenueEffectLegs.defenseExportPolicy = sectorLawMargin.defensePp;
    }
    if (sectorLawMargin.pharmaPp !== 0) {
      revenueEffectLegs.pharmaPolicy = sectorLawMargin.pharmaPp;
    }
    if (soeLawEfficiencyMod !== 0) {
      revenueEffectLegs.soeGovernancePolicy = soeLawEfficiencyMod;
    }
  }
  if (monopolyChargePp !== 0) revenueEffectLegs.regulatoryBurden = monopolyChargePp;
  const totalMarginMod = skipLegacyMargin
    ? 0
    : stateMetricMargin.cappedTotal +
      commodityMod +
      surplusMod +
      exportPremiumMod +
      homeLocationMod +
      stateSectorSpecializationMod +
      sectorTypeMatchMod +
      sprawlMod +
      managementOverheadMod +
      inflationMod +
      debtToGdpMod +
      deficitMod +
      strategyMarginMod +
      typeSwitchMod +
      foreignTariffMod +
      domesticTariffMod +
      subsidyMod +
      sovereignDefaultMod +
      dominanceMarginPenalty +
      expropriationRiskMod +
      economicModelAlignmentMod +
      negativeProductionMarginPenalty +
      disasterMarginMod +
      regionalConditionMarginMod +
      regulatoryClimateMod +
      energyCostMarginMod +
      sectorPolicyMarginMod +
      strikeMarginMod -
      marginLevelTrimPp;
  // Dynamic SOE efficiency (spec §11.3) replaces the old flat −15%. Driven
  // by state governance quality + the sector's price-control posture; private
  // corps get 0. Same shared function feeds the budget estimate + display.
  let nationalizedMarginPenalty = 0;
  if (stateOwned && !(isFunded && plantsEnabled)) {
    const sectorMetrics = lookups.stateMetricsByState?.get(sector.stateId);
    const politicalSoe = politicalBoard ? politicalSoeInputs(politicalBoard) : null;
    const soeMandate = resolveSectorMandate(corp, sector);
    nationalizedMarginPenalty =
      computeSoeEfficiencyPenalty({
        corruptionIndex:
          sectorMetrics?.governance?.corruptionIndex?.value ??
          politicalSoe?.corruptionIndex ??
          null,
        governmentTransparency:
          sectorMetrics?.governance?.governmentTransparency?.value ??
          politicalSoe?.governmentTransparency ??
          null,
        priceControlled: soeMandate.priceControlled === true,
        employmentGuaranteed: soeMandate.employmentGuaranteed === true,
        concentrationMultiplier: soeConcentrationMultiplier,
      }) + soeLawEfficiencyMod;
  }
  // Margin can go negative - sectors in terrible commodity markets drain cash.
  // The high side is soft-capped (not a hard min(100)) so a stacked modifier
  // pile asymptotes toward the ceiling instead of pinning it as free profit.
  const effectiveMargin = skipLegacyMargin
    ? 0
    : softCapEffectiveMargin(sector.profitMargin + totalMarginMod + nationalizedMarginPenalty);

  return {
    disasterPenalty,
    disasterPhysicalRamped,
    disasterPhysicalDeferred,
    disasterOutputFactor,
    foreignTariffMod,
    domesticTariffMod,
    subsidyMod,
    effectiveDemand,
    commodityMod,
    surplusMod,
    exportPremiumMod,
    homeLocationMod,
    stateSectorSpecializationMod,
    sectorTypeMatchMod,
    sprawlMod,
    managementOverheadMod,
    inflationMod,
    debtToGdpMod,
    deficitMod,
    sovereignDefaultMod,
    transitionProgress,
    strategyMarginMod,
    stateMetricMargin,
    typeSwitchMod,
    dominanceMarginPenalty,
    fundedSizeLegs,
    revenueEffectLegs,
    dominanceCostPct: dominanceCostPctValue,
    negativeProductionMarginPenalty,
    expropriationRiskMod,
    economicModelAlignmentMod,
    disasterMarginMod,
    regionalConditionMarginMod,
    regulatoryClimateMod,
    energyCostMarginMod,
    sectorPolicyMarginMod,
    soeLawEfficiencyMod,
    strikeMarginMod,
    totalMarginMod,
    nationalizedMarginPenalty,
    effectiveMargin,
  };
}
