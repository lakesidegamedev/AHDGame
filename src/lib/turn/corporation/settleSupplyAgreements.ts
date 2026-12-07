import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { supplyCashLegs } from "./rules/supplyCashLegs";
import {
  isRepeatZeroDelivery,
  prepareSupplyCashPlan,
  pendingSupplyCashPlans,
  replaySupplyPlan,
  loadSupplyPlanParts,
  type SupplyCashPlanManifest,
  type SupplyPlanPart,
} from "./supplyAgreementPlan";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";
/**
 * Bilateral supply-agreement settlement (supplyAgreementsEnabled).
 *
 * The clearing pre-pass sells each supplier's contracted units at MARKET price
 * into the anonymous demand pool. A supply agreement locks the price at
 * market * (1 + premium); we settle the lock as a contract-for-difference, a
 * discrete cash transfer of the premium delta between buyer and supplier layered
 * on the market baseline. Equal-and-opposite legs conserve total corp cash
 * exactly and never touch revenue, margin, tax, or share price. The base sale is
 * taxed as ordinary revenue; this side-payment is not taxed again.
 *
 * Per settled agreement:
 *   qty        = on a funded turn, what the funded market delivered from the
 *                supplier to the buyer (rules/contractFundedDeliveries.ts);
 *                otherwise the supplier's contracted units that cleared, split
 *                across its agreements for that commodity pro-rata by volumeCap
 *   unitPrice  = COMMODITY_BASE_PRICES[commodity] * priceRealizationFactor(laggedRatio)
 *                / TURNS_PER_DAY  (per daily-basis unit, per turn)
 *   premium    = qty * unitPrice * pricePremium
 *
 * A positive premium means the buyer pays above market; negative means a discount.
 *
 * FIXED AND INDEXED AGREEMENTS (priceMode set) settle a difference payment
 * against M, the per-unit price the supplier's units realised on the funded
 * market that turn (realisedSupplierPrices, keyed supplier then scope key),
 * else the commodity's published price, recorded as marketPriceSource:
 *   fixed:   transfer = qty * (P - M), the seller nets P per unit delivered
 *   indexed: transfer = qty * M * p, contract price M * (1 + p)
 * qty and the per-turn conversion are the same as above. Damages are valued
 * at the contract price. Agreements without a priceMode take the branch above.
 *
 * SHORTFALL: a supplier that PRODUCED less than it contracted owes damages,
 * pro-rated across its agreements for that commodity:
 *   penalty = shortfallUnits * unitPrice * CONTRACT_SHORTFALL_PENALTY
 *
 * The test is PRODUCTION, not delivery: units made but not bought are a demand
 * problem, not a breach. Same tx type (corp_supply_agreement) as the premium leg.
 */

import { substepMarker } from "@/lib/observability/phaseSubsteps";
import { logger } from "@/lib/observability/logger";
import { ObjectId, type Db, type AnyBulkWriteOperation } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { CommodityType } from "@/lib/constants/commodities";
import { COMMODITY_BASE_PRICES } from "@/lib/constants/commodities";
import { contractUnitSettlement } from "@/lib/corporations/supplyExchange/rules/contractPricing";
import { safeUnitScale } from "@/lib/constants/capacityEconomy";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { priceRealizationFactor } from "@/lib/market/priceRealization";
import {
  CONTRACT_DAMAGES_CAP_FRACTION,
  CONTRACT_SHORTFALL_PENALTY,
  type SupplyAgreement,
} from "@/lib/db/types/supplyAgreement";
import type { CorporationLookups } from "./types";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import { emitTxBulk } from "@/lib/financialTxLog/emit";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import { fundedContractDeliveries, type FundedPairFlows } from "./rules/contractFundedDeliveries";
import {
  resolveCorpLiquidCurrencyCode,
  fxRateForCorpFromMap,
  corpCapitalToAnchor,
} from "@/lib/currency/corporationCapital";
import {
  MIN_SETTLE_ANCHOR,
  NPP_PREMIUM_PAYABLE_SHARE,
  scopeOf,
  allocateDeliveriesToBuyers,
  type SettleableSupplyAgreement,
  type SettleCorpInfo,
  type TxInput,
  type SettledPremium,
  type SupplyAgreementDelivery,
  type SupplyAgreementDamages,
  type AchievableByCorpCommodity,
  type SupplyAgreementSettlements,
  type ByCorpScope,
} from "./settleSupplyAgreementsAllocation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";
export {
  addCorpToCorpSettlement,
  allocateDeliveriesToBuyers,
  computeDemandCappedContractReservations,
} from "./settleSupplyAgreementsAllocation";
export type {
  SettleableSupplyAgreement,
  SettleCorpInfo,
  SettledPremium,
  SupplyAgreementDelivery,
  SupplyAgreementDamages,
  AchievableByCorpCommodity,
  SupplyAgreementSettlements,
  SupplyAgreementDemandSector,
} from "./settleSupplyAgreementsAllocation";

/**
 * Measure corporation input consumption on the same unit basis as the world
 * commodity ledger. This is the buyer-side physical ceiling for private
 * agreement delivery and prevents a contract from creating phantom inventory.
 *
 * Keyed by {@link supplyAgreementScopeKey}. Every commodity is booked under
 * its bare key; a state-scoped commodity consumed by a located plant is ALSO
 * booked under `commodity@stateId`, which is the ceiling a state contract
 * delivers against.
 */
export {
  computeSupplyAgreementBuyerDemand,
  computeSupplyAgreementSectorDemand,
} from "@/lib/corporations/groups/rules/inputDemand";

/**
 * Pure settlement computation - no I/O. Given the active agreements, the units
 * that actually cleared per (supplier, commodity), lagged price ratios, and each
 * corp's currency/fx, returns the per-corp liquidCapital deltas and the ledger
 * rows. Cash conserves in ₳ by construction (equal-and-opposite legs).
 */
export function computeSupplyAgreementSettlements(args: {
  agreements: readonly SettleableSupplyAgreement[];
  /** Supplier corpId → scope key → contracted units that cleared. */
  contractSettlementByCorp: ByCorpScope;
  /**
   * Optional physical demand ceiling for each buyer. When present, agreements
   * cannot deliver or price more units than the buyer actually consumes.
   */
  buyerDemandByCorpCommodity?: ByCorpScope;
  priceRatioByCommodity: ReadonlyMap<CommodityType, number>;
  /**
   * The world's era unit-basis scale (`getEraUnitScale(preset)`). Contract
   * volumes are capacity units on the WORLD's unit basis; the per-unit price
   * below is the modern base price × ratio, so on an era basis (scale > 1,
   * where units are era-priced and 1/scale the modern size) the ₳ per unit
   * must shrink by the same factor or every settlement over-prices by the era
   * ratio. 1 for every modern world.
   */
  eraUnitScale: number;
  corpInfo: (corpId: string) => SettleCorpInfo | undefined;
  /**
   * Plants tier: supplier corpId → commodity → units that corp actually
   * PRODUCED this turn. Supplied only when plants is on; absent ⇒ no shortfall
   * penalties are assessed and settlement is byte-identical to before.
   *
   * A MISSING (supplier, commodity) entry means zero production, not "unknown":
   * see the mothball note at the read site below.
   */
  producedByCorpCommodity?: ByCorpScope;
  /**
   * What each supplier COULD have produced, given only the constraints it does
   * not control (input throughput, capital utilization, the demand throttle,
   * strike, disaster, nationalization transition, extraction hard-min). The
   * operator's own levers, the production-policy slider and mothballing, are
   * deliberately excluded, so choosing to cut output keeps owing damages on
   * the full contracted volume.
   *
   * The damages leg clamps the contracted obligation to this ceiling. Without
   * it, `volumeCap` is validated at signing against nameplate capacity while
   * the sink measures actual production, and every leg in between bills the
   * supplier 50% of a gap it was never physically able to close.
   *
   * A missing (supplier, commodity) entry means no ceiling known and leaves
   * the obligation unclamped. It is not read as a zero ceiling, which would
   * forgive every contract in the world for one turn.
   */
  achievableByCorpCommodity?: AchievableByCorpCommodity;
  /**
   * Plants gate: required whenever `producedByCorpCommodity` is supplied.
   *
   * The production sink is filled from each sector's measured `producedUnits`,
   * which only exists under plants. Below plants the only comparable figure is
   * the revenue nameplate; assessing damages off it would use a bookkeeping
   * figure, not production. Refuse the sink here rather than trust a distant
   * caller gate.
   *
   * Do not feed this from clearing's offered `s.units`: extraction is excluded
   * from the plants offer and stays on the nameplate, so that path would still
   * pass the plants check while handing the guard a nameplate.
   */
  plantsEnabled?: boolean;
  /**
   * Settled funded sales between contract pairs this turn. Present only when
   * the funded market ran: the premium is then priced on what the pair really
   * traded, capped at each contract's volume. Absent, the premium is priced on
   * the clearing pass's contracted units as before. Shortfall damages never
   * read this.
   */
  fundedPairFlows?: FundedPairFlows;
  /**
   * Supplier corpId, then scope key, to the per-unit price that supplier's
   * units realised on the funded market this turn (money cleared over units
   * sold, see realisedSupplierPrices). Fixed and indexed agreements settle
   * against it; absent or missing for a lane, they fall back to the
   * commodity's published price and record that on the settlement.
   */
  realisedSupplierPrices?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  turn: number;
  now: Date;
}): SupplyAgreementSettlements {
  const { agreements, contractSettlementByCorp, priceRatioByCommodity, corpInfo, turn, now } = args;

  // FIX 4 guard: hard-refuse a production sink that did not come from plants.
  const producedByCorpCommodity =
    args.producedByCorpCommodity && args.plantsEnabled === true
      ? args.producedByCorpCommodity
      : undefined;
  // Same plants gate as the production sink: the ceiling is built from the same
  // per-sector legs and is meaningless without them.
  const achievableByCorpCommodity =
    args.achievableByCorpCommodity && args.plantsEnabled === true
      ? args.achievableByCorpCommodity
      : undefined;
  if (args.producedByCorpCommodity && args.plantsEnabled !== true) {
    throw new Error(
      "computeSupplyAgreementSettlements: producedByCorpCommodity requires plantsEnabled - " +
        "outside plants those units are the post-normalization revenue nameplate, not production."
    );
  }
  if (args.achievableByCorpCommodity && args.plantsEnabled !== true) {
    throw new Error(
      "computeSupplyAgreementSettlements: achievableByCorpCommodity requires plantsEnabled"
    );
  }

  const capByGroup = new Map<string, number>();
  const obligationBySupplierCommodity = args.buyerDemandByCorpCommodity
    ? new Map<string, Map<string, number>>()
    : undefined;
  for (const agreement of agreements) {
    const scope = scopeOf(agreement);
    const supplier = agreement.supplierCorpId;
    const key = `${supplier}:${scope}`;
    capByGroup.set(key, (capByGroup.get(key) ?? 0) + agreement.volumeCap);
    if (obligationBySupplierCommodity) {
      let byScope = obligationBySupplierCommodity.get(supplier);
      if (!byScope) {
        byScope = new Map();
        obligationBySupplierCommodity.set(supplier, byScope);
      }
      byScope.set(scope, (byScope.get(scope) ?? 0) + Math.max(0, agreement.volumeCap));
    }
  }

  const deltaByCorp = new Map<string, number>();
  /** C6 solvency floor: ₳ each corp has already committed to pay this settlement. */
  const paidByCorp = new Map<string, number>();
  const txEntries: TxInput[] = [];
  const settledPremiums: SettledPremium[] = [];
  const deliveries: SupplyAgreementDelivery[] = [];
  const damages: SupplyAgreementDamages[] = [];
  const fundedDeliveries = args.fundedPairFlows
    ? fundedContractDeliveries({
        agreements,
        flows: args.fundedPairFlows,
        turnsPerDay: TURNS_PER_DAY,
      })
    : null;
  const buyerAllocations = args.buyerDemandByCorpCommodity
    ? allocateDeliveriesToBuyers({
        agreements,
        contractSettlementByCorp,
        buyerDemandByCorpCommodity: args.buyerDemandByCorpCommodity,
      })
    : null;
  const obligationAllocations =
    args.buyerDemandByCorpCommodity && obligationBySupplierCommodity
      ? allocateDeliveriesToBuyers({
          agreements,
          contractSettlementByCorp: obligationBySupplierCommodity,
          buyerDemandByCorpCommodity: args.buyerDemandByCorpCommodity,
        })
      : null;
  type DamageAllocation = {
    achievableUnits?: number;
    creditedProductionUnits: number;
    shortfallUnits: number;
  };
  const damageByAgreement = new Map<number, DamageAllocation>();
  if (producedByCorpCommodity) {
    const agreementIndicesByGroup = new Map<string, number[]>();
    for (let index = 0; index < agreements.length; index++) {
      const agreement = agreements[index]!;
      if (agreement.shortfallEligible === false || agreement.volumeCap <= 0) continue;
      const key = `${agreement.supplierCorpId}:${scopeOf(agreement)}`;
      const indices = agreementIndicesByGroup.get(key) ?? [];
      indices.push(index);
      agreementIndicesByGroup.set(key, indices);
    }

    for (const indices of agreementIndicesByGroup.values()) {
      const first = agreements[indices[0]!]!;
      const obligations = indices.map((index) =>
        Math.max(
          0,
          obligationAllocations
            ? (obligationAllocations.get(index) ?? 0)
            : agreements[index]!.volumeCap
        )
      );
      const totalObligation = obligations.reduce((sum, units) => sum + units, 0);
      if (!(totalObligation > 0)) continue;

      const produced = Math.max(
        0,
        producedByCorpCommodity.get(first.supplierCorpId)?.get(scopeOf(first)) ?? 0
      );
      const achievableRaw = achievableByCorpCommodity
        ?.get(first.supplierCorpId)
        ?.get(scopeOf(first));
      const achievableKnown = typeof achievableRaw === "number" && Number.isFinite(achievableRaw);
      const effectiveObligation = achievableKnown
        ? Math.min(totalObligation, Math.max(0, achievableRaw))
        : totalObligation;
      const groupShortfall = Math.max(0, effectiveObligation - produced);

      for (let position = 0; position < indices.length; position++) {
        const index = indices[position]!;
        const share = obligations[position]! / totalObligation;
        const agreementEffective = effectiveObligation * share;
        const agreementShortfall = groupShortfall * share;
        damageByAgreement.set(index, {
          ...(achievableKnown ? { achievableUnits: agreementEffective } : {}),
          creditedProductionUnits: Math.max(0, agreementEffective - agreementShortfall),
          shortfallUnits: agreementShortfall,
        });
      }
    }
  }
  let settledCount = 0;
  let totalPremiumAnchor = 0;

  for (let agreementIndex = 0; agreementIndex < agreements.length; agreementIndex++) {
    const a = agreements[agreementIndex]!;
    if (a.volumeCap <= 0) continue;
    const scope = scopeOf(a);
    const filled = contractSettlementByCorp.get(a.supplierCorpId)?.get(scope) ?? 0;
    const totalCap = capByGroup.get(`${a.supplierCorpId}:${scope}`) ?? 0;
    if (totalCap <= 0) continue;
    const capShare = a.volumeCap / totalCap;

    const qty = fundedDeliveries
      ? (fundedDeliveries.get(agreementIndex) ?? 0)
      : (buyerAllocations?.get(agreementIndex) ?? filled * capShare);
    // Held so the shortfall computed below can be written back onto it. The
    // record is pushed here, before any of the `continue` gates, because a
    // delivery happened whether or not the settlement wires cash.
    let deliveryRecord: SupplyAgreementDelivery | undefined;
    if (a.agreementId) {
      deliveryRecord = {
        agreementId: a.agreementId,
        supplierCorpId: a.supplierCorpId,
        buyerCorpId: a.buyerCorpId,
        commodity: a.commodity,
        contractedUnits: a.volumeCap,
        deliveredUnits: qty,
        ...(a.lastMarketUnitPrice !== undefined
          ? { previousMarketUnitPrice: a.lastMarketUnitPrice }
          : {}),
        ...(a.lastContractUnitPrice !== undefined
          ? { previousContractUnitPrice: a.lastContractUnitPrice }
          : {}),
        ...(fundedDeliveries ? { deliveryBasis: "funded" as const } : {}),
        turn,
        ...(args.buyerDemandByCorpCommodity
          ? {
              buyerConsumptionUnits: Math.max(
                0,
                args.buyerDemandByCorpCommodity.get(a.buyerCorpId)?.get(scope) ?? 0
              ),
            }
          : {}),
        ...(a.lastDeliveryTurn !== undefined && a.lastDeliveryTurn < turn
          ? {
              previousTurn: a.lastDeliveryTurn,
              previousDeliveredUnits: Math.max(0, a.lastDeliveredUnits ?? 0),
              ...(a.lastBuyerConsumptionUnits !== undefined
                ? { previousBuyerConsumptionUnits: Math.max(0, a.lastBuyerConsumptionUnits) }
                : {}),
            }
          : a.lastDeliveryTurn === turn && a.previousDeliveryTurn !== undefined
            ? {
                previousTurn: a.previousDeliveryTurn,
                previousDeliveredUnits: Math.max(0, a.previousDeliveredUnits ?? 0),
                ...(a.previousBuyerConsumptionUnits !== undefined
                  ? {
                      previousBuyerConsumptionUnits: Math.max(0, a.previousBuyerConsumptionUnits),
                    }
                  : {}),
              }
            : {}),
      };
      deliveries.push(deliveryRecord);
    }
    // Volumes are DAILY-basis units (capacity, demand and clearing all speak
    // it), but settlement runs every turn, so one turn's flow is 1/TURNS_PER_DAY
    // of them. The price is the one both sides actually transact at: the lagged
    // ratio through the same realization damping the clearing sale and the
    // buyer's input bill use. Raw ratio x daily units billed buyers ~24x their
    // real input spend (a retailer paid a premium on a notional above its whole
    // turn's revenue), and damages and the C6 cap were inflated the same way.
    const unitPriceAnchor =
      (((COMMODITY_BASE_PRICES[a.commodity] ?? 0) / safeUnitScale(args.eraUnitScale)) *
        priceRealizationFactor(priceRatioByCommodity.get(a.commodity))) /
      TURNS_PER_DAY;
    const priced = fundedDeliveries ? qty > 0 : filled > 0;
    // Fixed and indexed agreements settle a difference against the market price
    // the supplier's units realised this turn, not a premium on the billed input
    // price. Legacy agreements take the original branch untouched.
    const newMode = a.priceMode === "fixed" || a.priceMode === "indexed" ? a.priceMode : undefined;
    let marketUnitPrice: number | undefined;
    let marketPriceSource: "realised" | "published" | undefined;
    let contractUnitPrice: number | undefined;
    let damagesUnitPriceAnchor = unitPriceAnchor;
    let premiumAnchor = priced ? qty * unitPriceAnchor * a.pricePremium : 0;
    if (newMode) {
      const realised = args.realisedSupplierPrices?.get(a.supplierCorpId)?.get(scope);
      if (typeof realised === "number" && Number.isFinite(realised) && realised > 0) {
        marketUnitPrice = realised;
        marketPriceSource = "realised";
      } else {
        marketUnitPrice =
          (COMMODITY_BASE_PRICES[a.commodity] ?? 0) * (priceRatioByCommodity.get(a.commodity) ?? 1);
        marketPriceSource = "published";
      }
      const unit = contractUnitSettlement({
        priceMode: newMode,
        fixedUnitPrice: a.fixedUnitPrice,
        pricePremium: a.pricePremium,
        marketUnitPrice,
      });
      contractUnitPrice = unit.contractUnitPrice;
      const perTurnScale = 1 / (TURNS_PER_DAY * safeUnitScale(args.eraUnitScale));
      damagesUnitPriceAnchor = Math.max(0, unit.contractUnitPrice) * perTurnScale;
      premiumAnchor = priced ? qty * unit.transferPerUnit * perTurnScale : 0;
    }

    // C5: record the priced position before any of the damages, solvency or
    // rounding gates below can drop this agreement from the settlement. The tax
    // position is created by the agreed price, not by whether the cash moved.
    if (a.agreementId && premiumAnchor !== 0 && Number.isFinite(premiumAnchor)) {
      settledPremiums.push({
        agreementId: a.agreementId,
        supplierCorpId: a.supplierCorpId,
        buyerCorpId: a.buyerCorpId,
        pricePremium: a.pricePremium,
        premiumAnchor,
      });
    }

    // Shortfall damages: the supplier under-PRODUCED against its contracted
    // volume. No sink entry means no penalty.
    //
    // A MISSING entry inside a supplied sink is ZERO produced, never "unknown".
    // Clearing only records sellers with units > 0, so a corp that mothballed
    // its plants has no entry. Reading that as no damages made mothballing
    // cheaper than under-producing, so the whole contracted volume is the
    // shortfall instead.
    //
    // `shortfallEligible === false` grandfathers a contract out of damages: its
    // `volumeCap` was never validated against plant capacity. Compute damages
    // once per supplier commodity book, then split the gap across eligible
    // agreements: production is a supplier-level fact, delivery is max-flow.
    // Mixing max-flow output with a pro-rata ceiling overcharged real gaps.
    const damage = damageByAgreement.get(agreementIndex);
    const shortfallUnits = damage?.shortfallUnits ?? 0;
    // Tell the supplier what happened. Written even when the shortfall is zero
    // so the UI can distinguish "met the contract" from "never settled".
    if (deliveryRecord) {
      deliveryRecord.shortfallUnits = shortfallUnits;
      if (damage?.achievableUnits !== undefined) {
        deliveryRecord.achievableUnits = damage.achievableUnits;
      }
      if (damage) deliveryRecord.creditedProductionUnits = damage.creditedProductionUnits;
    }
    // C6 - DAMAGES ARE CAPPED AT A FRACTION OF THE CONTRACT'S OWN NOTIONAL.
    // Uncapped, this line is an unbounded wire between two consenting corps:
    // the pair that signs the contract also sets `volumeCap`, so two colluding
    // players could move any amount of cash, in either direction, every turn,
    // by contracting for a volume neither plant could ever make. The notional
    // is this contract's own `volumeCap × unit price` for the period, so the
    // ceiling scales with the deal actually struck and nothing else.
    const notionalAnchor = Math.max(0, a.volumeCap) * damagesUnitPriceAnchor;
    const uncappedPenaltyAnchor =
      shortfallUnits * damagesUnitPriceAnchor * CONTRACT_SHORTFALL_PENALTY;
    const penaltyAnchor = Math.min(
      uncappedPenaltyAnchor,
      notionalAnchor * CONTRACT_DAMAGES_CAP_FRACTION
    );
    if (deliveryRecord) {
      deliveryRecord.penaltyAnchor = penaltyAnchor;
      if (newMode) {
        deliveryRecord.marketUnitPrice = marketUnitPrice;
        deliveryRecord.marketPriceSource = marketPriceSource;
        deliveryRecord.contractUnitPrice = contractUnitPrice;
      }
    }

    // Supplier's net position: it is credited the premium and debited damages.
    const rawNetAnchor = premiumAnchor - penaltyAnchor;
    if (!Number.isFinite(rawNetAnchor) || Math.abs(rawNetAnchor) < MIN_SETTLE_ANCHOR) continue;

    const supplier = corpInfo(a.supplierCorpId);
    const buyer = corpInfo(a.buyerCorpId);
    if (!supplier || !buyer) continue;

    // C6 - SOLVENCY FLOOR. Whichever side is NET PAYING pays what it has and no
    // more; the unpaid remainder is logged, not wired. `paidByCorp` tracks the
    // running spend inside this settlement so a corp with ten contracts cannot
    // pay its whole balance ten times over.
    const payerId = rawNetAnchor < 0 ? a.supplierCorpId : a.buyerCorpId;
    const payer = rawNetAnchor < 0 ? supplier : buyer;
    const owedAnchor = Math.abs(rawNetAnchor);
    let netAnchor = rawNetAnchor;
    let unpaidAnchor = 0;
    if (
      typeof payer.liquidCapitalAnchor === "number" &&
      Number.isFinite(payer.liquidCapitalAnchor)
    ) {
      // An NPP buyer paying a premium keeps its growth reserve: only a share of
      // the cash above the reserve is payable, the rest is logged as unpaid.
      const premiumBound =
        rawNetAnchor > 0 &&
        typeof payer.premiumReserveAnchor === "number" &&
        Number.isFinite(payer.premiumReserveAnchor);
      const spendable = premiumBound
        ? Math.max(0, payer.liquidCapitalAnchor - payer.premiumReserveAnchor!) *
          NPP_PREMIUM_PAYABLE_SHARE
        : payer.liquidCapitalAnchor;
      const available = Math.max(0, spendable - (paidByCorp.get(payerId) ?? 0));
      const payable = Math.min(owedAnchor, available);
      unpaidAnchor = owedAnchor - payable;
      if (deliveryRecord && unpaidAnchor > 0) {
        deliveryRecord.unpaidSettlementAnchor = unpaidAnchor;
      }
      paidByCorp.set(payerId, (paidByCorp.get(payerId) ?? 0) + payable);
      netAnchor = rawNetAnchor < 0 ? -payable : payable;
      if (Math.abs(netAnchor) < MIN_SETTLE_ANCHOR) {
        // Nothing wired, but the OWED damages are exactly what the paying CEO
        // needs to see. Record before dropping the settlement.
        if (damage && shortfallUnits > 0 && penaltyAnchor >= MIN_SETTLE_ANCHOR) {
          damages.push({
            ...(a.agreementId !== undefined ? { agreementId: a.agreementId } : {}),
            supplierCorpId: a.supplierCorpId,
            buyerCorpId: a.buyerCorpId,
            commodity: a.commodity,
            contractedUnits: Math.max(0, a.volumeCap),
            producedUnits: damage.creditedProductionUnits,
            shortfallUnits,
            penaltyAnchor: 0,
            unpaidAnchor,
          });
        }
        continue;
      }
    }

    // Report assessed damages even when the premium nets them away: the CEO
    // still owes capacity against a signed volume and the next turn charges it
    // again.
    if (damage && shortfallUnits > 0 && penaltyAnchor >= MIN_SETTLE_ANCHOR) {
      damages.push({
        ...(a.agreementId !== undefined ? { agreementId: a.agreementId } : {}),
        supplierCorpId: a.supplierCorpId,
        buyerCorpId: a.buyerCorpId,
        commodity: a.commodity,
        contractedUnits: Math.max(0, a.volumeCap),
        producedUnits: damage.creditedProductionUnits,
        shortfallUnits,
        penaltyAnchor,
        unpaidAnchor,
      });
    }

    const { supplierLocal, buyerLocal } = supplyCashLegs(
      netAnchor,
      { currencyCode: supplier.ccy, rate: supplier.fxRate },
      { currencyCode: buyer.ccy, rate: buyer.fxRate }
    );
    if (!Number.isFinite(supplierLocal) || !Number.isFinite(buyerLocal)) continue;
    if (supplierLocal === 0 && buyerLocal === 0) continue;
    if (deliveryRecord) {
      deliveryRecord.supplierCashDeltaLocal = supplierLocal;
      deliveryRecord.supplierCurrencyCode = supplier.ccy;
      deliveryRecord.buyerCashDeltaLocal = -buyerLocal;
      deliveryRecord.buyerCurrencyCode = buyer.ccy;
    }

    // Supplier is credited its net position; buyer is debited it (each in its
    // own ccy). A net-negative position (damages exceeding the premium) simply
    // reverses the direction of both legs.
    deltaByCorp.set(a.supplierCorpId, (deltaByCorp.get(a.supplierCorpId) ?? 0) + supplierLocal);
    deltaByCorp.set(a.buyerCorpId, (deltaByCorp.get(a.buyerCorpId) ?? 0) - buyerLocal);
    settledCount++;
    totalPremiumAnchor += premiumAnchor;

    const meta = {
      ...(a.agreementId ? { agreementId: a.agreementId } : {}),
      commodity: a.commodity,
      unitsSettled: qty,
      pricePremium: a.pricePremium,
      premiumAnchor,
      ...(newMode
        ? {
            priceMode: newMode,
            marketUnitPrice: marketUnitPrice ?? 0,
            ...(marketPriceSource !== undefined ? { marketPriceSource } : {}),
            contractUnitPrice: contractUnitPrice ?? 0,
          }
        : {}),
      ...(shortfallUnits > 0
        ? {
            shortfallUnits,
            shortfallPenaltyAnchor: penaltyAnchor,
            ...(uncappedPenaltyAnchor > penaltyAnchor
              ? { damagesCappedFromAnchor: uncappedPenaltyAnchor }
              : {}),
          }
        : {}),
      ...(unpaidAnchor >= MIN_SETTLE_ANCHOR ? { unpaidDamagesAnchor: unpaidAnchor } : {}),
    };
    if (supplier.ccy) {
      txEntries.push({
        type: "corp_supply_agreement",
        turn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: supplier._id,
        subjectName: supplier.name,
        amount: supplierLocal,
        currencyCode: supplier.ccy,
        counterpartyType: "corporation",
        counterpartyId: buyer._id,
        meta: { ...meta, counterpartyCorpId: a.buyerCorpId },
      });
    }
    if (buyer.ccy) {
      txEntries.push({
        type: "corp_supply_agreement",
        turn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: buyer._id,
        subjectName: buyer.name,
        amount: -buyerLocal,
        currencyCode: buyer.ccy,
        counterpartyType: "corporation",
        counterpartyId: supplier._id,
        meta: { ...meta, counterpartyCorpId: a.supplierCorpId },
      });
    }
  }

  return {
    deltaByCorp,
    txEntries,
    settledCount,
    totalPremiumAnchor,
    settledPremiums,
    deliveries,
    damages,
  };
}

/** I/O wrapper: compute settlements from lookups, then apply them to the DB. */
export async function settleSupplyAgreements(args: {
  db: Db;
  lookups: CorporationLookups;
  agreements: SettleableSupplyAgreement[];
  contractSettlementByCorp: ByCorpScope;
  /** Buyer demand ceiling used to assign delivered units to counterparties. */
  buyerDemandByCorpCommodity?: ByCorpScope;
  priceRatioByCommodity: ReadonlyMap<CommodityType, number>;
  /** Plants tier: supplier corpId -> scope key -> units actually produced. */
  producedByCorpCommodity?: ByCorpScope;
  /** Plants tier: supplier corpId -> commodity -> involuntary-constraint ceiling (#1147). */
  achievableByCorpCommodity?: AchievableByCorpCommodity;
  /** Required alongside `producedByCorpCommodity` - see the guard in the pure fn. */
  plantsEnabled?: boolean;
  /** Funded turns only: settled sales between contract pairs. */
  fundedPairFlows?: FundedPairFlows;
  /** Funded turns only: per-unit price each supplier's units realised. */
  realisedSupplierPrices?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  turn: number;
  now: Date;
  thresholds: TxThresholds;
  pendingProjectionsResumed?: boolean;
  defer?: (label: string, fn: () => Promise<void>) => void;
}): Promise<{
  settledCount: number;
  totalPremiumAnchor: number;
  settledPremiums: SettledPremium[];
  deliveries: SupplyAgreementDelivery[];
  damages: SupplyAgreementDamages[];
  manifest?: SupplyCashPlanManifest;
}> {
  const step = substepMarker();
  const { db, lookups, agreements, contractSettlementByCorp, priceRatioByCommodity, turn, now } =
    args;
  if (agreements.length === 0)
    return {
      settledCount: 0,
      totalPremiumAnchor: 0,
      settledPremiums: [],
      deliveries: [],
      damages: [],
    };

  if (!args.pendingProjectionsResumed)
    await resumePendingSupplyProjections(db, args.thresholds, now);
  const prepare = async (db: Db) => {
    // The solvency floor uses the cash after other corporation-turn writes.
    const participantIds = new Set<string>();
    for (const agreement of agreements) {
      participantIds.add(agreement.supplierCorpId);
      participantIds.add(agreement.buyerCorpId);
    }
    const ids = [...participantIds].filter(ObjectId.isValid).map((id) => new ObjectId(id));
    type FreshCorporation = Pick<Corporation, "_id"> &
      Partial<
        Pick<
          Corporation,
          "liquidCapital" | "liquidCurrencyCode" | "countryId" | "ceoType" | "ceoId"
        >
      >;
    const freshCorporationsById = new Map<string, FreshCorporation>();
    if (ids.length > 0) {
      const currentBalances = await corporationsCollection<FreshCorporation>(db)
        .find(
          { _id: { $in: ids } },
          {
            projection: {
              liquidCapital: 1,
              liquidCurrencyCode: 1,
              countryId: 1,
              ceoType: 1,
              ceoId: 1,
            },
          }
        )
        .toArray();
      for (const current of currentBalances) {
        freshCorporationsById.set(current._id.toString(), current);
      }
    }

    step.mark("settle.balances");

    const infoByCorpId = new Map<string, SettleCorpInfo>();
    const premiumReserveAnchor = getNppCashFloorAnchor(
      args.plantsEnabled ? lookups.preset : undefined
    );
    const {
      deltaByCorp,
      txEntries,
      settledCount,
      totalPremiumAnchor,
      settledPremiums,
      deliveries,
      damages,
    } = computeSupplyAgreementSettlements({
      agreements,
      contractSettlementByCorp,
      buyerDemandByCorpCommodity: args.buyerDemandByCorpCommodity,
      priceRatioByCommodity,
      eraUnitScale: lookups.eraUnitScale,
      producedByCorpCommodity: args.producedByCorpCommodity,
      achievableByCorpCommodity: args.achievableByCorpCommodity,
      plantsEnabled: args.plantsEnabled,
      fundedPairFlows: args.fundedPairFlows,
      realisedSupplierPrices: args.realisedSupplierPrices,
      corpInfo: (corpId) => {
        const cached = infoByCorpId.get(corpId);
        if (cached) return cached;
        const current = freshCorporationsById.get(corpId);
        const prior = lookups.corpById.get(corpId);
        if (!current || !prior) return undefined;
        const corp = {
          name: prior.name,
          liquidCurrencyCode: prior.liquidCurrencyCode,
          countryId: prior.countryId,
          ceoType: prior.ceoType,
          ceoId: prior.ceoId,
          ...current,
        };
        const ccy = resolveCorpLiquidCurrencyCode(corp);
        const fxRate = fxRateForCorpFromMap(corp, lookups.exchangeRatesByCurrency);
        const info = {
          _id: corp._id,
          name: corp.name,
          ccy,
          fxRate,
          liquidCapitalAnchor: corpCapitalToAnchor(current.liquidCapital ?? 0, ccy, fxRate),
          ...(corp.ceoType === "npp" && corp.ceoId ? { premiumReserveAnchor } : {}),
        };
        infoByCorpId.set(corpId, info);
        return info;
      },
      turn,
      now,
    });

    step.mark("settle.compute");

    const cashClosings: Array<{ corporationId: string; balance: number }> = [];
    if (deltaByCorp.size > 0) {
      const ops: AnyBulkWriteOperation<Corporation>[] = [];
      for (const [corpId, delta] of deltaByCorp) {
        if (delta === 0) continue;
        const corp = freshCorporationsById.get(corpId);
        if (!corp) continue;
        ops.push({
          updateOne: {
            filter: {
              _id: corp._id,
              liquidCapital: corp.liquidCapital,
              ...representedCashDelta("liquidCapital", delta),
            },
            update: { $inc: { liquidCapital: delta }, $set: { updatedAt: now } },
          },
        });
        const balance = (corp.liquidCapital ?? 0) + delta;
        if (!Number.isFinite(balance) || balance < 0)
          throw new Error("Supply settlement cash is invalid");
        cashClosings.push({ corporationId: corpId, balance });
      }
      if (ops.length > 0) {
        const saved = await corporationsCollection(db).bulkWrite(ops, { ordered: false });
        if (saved.matchedCount !== ops.length)
          throw new Error("Supply settlement cash changed before publication");
      }
    }

    return {
      deltaByCorp,
      txEntries,
      settledCount,
      totalPremiumAnchor,
      settledPremiums,
      deliveries,
      damages,
      cashClosings,
    };
  };
  let freshParts: SupplyPlanPart[] | undefined;
  const manifest = await prepareSupplyCashPlan(db, turn, now, prepare, (parts) => {
    freshParts = parts;
  });
  step.mark("settle.corpWrites");
  const publish = supplyProjectionPublisher(
    db,
    args.thresholds,
    now,
    lookups.exchangeRatesByCurrency
  );
  let parts: SupplyPlanPart[];
  if (args.defer) {
    parts = freshParts ?? (await loadSupplyPlanParts(db, manifest));
    args.defer("supplyAgreementProjections", async () => {
      await replaySupplyPlan(db, manifest, publish, parts);
    });
  } else {
    parts = await replaySupplyPlan(db, manifest, publish, freshParts);
  }
  if (manifest.cashClosings.length) {
    if (freshParts) {
      for (const row of manifest.cashClosings) {
        const corp = lookups.corpById.get(row.corporationId);
        if (corp) corp.liquidCapital = row.balance;
      }
    } else {
      const current = await corporationsCollection(db)
        .find(
          { _id: { $in: manifest.cashClosings.map((row) => new ObjectId(row.corporationId)) } },
          { projection: { liquidCapital: 1 } }
        )
        .toArray();
      for (const row of current) {
        const corp = lookups.corpById.get(row._id.toString());
        if (corp) corp.liquidCapital = row.liquidCapital;
      }
    }
  }
  const settledPremiums = parts.flatMap((part) => part.settledPremiums);
  const deliveries = parts.flatMap((part) => part.deliveries);
  const damages = parts.flatMap((part) => part.damages);
  const notifyDamages = () =>
    notifySupplyAgreementDamages({ db, damages, agreements, lookups, turn });
  if (args.defer && damages.length) args.defer("supplyAgreementDamageNotifications", notifyDamages);
  else await notifyDamages();
  step.mark("settle.damageNotifications");
  return {
    settledCount: manifest.settledCount,
    totalPremiumAnchor: manifest.totalPremiumAnchor,
    settledPremiums,
    deliveries,
    damages,
    manifest,
  };
}

export async function resumePendingSupplyProjections(
  db: Db,
  thresholds: TxThresholds,
  now: Date
): Promise<void> {
  const pending = await pendingSupplyCashPlans(db);
  const publish = supplyProjectionPublisher(db, thresholds, now);
  for (const manifest of pending) await replaySupplyPlan(db, manifest, publish);
}

function supplyProjectionPublisher(
  db: Db,
  thresholds: TxThresholds,
  now: Date,
  ratesByCurrency?: ReadonlyMap<string, number>
) {
  let turnLength: Promise<number> | undefined;
  return (transactionDb: Db, part: SupplyPlanPart) =>
    publishSupplyProjectionPart(
      transactionDb,
      part,
      thresholds,
      now,
      () => (turnLength ??= loadTurnLengthMinutes(db)),
      ratesByCurrency
    );
}

async function publishSupplyProjectionPart(
  db: Db,
  part: SupplyPlanPart,
  thresholds: TxThresholds,
  now: Date,
  turnLength: () => Promise<number>,
  ratesByCurrency?: ReadonlyMap<string, number>
): Promise<void> {
  const { deliveries, txEntries } = part;
  if (deliveries.length > 0) {
    const deliveryOps: AnyBulkWriteOperation<SupplyAgreement>[] = [];
    for (const delivery of deliveries) {
      if (!ObjectId.isValid(delivery.agreementId)) continue;
      // Skip repeat-zero delivery projections when nothing moved on either the
      // current or prior turn, avoiding thousands of no-op writes per turn.
      if (isRepeatZeroDelivery(delivery)) continue;
      const setFields = {
        lastDeliveryTurn: delivery.turn,
        lastDeliveredUnits: delivery.deliveredUnits,
        ...(delivery.deliveryBasis ? { lastDeliveryBasis: delivery.deliveryBasis } : {}),
        ...(delivery.buyerConsumptionUnits !== undefined
          ? { lastBuyerConsumptionUnits: delivery.buyerConsumptionUnits }
          : {}),
        ...(delivery.previousTurn !== undefined
          ? { previousDeliveryTurn: delivery.previousTurn }
          : {}),
        ...(delivery.previousDeliveredUnits !== undefined
          ? { previousDeliveredUnits: delivery.previousDeliveredUnits }
          : {}),
        ...(delivery.previousBuyerConsumptionUnits !== undefined
          ? { previousBuyerConsumptionUnits: delivery.previousBuyerConsumptionUnits }
          : {}),
        lastShortfallUnits: delivery.shortfallUnits ?? 0,
        lastShortfallPenaltyAnchor: delivery.penaltyAnchor ?? 0,
        lastSupplierCashDelta: delivery.supplierCashDeltaLocal ?? 0,
        lastBuyerCashDelta: delivery.buyerCashDeltaLocal ?? 0,
        lastUnpaidSettlementAnchor: delivery.unpaidSettlementAnchor ?? 0,
        ...(delivery.achievableUnits !== undefined
          ? { lastAchievableUnits: delivery.achievableUnits }
          : {}),
        ...(delivery.creditedProductionUnits !== undefined
          ? { lastCreditedProductionUnits: delivery.creditedProductionUnits }
          : {}),
        ...(delivery.supplierCurrencyCode
          ? { lastSupplierCashCurrency: delivery.supplierCurrencyCode }
          : {}),
        ...(delivery.buyerCurrencyCode
          ? { lastBuyerCashCurrency: delivery.buyerCurrencyCode }
          : {}),
        ...(delivery.marketUnitPrice !== undefined
          ? {
              lastMarketUnitPrice: delivery.marketUnitPrice,
              lastMarketPriceSource: delivery.marketPriceSource,
              lastContractUnitPrice: delivery.contractUnitPrice,
            }
          : {}),
        updatedAt: now,
      };
      const unsetFields: Partial<
        Record<
          | "lastAchievableUnits"
          | "lastCreditedProductionUnits"
          | "lastSupplierCashCurrency"
          | "lastBuyerCashCurrency",
          ""
        >
      > = {
        ...(delivery.achievableUnits === undefined ? { lastAchievableUnits: "" } : {}),
        ...(delivery.creditedProductionUnits === undefined
          ? { lastCreditedProductionUnits: "" }
          : {}),
        ...(!delivery.supplierCurrencyCode ? { lastSupplierCashCurrency: "" } : {}),
        ...(!delivery.buyerCurrencyCode ? { lastBuyerCashCurrency: "" } : {}),
      };
      deliveryOps.push({
        updateOne: {
          filter: {
            _id: new ObjectId(delivery.agreementId),
            $or: [
              { lastDeliveryTurn: { $exists: false } },
              { lastDeliveryTurn: { $lte: delivery.turn } },
            ],
          },
          update: {
            $set: setFields,
            ...(Object.keys(unsetFields).length > 0 ? { $unset: unsetFields } : {}),
          },
        },
      });
    }
    // Each op in a projection chunk updates a distinct agreement `_id`, so
    // unordered bulkWrite avoids serializing 1,024 updates inside the tx.
    if (deliveryOps.length > 0) {
      await supplyAgreementsCollection(db).bulkWrite(deliveryOps, { ordered: false });
    }
  }
  if (txEntries.length > 0)
    await emitTxBulk(db, txEntries, thresholds, {
      turnLengthMinutes: await turnLength(),
      ratesByCurrency,
    });
}

/**
 * Turns between damages notices for the SAME agreement.
 *
 * Damages are a level condition, not an edge: a contract whose volume cap sits
 * above what the plants can achieve is charged every turn until the owner
 * resizes it. Notifying on every charge would put the same line in the inbox
 * daily, per agreement, forever. The `extraction_capacity_bound` precedent only
 * fires on sectors that NEWLY bind, so a cooldown keeps the first charge loud
 * and the reminder periodic.
 */
const DAMAGES_NOTICE_COOLDOWN_TURNS = 12;

/* Notify a player-owned supplier when its contract charged shortfall damages.
 * The penalty settles silently and profit stays healthy, so without this the
 * owner sees flat cash with no signal. NPP/state corps are skipped.
 * Best-effort like other turn notifications. */
async function notifySupplyAgreementDamages(args: {
  db: Db;
  damages: readonly SupplyAgreementDamages[];
  agreements: readonly SettleableSupplyAgreement[];
  lookups: CorporationLookups;
  turn: number;
}): Promise<void> {
  if (args.damages.length === 0) return;
  const ZERO_USER = "000000000000000000000000";
  // Cooldown gate. An agreement with no recorded notice has never been
  // reported and always notifies; after that it waits out the cooldown so a
  // permanently oversized contract does not file a daily inbox item.
  const lastNoticeByAgreement = new Map<string, number>();
  for (const a of args.agreements) {
    if (a.agreementId !== undefined && a.lastDamagesNoticeTurn !== undefined) {
      lastNoticeByAgreement.set(a.agreementId, a.lastDamagesNoticeTurn);
    }
  }
  const notifiedAgreementIds: string[] = [];
  const due = args.damages.filter((d) => {
    if (d.agreementId === undefined) return true;
    const last = lastNoticeByAgreement.get(d.agreementId);
    if (last !== undefined && args.turn - last < DAMAGES_NOTICE_COOLDOWN_TURNS) return false;
    notifiedAgreementIds.push(d.agreementId);
    return true;
  });
  if (due.length === 0) return;
  const notifications = due.flatMap((d) => {
    const supplier = args.lookups.corpById.get(d.supplierCorpId);
    const buyer = args.lookups.corpById.get(d.buyerCorpId);
    const userId = supplier?.userId;
    if (!supplier || !buyer || !userId || userId.toString() === ZERO_USER) return [];
    const paid = Math.round(d.penaltyAnchor);
    const unpaid = Math.round(d.unpaidAnchor);
    return [
      {
        userId,
        type: "corp_supply_agreement_damages" as const,
        title: "Supply contract shortfall damages",
        message:
          `${supplier.name} delivered ${Math.round(d.contractedUnits - d.shortfallUnits)} of ` +
          `${Math.round(d.contractedUnits)} contracted ${d.commodity} units and was charged ` +
          `₳${paid.toLocaleString()} in shortfall damages (paid to ${buyer.name}` +
          (unpaid > 0 ? `, ₳${unpaid.toLocaleString()} unpaid` : "") +
          "). Raise production or renegotiate the contract's volume to stop the bleed.",
        metadata: {
          corporationId: d.supplierCorpId,
          counterpartyCorpId: d.buyerCorpId,
          agreementId: d.agreementId,
          commodity: d.commodity,
          contractedUnits: Math.round(d.contractedUnits),
          producedUnits: d.producedUnits !== undefined ? Math.round(d.producedUnits) : undefined,
          shortfallUnits: Math.round(d.shortfallUnits),
          penaltyAnchor: paid,
          unpaidAnchor: unpaid,
          turn: args.turn,
        },
      },
    ];
  });
  if (notifications.length === 0) return;
  try {
    const { createNotifications } = await import("@/lib/notifications");
    await createNotifications(notifications);
  } catch (err) {
    logger.error("settleSupplyAgreements", "Damage notifications failed", err);
    return;
  }
  // Stamp the cooldown only after the notices actually went out, so a failed
  // send is retried next turn rather than silently starting the cooldown.
  const stampIds = notifiedAgreementIds.filter((id) => ObjectId.isValid(id));
  if (stampIds.length === 0) return;
  try {
    await supplyAgreementsCollection(args.db).updateMany(
      { _id: { $in: stampIds.map((id) => new ObjectId(id)) } },
      { $set: { lastDamagesNoticeTurn: args.turn } }
    );
  } catch (err) {
    logger.error("settleSupplyAgreements", "Damage notice cooldown stamp failed", err);
  }
}
