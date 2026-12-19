/**
 * Funded-market Group Supply reservations and reconciled settlement summaries.
 *
 * Uses existing `ProducerInputReservation` (`supplierOfferId`, `priority`, and
 * market-ask pricing when `useContractPrice` is false) so TypeScript and the
 * compiled Rust/WASM solver clear identically without ABI changes.
 */
import type {
  ProducerInputReservation,
  ProductionPlan,
} from "@/lib/market/producerMarket/productionPlan";
import {
  inputOrderId,
  inputReservationId,
  outputOfferId,
} from "@/lib/market/producerMarket/productionInputOrders";
import {
  forEachProducerTradeFlowIndexed,
  type ProducerTradeReceipt,
  type ProducerTradeFlowIndexedVisitor,
} from "@/lib/market/producerMarket/producerQuotes";
import { canReceiveGroupSupply, type GroupOperator } from "./participation";
import { clampGroupDiscount, effectiveMemberGroupDiscount } from "./discounts";
import type {
  GroupFundedSupplyBlockedLane,
  GroupFundedSupplyChannels,
  GroupFundedSupplyFlow,
  GroupFundedSupplyMemberSummary,
  GroupFundedSupplySummary,
  GroupReceivingPreference,
  GroupSupplyPolicy,
} from "../managementTypes";

export const OWN_SITE_SAME_STATE_PRIORITY = 2.2;
export const OWN_SITE_SAME_COUNTRY_PRIORITY = 2.1;
export const OWN_SITE_OTHER_COUNTRY_PRIORITY = 2.0;
export const GROUP_SAME_STATE_PRIORITY = 1.6;
export const GROUP_SAME_COUNTRY_PRIORITY = 1.55;
export const GROUP_CROSS_BORDER_PRIORITY = 1.5;

const DEFAULT_MAX_GROUP_SUPPLIERS_PER_INPUT = 6;
const MAX_STORED_FLOWS = 40;
const MAX_STORED_BLOCKED_LANES = 20;

export interface FundedGroupMember extends GroupOperator {
  policy: GroupSupplyPolicy;
  preference?: GroupReceivingPreference;
  blockedTradeIds?: ReadonlySet<string>;
}

export interface FundedGroupReservationMeta {
  rootId: string;
  supplierCorpId: string;
  buyerCorpId: string;
  supplierProducerId?: string;
  buyerProducerId?: string;
  commodity: string;
  channel: "own" | "group";
}

/** Per-commodity group-priority input volume and settled rebate for one buyer sector (per turn). */
export interface FundedGroupSectorInputFlow {
  commodity: string;
  units: number;
  grossAnchor: number;
  rebateAnchor: number;
}

export interface BuildFundedGroupSupplyInput {
  turn: number;
  ownSitesFirst: boolean;
  marketFirstAccounts?: ReadonlySet<string>;
  electricityEnforced?: boolean;
  membersByRootId: ReadonlyMap<string, readonly string[]>;
  rootByCorpId: ReadonlyMap<string, string>;
  members: ReadonlyMap<string, FundedGroupMember>;
  plans: readonly Pick<
    ProductionPlan,
    | "id"
    | "accountId"
    | "stateId"
    | "sellOutsideFirst"
    | "inputs"
    | "outputs"
    | "capacityUnits"
    | "activeFraction"
    | "outputMultiplier"
    | "outputStock"
  >[];
  countryByProducer: ReadonlyMap<string, string>;
  eligibleOffersByOrder?: Readonly<Record<string, readonly string[]>>;
  inputRoutes?: import("@/lib/market/producerMarket/routeRules").InputRoutes;
  maxGroupSuppliersPerInput?: number;
}

export interface BuildFundedGroupSupplyOutput {
  reservations: ProducerInputReservation[];
  reservationMetaByOrderId: Map<string, FundedGroupReservationMeta>;
  blockedLanesByRoot: Map<string, GroupFundedSupplyBlockedLane[]>;
}

interface IndexedGroupOffer {
  offerId: string;
  planId: string;
  accountId: string;
  rootId: string;
  stateId?: string;
  countryId?: string;
  commodity: string;
  book: string;
  sellOutsideFirst: boolean;
  estimatedUnits: number;
  sellerCanSupplyGroup: boolean;
}

function pairBlocked(a: FundedGroupMember | undefined, b: FundedGroupMember | undefined): boolean {
  if (!a || !b) return false;
  return Boolean(a.blockedTradeIds?.has(b.id) || b.blockedTradeIds?.has(a.id));
}

function planOutputStockForLane(
  plan: Pick<ProductionPlan, "outputStock">,
  commodity: string,
  book: string
): number {
  let total = 0;
  for (const row of plan.outputStock) {
    if (row.commodity === commodity && row.book === book && row.units > 0) total += row.units;
  }
  return total;
}

type SupplierIndex = ReturnType<typeof indexSuppliers>;
type GroupSuppliers = { own?: SupplierIndex; sisters: SupplierIndex };

function indexSuppliers(offers: IndexedGroupOffer[]) {
  offers.sort((a, b) => b.estimatedUnits - a.estimatedUnits || a.offerId.localeCompare(b.offerId));
  const byState = new Map<string, IndexedGroupOffer[]>();
  const byCountry = new Map<string, IndexedGroupOffer[]>();
  const add = (
    index: Map<string, IndexedGroupOffer[]>,
    id: string | undefined,
    offer: IndexedGroupOffer
  ) => {
    if (!id) return;
    const rows = index.get(id);
    if (rows) rows.push(offer);
    else index.set(id, [offer]);
  };
  for (const offer of offers) {
    add(byState, offer.stateId, offer);
    add(byCountry, offer.countryId, offer);
  }
  return { offers, byState, byCountry };
}

// Visit each distance tier in capacity order, stopping once the plant has enough suppliers.
function nearbySuppliers(
  index: SupplierIndex,
  state: string | undefined,
  country: string | undefined,
  limit: number,
  own: boolean
) {
  const ranked: { offer: IndexedGroupOffer; priority: number }[] = [];
  if (state)
    for (const offer of index.byState.get(state) ?? []) {
      ranked.push({
        offer,
        priority: own ? OWN_SITE_SAME_STATE_PRIORITY : GROUP_SAME_STATE_PRIORITY,
      });
      if (ranked.length === limit) return ranked;
    }
  if (country)
    for (const offer of index.byCountry.get(country) ?? []) {
      if (state && state === offer.stateId) continue;
      ranked.push({
        offer,
        priority: own ? OWN_SITE_SAME_COUNTRY_PRIORITY : GROUP_SAME_COUNTRY_PRIORITY,
      });
      if (ranked.length === limit) return ranked;
    }
  for (const offer of index.offers) {
    if ((state && state === offer.stateId) || (country && country === offer.countryId)) continue;
    ranked.push({
      offer,
      priority: own ? OWN_SITE_OTHER_COUNTRY_PRIORITY : GROUP_CROSS_BORDER_PRIORITY,
    });
    if (ranked.length === limit) return ranked;
  }
  return ranked.slice(0, limit);
}

export function buildFundedGroupSupplyReservations(
  input: BuildFundedGroupSupplyInput
): BuildFundedGroupSupplyOutput {
  const reservations: ProducerInputReservation[] = [];
  const reservationMetaByOrderId = new Map<string, FundedGroupReservationMeta>();
  const blockedLanesByRoot = new Map<string, GroupFundedSupplyBlockedLane[]>();
  const blockedSeen = new Set<string>();
  const maxSuppliers = input.maxGroupSuppliersPerInput ?? DEFAULT_MAX_GROUP_SUPPLIERS_PER_INPUT;

  if (input.membersByRootId.size === 0 || input.plans.length === 0) {
    return { reservations, reservationMetaByOrderId, blockedLanesByRoot };
  }

  const recordBlocked = (rootId: string, lane: GroupFundedSupplyBlockedLane) => {
    const list = blockedLanesByRoot.get(rootId) ?? [];
    if (list.length >= MAX_STORED_BLOCKED_LANES) return;
    const key = `${rootId}|${lane.supplierId}|${lane.buyerId}|${lane.commodity}|${lane.reason}`;
    if (blockedSeen.has(key)) return;
    blockedSeen.add(key);
    list.push(lane);
    blockedLanesByRoot.set(rootId, list);
  };

  // Index all group-member offers by (rootId, commodity, book) for O(1) lookup.
  const offersByGroupLane = new Map<string, IndexedGroupOffer[]>();
  for (const plan of input.plans) {
    const rootId = input.rootByCorpId.get(plan.accountId);
    if (!rootId) continue;
    const seller = input.members.get(plan.accountId);
    if (!seller || seller.vacant || seller.stateOwned) continue;
    // Formalized NPP subsidiaries and the parent root itself supply group priority;
    // independent human-managed subsidiaries keep full sales autonomy.
    const sellerCanSupplyGroup =
      (seller.operator === "npp" || seller.id === rootId) && !plan.sellOutsideFirst;
    const baseRun = Math.max(0, plan.capacityUnits * plan.activeFraction * plan.outputMultiplier);
    const countryId = input.countryByProducer.get(plan.id);
    for (const out of plan.outputs) {
      const estimatedUnits =
        baseRun * out.unitsPerOutput + planOutputStockForLane(plan, out.commodity, out.book);
      if (!(estimatedUnits > 0)) continue;
      const laneKey = `${rootId}\0${out.commodity}\0${out.book}`;
      const list = offersByGroupLane.get(laneKey) ?? [];
      list.push({
        offerId: outputOfferId(plan.id, out.commodity),
        planId: plan.id,
        accountId: plan.accountId,
        rootId,
        stateId: plan.stateId,
        countryId,
        commodity: out.commodity,
        book: out.book,
        sellOutsideFirst: plan.sellOutsideFirst === true,
        estimatedUnits,
        sellerCanSupplyGroup,
      });
      offersByGroupLane.set(laneKey, list);
    }
  }

  if (offersByGroupLane.size === 0) {
    return { reservations, reservationMetaByOrderId, blockedLanesByRoot };
  }

  const byBuyerLane = new Map<string, Map<readonly string[] | undefined, GroupSuppliers>>();
  const eligibleSets = new WeakMap<readonly string[], Set<string>>();
  const empty: GroupSuppliers = { sisters: indexSuppliers([]) };
  const suppliersFor = (
    groupOffers: IndexedGroupOffer[],
    buyer: FundedGroupMember,
    rootId: string,
    accountId: string,
    commodity: string,
    rawEligible: readonly string[] | undefined
  ): GroupSuppliers => {
    const sisterOffers = groupOffers.filter((o) => o.accountId !== accountId);
    if (sisterOffers.length === 0) return empty;

    if (buyer.policy !== "members") {
      const sample = sisterOffers.find((o) => o.sellerCanSupplyGroup);
      if (sample) {
        recordBlocked(rootId, {
          supplierId: sample.accountId,
          buyerId: buyer.id,
          commodity,
          reason: "policy_independent",
        });
      }
      return empty;
    }

    if (!canReceiveGroupSupply(buyer, buyer.preference, "members", input.turn)) {
      const sample = sisterOffers.find((o) => o.sellerCanSupplyGroup);
      if (sample) {
        recordBlocked(rootId, {
          supplierId: sample.accountId,
          buyerId: buyer.id,
          commodity,
          reason: "buyer_opted_out",
        });
      }
      return empty;
    }

    let eligibleSet = rawEligible && eligibleSets.get(rawEligible);
    if (rawEligible && !eligibleSet) {
      eligibleSet = new Set(rawEligible);
      eligibleSets.set(rawEligible, eligibleSet);
    }
    const sisters: IndexedGroupOffer[] = [];
    for (const offer of sisterOffers) {
      if (!offer.sellerCanSupplyGroup) {
        recordBlocked(rootId, {
          supplierId: offer.accountId,
          buyerId: buyer.id,
          commodity,
          reason: "seller_player_managed",
        });
        continue;
      }
      const seller = input.members.get(offer.accountId);
      if (pairBlocked(buyer, seller)) {
        recordBlocked(rootId, {
          supplierId: offer.accountId,
          buyerId: buyer.id,
          commodity,
          reason: "trade_blocked",
        });
        continue;
      }
      if (eligibleSet && !eligibleSet.has(offer.offerId)) {
        recordBlocked(rootId, {
          supplierId: offer.accountId,
          buyerId: buyer.id,
          commodity,
          reason: "different_book_or_route",
        });
        continue;
      }

      sisters.push(offer);
    }
    if (!sisters.length) return empty;
    const own =
      input.ownSitesFirst && !input.marketFirstAccounts?.has(accountId)
        ? groupOffers.filter(
            (o) =>
              o.accountId === accountId &&
              !o.sellOutsideFirst &&
              (!eligibleSet || eligibleSet.has(o.offerId))
          )
        : [];
    return { own: own.length ? indexSuppliers(own) : undefined, sisters: indexSuppliers(sisters) };
  };

  let seq = 0;
  for (const plan of input.plans) {
    const rootId = input.rootByCorpId.get(plan.accountId);
    if (!rootId) continue;
    const buyer = input.members.get(plan.accountId);
    if (!buyer || buyer.vacant || buyer.stateOwned) continue;
    const buyerCountry = input.countryByProducer.get(plan.id);
    const maxRun = Math.max(
      1,
      plan.capacityUnits * Math.max(1, plan.activeFraction) * Math.max(1, plan.outputMultiplier)
    );

    for (const recipe of plan.inputs) {
      if (input.electricityEnforced && recipe.commodity === "energy") continue;
      if (!(recipe.unitsPerOutput > 0) || !(recipe.maximumUnitPrice > 0)) continue;

      const laneKey = `${rootId}\0${recipe.commodity}\0${recipe.book}`;
      const groupOffers = offersByGroupLane.get(laneKey);
      if (!groupOffers || groupOffers.length === 0) continue;

      const baseOrderId = inputOrderId(plan.id, recipe.commodity);
      const rawEligible =
        input.eligibleOffersByOrder?.[baseOrderId] ??
        input.inputRoutes?.get(plan.id)?.get(recipe.commodity);

      // Eligibility and stock order are shared. Distance, units and price belong to the plant.
      const key = `${laneKey}\0${plan.accountId}`;
      let byRoute = byBuyerLane.get(key);
      if (!byRoute) byBuyerLane.set(key, (byRoute = new Map()));
      let suppliers = byRoute.get(rawEligible);
      if (!suppliers) {
        suppliers = suppliersFor(
          groupOffers,
          buyer,
          rootId,
          plan.accountId,
          recipe.commodity,
          rawEligible
        );
        byRoute.set(rawEligible, suppliers);
      }
      if (!suppliers.sisters.offers.length) continue;
      const capUnits = Math.max(1, Math.ceil(maxRun * recipe.unitsPerOutput));
      const reserve = (index: SupplierIndex, channel: "own" | "group", limit: number) => {
        const own = channel === "own";
        for (const { offer, priority } of nearbySuppliers(
          index,
          plan.stateId,
          buyerCountry,
          limit,
          own
        )) {
          const resId = own ? `grp-own:${++seq}` : `grp:${++seq}`;
          reservations.push({
            id: resId,
            producerId: plan.id,
            commodity: recipe.commodity,
            supplierOfferId: offer.offerId,
            units: Math.min(capUnits, offer.estimatedUnits),
            unitPrice: recipe.maximumUnitPrice,
            priority,
            useContractPrice: false,
          });
          reservationMetaByOrderId.set(inputReservationId(baseOrderId, resId), {
            rootId,
            supplierCorpId: offer.accountId,
            buyerCorpId: buyer.id,
            supplierProducerId: offer.planId,
            buyerProducerId: plan.id,
            commodity: recipe.commodity,
            channel,
          });
        }
      };
      if (suppliers.own) reserve(suppliers.own, "own", suppliers.own.offers.length);
      reserve(suppliers.sisters, "group", maxSuppliers);
    }
  }

  return { reservations, reservationMetaByOrderId, blockedLanesByRoot };
}

function emptyChannels(): GroupFundedSupplyChannels {
  return {
    ownTransferUnits: 0,
    groupPriorityUnits: 0,
    groupOpenMarketUnits: 0,
    externalMarketUnits: 0,
    totalInputUnits: 0,
    groupPriorityValueAnchor: 0,
    groupPriorityRebateAnchor: 0,
    groupPriorityNetValueAnchor: 0,
  };
}

/** Shared reconciliation check: every labelled channel sums to totalInputUnits. */
export function reconcileGroupFundedSupplyChannels(channels: GroupFundedSupplyChannels): number {
  return (
    channels.ownTransferUnits +
    channels.groupPriorityUnits +
    channels.groupOpenMarketUnits +
    channels.externalMarketUnits
  );
}

/** Shared reconciliation check: gross benchmark minus rebate equals net payment. */
export function reconcileGroupFundedSupplyValue(channels: GroupFundedSupplyChannels): number {
  return Math.max(0, channels.groupPriorityValueAnchor - (channels.groupPriorityRebateAnchor ?? 0));
}

export interface FundedGroupRebateTransfer {
  reason: "group_supply_rebate";
  fromAccountId: string;
  toAccountId: string;
  amountAnchor: number;
}

export interface PlanFundedGroupRebatesInput {
  tradeReceipt: ProducerTradeReceipt;
  rootByCorpId: ReadonlyMap<string, string>;
  members: ReadonlyMap<string, FundedGroupMember>;
  discountByRootId: ReadonlyMap<string, number>;
  reservationMetaByOrderId: ReadonlyMap<string, FundedGroupReservationMeta>;
  /** Mutated in place so subsequent closing steps plan from post-rebate balances. */
  closingCash: Map<string, number>;
}

export interface PlanFundedGroupRebatesResult {
  transfers: FundedGroupRebateTransfer[];
  netDeltaByCorp: Map<string, number>;
  settledRebateByFlowKey: Map<string, number>;
  /** Anchor per turn rebated by each seller producer back to group buyers. */
  rebatePaidByProducerId: Map<string, number>;
  /** Anchor per turn refunded to each buyer producer from group sellers. */
  rebateReceivedByProducerId: Map<string, number>;
  /** Per-commodity group-priority deliveries and settled rebates for each buyer producer. */
  groupInputsByProducerId: Map<string, FundedGroupSectorInputFlow[]>;
}

/**
 * Plans equal-and-opposite intra-group rebate transfers on settled
 * `group_priority` deliveries. Public market clearing prices stay untouched;
 * rebates up to 100% (free transfer) apply between formalized NPP subsidiaries
 * and the parent corporation, while non-root player subsidiaries cap at 35%.
 * Every seller's total rebate is bounded by its available closing cash so no
 * closing transfer can overdraw an account.
 */
export function planFundedGroupSupplyRebates(
  input: PlanFundedGroupRebatesInput
): PlanFundedGroupRebatesResult {
  const collector = rebateCollector(input);
  if (input.discountByRootId.size)
    forEachProducerTradeFlowIndexed(input.tradeReceipt, collector.visit);
  return collector.finish();
}

function rebateCollector(input: PlanFundedGroupRebatesInput) {
  const transfers: FundedGroupRebateTransfer[] = [];
  const netDeltaByCorp = new Map<string, number>();
  const settledRebateByFlowKey = new Map<string, number>();
  const rebatePaidByProducerId = new Map<string, number>();
  const rebateReceivedByProducerId = new Map<string, number>();
  const rawGroupInputsByProducer = new Map<string, Map<string, FundedGroupSectorInputFlow>>();

  type PlannedSectorLeg = {
    supplierProducerId?: string;
    buyerProducerId?: string;
    commodity: string;
    planned: number;
  };
  const plannedBySeller = new Map<
    string,
    Map<
      string,
      { buyerId: string; flowKey: string; planned: number; legs: Map<string, PlannedSectorLeg> }
    >
  >();

  const offers = input.tradeReceipt.offers;
  const orders = input.tradeReceipt.orders;
  let lastOrder: number | undefined;
  let reservation: FundedGroupReservationMeta | undefined;
  const visit: ProducerTradeFlowIndexedVisitor = (
    isSale,
    offerIdx,
    orderIdx,
    units,
    _unitPrice,
    amount
  ) => {
    if (!isSale || !(Number.isFinite(units) && units > 0)) return;
    if (!(Number.isFinite(amount) && amount > 0)) return;
    const offer = offers[offerIdx];
    const order = orders[orderIdx];
    if (!offer || !order) return;

    if (orderIdx !== lastOrder) {
      lastOrder = orderIdx;
      reservation = input.reservationMetaByOrderId.get(order.id);
    }
    if (reservation?.channel !== "group") return;

    const sellerId = offer.accountId;
    const buyerId = order.accountId;
    if (sellerId === buyerId) return;

    const buyerRoot = input.rootByCorpId.get(buyerId);
    const sellerRoot = input.rootByCorpId.get(sellerId);
    if (!buyerRoot || sellerRoot !== buyerRoot) return;

    if (reservation.rootId !== buyerRoot) return;

    const buyerProducerId = reservation.buyerProducerId;
    const supplierProducerId = reservation.supplierProducerId;
    if (buyerProducerId) {
      let byCommodity = rawGroupInputsByProducer.get(buyerProducerId);
      if (!byCommodity) {
        byCommodity = new Map();
        rawGroupInputsByProducer.set(buyerProducerId, byCommodity);
      }
      const existing = byCommodity.get(order.commodity);
      if (existing) {
        existing.units += units;
        existing.grossAnchor += amount;
      } else {
        byCommodity.set(order.commodity, {
          commodity: order.commodity,
          units,
          grossAnchor: amount,
          rebateAnchor: 0,
        });
      }
    }

    const rootDiscount = clampGroupDiscount(input.discountByRootId.get(buyerRoot));
    if (!(rootDiscount > 0)) return;

    const seller = input.members.get(sellerId);
    const buyer = input.members.get(buyerId);
    if (!seller || !buyer) return;

    const discount = effectiveMemberGroupDiscount(rootDiscount, buyer);
    if (!(discount > 0)) return;

    const planned = amount * discount;
    if (!(planned > 1e-9)) return;

    const flowKey = `${sellerId}|${buyerId}|${order.commodity}|group_priority`;
    const sellerFlows = plannedBySeller.get(sellerId) ?? new Map();
    const row = sellerFlows.get(flowKey) ?? {
      buyerId,
      flowKey,
      planned: 0,
      legs: new Map<string, PlannedSectorLeg>(),
    };
    row.planned += planned;
    if (supplierProducerId || buyerProducerId) {
      const legKey = `${supplierProducerId ?? ""}|${buyerProducerId ?? ""}|${order.commodity}`;
      const leg = row.legs.get(legKey);
      if (leg) {
        leg.planned += planned;
      } else {
        row.legs.set(legKey, {
          supplierProducerId,
          buyerProducerId,
          commodity: order.commodity,
          planned,
        });
      }
    }
    sellerFlows.set(flowKey, row);
    plannedBySeller.set(sellerId, sellerFlows);
  };
  const finish = () => {
    for (const sellerId of [...plannedBySeller.keys()].sort()) {
      const sellerFlows = plannedBySeller.get(sellerId)!;
      const avail = Math.max(0, input.closingCash.get(sellerId) ?? 0);
      if (!(avail > 1e-9)) continue;

      let totalPlanned = 0;
      for (const row of sellerFlows.values()) totalPlanned += row.planned;
      if (!(totalPlanned > 1e-9)) continue;

      const scale = Math.min(1, avail / totalPlanned);
      const byBuyer = new Map<string, number>();
      let totalSettled = 0;

      for (const flowKey of [...sellerFlows.keys()].sort()) {
        const row = sellerFlows.get(flowKey)!;
        const settled = Math.min(row.planned * scale, Math.max(0, avail - totalSettled));
        if (!(settled > 1e-9)) continue;
        totalSettled += settled;
        settledRebateByFlowKey.set(flowKey, (settledRebateByFlowKey.get(flowKey) ?? 0) + settled);
        byBuyer.set(row.buyerId, (byBuyer.get(row.buyerId) ?? 0) + settled);

        if (row.legs.size > 0 && row.planned > 0) {
          const legKeys = [...row.legs.keys()].sort();
          let allocated = 0;
          for (let i = 0; i < legKeys.length; i++) {
            const leg = row.legs.get(legKeys[i])!;
            const legSettled =
              i === legKeys.length - 1
                ? Math.max(0, settled - allocated)
                : Math.min(settled - allocated, settled * (leg.planned / row.planned));
            if (!(legSettled > 1e-12)) continue;
            allocated += legSettled;
            if (leg.supplierProducerId) {
              rebatePaidByProducerId.set(
                leg.supplierProducerId,
                (rebatePaidByProducerId.get(leg.supplierProducerId) ?? 0) + legSettled
              );
            }
            if (leg.buyerProducerId) {
              rebateReceivedByProducerId.set(
                leg.buyerProducerId,
                (rebateReceivedByProducerId.get(leg.buyerProducerId) ?? 0) + legSettled
              );
              const inputRow = rawGroupInputsByProducer
                .get(leg.buyerProducerId)
                ?.get(leg.commodity);
              if (inputRow) inputRow.rebateAnchor += legSettled;
            }
          }
        }
      }

      if (!(totalSettled > 1e-9)) continue;
      input.closingCash.set(sellerId, Math.max(0, avail - totalSettled));
      netDeltaByCorp.set(sellerId, (netDeltaByCorp.get(sellerId) ?? 0) - totalSettled);

      for (const buyerId of [...byBuyer.keys()].sort()) {
        const amountAnchor = byBuyer.get(buyerId)!;
        if (!(amountAnchor > 1e-9)) continue;
        input.closingCash.set(buyerId, (input.closingCash.get(buyerId) ?? 0) + amountAnchor);
        netDeltaByCorp.set(buyerId, (netDeltaByCorp.get(buyerId) ?? 0) + amountAnchor);
        transfers.push({
          reason: "group_supply_rebate",
          fromAccountId: sellerId,
          toAccountId: buyerId,
          amountAnchor,
        });
      }
    }

    const groupInputsByProducerId = new Map<string, FundedGroupSectorInputFlow[]>();
    for (const [producerId, byCommodity] of rawGroupInputsByProducer) {
      const rows = [...byCommodity.values()].sort((a, b) => a.commodity.localeCompare(b.commodity));
      if (rows.length > 0) groupInputsByProducerId.set(producerId, rows);
    }

    return {
      transfers,
      netDeltaByCorp,
      settledRebateByFlowKey,
      rebatePaidByProducerId,
      rebateReceivedByProducerId,
      groupInputsByProducerId,
    };
  };
  return { visit, finish };
}

export interface SummarizeFundedGroupSupplyInput {
  turn: number;
  tradeReceipt: ProducerTradeReceipt;
  membersByRootId: ReadonlyMap<string, readonly string[]>;
  rootByCorpId: ReadonlyMap<string, string>;
  policyByRootId: ReadonlyMap<string, GroupSupplyPolicy>;
  discountByRootId?: ReadonlyMap<string, number>;
  settledRebateByFlowKey?: ReadonlyMap<string, number>;
  reservationMetaByOrderId: ReadonlyMap<string, FundedGroupReservationMeta>;
  blockedLanesByRoot: ReadonlyMap<string, readonly GroupFundedSupplyBlockedLane[]>;
}

/**
 * Reconciles every settled input trade of every group member into mutually
 * exclusive channels (`ownTransferUnits`, `groupPriorityUnits`,
 * `groupOpenMarketUnits`, `externalMarketUnits`) summing exactly to
 * `totalInputUnits`.
 */
export function summarizeFundedGroupSupply(
  input: SummarizeFundedGroupSupplyInput
): Map<string, GroupFundedSupplySummary> {
  const collector = summaryCollector(input);
  if (collector.active) forEachProducerTradeFlowIndexed(input.tradeReceipt, collector.visit);
  return collector.finish(input.settledRebateByFlowKey);
}

function summaryCollector(
  input: SummarizeFundedGroupSupplyInput,
  onGroupSale?: ProducerTradeFlowIndexedVisitor
) {
  const summaries = new Map<string, GroupFundedSupplySummary>();

  const memberMaps = new Map<string, Map<string, GroupFundedSupplyMemberSummary>>();
  const flowMaps = new Map<string, Map<string, GroupFundedSupplyFlow>>();

  for (const [rootId, memberIds] of input.membersByRootId) {
    if (memberIds.length < 2) continue;
    const byMember = new Map<string, GroupFundedSupplyMemberSummary>();
    for (const memberId of memberIds) {
      byMember.set(memberId, {
        memberId,
        ...emptyChannels(),
        groupSuppliedUnits: 0,
        groupSuppliedValueAnchor: 0,
      });
    }
    memberMaps.set(rootId, byMember);
    flowMaps.set(rootId, new Map());
  }

  const offers = input.tradeReceipt.offers;
  const orders = input.tradeReceipt.orders;

  // Membership stays fixed during receipt replay. Index per offer and
  // reuse the current buyer across the suppliers in a split fill.
  const sellerRoots = offers.map((offer) => input.rootByCorpId.get(offer.accountId));
  let lastOrder: number | undefined;
  let buyerRoot: string | undefined;
  let byMember: Map<string, GroupFundedSupplyMemberSummary> | undefined;
  let buyerRow: GroupFundedSupplyMemberSummary | undefined;
  const visit: ProducerTradeFlowIndexedVisitor = (
    isSale,
    offerIdx,
    orderIdx,
    units,
    _unitPrice,
    amount
  ) => {
    if (!(Number.isFinite(units) && units > 0)) return;
    const offer = offers[offerIdx];
    const order = orders[orderIdx];
    if (!offer || !order) return;

    if (orderIdx !== lastOrder) {
      lastOrder = orderIdx;
      buyerRoot = input.rootByCorpId.get(order.accountId);
      byMember = buyerRoot ? memberMaps.get(buyerRoot) : undefined;
      buyerRow = byMember?.get(order.accountId);
    }
    if (!buyerRoot) return;
    // Membership is fixed during replay. Different roots also rule out
    // own-site sales, so external fills only need the buyer totals.
    if (isSale && sellerRoots[offerIdx] !== buyerRoot) {
      if (buyerRow) {
        buyerRow.externalMarketUnits += units;
        buyerRow.totalInputUnits += units;
      }
      return;
    }
    const buyerId = order.accountId;
    const sellerId = offer.accountId;
    if (!isSale || sellerId === buyerId) {
      if (buyerRow) {
        buyerRow.ownTransferUnits += units;
        buyerRow.totalInputUnits += units;
      }
      return;
    }

    // A group sale can earn a rebate even without a summary row.
    onGroupSale?.(isSale, offerIdx, orderIdx, units, _unitPrice, amount);
    if (!byMember || !buyerRow) return;
    const safeAmount = Number.isFinite(amount) && amount > 0 ? amount : 0;
    const meta = input.reservationMetaByOrderId.get(order.id);
    const isGroupPriority = meta?.channel === "group" && meta.rootId === buyerRoot;
    if (isGroupPriority) {
      buyerRow.groupPriorityUnits += units;
      buyerRow.groupPriorityValueAnchor += safeAmount;
    } else {
      buyerRow.groupOpenMarketUnits += units;
    }
    buyerRow.totalInputUnits += units;

    const sellerRow = byMember.get(sellerId);
    if (sellerRow) {
      sellerRow.groupSuppliedUnits += units;
      sellerRow.groupSuppliedValueAnchor += safeAmount;
    }

    const flows = flowMaps.get(buyerRoot)!;
    const channel: GroupFundedSupplyFlow["channel"] = isGroupPriority
      ? "group_priority"
      : "open_market";
    const flowKey = `${sellerId}|${buyerId}|${order.commodity}|${channel}`;
    const existing = flows.get(flowKey);
    if (existing) {
      existing.units += units;
      existing.valueAnchor += safeAmount;
    } else {
      flows.set(flowKey, {
        supplierId: sellerId,
        buyerId,
        commodity: order.commodity,
        units,
        valueAnchor: safeAmount,
        channel,
      });
    }
  };
  const finish = (rebates?: ReadonlyMap<string, number>) => {
    for (const [rootId, byMember] of memberMaps) {
      const rawFlows = [...(flowMaps.get(rootId)?.values() ?? [])];
      const rebateByBuyer = new Map<string, number>();

      for (const flow of rawFlows) {
        if (flow.channel === "group_priority") {
          const flowKey = `${flow.supplierId}|${flow.buyerId}|${flow.commodity}|group_priority`;
          const rawRebate = rebates?.get(flowKey) ?? 0;
          const rebate = Math.min(
            flow.valueAnchor,
            Math.max(0, Number.isFinite(rawRebate) ? rawRebate : 0)
          );
          const netValue = Math.max(0, flow.valueAnchor - rebate);
          flow.rebateAnchor = rebate;
          flow.netValueAnchor = netValue;
          flow.discountApplied = flow.valueAnchor > 0 ? rebate / flow.valueAnchor : 0;
          rebateByBuyer.set(flow.buyerId, (rebateByBuyer.get(flow.buyerId) ?? 0) + rebate);
        } else {
          flow.rebateAnchor = 0;
          flow.netValueAnchor = flow.valueAnchor;
          flow.discountApplied = 0;
        }
      }

      const totals = emptyChannels();
      const memberRows: GroupFundedSupplyMemberSummary[] = [];
      for (const row of byMember.values()) {
        row.totalInputUnits = reconcileGroupFundedSupplyChannels(row);
        const memberRebate = Math.min(
          row.groupPriorityValueAnchor,
          rebateByBuyer.get(row.memberId) ?? 0
        );
        row.groupPriorityRebateAnchor = memberRebate;
        row.groupPriorityNetValueAnchor = reconcileGroupFundedSupplyValue(row);
        totals.ownTransferUnits += row.ownTransferUnits;
        totals.groupPriorityUnits += row.groupPriorityUnits;
        totals.groupOpenMarketUnits += row.groupOpenMarketUnits;
        totals.externalMarketUnits += row.externalMarketUnits;
        totals.groupPriorityValueAnchor += row.groupPriorityValueAnchor;
        totals.groupPriorityRebateAnchor = (totals.groupPriorityRebateAnchor ?? 0) + memberRebate;
        memberRows.push(row);
      }
      totals.totalInputUnits = reconcileGroupFundedSupplyChannels(totals);
      totals.groupPriorityNetValueAnchor = reconcileGroupFundedSupplyValue(totals);

      const allFlows = rawFlows.sort(
        (a, b) =>
          b.valueAnchor - a.valueAnchor ||
          b.units - a.units ||
          a.supplierId.localeCompare(b.supplierId) ||
          a.buyerId.localeCompare(b.buyerId) ||
          a.commodity.localeCompare(b.commodity)
      );

      summaries.set(rootId, {
        rootId,
        turn: input.turn,
        unit: "per_turn",
        policy: input.policyByRootId.get(rootId) ?? "independent",
        discountRate: clampGroupDiscount(input.discountByRootId?.get(rootId)),
        totals,
        byMember: memberRows,
        flows: allFlows.slice(0, MAX_STORED_FLOWS),
        flowCount: allFlows.length,
        blockedLanes: [...(input.blockedLanesByRoot.get(rootId) ?? [])].slice(
          0,
          MAX_STORED_BLOCKED_LANES
        ),
      });
    }

    return summaries;
  };
  return { visit, finish, active: memberMaps.size > 0 };
}

/** Share the replay but preserve per-trade discounts, cash caps and summary rounding. */
export function prepareGroupSettlement(
  input: PlanFundedGroupRebatesInput &
    Omit<SummarizeFundedGroupSupplyInput, "settledRebateByFlowKey">
) {
  const rebates = rebateCollector(input);
  const summary = summaryCollector(input, rebates.visit);
  return {
    buyers: Array.from(input.membersByRootId.values()).flat(),
    visit: summary.visit,
    finish() {
      const planned = rebates.finish();
      return { planned, summaries: summary.finish(planned.settledRebateByFlowKey) };
    },
  };
}
