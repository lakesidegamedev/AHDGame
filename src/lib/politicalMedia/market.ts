import {
  mediaPoliticalResidualLimit,
  type MediaOwnershipMarket,
} from "@/lib/mediaRegulation/rules";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { commodityMixWeight, type CommodityType } from "@/lib/constants/commodities";
import type { SectorClearingInput, SectorClearingResult } from "@/lib/market/clearing";
import { costPlusPriceFactor } from "@/lib/market/costPlusPricing/rules";
import { priceRealizationFactor } from "@/lib/market/priceRealization";
import { qualityPremiumMultiplier } from "@/lib/market/clearing";
import type { PoliticalMediaSettlementPlan } from "./journal";
import {
  allocatePoliticalAdOrders,
  politicalMediaStateKey,
  type PoliticalAdOrderDemand,
  type PoliticalAdSellerOffer,
} from "./rules";

export interface PoliticalMediaFallbackTreasuryTerms {
  budgetId: string;
  currencyCode: string;
  currencyCodePresent: boolean;
  rawCurrencyCode?: string | null;
  localPerAnchor: number;
  balancePath: "treasuryCashLocal" | "treasuryBalance" | "cash";
  resetWorldId?: string;
}

/** Same-turn operating receipt, in physical units per turn and anchor per unit. */
export type FundedAdvertisingProduct = Pick<
  import("@/lib/db/types/producerEconomy").ProducerSectorSettlement["products"][number],
  "offeredUnits" | "deliveredUnits" | "lostUnits" | "askingUnitPrice"
>;

export interface PoliticalAdClearingOffer {
  input: SectorClearingInput;
  clearing?: SectorClearingResult;
  corporationId: string;
  countryId: string;
  stateId?: string;
  basePrice: number;
  priceRatio?: number;
  sellerCurrencyCode: string;
  sellerLocalPerAnchor: number;
  /** Normalized physical offer, before editorial availability and commercial fills. */
  offeredUnits: number;
}

export interface PoliticalAdMarketSettlement {
  allocations: ReturnType<typeof allocatePoliticalAdOrders>;
  settlementPlans: Array<{ orderId: string; plan: PoliticalMediaSettlementPlan }>;
  /** Updated clearing figures include paid political fills. */
  clearingBySectorId: Map<string, SectorClearingResult>;
  /** Exact seller-local values to remove from the later sector cash P&L. */
  sellerPayoutLocalByCorpId: Map<string, number>;
  /**
   * The same seller-local values per selling sector. A sector settled by the
   * funded producer market never books political sales as revenue, so the
   * corporation settlement must not remove them from its cash.
   */
  sellerPayoutLocalBySectorId: Map<string, { corporationId: string; local: number }>;
}

/**
 * Fill funded political orders from unsold advertising output in their target
 * state, and for country-wide orders anywhere else in their country once the
 * target state is sold out. Commercial filling is already complete, so only its residual units
 * enter this allocator. The result updates the production revenue factor while
 * keeping commercial buyer receipts separate from these political receipts.
 */
export function settlePoliticalAdMarket(args: {
  orders: readonly PoliticalAdOrderDemand[];
  fallbackTreasuryByCountry?: ReadonlyMap<string, PoliticalMediaFallbackTreasuryTerms>;
  mediaOwnership?: MediaOwnershipMarket;
  persistedPlans?: readonly { orderId: string; plan: PoliticalMediaSettlementPlan }[];
  offers: readonly PoliticalAdClearingOffer[];
  fundedProducts?: ReadonlyMap<string, FundedAdvertisingProduct>;
  clearingBySectorId: ReadonlyMap<string, SectorClearingResult>;
  clearingEnabled: boolean;
  qualityPremiumEnabled: boolean;
  turn: number;
}): PoliticalAdMarketSettlement {
  const clearingBySectorId = new Map(args.clearingBySectorId);
  const sellerPayoutLocalByCorpId = new Map<string, number>();
  const sellerPayoutLocalBySectorId = new Map<string, { corporationId: string; local: number }>();
  const addSectorPayout = (sectorId: string, corporationId: string, local: number) => {
    const prior = sellerPayoutLocalBySectorId.get(sectorId);
    sellerPayoutLocalBySectorId.set(sectorId, {
      corporationId,
      local: (prior?.local ?? 0) + local,
    });
  };
  if (!args.clearingEnabled || (args.orders.length === 0 && !args.persistedPlans?.length)) {
    return {
      allocations: [],
      settlementPlans: [],
      clearingBySectorId,
      sellerPayoutLocalByCorpId,
      sellerPayoutLocalBySectorId,
    };
  }

  const sellerDetails = new Map<string, PoliticalAdClearingOffer>();
  const persistedUnitsBySectorId = new Map<string, number>();
  const persistedAllocationRows: Array<{
    sectorId: string;
    corporationId: string;
    units: number;
    amountAnchor: number;
    sellerLocalAmount: number;
  }> = [];
  for (const { plan } of args.persistedPlans ?? []) {
    for (const seller of plan.sellers) {
      persistedUnitsBySectorId.set(
        seller.sectorId,
        (persistedUnitsBySectorId.get(seller.sectorId) ?? 0) + seller.units
      );
      sellerPayoutLocalByCorpId.set(
        seller.corporationId,
        (sellerPayoutLocalByCorpId.get(seller.corporationId) ?? 0) + seller.sellerLocalAmount
      );
      addSectorPayout(seller.sectorId, seller.corporationId, seller.sellerLocalAmount);
      persistedAllocationRows.push({
        sectorId: seller.sectorId,
        corporationId: seller.corporationId,
        units: seller.units,
        amountAnchor: seller.amountAnchor,
        sellerLocalAmount: seller.sellerLocalAmount,
      });
    }
  }
  const sellers: PoliticalAdSellerOffer[] = [];
  const commercialBySector = new Map<string, number>();
  for (const offer of args.offers) {
    sellerDetails.set(offer.input.sectorId, offer);
    const rate = offer.input.supplyRates.advertising ?? 0;
    const clearing = offer.clearing;
    const soldFraction = clearing?.soldByCommodity?.advertising ?? 0;
    const editorialAvailability = Number.isFinite(offer.input.editorialAdvertisingAvailability)
      ? Math.max(0, Math.min(1, offer.input.editorialAdvertisingAvailability!))
      : 1;
    const productAvailability = Number.isFinite(
      offer.input.offerAvailabilityByCommodity?.advertising
    )
      ? Math.max(0, Math.min(1, offer.input.offerAvailabilityByCommodity?.advertising ?? 1))
      : 1;
    const product = args.fundedProducts?.get(offer.input.sectorId);
    if (args.fundedProducts && !product) continue;
    // The allocator and ownership law use daily-equivalent units. A funded
    // receipt records per-turn units and includes own-site deliveries.
    const offeredUnits = product ? product.offeredUnits * TURNS_PER_DAY : offer.offeredUnits;
    const commercialSoldUnits = product
      ? product.deliveredUnits * TURNS_PER_DAY
      : offeredUnits * Math.max(0, Math.min(1, soldFraction));
    commercialBySector.set(offer.input.sectorId, commercialSoldUnits);
    const availableUnits = Math.min(
      offeredUnits * editorialAvailability * productAvailability,
      product ? commercialSoldUnits + product.lostUnits * TURNS_PER_DAY : offeredUnits
    );
    const unsoldUnits = Math.max(
      0,
      availableUnits -
        commercialSoldUnits -
        (persistedUnitsBySectorId.get(offer.input.sectorId) ?? 0)
    );
    if (
      !offer.stateId ||
      !(rate > 0) ||
      !(unsoldUnits > 0) ||
      !(offer.basePrice > 0) ||
      !Number.isFinite(offer.sellerLocalPerAnchor) ||
      !(offer.sellerLocalPerAnchor > 0)
    )
      continue;

    const posture = clearing?.effectivePosture ?? offer.input.posture ?? 0;
    const premiumMultiplier =
      args.qualityPremiumEnabled && posture > 0 && typeof offer.input.outputQuality === "number"
        ? qualityPremiumMultiplier(offer.input.outputQuality)
        : 1;
    const effectivePosture = posture > 0 ? posture * premiumMultiplier : posture;
    const priceLeg = priceRealizationFactor(offer.priceRatio);
    const commonOfferFactor =
      clearing?.offerFactorByCommodity?.advertising ??
      (typeof offer.input.inputCostIndex === "number"
        ? costPlusPriceFactor(
            offer.input.inputCostIndex,
            offer.input.posture ?? 0,
            offer.input.inputCostShare,
            offer.input.fixedCostShare
          )
        : (1 + effectivePosture) * priceLeg);
    const unitPriceAnchor =
      (product?.askingUnitPrice ?? offer.basePrice * commonOfferFactor) / TURNS_PER_DAY;
    if (!Number.isFinite(unitPriceAnchor) || !(unitPriceAnchor > 0)) continue;

    sellers.push({
      sectorId: offer.input.sectorId,
      corporationId: offer.corporationId,
      countryId: offer.countryId,
      stateId: offer.stateId,
      offeredUnits,
      unsoldUnits,
      unitPriceAnchor,
      sellerLocalPerAnchor: offer.sellerLocalPerAnchor,
    });
  }

  if (args.mediaOwnership) {
    const law = args.mediaOwnership;
    const commercialByOwner = new Map<string, number>();
    const commercialByState = new Map<string, number>();
    const residualByOwner = new Map<string, number>();
    const reservedByOwner = new Map<string, number>();
    const ownerKey = (sectorId: string) => {
      const stateId = law.stateBySector.get(sectorId);
      const owner = law.corporationBySector.get(sectorId);
      return stateId && owner ? { stateId, key: `${stateId}:${owner}` } : undefined;
    };
    for (const offer of args.offers) {
      const owner = ownerKey(offer.input.sectorId);
      if (!owner) continue;
      const units = commercialBySector.get(offer.input.sectorId) ?? 0;
      commercialByOwner.set(owner.key, (commercialByOwner.get(owner.key) ?? 0) + units);
      commercialByState.set(owner.stateId, (commercialByState.get(owner.stateId) ?? 0) + units);
      reservedByOwner.set(
        owner.key,
        (reservedByOwner.get(owner.key) ?? 0) +
          (persistedUnitsBySectorId.get(offer.input.sectorId) ?? 0)
      );
    }
    for (const seller of sellers) {
      const owner = ownerKey(seller.sectorId);
      if (owner)
        residualByOwner.set(owner.key, (residualByOwner.get(owner.key) ?? 0) + seller.unsoldUnits);
    }
    for (const seller of sellers) {
      const owner = ownerKey(seller.sectorId);
      if (!owner) continue;
      // Clearing's audience limit bounds commercial plus political delivery.
      // Without it, fall back to the delivered-share bound.
      const audienceLimit = law.limitUnitsByOwner?.get(owner.key);
      const allowance =
        audienceLimit !== undefined
          ? audienceLimit - (commercialByOwner.get(owner.key) ?? 0)
          : mediaPoliticalResidualLimit(
              commercialByOwner.get(owner.key) ?? 0,
              commercialByState.get(owner.stateId) ?? 0,
              law.shareCap
            );
      const maximum = Math.max(0, allowance - (reservedByOwner.get(owner.key) ?? 0));
      const residual = residualByOwner.get(owner.key) ?? 0;
      seller.unsoldUnits *= residual > 0 ? Math.min(1, maximum / residual) : 0;
    }
  }
  const statesWithOutlets = new Set(
    args.offers
      .filter((offer) => offer.stateId)
      .map((offer) => politicalMediaStateKey(offer.countryId, offer.stateId!))
  );
  const fallbackEligibleStates = new Set(
    args.orders
      .filter(
        (order) =>
          !statesWithOutlets.has(politicalMediaStateKey(order.countryId, order.stateId)) &&
          args.fallbackTreasuryByCountry?.has(order.countryId)
      )
      .map((order) => politicalMediaStateKey(order.countryId, order.stateId))
  );
  const allocations = allocatePoliticalAdOrders(
    args.orders,
    sellers,
    statesWithOutlets,
    fallbackEligibleStates,
    new Set(args.fallbackTreasuryByCountry?.keys())
  );
  const settlementPlans = allocations.map((allocation) => ({
    orderId: allocation.orderId,
    plan: {
      plannedTurn: args.turn,
      deliveredAnchor: allocation.deliveredAnchor,
      unfilledAnchor: allocation.unfilledAnchor,
      deliveredUnits: allocation.deliveredUnits,
      ...(allocation.fallbackAnchor > 0
        ? (() => {
            const order = args.orders.find((candidate) => candidate.orderId === allocation.orderId);
            const terms = order ? args.fallbackTreasuryByCountry?.get(order.countryId) : undefined;
            if (!order || !terms) throw new Error("Missing frozen fallback treasury terms.");
            return {
              fallbackSpend: {
                ...terms,
                amountAnchor: allocation.fallbackAnchor,
                countryId: order.countryId,
                amountLocal: allocation.fallbackAnchor * terms.localPerAnchor,
              },
            };
          })()
        : {}),
      sellers: allocation.sellers.map((seller) => {
        const offer = sellerDetails.get(seller.sectorId);
        if (!offer) throw new Error(`Missing ad clearing offer for ${seller.sectorId}.`);
        return {
          allocationId: seller.sectorId,
          sectorId: seller.sectorId,
          corporationId: seller.corporationId,
          units: seller.units,
          amountAnchor: seller.amountAnchor,
          sellerLocalAmount: seller.sellerLocalAmount,
          sellerCurrencyCode: offer.sellerCurrencyCode,
          sellerLocalPerAnchor: seller.sellerLocalPerAnchor,
        };
      }),
    },
  }));
  const soldUnitsBySectorId = new Map<string, number>();
  const allocationsToApply = [
    ...persistedAllocationRows,
    ...allocations.flatMap((allocation) =>
      allocation.sellers.map((seller) => ({
        sectorId: seller.sectorId,
        corporationId: seller.corporationId,
        units: seller.units,
        amountAnchor: seller.amountAnchor,
        sellerLocalAmount: seller.sellerLocalAmount,
      }))
    ),
  ];
  for (const allocation of allocations) {
    for (const seller of allocation.sellers) {
      soldUnitsBySectorId.set(
        seller.sectorId,
        (soldUnitsBySectorId.get(seller.sectorId) ?? 0) + seller.units
      );
      sellerPayoutLocalByCorpId.set(
        seller.corporationId,
        (sellerPayoutLocalByCorpId.get(seller.corporationId) ?? 0) + seller.sellerLocalAmount
      );
      addSectorPayout(seller.sectorId, seller.corporationId, seller.sellerLocalAmount);
    }
  }
  for (const seller of persistedAllocationRows) {
    soldUnitsBySectorId.set(
      seller.sectorId,
      (soldUnitsBySectorId.get(seller.sectorId) ?? 0) + seller.units
    );
  }

  for (const [sectorId, politicalUnits] of soldUnitsBySectorId) {
    const offer = sellerDetails.get(sectorId);
    const before = clearingBySectorId.get(sectorId);
    // Funded sectors already booked their operating receipt. Their political
    // seller proceeds settle through the order journal.
    if (!offer || !before) continue;
    if (args.fundedProducts) {
      if (before.deliveredUnitsByCommodity)
        clearingBySectorId.set(sectorId, {
          ...before,
          deliveredUnitsByCommodity: {
            ...before.deliveredUnitsByCommodity,
            advertising: (before.deliveredUnitsByCommodity.advertising ?? 0) + politicalUnits,
          },
        });
      continue;
    }
    if (!(offer.offeredUnits > 0)) continue;
    const rates = Object.values(offer.input.supplyRates).filter(
      (rate): rate is number => typeof rate === "number" && Number.isFinite(rate) && rate > 0
    );
    const totalRate = rates.reduce((sum, rate) => sum + rate, 0);
    const advertisingRate = offer.input.supplyRates.advertising ?? 0;
    if (!(totalRate > 0) || !(advertisingRate > 0)) continue;

    const fractionIncrease = Math.min(
      Math.max(0, 1 - (before.soldByCommodity?.advertising ?? 0)),
      politicalUnits / offer.offeredUnits
    );
    if (!(fractionIncrease > 0)) continue;
    const nextSoldByCommodity = {
      ...before.soldByCommodity,
      advertising: Math.min(1, (before.soldByCommodity?.advertising ?? 0) + fractionIncrease),
    };
    const rowsForSector = allocationsToApply.filter((row) => row.sectorId === sectorId);
    const paidAmountAnchor = rowsForSector.reduce((sum, row) => sum + row.amountAnchor, 0);
    const averagePaidPriceFactor =
      politicalUnits > 0 && offer.basePrice > 0
        ? (paidAmountAnchor / politicalUnits / offer.basePrice) * TURNS_PER_DAY
        : 0;
    const offerFactor = averagePaidPriceFactor;
    const rateShare = advertisingRate / totalRate;
    const factor = before.factor + rateShare * fractionIncrease * offerFactor;
    const soldFraction = before.soldFraction + rateShare * fractionIncrease;
    clearingBySectorId.set(sectorId, {
      ...before,
      factor,
      soldFraction: Math.min(1, soldFraction),
      soldByCommodity: nextSoldByCommodity as Partial<Record<CommodityType, number>>,
      ...(before.deliveredUnitsByCommodity
        ? {
            deliveredUnitsByCommodity: {
              ...before.deliveredUnitsByCommodity,
              advertising:
                (before.deliveredUnitsByCommodity.advertising ?? 0) +
                Math.min(politicalUnits, fractionIncrease * offer.offeredUnits),
            },
          }
        : {}),
    });
  }

  return {
    allocations,
    settlementPlans,
    clearingBySectorId,
    sellerPayoutLocalByCorpId,
    sellerPayoutLocalBySectorId,
  };
}

/** Raw revenue/production offer before the clearing engine's supply normalization. */
export function rawAdvertisingOffer(args: {
  input: SectorClearingInput;
  plantsEnabled: boolean;
  clearingBasePrices: Record<CommodityType, number>;
}): number {
  const { input, plantsEnabled, clearingBasePrices } = args;
  const rate = input.supplyRates.advertising ?? 0;
  const basePrice = clearingBasePrices.advertising ?? 0;
  if (!(rate > 0) || !(basePrice > 0)) return 0;
  const measured =
    plantsEnabled && typeof input.producedUnits === "number"
      ? input.producedUnits *
        commodityMixWeight(input.supplyRates, clearingBasePrices, "advertising")
      : undefined;
  const offered = measured ?? (input.revenue * rate) / basePrice;
  return Number.isFinite(offered) && offered > 0 ? offered : 0;
}
