import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import { sectorDeliveryLimited } from "./deliveryLimited";
import { outputPlacementRatios, revenuePlacementRatios } from "@/lib/market/rules/outputPlacement";
import {
  commodityMixWeights,
  mixWeightFor as mixWeightFrom,
} from "@/lib/market/rules/commodityMixWeights";
import { placementRevenuePhaseProgress } from "@/lib/market/placementRevenuePhase";
import { buildGroupSupplyContext } from "./groupSupplyContext";
import { buildInternalSupplyContext, finishInternalSupplyContext } from "./internalSupply";
import {
  computeClearingFactors,
  describeClearingBookBreach,
  type SectorClearingInput,
} from "@/lib/market/clearing";
import type { MarketContext } from "@/lib/market/marketContext";
import type { buildCorporationLookups } from "./buildLookups";
import {
  computeBrandLoyaltyUpdates,
  computeFundedBrandLoyaltyUpdates,
  type CorpLoyaltyInput,
  type CorpLoyaltyUpdate,
  type FundedCorpLoyaltyInput,
  type FundedLoyaltySectorInput,
  type LoyaltySectorInput,
} from "./brandLoyaltyTurn";
import { fundedTakenShare } from "@/lib/turn/npp/rules/fundedSellThrough";
import {
  getEffectiveStrategyRates,
  plannedEconomyMediaSupplyFactor,
} from "@/lib/constants/sectorStrategies";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import { applyExtractionResourceCapacityToSupply } from "@/lib/corporations/extractionResourceSupply";
import {
  eraScaledBasePrices,
  commodityMixWeight,
  embargoSupplyFactorFor,
  plantsSupplyScaledUnits,
  scaleMeasuredProducedUnits,
  type CommodityType,
} from "@/lib/constants/commodities";
import { freshMilitaryDiversion } from "@/lib/military/arsenal";
import {
  computeDemandCappedContractReservations,
  computeSupplyAgreementBuyerDemand,
  computeSupplyAgreementSectorDemand,
  type SettleableSupplyAgreement,
  type SupplyAgreementDemandSector,
} from "./settleSupplyAgreements";
import { scopeOf } from "./settleSupplyAgreementsAllocation";
import {
  computeContractProductionTargets,
  type ContractProductionTargetSector,
} from "./contractProductionDemand";
import type { FreightClass } from "@/lib/logistics/freightClass";
import { contractScopeKeysFor } from "./loadSettleableSupplyAgreements";
import {
  fxRateForSectorHostFromMap,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { advertisingDeliveredValueByCorp } from "./advertisingDeliveredValue";
import { mediaAudienceFit } from "@/lib/mediaEditorial/rules";
import {
  censorshipReachAvailability,
  MEDIA_AUDIENCE_ACCESS_LIMIT_BY_OPTION,
  isFairnessDoctrineBroadcastOutlet,
  type MediaOwnershipMarket,
  type MediaStateRegulation,
} from "@/lib/mediaRegulation/rules";
import {
  rawAdvertisingOffer,
  settlePoliticalAdMarket,
  type PoliticalAdClearingOffer,
  type PoliticalMediaFallbackTreasuryTerms,
} from "@/lib/politicalMedia/market";
import type { PoliticalMediaOrderForClearing } from "@/lib/politicalMedia/journal";
import {
  inputBasketCostIndex,
  supportsCostPlusPricing,
  validCostPlusBasis,
} from "@/lib/market/costPlusPricing/rules";
import {
  buildManufacturedSectorOutput,
  resizeMeasuredManufacturedUnits,
  scaleManufacturedSectorOutput,
} from "@/lib/products/rules/manufacturingRules";
import { getManufacturingProductKind } from "@/lib/products/manufacturingCatalog";
import { isLegalManufacturingProductForPlant } from "@/lib/products/rules/manufacturingEligibility";
import { getMediaProductKind } from "@/lib/products/mediaProductCatalog";
import { mediaProductOfferAvailability } from "@/lib/products/rules/mediaProductSales";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { clearingFillMeasured } from "./sectorTelemetry";

/**
 * Clearing pre-pass for the corporation turn, extracted from index.ts so the
 * entry point stays under the architecture audit file-size cap.
 *
 * Builds every selling sector's clearing offer (revenue anchor plus the
 * plants-tier measured-production legs on the canonical ledger basis), runs
 * the market clearing-factors pass with the book invariant diagnostic,
 * values delivered advertising, and rolls up brand-loyalty updates.
 * Synchronous and DB-free: all reads happened in the lookup build, all
 * writes happen downstream. Mutates `market` and the corp/commodity maps in
 * place, and returns the breach texts, loyalty updates, and contract maps.
 */
export interface ClearingPrePassInput {
  sharedCache?: Pick<import("./sectorTurnSharedCache").SectorTurnSharedCache, "strategyRatesFor">;
  groupMembership?: import("@/lib/corporations/groups/groupMembership").GroupMembership;
  lookups: Awaited<ReturnType<typeof buildCorporationLookups>>;
  market: MarketContext;
  turn: number | undefined;
  currentYear: number | undefined;
  commandEconomyEnabled: boolean;
  supplyAgreementsEnabled: boolean;
  settleableAgreements: SettleableSupplyAgreement[] | undefined;
  contractedByCorpCommodity: Map<string, Map<string, number>> | undefined;
  contractSettlementByCorp: Map<string, Map<string, number>>;
  producedByCorpCommodity: Map<string, Map<string, number>>;
  achievableByCorpCommodity: Map<string, Map<string, number | null>>;
  stateLocalClearingBlockedByLegacyAgreement: boolean;
  brandLoyaltyEnabled: boolean;
  brandLoyaltySliceEnabled: boolean;
  qualityPremiumPricingEnabled: boolean;
  politicalMediaOrders?: readonly PoliticalMediaOrderForClearing[];
  treasuryCashLedgerEnabled: boolean;
  resetTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  /**
   * True on a funded producer turn. The funded market settles every plant's
   * sales and input purchases itself and does not honour own-group sourcing,
   * so own-group reservations run only on the books whose legacy clearing
   * still moves money on that turn (see FUNDED_TURN_INTERNAL_SUPPLY_COMMODITIES).
   * Absent or false on legacy turns, which are unchanged.
   */
  fundedProducerTurn?: boolean;
  /**
   * The funded world's epoch on a funded producer turn. Brand loyalty then
   * scores what plants really sold (computeFundedBrandLoyaltyUpdates).
   */
  fundedWorldEpoch?: string;
}

/**
 * Books that keep own-group sourcing on a funded producer turn. Advertising
 * stays on its legacy settlement there (marketing budgets pay media sellers by
 * delivered value, political ad orders settle against the same fills), so its
 * own-group reservations must still shape who delivers. On every other book the
 * own-group allocation fed legacy plant revenue and the legacy input discount,
 * both replaced by funded receipts, and it was the most expensive part of the
 * pre-pass. Supply agreement settlement is unaffected: contracts reserve ahead
 * of own-group trades, so their cleared take does not depend on them.
 */
export const FUNDED_TURN_INTERNAL_SUPPLY_COMMODITIES: ReadonlySet<CommodityType> =
  new Set<CommodityType>(["advertising"]);

type FundedAdProducts = ReadonlyMap<
  string,
  import("@/lib/politicalMedia/market").FundedAdvertisingProduct
>;
export interface ClearingPrePassResult {
  settleFundedAds?: (
    products: FundedAdProducts
  ) => ClearingPrePassResult["politicalMediaSettlementPlans"];
  clearingInvariantBreaches: string[];
  brandLoyaltyUpdates: CorpLoyaltyUpdate[];
  contractedByCorpCommodity: Map<string, Map<string, number>> | undefined;
  buyerDemandByCorpCommodity: Map<string, Map<string, number>> | undefined;
  politicalMediaSettlementPlans: Array<{
    orderId: string;
    plan: import("@/lib/politicalMedia/journal").PoliticalMediaSettlementPlan;
  }>;
}

export function runClearingPrePass(input: ClearingPrePassInput): ClearingPrePassResult {
  const {
    lookups,
    market,
    turn,
    currentYear,
    commandEconomyEnabled,
    supplyAgreementsEnabled,
    settleableAgreements,
    contractSettlementByCorp,
    producedByCorpCommodity,
    achievableByCorpCommodity,
    stateLocalClearingBlockedByLegacyAgreement,
    brandLoyaltyEnabled,
    brandLoyaltySliceEnabled,
    qualityPremiumPricingEnabled,
    politicalMediaOrders = [],
    treasuryCashLedgerEnabled,
    fundedProducerTurn = false,
    fundedWorldEpoch,
  } = input;
  const fundedLoyaltyEpoch = fundedProducerTurn ? fundedWorldEpoch : undefined;
  let { contractedByCorpCommodity } = input;
  // The era price table depends only on the world's unit scale. Every offer leg
  // in this pass (and every per-commodity mix weight) reads it, so it is built
  // once per phase instead of once per sector or per commodity.
  const eraBasePrices = eraScaledBasePrices(lookups.eraUnitScale);
  const internalSupplyEnabled =
    !market.groupSupplyEnabled &&
    market.plantsEnabled &&
    [...lookups.corpById.values()].some(
      (c) => c.internalSupplyPolicy && c.internalSupplyPolicy.priority !== "market"
    );
  const prepareAgreements =
    supplyAgreementsEnabled && (!fundedProducerTurn || !!settleableAgreements?.length);
  const fundedBuyerScopes = new Map<string, Set<string>>();
  const fundedSupplierIds = new Set<string>();
  if (fundedProducerTurn && prepareAgreements) {
    for (const agreement of settleableAgreements ?? []) {
      const scopes = fundedBuyerScopes.get(agreement.buyerCorpId) ?? new Set<string>();
      scopes.add(scopeOf(agreement));
      fundedBuyerScopes.set(agreement.buyerCorpId, scopes);
      fundedSupplierIds.add(agreement.supplierCorpId);
    }
  }
  let buyerDemandByCorpCommodity: Map<string, Map<string, number>> | undefined;
  let settleFundedAds: ClearingPrePassResult["settleFundedAds"];
  let politicalMediaSettlementPlans: ClearingPrePassResult["politicalMediaSettlementPlans"] = [];
  // Brand loyalty (A2, shadow-safe): per-sector meta captured during the
  // clearing-input build, joined to clearing results after the pass.
  // The same strategy can appear at many plants. Extraction filtering
  // creates a separate supply object when state resources apply.
  const loyaltyOutputs = new WeakMap<object, string[]>();
  const commoditiesFor = (supply: Partial<Record<CommodityType, number>>) => {
    let names = loyaltyOutputs.get(supply);
    if (!names) {
      names = Object.keys(supply).filter((key) => (supply[key as CommodityType] ?? 0) > 0);
      loyaltyOutputs.set(supply, names);
    }
    return names;
  };
  const loyaltySectorMeta = new Map<
    string,
    {
      corpId: string;
      revenueAnchor: number;
      commodities: string[];
      /** Funded turn, non-media: funded sell-through, null with no current sale. */
      fundedFill?: number | null;
    }
  >();
  const sectorCorpId = new Map<string, string>();
  // Clearing invariant breaches for this turn's warning channel. Deterministic text per book so replays record each breach once downstream.
  const clearingInvariantBreaches: string[] = [];
  let brandLoyaltyUpdates: CorpLoyaltyUpdate[] = [];
  if (market.clearingEnabled) {
    // Clearing pre-pass (Fix 2): needs every selling sector at once, so it
    // runs before the per-corp loop. Lagged balances/prices from lookups.
    //
    // FX (clearing collapse remediation, t879 clone A/B): sector.revenue is
    // stored in the HOST market's local currency, but the lagged balances the book
    // clears against are ₳-denominated (commodityPriceTurn anchor-normalizes
    // before unit accumulation). Offered units MUST be anchor-normalized the
    // same way, or high-rate currencies (JPY ~101, NGN ~1900 per ₳) inflate
    // the book ~7× in aggregate and every seller's fill collapses (~0.13
    // corporate mean fill in a market whose flows cleared 88%).
    const clearingInputs: SectorClearingInput[] = [];
    const contractTargetSectors: ContractProductionTargetSector[] = [];
    const fundedBuyerDemand = new Map<string, Map<string, number>>();
    const supplyAgreementDemandSectors: Array<SupplyAgreementDemandSector & { sectorId: string }> =
      [];
    // Market partition (era worlds): each sector clears in its HOME COUNTRY's
    // reachable book (lookups.countryClearingBooks), not the worldwide one.
    const clearingGroupBySector = lookups.countryClearingBooks
      ? new Map<string, string>()
      : undefined;
    // State-scoped clearing: freight is a state's own haulage
    // capacity, so it clears against that state's book rather than a national
    // one. Built for every world, not just era worlds, because the constraint
    // is physical rather than a trade-graph artifact.
    const clearingStateBySector = new Map<string, string>();
    // Freight seam: per sector, the share of its offer that no network could
    // place. Populated only while settlement is active, so worlds with it off
    // (and every modern world) offer exactly what they offered before.
    const deliveryLimitedBySectorId = new Map<string, number>();
    const deliveryLimitedClassBySectorId = new Map<string, FreightClass | null>();
    let mediaOwnership: MediaOwnershipMarket | undefined;
    const sectorTypeBySectorId = new Map<string, string>();
    /**
     * Share of a sector's output that was wanted and still could not be
     * delivered, 0 when there is no measured limit. MAX across output legs
     * identifies the output with the worst delivery constraint for telemetry.
     * Offers themselves use each commodity's independent placement cap.
     *
     * Separate from `1 - placementRatio` on purpose. That number also contains
     * plain glut, and the sector surface tells the player to build freight on
     * the strength of this one.
     */
    const deliveryLimitedForSector = (
      stateId: string | undefined,
      supplyRates: Partial<Record<CommodityType, number>>,
      corpId?: string
    ) => sectorDeliveryLimited(lookups, stateId, supplyRates, corpId);
    for (const [corpId, sectors] of lookups.sectorsByCorp) {
      const corp = lookups.corpById.get(corpId);
      // Owner identity is one fact per corporation, read by every offer leg
      // below; the era price table is one table per world.
      const isNatcorp = !!corp?.countryOwnerId;
      const preparesSupplier =
        prepareAgreements &&
        market.plantsEnabled &&
        (!fundedProducerTurn || fundedSupplierIds.has(corpId));
      const buyerScopes = fundedBuyerScopes.get(corpId);
      for (const sector of sectors) {
        // A cold plant cannot reserve or sell stale output from its prior turn.
        if (market.plantsEnabled && sector.mothballed === true) continue;
        const clears = !fundedProducerTurn || sector.sectorType === "media";
        if (
          !clears &&
          !preparesSupplier &&
          !buyerScopes &&
          !brandLoyaltyEnabled &&
          !internalSupplyEnabled
        )
          continue;
        const sectorId = sector._id.toString();
        const hostCode = resolveSectorHostCurrencyCode(sector, corp);
        const hostRate = fxRateForSectorHostFromMap(sector, corp, lookups.exchangeRatesByCurrency);
        const revenueAnchor = readCorpEconomicAnchor(sector.revenue, hostCode, hostRate);
        if (internalSupplyEnabled || buyerScopes || (!fundedProducerTurn && prepareAgreements)) {
          const demandSector = {
            sectorId,
            corporationId: corpId,
            sectorType: sector.sectorType,
            revenueAnchor,
            strategyId: sector.strategyId,
            transitionFromStrategyId: sector.transitionFromStrategyId,
            transitionStartTurn: sector.transitionStartTurn,
            productionPolicyLevel: sector.productionPolicyLevel,
            producedUnits: sector.producedUnits,
            capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock,
            mothballed: sector.mothballed,
            isNatcorp,
            ...(sector.stateId ? { stateId: sector.stateId } : {}),
          };
          if (internalSupplyEnabled || !fundedProducerTurn)
            supplyAgreementDemandSectors.push(demandSector);
          if (buyerScopes) {
            const units = computeSupplyAgreementSectorDemand({
              sector: demandSector,
              preset: lookups.preset,
              hardwareInputReliefStartTurn: lookups.hardwareInputReliefStartTurn,
              currentTurn: turn ?? 0,
              unitScale: market.plantsEnabled ? lookups.eraUnitScale : 1,
              plantsEnabled: market.plantsEnabled,
            });
            for (const [commodity, amount] of units) {
              for (const key of contractScopeKeysFor(commodity, sector.stateId)) {
                if (!buyerScopes.has(key)) continue;
                const byKey = fundedBuyerDemand.get(corpId) ?? new Map<string, number>();
                byKey.set(key, (byKey.get(key) ?? 0) + amount);
                fundedBuyerDemand.set(corpId, byKey);
              }
            }
          }
        }
        if (!clears && !preparesSupplier && !brandLoyaltyEnabled) continue;
        // A funded non-media plant only reads this mix for loyalty and
        // supply commitments. Media still builds its own clearing offer.
        const baseRates =
          (!clears ? input.sharedCache?.strategyRatesFor(sector, turn ?? 0, false) : undefined) ??
          getEffectiveStrategyRates(
            sector.sectorType,
            sector.strategyId ?? "standard",
            sector.transitionFromStrategyId,
            sector.transitionStartTurn,
            turn ?? 0,
            lookups.preset,
            lookups.hardwareInputReliefStartTurn
          );
        // Same remap the world ledger applies (computeRawSupplyDemand): bloc
        // media offers state broadcasting, not advertising; disagreement makes
        // clearing's lagged-supply reconciliation misfire. A sector cannot offer a
        // resource its state has no reserves of; every other consumer of the supply
        // mix filters on state capacity, so the OFFER must too. Missing legs land in
        // a book with no supply and no demand, clear at zero, and are still
        // rate-weighted into `soldFraction`, which the sector page thresholds
        // "oversupplied" on. The helper no-ops for non-extraction sectors and for
        // states with no capacity document.
        const rates = {
          ...baseRates,
          supply: applyExtractionResourceCapacityToSupply(
            sector.sectorType,
            baseRates.supply,
            lookups.stateResourceCapacityByState.get(sector.stateId)
          ),
        };
        if (!clears && brandLoyaltyEnabled) {
          loyaltySectorMeta.set(sectorId, {
            corpId,
            revenueAnchor,
            commodities: commoditiesFor(rates.supply ?? {}),
            ...(fundedLoyaltyEpoch
              ? { fundedFill: fundedTakenShare(sector, fundedLoyaltyEpoch, turn ?? 0) }
              : {}),
          });
        }
        if (!clears && !preparesSupplier) continue;
        // One planned-economy and embargo resolution per sector. The offer, the
        // contract ceiling and the produced leg all price the same chain, and
        // each of them was re-deriving it on its own.
        const sectorDocCountryId = (sector as { countryId?: string }).countryId;
        const plannedEconomy = isPlannedEconomy(
          sectorDocCountryId,
          currentYear,
          commandEconomyEnabled
        );
        const sectorEmbargoSupplyFactor =
          embargoSupplyFactorFor(sector) *
          plannedEconomyMediaSupplyFactor(sector.sectorType, plannedEconomy);
        const militaryRetainedFraction = 1 - freshMilitaryDiversion(sector, turn ?? 0);
        // The output mix's weights are one table per sector, and the era price
        // table is one per world. Rebuilding either inside the commodity loops
        // below made every offer leg recompute the whole mix.
        let mixWeights: Map<CommodityType, number> | undefined;
        const mixWeightForCommodity = (commodity: CommodityType): number => {
          mixWeights ??= commodityMixWeights(rates.supply ?? {}, eraBasePrices);
          return mixWeightFrom(mixWeights, commodity);
        };
        const productProject =
          lookups.productLinesV2Enabled && (clears || preparesSupplier)
            ? lookups.manufacturingProductByCorpId?.get(corpId)
            : undefined;
        const productAllocation = productProject?.allocations.find(
          (allocation) => allocation.sectorId === sectorId
        );
        const productKind = productProject
          ? getManufacturingProductKind(productProject.kindId)
          : undefined;
        const exactProductOutput =
          market.plantsEnabled &&
          productProject &&
          productAllocation &&
          productKind &&
          isLegalManufacturingProductForPlant(productProject.kindId, {
            sectorId,
            corporationId: corpId,
            sectorType: sector.sectorType,
            strategyId: sector.strategyId,
            capitalStock: sector.capitalStock ?? 0,
            plantCount: sector.plantCount ?? 0,
            mothballed: sector.mothballed,
          })
            ? (() => {
                const capacitySnapshot =
                  typeof sector.productOutputCapacityUnits === "number" &&
                  Number.isFinite(sector.productOutputCapacityUnits)
                    ? sector.productOutputCapacityUnits
                    : (sector.operatingCapacityUnits ?? sector.capitalStock ?? 0);
                const currentCapacity = sector.operatingCapacityUnits ?? sector.capitalStock ?? 0;
                const measuredUnits = resizeMeasuredManufacturedUnits({
                  producedUnits: sector.producedUnits ?? 0,
                  currentCapacityUnits: currentCapacity,
                  snapshotCapacityUnits: capacitySnapshot,
                });
                const outputAnchor = Object.keys(rates.supply ?? {}).reduce((sum, rawCommodity) => {
                  const commodity = rawCommodity as CommodityType;
                  const units = measuredUnits * mixWeightForCommodity(commodity);
                  return sum + units * (eraBasePrices[commodity] ?? 0);
                }, 0);
                return buildManufacturedSectorOutput({
                  outputAnchor,
                  supplyRates: (rates.supply ?? {}) as Partial<Record<CommodityType, number>>,
                  allocationShare: productAllocation.share,
                  stage: productProject.stage,
                  outputCommodity: productKind.outputCommodity,
                  basePrices: eraBasePrices,
                  currentSectorQualityByCommodity: Object.fromEntries(
                    [
                      ...new Set([...Object.keys(rates.supply ?? {}), productKind.outputCommodity]),
                    ].map((commodity) => [
                      commodity,
                      lookups.productSectorQualityById?.get(sectorId),
                    ])
                  ) as Partial<Record<CommodityType, number>>,
                  paidDevelopmentAnchor: productProject.developmentPaidAnchor,
                  paidThresholdAnchor: productProject.paidThresholdAnchor,
                  productBrand: productProject.productBrand,
                  elapsedThresholdTurns: productProject.elapsedThresholdTurns,
                });
              })()
            : null;
        const productOfferScale = exactProductOutput
          ? (scaleMeasuredProducedUnits({
              producedUnits: 1,
              isNatcorp,
              embargoSupplyFactor: sectorEmbargoSupplyFactor,
              militaryRetainedFraction,
            }) ?? 0)
          : 0;
        const scaledProductOutput = exactProductOutput
          ? scaleManufacturedSectorOutput(exactProductOutput, productOfferScale)
          : null;
        if (preparesSupplier) {
          contractTargetSectors.push({
            sectorId,
            corporationId: corpId,
            stateId: sector.stateId,
            capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock,
            supplyRates: rates.supply ?? {},
            mothballed: sector.mothballed,
          });
        }
        // Production sink for the supply-agreement shortfall leg, read from
        // sector.producedUnits rather than clearing's offered `s.units`. Those
        // differ: the offer excludes EXTRACTION (it stays on nameplate for
        // lagged-supply normalization), so sourcing the sink from the offer let
        // extraction suppliers' contract damages be assessed off a nameplate
        // while the sink looked plants-clean. Reading producedUnits keeps the
        // sink measured production for every sector type and the no-plants
        // guard means what it says. Same plantsSupplyScaledUnits legs as the
        // offer and world supply ledger.
        //
        // Mothballed sectors: no produced entry (zero produced), but their
        // full ceiling is still accumulated. Mothballing is the operator's
        // choice and must keep owing damages on the whole contracted volume.
        if (preparesSupplier) {
          const achievableScaled = plantsSupplyScaledUnits({
            producedUnits: sector.contractAchievableUnits,
            isNatcorp,
            embargoSupplyFactor: sectorEmbargoSupplyFactor,
          });
          const byKey = achievableByCorpCommodity.get(corpId) ?? new Map<string, number | null>();
          let sectorContributed = false;
          for (const commodity of Object.keys(rates.supply ?? {}) as CommodityType[]) {
            const weight = mixWeightForCommodity(commodity);
            if (!(weight > 0)) continue;
            sectorContributed = true;
            for (const key of contractScopeKeysFor(commodity, sector.stateId)) {
              const accumulated = byKey.get(key);
              if (achievableScaled === null || accumulated === null) {
                // One unknown contributing sector makes the group total unknown.
                // A measured zero remains numeric zero and must not fall through
                // to the settlement's intentionally-unclamped rollout behavior.
                byKey.set(key, null);
              } else {
                byKey.set(key, (accumulated ?? 0) + achievableScaled * weight);
              }
            }
          }
          // Only a sector with a producing leg publishes the corp's book, so a
          // corp with no positive-weight output keeps the entry it had.
          if (sectorContributed) achievableByCorpCommodity.set(corpId, byKey);
        }
        if (preparesSupplier) {
          const exactOutputUnits = scaledProductOutput?.outputUnitsByCommodity;
          const producedByKey = producedByCorpCommodity.get(corpId) ?? new Map<string, number>();
          if (exactOutputUnits) {
            for (const [commodity, rawUnits] of Object.entries(exactOutputUnits) as Array<
              [CommodityType, number]
            >) {
              const units = Math.max(0, rawUnits ?? 0);
              if (!(units > 0)) continue;
              for (const key of contractScopeKeysFor(commodity, sector.stateId)) {
                producedByKey.set(key, (producedByKey.get(key) ?? 0) + units);
              }
            }
          } else {
            const scaled = plantsSupplyScaledUnits({
              producedUnits: sector.producedUnits,
              isNatcorp,
              // Mirrors the ledger (computeRawSupplyDemand): embargo haircut plus
              // the planned-economy media derate. Offer and ledger must agree.
              embargoSupplyFactor: sectorEmbargoSupplyFactor,
            });
            if (scaled !== null && scaled > 0) {
              for (const commodity of Object.keys(rates.supply ?? {}) as CommodityType[]) {
                const units = scaled * mixWeightForCommodity(commodity);
                if (!(units > 0)) continue;
                for (const key of contractScopeKeysFor(commodity, sector.stateId)) {
                  producedByKey.set(key, (producedByKey.get(key) ?? 0) + units);
                }
              }
            }
          }
          // Only a sector that contributed an entry publishes the corp's book;
          // a corp with none keeps the map as it found it.
          if (producedByKey.size > 0) producedByCorpCommodity.set(corpId, producedByKey);
        }
        if (!clears) continue;
        clearingGroupBySector?.set(sectorId, sectorDocCountryId ?? "US");
        sectorCorpId.set(sectorId, corpId);
        sectorTypeBySectorId.set(sectorId, sector.sectorType);
        const clearingInput: SectorClearingInput = {
          sectorId,
          revenue: revenueAnchor,
          supplyRates: rates.supply ?? {},
          ...(lookups.mediaProductSlatesEnabled === true
            ? (() => {
                const mediaProjects = (
                  lookups.mediaProductProjectsBySectorId?.get(sectorId) ?? []
                ).filter(
                  (project) => getMediaProductKind(project.kindId)?.modelId === sector.strategyId
                );
                return mediaProjects.length > 0
                  ? { offerAvailabilityByCommodity: mediaProductOfferAvailability(mediaProjects) }
                  : {};
              })()
            : {}),
          corporationId: corpId,
          posture: typeof sector.pricingPosture === "number" ? sector.pricingPosture : null,
          ...(market.plantsEnabled &&
          market.explicitPlantCostsEnabled === true &&
          supportsCostPlusPricing(sector.sectorType) &&
          sector.pricingMode === "costPlus" &&
          validCostPlusBasis(sector.costPlusCostBasis)
            ? {
                inputCostIndex: inputBasketCostIndex(
                  rates.demand ?? {},
                  lookups.reachableInputPriceRatiosByCountry?.get(sector.countryId ?? "US") ??
                    lookups.priceRatioByCommodity
                ),
                inputCostShare: sector.costPlusCostBasis.inputCostShare,
                fixedCostShare: sector.costPlusCostBasis.fixedCostShare,
              }
            : {}),
          // Lagged own fill for autoPosture's feedback loop (NPP/unowned only,
          // ignored when a player posture is posted).
          lastSoldFraction: typeof sector.soldFraction === "number" ? sector.soldFraction : null,
          // Owning corp's lagged loyalty for the slice pre-pass (A2b).
          brandLoyalty: brandLoyaltySliceEnabled
            ? Math.min(
                100,
                (lookups.corpById.get(corpId)?.brandLoyalty ?? 0) +
                  (lookups.mediaProductSlatesEnabled
                    ? (lookups.mediaProductLoyaltyBonusBySectorId?.get(sectorId) ?? 0)
                    : 0)
              )
            : undefined,
          // Lagged owning-corp output quality for the premium coupling (Package B).
          // Prior-turn averageQuality, consistent with clearing's lagged inputs.
          outputQuality: qualityPremiumPricingEnabled
            ? lookups.mediaProductSlatesEnabled
              ? (lookups.mediaProductQualityBySectorId?.get(sectorId) ??
                lookups.corpById.get(corpId)?.averageQuality ??
                null)
              : (lookups.corpById.get(corpId)?.averageQuality ?? null)
            : undefined,
          ...(scaledProductOutput
            ? {
                outputUnitsByCommodity: Object.fromEntries(
                  Object.entries(scaledProductOutput.outputUnitsByCommodity).map(
                    ([commodity, units]) => [commodity, Math.max(0, units ?? 0)]
                  )
                ) as Partial<Record<CommodityType, number>>,
                outputAnchorByCommodity: scaledProductOutput.outputAnchorByCommodity,
                productQualityByCommodity: qualityPremiumPricingEnabled
                  ? scaledProductOutput.productQualityByCommodity
                  : undefined,
                projectOutputUnitsByCommodity: scaledProductOutput.projectOutputUnitsByCommodity,
                projectQualityByCommodity: scaledProductOutput.productQualityByCommodity,
                productProjectId: String(productProject!._id),
                productOutputTurn: turn ?? undefined,
              }
            : {}),
          // Plants tier: last turn's measured output is the offer (lagged, like
          // every other clearing input). Null for a sector that has never run a
          // plants turn, the book falls back to the revenue nameplate.
          //
          // `producedUnits` carries the REVENUE-side production legs, so the supply
          // legs the ledger applies on top (natcorpScale × outputMultiplier ×
          // embargoSupplyFactor, plus the arsenal-retention share) must be applied here
          // through the SAME shared helper the ledger uses. Otherwise the offer is not
          // ledger-consistent and clearing exempts it from lagged-supply normalization
          // on that false claim.
          //
          // The arsenal leg reads `freshMilitaryDiversion` exactly like the ledger's
          // sector rows (same staleness window, same turn). `producedUnits` is gross
          // physical output in both places; the matching cash-side deduction lives in
          // sectorTurn's revenue leg, so nothing double-applies.
          //
          // EXTRACTION IS EXCLUDED, matching computeRawSupplyDemand's deliberate
          // `st !== "extraction"` exclusion: under plants extraction's revenue is
          // restated to the capacity nameplate, and `producedUnits` for extraction is a
          // different (rationed) number. Offering it would set `realUnits` and switch
          // OFF the normalization that reconciles the two. Leaving it undefined keeps
          // extraction on the nameplate offer inside that pass.
          //
          // Contracts still need the plants figure: `contractFillUnits` carries the
          // same scaled plants chain without setting realUnits or replacing the
          // nameplate offer.
          //
          // MOTHBALLED is checked EXPLICITLY, matching the ledger's `plantsMothballed`
          // guard. Without it this site depends on `producedUnits` having been persisted
          // as 0 by a prior sectorTurn, and a cold plant offering `realUnits` would be
          // exempt from the normalization that would otherwise catch it.
          ...(market.plantsEnabled && sector.mothballed !== true
            ? (() => {
                const scaledPlants = scaleMeasuredProducedUnits({
                  producedUnits: sector.producedUnits,
                  isNatcorp,
                  embargoSupplyFactor: sectorEmbargoSupplyFactor,
                  // World supply ledger multiplies this share out of supply, so omitting it leaves the offer in a larger basis and trips the clearing invariant while depressing fills. Absent (no fresh diversion) retains everything, byte-identical to before.
                  militaryRetainedFraction,
                });
                return sector.sectorType === "extraction"
                  ? { contractFillUnits: scaledPlants }
                  : { producedUnits: scaledPlants };
              })()
            : {}),
        };
        // Placement limits sales of each output independently. An unsold
        // byproduct must not erase another commodity's delivered own supply.
        clearingInput.offerPlacementByCommodity = outputPlacementRatios(
          clearingInput.supplyRates,
          lookups.statePlacementRatioByState?.get(sector.stateId)
        );
        clearingInput.revenuePlacementByCommodity = outputPlacementRatios(
          clearingInput.supplyRates,
          revenuePlacementRatios(
            lookups.statePlacementRatioByState?.get(sector.stateId),
            lookups.stateDeliveryLimitedRatioByState?.get(sector.stateId)
          )
        );
        const deliveryLimit = deliveryLimitedForSector(sector.stateId, rates.supply ?? {}, corpId);
        deliveryLimitedBySectorId.set(sectorId, deliveryLimit.fraction);
        deliveryLimitedClassBySectorId.set(sectorId, deliveryLimit.freightClass);
        const sectorCountryId =
          lookups.stateCountryMap?.get(sector.stateId) ??
          (sector as { countryId?: string }).countryId;
        const fairnessDoctrineApplies =
          market.mediaFairnessDoctrineEnabled === true &&
          countryHasFeature("usTurn", sectorCountryId) &&
          isFairnessDoctrineBroadcastOutlet(sector.sectorType, sector.strategyId ?? "");
        if (
          lookups.editorialAudienceLeanByState &&
          sector.sectorType === "media" &&
          (market.mediaEditorialEnabled || fairnessDoctrineApplies)
        ) {
          const stance = lookups.corpById.get(corpId)?.editorialStance;
          const audience = lookups.editorialAudienceLeanByState.get(sector.stateId);
          clearingInput.editorialAdvertisingAvailability = mediaAudienceFit(stance, audience);
        }
        if (sector.stateId) clearingStateBySector.set(sectorId, sector.stateId);
        clearingInputs.push(clearingInput);
        // Brand loyalty (A2): remember what the rollup needs, joined post-clearing.
        if (brandLoyaltyEnabled) {
          loyaltySectorMeta.set(sectorId, {
            corpId,
            revenueAnchor,
            commodities: commoditiesFor(rates.supply ?? {}),
            ...(fundedLoyaltyEpoch && sector.sectorType !== "media"
              ? { fundedFill: fundedTakenShare(sector, fundedLoyaltyEpoch, turn ?? 0) }
              : {}),
          });
        }
      }
    }
    if (prepareAgreements && settleableAgreements) {
      buyerDemandByCorpCommodity = fundedProducerTurn
        ? fundedBuyerDemand
        : computeSupplyAgreementBuyerDemand({
            preset: lookups.preset,
            hardwareInputReliefStartTurn: lookups.hardwareInputReliefStartTurn,
            sectors: supplyAgreementDemandSectors,
            currentTurn: turn ?? 0,
            unitScale: market.plantsEnabled ? lookups.eraUnitScale : 1,
            plantsEnabled: market.plantsEnabled,
          });
      contractedByCorpCommodity = computeDemandCappedContractReservations({
        agreements: settleableAgreements,
        buyerDemandByCorpCommodity,
      });
      if (market.plantsEnabled && contractedByCorpCommodity.size > 0) {
        market.contractProductionTargetBySectorId = computeContractProductionTargets({
          reservations: contractedByCorpCommodity,
          sectors: contractTargetSectors,
          basePrices: eraBasePrices,
        });
      }
    }
    if (fundedProducerTurn && supplyAgreementsEnabled && settleableAgreements?.length === 0) {
      buyerDemandByCorpCommodity = new Map();
      contractedByCorpCommodity = new Map();
    }
    if (market.mediaRegulationEnabled) {
      const stateConditionsById = new Map<string, MediaStateRegulation>();
      for (const [stateId, metrics] of lookups.stateMetricsByState ?? []) {
        stateConditionsById.set(stateId, {
          pressFreedom: metrics.mediaInformation?.pressFreedom?.value,
          stateMediaControl: metrics.mediaInformation?.stateMediaControl?.value,
        });
      }
      const shareCap =
        MEDIA_AUDIENCE_ACCESS_LIMIT_BY_OPTION[market.mediaRegulationPolicyOptionIndex ?? 3];
      if (shareCap != null) {
        const stateBySector = new Map<string, string>();
        const corporationBySector = new Map<string, string>();
        for (const input of clearingInputs) {
          const stateId = clearingStateBySector.get(input.sectorId);
          const corporationId = sectorCorpId.get(input.sectorId);
          const sectorType = sectorTypeBySectorId.get(input.sectorId);
          if (!stateId || !corporationId || sectorType !== "media") continue;
          if (
            !countryHasFeature("usTurn", lookups.stateCountryMap?.get(stateId)) ||
            lookups.corpById.get(corporationId)?.countryOwnerId
          )
            continue;
          stateBySector.set(input.sectorId, stateId);
          corporationBySector.set(input.sectorId, corporationId);
        }
        const demandByState = new Map<string, number>();
        for (const stateId of new Set(stateBySector.values())) {
          const demand = lookups.rawStateBalances?.get(stateId)?.get("advertising")?.demand;
          if (typeof demand === "number" && Number.isFinite(demand) && demand > 0)
            demandByState.set(stateId, demand);
        }
        mediaOwnership = {
          shareCap,
          stateBySector,
          corporationBySector,
          demandByState,
          limitUnitsByOwner: new Map(),
        };
      }
      for (const sector of clearingInputs) {
        const sectorId = sector.sectorId;
        const sectorType = sectorTypeBySectorId.get(sectorId);
        if (sectorType !== "media") continue;
        const stateId = clearingStateBySector.get(sectorId);
        const corporationId = sectorCorpId.get(sectorId);
        if (!stateId || !corporationId) continue;
        const censorshipAvailability = censorshipReachAvailability(
          stateConditionsById.get(stateId) ?? {}
        );
        sector.editorialAdvertisingAvailability =
          (sector.editorialAdvertisingAvailability ?? 1) * censorshipAvailability;
      }
    }
    // Book-sanity invariant: the diagnostic reports RAW revenue/base nameplate.
    // A modest excess over lagged supply is expected and benign, since the supply
    // ledger applies scale/haircut factors the nameplate omits and clearing
    // reconciles the book down to supply. Only a post-normalization breach of the
    // canonical-basis invariant signals a real defect (book and ledger drifted
    // apart, fills are depressed). Breaches go to the turn warning channel, not
    // just the worker log.
    const bookViolations: string[] = clearingInvariantBreaches;
    // Telemetry only: sectorTurn writes it
    // beside the fill it is NOT part of, so a player can read "nobody wanted it"
    // apart from "it could not get there". Carries the delivery-attributed
    // share alone, never the whole offer haircut.
    market.deliveryLimitedBySectorId = deliveryLimitedBySectorId;
    market.deliveryLimitedClassBySectorId = deliveryLimitedClassBySectorId;
    const groupSupply = market.groupSupplyEnabled
      ? buildGroupSupplyContext(
          lookups,
          turn ?? 0,
          settleableAgreements,
          input.groupMembership,
          fundedProducerTurn ? sectorCorpId : undefined
        )
      : undefined;
    market.groupSupplyCommittedInputsBySector = groupSupply?.committedOutputBySector
      ? committedInputsBySector(groupSupply.buyersByCommodity)
      : undefined;
    market.groupSupplyCommittedOutputsBySector = groupSupply?.committedOutputBySector;
    market.groupSupplyForecastByRoot = groupSupply?.forecastByRoot;
    market.groupSupplyAvailabilityBySector = groupSupply?.availabilityBySector;
    market.groupSupplyReceipts = groupSupply?.receipts;
    market.groupSupplyInputsBySector = groupSupply?.inputAllocationsBySector;
    const internalSupply = internalSupplyEnabled
      ? buildInternalSupplyContext({
          lookups,
          market,
          sectors: supplyAgreementDemandSectors,
          agreements: supplyAgreementsEnabled ? (settleableAgreements ?? []) : [],
          turn: turn ?? 0,
          ...(fundedProducerTurn
            ? { reserveCommodities: FUNDED_TURN_INTERNAL_SUPPLY_COMMODITIES }
            : {}),
        })
      : undefined;
    market.clearingBySectorId = computeClearingFactors({
      groupSupply,
      controlRootByCorpId: lookups.dumpingGuardRootByCorpId ?? undefined,
      sectors: clearingInputs,
      internalSupply,
      mediaOwnership,
      recordDelivery:
        market.mediaRegulationEnabled === true || lookups.mediaProductSlatesEnabled === true,
      balances: lookups.globalCommodityBalances,
      initializedLaggedBooks: lookups.initializedLaggedBooks,
      // Era worlds: one book per seller home country, scoped to the demand the
      // trade graph lets that country reach (embargoes/tariffs/autarky). Null
      // on modern worlds → the single worldwide book, unchanged.
      groupBySector: clearingGroupBySector,
      balancesByGroup: lookups.countryClearingBooks ?? undefined,
      placementRevenuePhase: placementRevenuePhaseProgress(
        lookups.placementRevenuePhaseStartTurn,
        turn
      ),
      priceRatioByCommodity: lookups.priceRatioByCommodity,
      // Partitioned worlds: each seller's price-realization leg reads its home
      // country's lagged reachable price. Sparse map; falls back to the
      // worldwide ratio per commodity. Modern worlds: no groups, unused.
      priceRatioByGroup: clearingGroupBySector ? lookups.reachablePriceRatioByCountry : undefined,
      // Freight capacity clears where it is based. The whole context is
      // withheld while a legacy freight agreement is live because old
      // corporation-wide contracts carry no state identity and cannot be
      // reinterpreted safely mid-contract.
      stateMarkets: stateLocalClearingBlockedByLegacyAgreement
        ? undefined
        : {
            stateBySector: clearingStateBySector,
            balances: lookups.rawStateBalances,
            priceRatios: lookups.statePriceRatioByState ?? new Map(),
          },
      // The era table: clearing compares sector offers (era-based units under
      // plants) against the ledger's balances, which run on the same basis.
      basePrices: eraBasePrices,
      loyaltySliceEnabled: brandLoyaltySliceEnabled,
      contractedByCorpCommodity: supplyAgreementsEnabled ? contractedByCorpCommodity : undefined,
      sectorCorpId,
      contractSettlementOut: supplyAgreementsEnabled ? contractSettlementByCorp : undefined,
      // The shortfall sink is no longer fed from the clearing offer, see the
      // PRODUCTION SINK note in the input loop above. Clearing's `s.units` is
      // an offer, and for extraction it is the revenue nameplate, so it cannot
      // stand in for measured production.
      producedUnitsOut: undefined,
      qualityPremiumEnabled: qualityPremiumPricingEnabled,
      plantsEnabled: market.plantsEnabled,
      // One diagnostic per cleared book; the text is deterministic per book
      // (see describeClearingBookBreach), so a retried turn cannot record the
      // same breach twice downstream.
      onBookDiagnostic: (d) => {
        if (d.invariantBreach) {
          bookViolations.push("corporationTurn: " + describeClearingBookBreach(d));
        }
      },
    });
    market.groupSupplyDiscountsEnabled =
      groupSupply?.receipts.some((r) => (r.discount ?? 0) > 0) ?? false;
    finishInternalSupplyContext(internalSupply, market, turn ?? 0);

    // Marketing budgets are a real corporation cost, so filled advertising
    // must have a real recipient. Reproduce clearing's offer normalization for
    // this commodity, then value each seller's actually delivered units at its
    // reachable price. processSectors routes that delivered value through one
    // equal-and-opposite transfer.
    const deliveredUnitsBySector = new Map<string, number>();
    const advertisingSellerDeliveredValueAnchorByCorpId = advertisingDeliveredValueByCorp({
      inputs: clearingInputs.map((input) => ({
        sectorId: input.sectorId,
        supplyRates: input.supplyRates,
        revenue: input.revenue,
        producedUnits: input.producedUnits,
        outputQuality: input.outputQuality,
      })),
      clearingBasePrices: eraBasePrices,
      plantsEnabled: market.plantsEnabled,
      clearingGroupBySector,
      clearingBySectorId: market.clearingBySectorId,
      countryClearingBooks: lookups.countryClearingBooks,
      globalCommodityBalances: lookups.globalCommodityBalances,
      reachablePriceRatioByCountry: lookups.reachablePriceRatioByCountry,
      priceRatioByCommodity: lookups.priceRatioByCommodity,
      sectorCorpId,
      commodityMixWeight,
      qualityPremiumPricingEnabled,
      ...(lookups.editorialAudienceLeanByState
        ? { deliveredUnitsBySectorOut: deliveredUnitsBySector }
        : {}),
    });
    market.advertisingSellerDeliveredValueAnchorByCorpId =
      advertisingSellerDeliveredValueAnchorByCorpId;
    if (politicalMediaOrders.length > 0) {
      const rawOffers = new Map<
        string,
        { input: SectorClearingInput; raw: number; group: string; real: boolean }
      >();
      const totalsByGroup = new Map<string, { normalizable: number; exemptReal: number }>();
      for (const input of clearingInputs) {
        const group = clearingGroupBySector?.get(input.sectorId) ?? "";
        const exactUnits = (
          input as SectorClearingInput & {
            outputUnitsByCommodity?: Partial<Record<CommodityType, number>>;
          }
        ).outputUnitsByCommodity?.advertising;
        const hasExactUnits = typeof exactUnits === "number" && Number.isFinite(exactUnits);
        const raw = hasExactUnits
          ? Math.max(0, exactUnits)
          : rawAdvertisingOffer({
              input,
              plantsEnabled: market.plantsEnabled,
              clearingBasePrices: eraBasePrices,
            });
        if (!(raw > 0) && !(fundedProducerTurn && (input.supplyRates.advertising ?? 0) > 0))
          continue;
        const real =
          hasExactUnits || (market.plantsEnabled && typeof input.producedUnits === "number");
        rawOffers.set(input.sectorId, { input, raw, group, real });
        const totals = totalsByGroup.get(group) ?? { normalizable: 0, exemptReal: 0 };
        if (real) totals.exemptReal += raw;
        else totals.normalizable += raw;
        totalsByGroup.set(group, totals);
      }

      const normalizationByGroup = new Map<string, number>();
      for (const [group, totals] of totalsByGroup) {
        const laggedSupply =
          (group
            ? lookups.countryClearingBooks
                ?.get(group as import("@/lib/constants/countries").CountryId)
                ?.get("advertising")
            : undefined) ?? lookups.globalCommodityBalances.get("advertising");
        const raw = totals.normalizable + totals.exemptReal;
        let normalization = 1;
        if (laggedSupply && raw > laggedSupply.supply && totals.normalizable > 0) {
          const target = laggedSupply.supply - totals.exemptReal;
          normalization = target <= 0 ? 0 : Math.min(1, target / totals.normalizable);
        }
        normalizationByGroup.set(group, normalization);
      }

      const sectorById = new Map(
        [...lookups.sectorsByCorp.values()].flatMap((sectors) =>
          sectors.map((sector) => [sector._id.toString(), sector] as const)
        )
      );
      const adOffers: PoliticalAdClearingOffer[] = [];
      for (const [sectorId, row] of rawOffers) {
        const corporationId = sectorCorpId.get(sectorId);
        const sector = sectorById.get(sectorId);
        const corp = corporationId ? lookups.corpById.get(corporationId) : undefined;
        if (!corporationId || !sector || !corp) continue;
        const currencyCode = resolveCorpLiquidCurrencyCode(corp) ?? "AHD";
        const localPerAnchor = fxRateForCorpFromMap(corp, lookups.exchangeRatesByCurrency);
        const priceRatio =
          lookups.reachablePriceRatioByCountry?.get(row.group)?.get("advertising") ??
          lookups.priceRatioByCommodity.get("advertising");
        adOffers.push({
          input: row.input,
          clearing: market.clearingBySectorId?.get(sectorId),
          corporationId,
          countryId: row.group || sector.countryId || "US",
          stateId: clearingStateBySector.get(sectorId),
          basePrice: eraBasePrices.advertising,
          priceRatio,
          sellerCurrencyCode: currencyCode,
          sellerLocalPerAnchor: localPerAnchor,
          offeredUnits: row.raw * (row.real ? 1 : (normalizationByGroup.get(row.group) ?? 1)),
        });
      }

      const fallbackTreasuryByCountry = new Map<string, PoliticalMediaFallbackTreasuryTerms>();
      for (const budget of lookups.federalBudgets) {
        if (!budget.countryId) continue;
        const currencyCode = resolveCountryCurrencyCode(budget);
        const localPerAnchor = currencyCode
          ? lookups.exchangeRatesByCurrency.get(currencyCode)
          : undefined;
        if (!currencyCode || !Number.isFinite(localPerAnchor) || !(localPerAnchor! > 0)) continue;
        const currencyCodePresent = Object.prototype.hasOwnProperty.call(budget, "currencyCode");
        const resetTarget = input.resetTargets?.get(budget.countryId);
        fallbackTreasuryByCountry.set(budget.countryId, {
          budgetId: String(budget._id),
          currencyCode,
          currencyCodePresent,
          ...(currencyCodePresent ? { rawCurrencyCode: budget.currencyCode ?? null } : {}),
          localPerAnchor: localPerAnchor!,
          balancePath: resetTarget
            ? "cash"
            : treasuryCashLedgerEnabled
              ? "treasuryCashLocal"
              : "treasuryBalance",
          ...(resetTarget ? { resetWorldId: resetTarget.worldId } : {}),
        });
      }

      const settleAds = (fundedProducts?: FundedAdProducts) => {
        const political = settlePoliticalAdMarket({
          fundedProducts,
          orders: politicalMediaOrders
            .filter((order) => !order.settlementPlan)
            .map((order) => ({
              orderId: order.orderId,
              countryId: order.identity.countryId,
              stateId: order.identity.targetStateId,
              createdTurn: order.identity.createdTurn,
              budgetAnchor: order.identity.requestedAnchor,
              // A presidential campaign's media budget buys national airtime;
              // player targeted ads stay regional.
              countryWide: order.identity.source === "campaign_maintenance",
            })),
          fallbackTreasuryByCountry,
          persistedPlans: politicalMediaOrders
            .filter(
              (order) => order.settlementPlan && order.settlementPlan.plannedTurn === (turn ?? 0)
            )
            .map((order) => ({ orderId: order.orderId, plan: order.settlementPlan! })),
          offers: adOffers,
          mediaOwnership,
          clearingBySectorId: market.clearingBySectorId ?? new Map(),
          clearingEnabled: market.clearingEnabled,
          qualityPremiumEnabled: qualityPremiumPricingEnabled,
          turn: turn ?? 0,
        });
        market.clearingBySectorId = political.clearingBySectorId;
        market.politicalAdSellerPayoutLocalByCorpId = political.sellerPayoutLocalByCorpId;
        market.politicalAdSellerPayoutLocalBySectorId = political.sellerPayoutLocalBySectorId;
        return political.settlementPlans;
      };
      if (fundedProducerTurn) settleFundedAds = settleAds;
      else politicalMediaSettlementPlans = settleAds();
    }

    if (lookups.editorialAudienceLeanByState) {
      const sectorById = new Map(
        [...lookups.sectorsByCorp.values()].flatMap((sectors) =>
          sectors.map((sector) => [sector._id.toString(), sector] as const)
        )
      );
      const deliveredByState = new Map<
        string,
        Map<string, { units: number; stance: { economic: number; social: number } }>
      >();
      for (const [sectorId, units] of deliveredUnitsBySector) {
        const sector = sectorById.get(sectorId);
        if (!sector || sector.sectorType !== "media" || !sector.stateId) continue;
        const corporationId = sector.corporationId.toString();
        const outlets = deliveredByState.get(sector.stateId) ?? new Map();
        const existing = outlets.get(corporationId);
        outlets.set(corporationId, {
          units: (existing?.units ?? 0) + units,
          stance: lookups.corpById.get(corporationId)?.editorialStance ?? {
            economic: 0,
            social: 0,
          },
        });
        deliveredByState.set(sector.stateId, outlets);
      }
      market.editorialOutletsByState = new Map(
        [...deliveredByState].map(([stateId, outlets]) => {
          const total = [...outlets.values()].reduce((sum, outlet) => sum + outlet.units, 0);
          return [
            stateId,
            [...outlets].map(([corporationId, outlet]) => ({
              corporationId,
              stance: outlet.stance,
              audienceShare: total > 0 ? outlet.units / total : 0,
              attentionUnits: outlet.units,
            })),
          ];
        })
      );
    }
    if (bookViolations.length > 0) {
      console.warn(
        "[clearing] canonical-basis invariant breach on " +
          bookViolations.length +
          " market book" +
          (bookViolations.length === 1 ? "" : "s") +
          ", fills may be depressed: " +
          bookViolations.slice(0, 5).join("; ")
      );
    }

    // A sector that cleared against no prior-turn book measured nothing; tag it
    // so the telemetry writer leaves its fill unrecorded (see marketTelemetry).
    for (const clearing of market.clearingBySectorId?.values() ?? []) {
      if (!clearingFillMeasured(clearing, lookups.initializedLaggedBooks))
        Object.assign(clearing, { fillMeasured: false });
    }

    // Brand loyalty (A2): roll up per-corp posture/fill/contest from the clearing
    // results and advance each corp's loyalty. Shadow-safe, the resulting
    // brandLoyalty/brandPostureNorm are persisted, but nothing READS them until
    // the slice pre-pass (A2b, brandLoyaltySliceEnabled) is turned on.
    if (brandLoyaltyEnabled && fundedLoyaltyEpoch) {
      // Funded turn: fill is what each plant really sold. Media advertising
      // still settles in this pass, so its clearing fill is its real sale.
      const byCorp = new Map<string, FundedCorpLoyaltyInput>();
      for (const [sectorId, meta] of loyaltySectorMeta) {
        let fill: number | null | undefined = meta.fundedFill;
        if (fill === undefined) {
          const clearing = market.clearingBySectorId?.get(sectorId);
          fill =
            clearing && clearingFillMeasured(clearing, lookups.initializedLaggedBooks)
              ? clearing.soldFraction
              : null;
        }
        // No current sale on record: no loyalty signal from this sector.
        if (fill == null) continue;
        let entry = byCorp.get(meta.corpId);
        if (!entry) {
          const corp = lookups.corpById.get(meta.corpId);
          entry = {
            corpId: meta.corpId,
            priorLoyalty: corp?.brandLoyalty,
            priorNorm: corp?.brandPostureNorm,
            sectors: [],
          };
          byCorp.set(meta.corpId, entry);
        }
        (entry.sectors as FundedLoyaltySectorInput[]).push({
          revenueAnchor: meta.revenueAnchor,
          fill,
          commodities: meta.commodities,
        });
      }
      brandLoyaltyUpdates = computeFundedBrandLoyaltyUpdates([...byCorp.values()]);
    } else if (brandLoyaltyEnabled) {
      const byCorp = new Map<string, CorpLoyaltyInput>();
      for (const [sectorId, meta] of loyaltySectorMeta) {
        const clearing = market.clearingBySectorId?.get(sectorId);
        if (!clearing) continue;
        // No prior-turn book to clear against: the zero fill is not a signal.
        if (!clearingFillMeasured(clearing, lookups.initializedLaggedBooks)) continue;
        let entry = byCorp.get(meta.corpId);
        if (!entry) {
          const corp = lookups.corpById.get(meta.corpId);
          entry = {
            corpId: meta.corpId,
            priorLoyalty: corp?.brandLoyalty,
            priorNorm: corp?.brandPostureNorm,
            sectors: [],
          };
          byCorp.set(meta.corpId, entry);
        }
        (entry.sectors as LoyaltySectorInput[]).push({
          revenueAnchor: meta.revenueAnchor,
          effectivePosture: clearing.effectivePosture,
          soldFraction: clearing.soldFraction,
          commodities: meta.commodities,
        });
      }
      brandLoyaltyUpdates = computeBrandLoyaltyUpdates([...byCorp.values()]);
    }
    if (brandLoyaltyEnabled) {
      // Keep the in-memory corp docs consistent with the just-computed values so
      // the corporationHistory snapshot (built later from corpById) charts the
      // CURRENT turn's loyalty, not last turn's.
      for (const lu of brandLoyaltyUpdates) {
        const corp = lookups.corpById.get(lu.corpId);
        if (corp) {
          corp.brandLoyalty = Math.round(lu.loyalty * 100) / 100;
          corp.brandPostureNorm = Math.round(lu.postureNorm * 10000) / 10000;
        }
      }
    }
  }
  return {
    clearingInvariantBreaches,
    brandLoyaltyUpdates,
    contractedByCorpCommodity,
    buyerDemandByCorpCommodity,
    politicalMediaSettlementPlans,
    settleFundedAds,
  };
}

/**
 * Per-sector committed group inputs, from the coordination buyers the group
 * pass already built. One pass, no intermediate arrays: this map covers every
 * sector in the world, and the flatMap/reduce form it replaced allocated a row
 * array, a tuple array and a reduce accumulator for the same content.
 */
function committedInputsBySector(
  buyersByCommodity: NonNullable<ReturnType<typeof buildGroupSupplyContext>>["buyersByCommodity"]
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const [commodity, buyers] of buyersByCommodity) {
    for (const buyer of buyers) {
      let inputs = out.get(buyer.sectorId);
      if (!inputs) {
        inputs = new Map<string, number>();
        out.set(buyer.sectorId, inputs);
      }
      inputs.set(commodity, (inputs.get(commodity) ?? 0) + buyer.contractedUnits);
    }
  }
  return out;
}
