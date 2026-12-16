import { indexReplayOffers, indexPooledFills, type BinaryFillView } from "./replayOfferIndex";
import { accountPairMayTrade } from "./accountPairRules";
import type { GridDelivery } from "@/lib/electricityNetwork/rules/types";
import { ProducerSupplyPool } from "@/lib/market/producerMarket/supplyPoolRules";
import { bookKey } from "@/lib/market/producerMarket/bookKey";

import { nextAutoAsk } from "@/lib/market/producerMarket/autoAskRules";
import { belowMarketAskFloor } from "@/lib/market/producerMarket/rules/belowMarketFloor";

export const rustBinaryFillViews = new WeakMap<readonly unknown[], BinaryFillView>();

// Prepared markets can omit inactive order slots from their receipt.
export const rustBinaryReceiptOrderIndices = new WeakMap<readonly unknown[], Uint32Array>();

export interface ProducerOffer {
  id: string;
  accountId: string;
  commodity: string;
  book: string;
  units: number;
  unitPrice: number;
  /** Management-account value for own-site deliveries; never a cash price. */
  internalUnitPrice?: number;
  /** A binding delivery ceiling, independent of the asking price. */
  deliverableUnits?: number;
  /** Country the selling site is in; the funded book places supply here. */
  countryId?: string;
  /** State the selling site is in; freight clears against local demand first. */
  stateId?: string;
  /**
   * This site sells to outside buyers before the company's own plants. Own-sites-first skips the offer; whatever outside buyers leave still reaches the own plants free, in the ordinary pass.
   */
  sellOutsideFirst?: true;
}

export interface PurchaseOrder {
  id: string;
  /** Receiving plant for matched site accounting; non-plant purchases omit it. */
  internalAccountingSiteId?: string;
  accountId: string;
  commodity: string;
  book: string;
  units: number;
  maximumUnitPrice: number;
  /** Reserved cash budget for this order, shared with the account's other orders. */
  maximumSpend?: number;
  /** Settle whole household totals for this account and commodity. */
  wholeUnits?: true;
  /** Named supplier reservations compete for the same stock and budget as public purchases. */
  supplierOfferId?: string;
  /** A validated supplier contract fixes the price while sharing the public offer's stock. */
  contractUnitPrice?: number;
  /**
   * A household order for a good bought through a store: it buys at the
   * producer's price and the store's markup is charged on top after clearing.
   */
  storeRouted?: true;
  /** Optional eligible suppliers implement embargoes, routes and local-service scope. */
  eligibleOfferIds?: readonly string[];
  /** Reserved orders precede public orders. Equal priority uses id order unless fairShare is set. */
  priority?: number;
  /** Reservations and their public fallback share one physical purchase target. */
  quantityGroup?: { id: string; maximumUnits: number };
  /** Country the buying site is in; the funded book places demand here. */
  countryId?: string;
  /** State the buying site is in; a freight order takes local sellers first. */
  stateId?: string;
  /**
   * A lower step of a household demand curve. It buys only when a seller asks
   * that little, so it counts as demand only for what it buys.
   */
  demandStep?: number;
  /**
   * Clears after every other order, including deferred buyers and the spill
   * pass, so it can take only what the rest of the market left (the wider
   * economy, wideEconomyRules).
   */
  afterMarket?: boolean;
  /**
   * Offers it may buy from only after every other order and pass has cleared
   * (the wider economy's seller, on its own book): what it still wants, at its
   * own limit. A real seller always sells first.
   */
  fallbackOfferIds?: readonly string[];
  /**
   * Fallback purchases spend only cash the account holds, never input credit,
   * so a company's final purchases from the wider economy can never cut the
   * credit its plants buy real inputs with.
   */
  fallbackCashOnly?: boolean;
  /**
   * Orders sharing a spend group draw on one budget: together they never spend more than `maximumSpend`, at any mix of fill prices. Every order in a group must carry the same limit.
   */
  spendGroup?: { id: string; maximumSpend: number };
  /**
   * Takes offers from sellers in its own `countryId` before the ordinary book
   * pass (gameConfig.producerPublicHomeFirstStage, public buyers). Absent = the
   * order meets the book only when it comes up in id order.
   */
  homeCountryFirst?: boolean;
  /**
   * Shares each price level of the ordinary pass with the other flagged orders
   * of the same priority on the same book, pro rata to what each still wants
   * (always for producer inputs and households; gameConfig.producerPublicFairShareStage for
   * public buyers). Absent = the
   * order takes the level whole when it comes up in id order.
   */
  fairShare?: boolean;
  /**
   * Books of neighbouring states whose leftover supply this order may buy once
   * every order has cleared its own book (one hop, same country). Absent = the
   * order meets only its own book.
   */
  spillBooks?: readonly string[];
  /**
   * Defers a state-tagged freight order's state-first pass until every higher
   * priority tier (e.g. producer inputs at priority 1) has cleared both local
   * and national books, so public and household transit orders cannot starve
   * factory freight inputs during acute shortages.
   */
  stateFirstAfterHigherPriority?: boolean;
}

export interface ProducerTrade {
  dispatchedUnits?: number;
  gridPath?: readonly string[];
  id: string;
  kind: "sale" | "internalTransfer";
  offerId: string;
  orderId: string;
  sellerAccountId: string;
  buyerAccountId: string;
  commodity: string;
  book: string;
  units: number;
  unitPrice: number;
  amount: number;
  /** Country of the selling site, when known: the funded book places supply here. */
  sellerCountry?: string;
  /** Country of the buying site, when known. */
  buyerCountry?: string;
}

/** A compact replay of exact pro-rata fills, with every supplier constraint retained. */
export interface ProducerTradeReceipt {
  turn: number;
  /** Restrictions captured when this receipt was settled. */
  blockedAccountPairs?: readonly (readonly [string, readonly string[]])[];
  pairRestrictionExemptCommodities?: readonly string[];
  offers: readonly ProducerOffer[];
  orders: readonly PurchaseOrder[];
  fills: Array<{
    grid?: GridDelivery & { reservedDispatchedUnits?: number };
    orderId: string;
    kind: "sale" | "internalTransfer";
    unitPrice: number;
    units: number;
    /** Original match capacity held during clearing before the household releases a fraction. */
    reservedUnits?: number;
    /** Set when every seller in the fill is in one country; omitted when a fill spans countries. */
    sellerCountry?: string;
    /** Country of the buying site, when known. */
    buyerCountry?: string;
    /** Set when every seller in the fill is in this state (a state-first freight fill). */
    sellerState?: string;
    /** A home-country-first fill: every seller is in the buyer's `countryId`. */
    homeCountry?: true;
    /** A neighbour-spill fill: every seller is in this other book, not the order's own. */
    spillBook?: string;
    /**
     * Own-sites-first tier of an internal transfer: 0 the buyer's state, 1 the
     * buyer's country outside that state, 2 anywhere else. Absent = all own offers.
     */
    ownTier?: 0 | 1 | 2;
    /** An own-sites-first fill that left out the company's `sellOutsideFirst` offers. */
    skipOutsideFirst?: true;
    /** Exact supplier subset for a route-constrained fair-share leg. */
    supplierOfferIds?: readonly string[];
  }>;
  tradeCount: number;
}

export /**
 * One lookup set per eligibility list. Route lists are shared by every order of
 * a (commodity, buyer country), so building a set per order and per clearing
 * repeated the same work millions of times on an embargo turn.
 */
const eligibleSets = new WeakMap<readonly string[], ReadonlySet<string>>();

export function eligibleSetOf(
  order: Pick<PurchaseOrder, "eligibleOfferIds">
): ReadonlySet<string> | null {
  const list = order.eligibleOfferIds;
  if (!list) return null;
  let set = eligibleSets.get(list);
  if (!set) {
    set = new Set(list);
    eligibleSets.set(list, set);
  }
  return set;
}

/** Own-sites-first distance tier of a seller for a buyer: state, country, anywhere else. */
export function ownTierOf(
  order: Pick<PurchaseOrder, "stateId" | "countryId">,
  offer: Pick<ProducerOffer, "stateId" | "countryId">
): 0 | 1 | 2 {
  if (order.stateId && offer.stateId === order.stateId) return 0;
  if (order.countryId && offer.countryId === order.countryId) return 1;
  return 2;
}

/** Expand supplier-level trades for audits or route and contract accounting without retaining a matrix. */
export function* producerTrades(
  receipt: ProducerTradeReceipt,
  accountId?: string
): Generator<ProducerTrade> {
  yield* replayTrades(receipt, accountId, true);
}

/** A settled trade without its id. */
export type ProducerTradeFlow = Omit<ProducerTrade, "id">;

/** Zero-allocation callback signature for replaying settled trade flows. */
export type ProducerTradeFlowVisitor = (
  kind: "sale" | "internalTransfer",
  offer: ProducerOffer,
  order: PurchaseOrder,
  units: number,
  unitPrice: number,
  amount: number
) => void;

/** Indexed callback signature avoiding per-trade string hashing in hot aggregators. */
export type ProducerTradeFlowIndexedVisitor = (
  isSale: boolean,
  offerIdx: number,
  orderIdx: number,
  units: number,
  unitPrice: number,
  amount: number
) => void;

/**
 * Replays every settled trade flow into `visitor` without allocating per-trade
 * objects or generator frames. Produces the exact same trades in the exact same
 * order as `producerTradeFlows`, for hot turn-settlement aggregators.
 */
export function forEachProducerTradeFlow(
  receipt: ProducerTradeReceipt,
  visitor: ProducerTradeFlowVisitor,
  accountId?: string
): void {
  const offers = receipt.offers;
  const orders = receipt.orders;
  forEachProducerTradeFlowIndexed(
    receipt,
    (isSale, offerIdx, orderIdx, units, unitPrice, amount) => {
      visitor(
        isSale ? "sale" : "internalTransfer",
        offers[offerIdx]!,
        orders[orderIdx]!,
        units,
        unitPrice,
        amount
      );
    },
    accountId
  );
}

/**
 * Same replay as `forEachProducerTradeFlow`, passing integer offer/order
 * indices so callers can accumulate into flat typed arrays with zero string
 * allocations across millions of trades.
 */
export function forEachProducerTradeFlowIndexed(
  receipt: ProducerTradeReceipt,
  visitor: ProducerTradeFlowIndexedVisitor,
  accountId?: string,
  buyerAccountIds?: ReadonlySet<string>,
  contractSuppliersByBuyerCommodity?: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>
): void {
  const fills = receipt.fills;
  const binary = rustBinaryFillViews.get(fills);
  const ordersArr = receipt.orders;
  const orderCount = ordersArr.length;
  // Binary fills already carry the order slot, including remapped prepared orders.
  const orderIdxById = new Map<string, number>();
  const accountIdxById = new Map<string, number>();
  const internAccount = (id: string): number => {
    let idx = accountIdxById.get(id);
    if (idx === undefined) {
      idx = accountIdxById.size;
      accountIdxById.set(id, idx);
    }
    return idx;
  };
  const orderAccountIdx = new Int32Array(orderCount);
  for (let i = 0; i < orderCount; i++) {
    const o = ordersArr[i]!;
    if (!binary) orderIdxById.set(o.id, i);
    orderAccountIdx[i] = internAccount(o.accountId);
  }
  const offers = receipt.offers;
  const offerCount = offers.length;
  const offerIdxById = new Map<string, number>();
  const offerAccountIdx = new Int32Array(offerCount);
  const offerPoolId = new Int32Array(offerCount);
  const offerWeight = new Float64Array(offerCount);
  const offerCountries = new Array<string | undefined>(offerCount);
  const offerBookId = new Int32Array(offerCount);

  const blockedPairs = new Map<string, Set<string>>();
  const restrictedAccounts = new Set<string>();
  if (receipt.blockedAccountPairs) {
    for (let i = 0; i < receipt.blockedAccountPairs.length; i++) {
      const [account, blocked] = receipt.blockedAccountPairs[i]!;
      const set = new Set(blocked);
      blockedPairs.set(account, set);
      if (set.size > 0) restrictedAccounts.add(account);
      for (const other of set) restrictedAccounts.add(other);
    }
  }
  const exemptCommodities = receipt.pairRestrictionExemptCommodities?.length
    ? new Set(receipt.pairRestrictionExemptCommodities)
    : null;

  // Assign integer IDs to books and price pools so the hot fill loop uses flat typed arrays.
  const poolsByBook: Map<number, number>[] = [];
  const bookIdByKey = new Map<string, number>();
  const bookOfferIdxs: number[][] = [];
  const poolWeightArr: number[] = [];
  const poolCorrArr: number[] = [];
  const poolActiveArr: number[] = [];
  const poolAccounts: Set<number>[] = [];

  for (let i = 0; i < offerCount; i++) {
    const offer = offers[i]!;
    offerIdxById.set(offer.id, i);
    offerAccountIdx[i] = internAccount(offer.accountId);
    const openUnits = Math.min(offer.units, offer.deliverableUnits ?? offer.units);
    if (!Number.isFinite(openUnits) || openUnits < 0)
      throw new Error("Invalid producer supply opening");
    offerWeight[i] = openUnits;
    offerCountries[i] = offer.countryId;

    const bKey = `${offer.commodity}\0${offer.book}`;
    let bId = bookIdByKey.get(bKey);
    if (bId === undefined) {
      bId = bookOfferIdxs.length;
      bookIdByKey.set(bKey, bId);
      bookOfferIdxs.push([]);
      poolsByBook.push(new Map());
    }
    offerBookId[i] = bId;
    bookOfferIdxs[bId]!.push(i);

    const pools = poolsByBook[bId]!;
    let pId = pools.get(offer.unitPrice);
    if (pId === undefined) {
      pId = poolWeightArr.length;
      pools.set(offer.unitPrice, pId);
      poolWeightArr.push(0);
      poolCorrArr.push(0);
      poolActiveArr.push(0);
      poolAccounts.push(new Set());
    }
    offerPoolId[i] = pId;
    poolAccounts[pId]!.add(offerAccountIdx[i]!);
    // Kahan summation matching ProducerSupplyPool.addWeight
    const pw = poolWeightArr[pId]!;
    const next = pw + openUnits;
    poolCorrArr[pId] =
      poolCorrArr[pId]! +
      (Math.abs(pw) >= Math.abs(openUnits) ? pw - next + openUnits : openUnits - next + pw);
    poolWeightArr[pId] = next;
    if (openUnits > 0) poolActiveArr[pId] = poolActiveArr[pId]! + 1;
  }
  const contractSupplierIndices = new Map<string, Map<string, Set<number>>>();
  const contractSupplierAccountsByCommodity = new Map<string, Set<string>>();
  if (contractSuppliersByBuyerCommodity) {
    for (const [buyer, byCommodity] of contractSuppliersByBuyerCommodity) {
      const indexed = new Map<string, Set<number>>();
      for (const [commodity, suppliers] of byCommodity) {
        const ids = new Set<number>();
        let supplierAccounts = contractSupplierAccountsByCommodity.get(commodity);
        if (!supplierAccounts) {
          supplierAccounts = new Set();
          contractSupplierAccountsByCommodity.set(commodity, supplierAccounts);
        }
        for (const supplier of suppliers) {
          supplierAccounts.add(supplier);
          const index = accountIdxById.get(supplier);
          if (index !== undefined) ids.add(index);
        }
        indexed.set(commodity, ids);
      }
      contractSupplierIndices.set(buyer, indexed);
    }
  }
  const contractBookIds =
    buyerAccountIds && accountId === undefined && contractSuppliersByBuyerCommodity
      ? new Set<number>()
      : undefined;
  if (contractBookIds) {
    for (let i = 0; i < offerCount; i++) {
      const offer = offers[i]!;
      if (contractSupplierAccountsByCommodity.get(offer.commodity)?.has(offer.accountId))
        contractBookIds.add(offerBookId[i]!);
    }
  }

  const poolCount = poolWeightArr.length;
  const poolWeight = Float64Array.from(poolWeightArr);
  const poolCorr = Float64Array.from(poolCorrArr);
  const poolFactor = new Float64Array(poolCount);
  poolFactor.fill(1);
  const poolSoldPerWeight = new Float64Array(poolCount);
  const poolActive = Int32Array.from(poolActiveArr);

  const lastPooledFill = new Int32Array(poolCount).fill(binary ? -1 : fills.length);
  const setOfferRemaining = (idx: number, units: number, fillIndex: number): void => {
    const pId = offerPoolId[idx]!;
    const factor = poolFactor[pId]!;
    const prior = offerWeight[idx]!;
    const before = prior * factor;
    if (!Number.isFinite(units) || units < 0 || units > before)
      throw new Error("Invalid producer stock withdrawal");
    const nextW = factor > 0 ? units / factor : 0;
    offerWeight[idx] = nextW;
    // Later individual withdrawals still use this weight and the final factor.
    // Only the next pooled withdrawal needs updated compensated totals.
    if (fillIndex > lastPooledFill[pId]) return;
    if (before > 0 && units === 0) poolActive[pId] = poolActive[pId]! - 1;
    if (poolActive[pId]! > 0) {
      let w = poolWeight[pId]!;
      let c = poolCorr[pId]!;
      const negPrior = -prior;
      let s = w + negPrior;
      c += Math.abs(w) >= Math.abs(negPrior) ? w - s + negPrior : negPrior - s + w;
      w = s;
      s = w + nextW;
      c += Math.abs(w) >= Math.abs(nextW) ? w - s + nextW : nextW - s + w;
      poolWeight[pId] = s;
      poolCorr[pId] = c;
    } else {
      poolWeight[pId] = 0;
      poolCorr[pId] = 0;
    }
  };

  const poolTake = (pId: number, requested: number): void => {
    const base = poolWeight[pId]! + poolCorr[pId]!;
    const total = Math.max(0, base) * poolFactor[pId]!;
    if (!(requested > 0) || requested > total + Math.max(1e-9, total * 1e-12))
      throw new Error(
        `Invalid pooled producer withdrawal: requested ${requested} of ${total} (${poolActive[pId]} sellers)`
      );
    const units = Math.min(requested, total);
    if (!(units > 0)) return;
    const perWeight = units / Math.max(0, base);
    const spw = poolSoldPerWeight[pId]! + perWeight;
    poolSoldPerWeight[pId] = spw;
    const f = units === total ? 0 : Math.max(0, 1 - spw);
    poolFactor[pId] = f;
    if (f === 0) poolActive[pId] = 0;
  };

  const { offerBookRank, candidates } = indexReplayOffers(
    offers,
    bookOfferIdxs,
    offerAccountIdx,
    contractBookIds,
    compareId
  );

  const filterAccountIdx = accountId != null ? (accountIdxById.get(accountId) ?? -2) : -1;
  const orderBookIdArr = new Int32Array(orderCount);
  const selectedBuyers = buyerAccountIds
    ? Uint8Array.from(accountIdxById.keys(), (id) => Number(buyerAccountIds.has(id)))
    : undefined;
  const orderRestrictedArr = new Uint8Array(orderCount);
  const orderEligibleMasks: Array<Uint8Array | null | undefined> = new Array(orderCount);
  const orderFallbackSets: Array<Uint8Array | null> = new Array(orderCount);

  // The mask already absorbs duplicate ids. Build it directly from the
  // shared list and reuse it for both kinds of supplier restrictions.
  const eligibility = binary?.eligibility;
  const routes =
    eligibility &&
    eligibility.offerIds.length === offerCount &&
    offers.every((offer, i) => eligibility.offerIds[i] === offer.id)
      ? eligibility
      : undefined;
  const masks = new Map<readonly string[], Uint8Array>();
  const includesOffer = (mask: Uint8Array, idx: number) =>
    (mask[idx >>> 3]! & (1 << (idx & 7))) !== 0;
  const maskOf = (ids: readonly string[]) => {
    let mask = masks.get(ids);
    if (!mask) {
      mask = new Uint8Array(Math.ceil(offerCount / 8));
      const route = routes?.indices.get(ids);
      if (route !== undefined) {
        for (const idx of routes!.lists[route]) {
          // A malformed index must not wrap into an eligible seller during bit conversion.
          if (Number.isInteger(idx) && idx >= 0 && idx < offerCount)
            mask[idx >>> 3]! |= 1 << (idx & 7);
        }
      } else {
        for (const id of ids) {
          const idx = offerIdxById.get(id);
          if (idx !== undefined) mask[idx >>> 3]! |= 1 << (idx & 7);
        }
      }
      masks.set(ids, mask);
    }
    return mask;
  };
  const loadOrderMasks = (i: number): void => {
    if (orderEligibleMasks[i] !== undefined) return;
    const { eligibleOfferIds, fallbackOfferIds } = ordersArr[i]!;
    orderEligibleMasks[i] = eligibleOfferIds ? maskOf(eligibleOfferIds) : null;
    orderFallbackSets[i] = fallbackOfferIds?.length ? maskOf(fallbackOfferIds) : null;
  };
  for (let i = 0; i < orderCount; i++) {
    const o = ordersArr[i]!;
    orderBookIdArr[i] = bookIdByKey.get(`${o.commodity}\0${o.book}`) ?? -1;
    const pairExempt = exemptCommodities ? exemptCommodities.has(o.commodity) : false;
    orderRestrictedArr[i] = !pairExempt && restrictedAccounts.has(o.accountId) ? 1 : 0;
  }

  const seenEpoch = new Int32Array(offerCount);
  let epoch = 0;
  const namedIdxScratch = new Int32Array(offerCount);
  const groupIdxScratch = new Int32Array(offerCount);
  type NamedOffers = { idxs: Int32Array; singleBookId: number; singlePrice: number };
  const namedOfferCache = new Map<readonly string[], NamedOffers>();
  const namedBySlot = new Array<NamedOffers>(binary?.supSetTable.length ?? 0);

  const orderIndices = binary ? rustBinaryReceiptOrderIndices.get(fills) : undefined;
  const resolveBinaryOrderIndex = (rawSlot: number): number => {
    const mapped = orderIndices ? orderIndices[rawSlot]! : rawSlot;
    if (!(mapped < orderCount)) {
      throw new Error(`Missing producer trade order for fill slot ${rawSlot}`);
    }
    return mapped;
  };
  const fillCount = binary ? binary.fillsF64.length / 3 : fills.length;
  if (binary) indexPooledFills(binary, orderIndices, orderBookIdArr, poolsByBook, lastPooledFill);
  const supSetTouchesContractBook =
    contractBookIds && binary
      ? Uint8Array.from(binary.supSetTable, (ids) => {
          for (let k = 0; k < ids.length; k++) {
            const idx = offerIdxById.get(ids[k]!);
            if (idx !== undefined && contractBookIds.has(offerBookId[idx]!)) return 1;
          }
          return 0;
        })
      : undefined;
  // The binary supplier table is a lazy proxy. Resolve each named set
  // once even when many thousands of fills draw on the same sellers.
  const binarySuppliers = new Array<readonly string[]>(binary?.supSetTable.length ?? 0);
  for (let fillIdx = 0; fillIdx < fillCount; fillIdx++) {
    // The binary table already contains the order slot. Keep its scalar
    // values local so repeated fills do not rewrite a receipt object.
    let ordIdx: number | undefined;
    let reserved: number;
    let share: number;
    let fillUnitPrice: number;
    let internal: boolean;
    let isSale: boolean;
    let sellerState: string | undefined;
    let homeCountry: boolean | undefined;
    let spillBook: string | undefined;
    let ownTier: number | undefined;
    let skipOutsideFirst: boolean | undefined;
    let supplierOfferIds: readonly string[] | undefined;
    let supplierSlot = 0xffffffff;
    if (binary) {
      const u = fillIdx * 8;
      const f = fillIdx * 3;
      const words = binary.fillsU32;
      const flags = words[u + 1];
      ordIdx = resolveBinaryOrderIndex(words[u]!);
      const units = binary.fillsF64[f + 1];
      const rawReserved = binary.fillsF64[f + 2];
      reserved = Number.isNaN(rawReserved) ? units : rawReserved;
      if (!Number.isFinite(reserved) || reserved < units)
        throw new Error("Invalid producer trade reservation");
      share = reserved > 0 ? units / reserved : 0;
      internal = (flags & 1) !== 0;
      isSale = !internal;
      fillUnitPrice = binary.fillsF64[f];
      sellerState = words[u + 4] === 0xffffffff ? undefined : binary.states[words[u + 4]];
      homeCountry = (flags & 2) !== 0;
      spillBook = words[u + 5] === 0xffffffff ? undefined : binary.books[words[u + 5]];
      supplierSlot = words[u + 6];
      if (contractBookIds) {
        const book =
          words[u + 5] === 0xffffffff
            ? orderBookIdArr[ordIdx]!
            : (bookIdByKey.get(`${ordersArr[ordIdx]!.commodity}\0${spillBook}`) ?? -1);
        if (
          !contractBookIds.has(book) &&
          (supplierSlot === 0xffffffff || supSetTouchesContractBook![supplierSlot] === 0)
        )
          continue;
      }
      supplierOfferIds =
        supplierSlot === 0xffffffff
          ? undefined
          : (binarySuppliers[supplierSlot] ??= binary.supSetTable[supplierSlot]);
      ownTier = (flags & 8) !== 0 ? (flags >> 4) & 3 : undefined;
      skipOutsideFirst = (flags & 4) !== 0;
    } else {
      const fill = fills[fillIdx]!;
      reserved = fill.reservedUnits ?? fill.units;
      if (!Number.isFinite(reserved) || reserved < fill.units)
        throw new Error("Invalid producer trade reservation");
      share = reserved > 0 ? fill.units / reserved : 0;

      if (fill.grid) {
        const oIdx = offerIdxById.get(fill.grid.offerId);
        if (contractBookIds && oIdx !== undefined && !contractBookIds.has(offerBookId[oIdx]!))
          continue;
        const offer = oIdx !== undefined ? offers[oIdx]! : undefined;
        const ordIdx = orderIdxById.get(fill.orderId);
        if (ordIdx !== undefined) loadOrderMasks(ordIdx);
        const order = ordIdx !== undefined ? ordersArr[ordIdx]! : undefined;
        const orderBookId = ordIdx !== undefined ? orderBookIdArr[ordIdx]! : -1;
        if (
          !offer ||
          !order ||
          offer.commodity !== "energy" ||
          order.commodity !== "energy" ||
          !Number.isFinite(fill.units) ||
          fill.units < 0 ||
          !Number.isFinite(fill.grid.dispatchedUnits) ||
          fill.grid.dispatchedUnits < fill.units - 1e-9 ||
          !Number.isFinite(fill.unitPrice) ||
          fill.unitPrice < 0 ||
          !Number.isFinite(fill.units * fill.unitPrice) ||
          orderBookId !== offerBookId[oIdx!] ||
          (fill.kind === "internalTransfer") !== (order.accountId === offer.accountId) ||
          (fill.kind === "internalTransfer" && fill.unitPrice !== 0) ||
          (order.supplierOfferId != null && order.supplierOfferId !== offer.id) ||
          (orderEligibleMasks[ordIdx!] != null &&
            !includesOffer(orderEligibleMasks[ordIdx!]!, oIdx!))
        )
          throw Error("Invalid electricity receipt");
        const available = offerWeight[oIdx!]! * poolFactor[offerPoolId[oIdx!]!]!;
        const reservedDispatch = fill.grid.reservedDispatchedUnits ?? fill.grid.dispatchedUnits;
        if (
          !Number.isFinite(reservedDispatch) ||
          reservedDispatch < fill.grid.dispatchedUnits ||
          reservedDispatch > available + Math.max(1e-8, available * 1e-10)
        )
          throw Error("Electricity receipt exceeds supply");
        setOfferRemaining(oIdx!, Math.max(0, available - reservedDispatch), fillIdx);
        if (
          fill.units > 0 &&
          (filterAccountIdx < 0 ||
            orderAccountIdx[ordIdx!] === filterAccountIdx ||
            offerAccountIdx[oIdx!] === filterAccountIdx)
        ) {
          visitor(
            fill.kind === "sale",
            oIdx!,
            ordIdx!,
            fill.units,
            fill.unitPrice,
            fill.units * fill.unitPrice
          );
        }
        continue;
      }

      ordIdx = orderIdxById.get(fill.orderId);
      internal = fill.kind === "internalTransfer";
      isSale = fill.kind === "sale";
      fillUnitPrice = fill.unitPrice;
      ({ sellerState, homeCountry, spillBook, ownTier, skipOutsideFirst, supplierOfferIds } = fill);
    }
    if (ordIdx === undefined) throw new Error("Missing producer trade order");
    const order = ordersArr[ordIdx]!;
    const bId = spillBook
      ? (bookIdByKey.get(`${order.commodity}\0${spillBook}`) ?? -1)
      : orderBookIdArr[ordIdx]!;
    if (bId < 0 || (contractBookIds && !contractBookIds.has(bId))) continue;
    loadOrderMasks(ordIdx);

    const eligibleMask = orderEligibleMasks[ordIdx]!;
    const fallback = orderFallbackSets[ordIdx]!;
    const orderAcctIdx = orderAccountIdx[ordIdx]!;
    const selected = !selectedBuyers || selectedBuyers[orderAcctIdx] === 1;
    const orderRestricted = orderRestrictedArr[ordIdx] === 1;
    const atPostedPrice =
      !internal && !spillBook && order.supplierOfferId == null && order.contractUnitPrice == null;
    const canPool =
      !internal &&
      !sellerState &&
      !homeCountry &&
      !spillBook &&
      !supplierOfferIds &&
      !order.eligibleOfferIds &&
      !orderRestricted &&
      !order.supplierOfferId &&
      order.contractUnitPrice == null;

    if (
      buyerAccountIds &&
      (!selected || contractSuppliersByBuyerCommodity) &&
      canPool &&
      atPostedPrice &&
      ownTier == null &&
      !skipOutsideFirst
    ) {
      const poolId = poolsByBook[bId]!.get(fillUnitPrice);
      const accounts = poolId === undefined ? undefined : poolAccounts[poolId];
      let contractSupplierInPool = false;
      if (accounts && contractSuppliersByBuyerCommodity && selected) {
        for (const supplier of contractSupplierIndices.get(order.accountId)?.get(order.commodity) ??
          []) {
          if (accounts.has(supplier)) {
            contractSupplierInPool = true;
            break;
          }
        }
      }
      if (
        poolId !== undefined &&
        accounts &&
        !accounts.has(orderAccountIdx[ordIdx]!) &&
        (!selected || (contractSuppliersByBuyerCommodity !== undefined && !contractSupplierInPool))
      ) {
        const total = Math.max(0, poolWeight[poolId]! + poolCorr[poolId]!) * poolFactor[poolId]!;
        if (total > 0) poolTake(poolId, Math.min(reserved, total));
        continue;
      }
    }

    let candIdxs: Int32Array;
    let candLen: number;
    const hasNamed = supplierOfferIds != null;
    if (hasNamed) {
      const ids = supplierOfferIds!;
      let cached = binary ? namedBySlot[supplierSlot] : namedOfferCache.get(ids);
      if (!cached) {
        epoch++;
        if (epoch === 0x7fffffff) {
          seenEpoch.fill(0);
          epoch = 1;
        }
        let nLen = 0;
        let prevRank = -1;
        let needsSort = false;
        let singleBookId = -1;
        let singlePrice = NaN;
        for (let i = 0; i < ids.length; i++) {
          const idx = offerIdxById.get(ids[i]!);
          if (idx === undefined || seenEpoch[idx] === epoch) continue;
          seenEpoch[idx] = epoch;
          const ob = offerBookId[idx]!;
          const op = offers[idx]!.unitPrice;
          if (nLen === 0) {
            singleBookId = ob;
            singlePrice = op;
          } else {
            if (singleBookId !== ob) singleBookId = -2;
            if (!sameValueZero(singlePrice, op)) singlePrice = NaN;
          }
          const rank = offerBookRank[idx]!;
          if (rank < prevRank) needsSort = true;
          prevRank = rank;
          namedIdxScratch[nLen++] = idx;
        }
        if (needsSort && nLen > 1) {
          for (let i = 1; i < nLen; i++) {
            const cur = namedIdxScratch[i]!;
            const curRank = offerBookRank[cur]!;
            let j = i - 1;
            while (j >= 0 && offerBookRank[namedIdxScratch[j]!]! > curRank) {
              namedIdxScratch[j + 1] = namedIdxScratch[j]!;
              j--;
            }
            namedIdxScratch[j + 1] = cur;
          }
        }
        cached = {
          idxs: namedIdxScratch.slice(0, nLen),
          singleBookId,
          singlePrice,
        };
        if (binary) namedBySlot[supplierSlot] = cached;
        else namedOfferCache.set(ids, cached);
      }
      if (
        cached.singleBookId === bId &&
        (!atPostedPrice || sameValueZero(cached.singlePrice, fillUnitPrice))
      ) {
        candIdxs = cached.idxs;
        candLen = candIdxs.length;
      } else {
        const arr = cached.idxs;
        let nLen = 0;
        for (let i = 0; i < arr.length; i++) {
          const idx = arr[i]!;
          if (offerBookId[idx] !== bId) continue;
          if (atPostedPrice && !sameValueZero(offers[idx]!.unitPrice, fillUnitPrice)) continue;
          namedIdxScratch[nLen++] = idx;
        }
        candIdxs = namedIdxScratch;
        candLen = nLen;
      }
    } else if (order.supplierOfferId && offerIdxById.size === offerCount) {
      // A contract names one offer even when it pays a negotiated price.
      // Keep book membership here and all per-order restrictions below.
      const idx = offerIdxById.get(order.supplierOfferId);
      if (idx === undefined || offerBookId[idx] !== bId) continue;
      namedIdxScratch[0] = idx;
      candIdxs = namedIdxScratch;
      candLen = 1;
    } else {
      candIdxs = candidates(
        bId,
        atPostedPrice ? fillUnitPrice : undefined,
        internal,
        orderAcctIdx,
        !!homeCountry,
        order.countryId,
        sellerState
      );
      candLen = candIdxs.length;
    }

    if (candLen === 0) continue;

    const checkOtherPrice = !atPostedPrice;
    const supplierOfferId = order.supplierOfferId;
    const contractUnitPrice = order.contractUnitPrice;
    const orderAccountId = order.accountId;
    const orderCountryId = order.countryId;

    let groupLen = 0;
    if (
      !internal &&
      !orderRestricted &&
      !supplierOfferId &&
      !sellerState &&
      !spillBook &&
      ownTier == null &&
      !skipOutsideFirst &&
      !checkOtherPrice
    ) {
      if (homeCountry) {
        for (let i = 0; i < candLen; i++) {
          const idx = candIdxs[i]!;
          if (offerAccountIdx[idx] === orderAcctIdx || offerCountries[idx] !== orderCountryId)
            continue;
          if (
            !eligibleMask ||
            includesOffer(eligibleMask, idx) ||
            (fallback && includesOffer(fallback, idx))
          )
            groupIdxScratch[groupLen++] = idx;
        }
      } else if (!eligibleMask) {
        for (let i = 0; i < candLen; i++) {
          const idx = candIdxs[i]!;
          if (offerAccountIdx[idx] !== orderAcctIdx) groupIdxScratch[groupLen++] = idx;
        }
      } else if (!fallback) {
        for (let i = 0; i < candLen; i++) {
          const idx = candIdxs[i]!;
          if (offerAccountIdx[idx] !== orderAcctIdx && includesOffer(eligibleMask, idx)) {
            groupIdxScratch[groupLen++] = idx;
          }
        }
      } else {
        for (let i = 0; i < candLen; i++) {
          const idx = candIdxs[i]!;
          if (
            offerAccountIdx[idx] !== orderAcctIdx &&
            (includesOffer(eligibleMask, idx) || includesOffer(fallback, idx))
          ) {
            groupIdxScratch[groupLen++] = idx;
          }
        }
      }
    } else {
      for (let i = 0; i < candLen; i++) {
        const idx = candIdxs[i]!;
        const offer = offers[idx]!;
        if ((offerAccountIdx[idx] === orderAcctIdx) !== internal) continue;
        if (
          orderRestricted &&
          !accountPairMayTrade(
            blockedPairs,
            orderAccountId,
            offer.accountId,
            contractUnitPrice != null && supplierOfferId === offer.id
          )
        )
          continue;
        if (supplierOfferId && offer.id !== supplierOfferId) continue;
        if (
          eligibleMask &&
          !includesOffer(eligibleMask, idx) &&
          !(fallback && includesOffer(fallback, idx))
        )
          continue;
        if (sellerState && offer.stateId !== sellerState) continue;
        if (homeCountry && offer.countryId !== orderCountryId) continue;
        if (
          spillBook &&
          offer.countryId !== orderCountryId &&
          !(fallback && includesOffer(fallback, idx))
        )
          continue;
        if (ownTier != null && ownTierOf(order, offer) !== ownTier) continue;
        if (skipOutsideFirst && offer.sellOutsideFirst) continue;
        if (
          checkOtherPrice &&
          !internal &&
          (contractUnitPrice ?? offer.unitPrice) !== fillUnitPrice
        )
          continue;
        groupIdxScratch[groupLen++] = idx;
      }
    }

    if (groupLen === 0) continue;

    const pooledId = canPool ? offerPoolId[groupIdxScratch[0]!]! : -1;
    let total: number;
    if (pooledId >= 0) {
      total = Math.max(0, poolWeight[pooledId]! + poolCorr[pooledId]!) * poolFactor[pooledId]!;
    } else {
      total = 0;
      for (let i = 0; i < groupLen; i++) {
        const idx = groupIdxScratch[i]!;
        total += offerWeight[idx]! * poolFactor[offerPoolId[idx]!]!;
      }
    }
    if (!(total > 0)) continue;
    const fillUnits = Math.min(reserved, total);
    if (pooledId >= 0 && (!selected || !(share > 0))) {
      poolTake(pooledId, fillUnits);
      continue;
    }

    const ratio = fillUnits / total;
    const filterVisibleByAccount =
      pooledId >= 0 && filterAccountIdx >= 0 && orderAcctIdx !== filterAccountIdx;
    const checkAcct = filterAccountIdx >= 0 && orderAcctIdx !== filterAccountIdx;
    for (let i = 0; i < groupLen; i++) {
      const idx = groupIdxScratch[i]!;
      if (filterVisibleByAccount && offerAccountIdx[idx] !== filterAccountIdx) continue;
      const available = offerWeight[idx]! * poolFactor[offerPoolId[idx]!]!;
      const units = Math.min(available, ratio * available);
      if (!(units > 0)) continue;
      if (pooledId < 0) setOfferRemaining(idx, Math.max(0, available - units), fillIdx);
      if (!(share > 0) || !selected || (checkAcct && offerAccountIdx[idx] !== filterAccountIdx))
        continue;
      const accepted = units * share;
      visitor(isSale, idx, ordIdx, accepted, fillUnitPrice, accepted * fillUnitPrice);
    }
    if (pooledId >= 0) poolTake(pooledId, fillUnits);
  }
}

/**
 * The same trades as `producerTrades`, without the id string, for turn steps
 * that only total them: building one id per trade was most of the replay's cost.
 */
export function producerTradeFlows(
  receipt: ProducerTradeReceipt,
  accountId?: string
): Generator<ProducerTradeFlow> {
  return replayTrades(receipt, accountId, false);
}

function replayTrades(
  receipt: ProducerTradeReceipt,
  accountId: string | undefined,
  withIds: true
): Generator<ProducerTrade>;
function replayTrades(
  receipt: ProducerTradeReceipt,
  accountId: string | undefined,
  withIds: false
): Generator<ProducerTradeFlow>;
function* replayTrades(
  receipt: ProducerTradeReceipt,
  accountId: string | undefined,
  withIds: boolean
): Generator<ProducerTrade | ProducerTradeFlow> {
  const orders = new Map<string, PurchaseOrder>();
  for (const order of receipt.orders) orders.set(order.id, order);
  const poolByOffer = new Map<string, ProducerSupplyPool>();
  const pools = new Map<string, ProducerSupplyPool>();
  const blockedPairs = new Map(
    receipt.blockedAccountPairs?.map(([id, blocked]) => [id, new Set(blocked)])
  );
  const restrictedAccounts = new Set<string>();
  for (const [account, blocked] of blockedPairs) {
    if (blocked.size) restrictedAccounts.add(account);
    for (const other of blocked) restrictedAccounts.add(other);
  }
  const books = new Map<string, ProducerOffer[]>();
  const offersById = new Map<string, ProducerOffer>();
  for (const offer of receipt.offers) {
    offersById.set(offer.id, offer);
    const key = JSON.stringify([offer.commodity, offer.book, offer.unitPrice]);
    const pool = pools.get(key) ?? new ProducerSupplyPool();
    pool.add(offer.id, Math.min(offer.units, offer.deliverableUnits ?? offer.units));
    pools.set(key, pool);
    poolByOffer.set(offer.id, pool);
    const book = bookKey(offer.commodity, offer.book);
    let rows = books.get(book);
    if (!rows) {
      rows = [];
      books.set(book, rows);
    }
    rows.push(offer);
  }
  const remaining = {
    get: (id: string) => poolByOffer.get(id)!.remaining(id),
    set: (id: string, units: number) => poolByOffer.get(id)!.setRemaining(id, units),
  };
  // The replay asks for one price level at a time: an ordinary order can only
  // take offers posted at the fill's price, so a book-wide filter every fill
  // is quadratic in offers × fills. Bucket each book by posted price once,
  // preserving the book's (price, id) order inside every bucket.
  const priceBuckets = new Map<string, Map<number, ProducerOffer[]>>();
  for (const [key, rows] of books) {
    rows.sort((a, b) => a.unitPrice - b.unitPrice || compareId(a.id, b.id));
    const byPrice = new Map<number, ProducerOffer[]>();
    for (const offer of rows) {
      const bucket = byPrice.get(offer.unitPrice) ?? [];
      bucket.push(offer);
      byPrice.set(offer.unitPrice, bucket);
    }
    priceBuckets.set(key, byPrice);
  }
  // A fill naming its suppliers draws only on them, so it is replayed from
  // those offers in book order instead of filtering the whole price level.
  const bookRank = new Map<ProducerOffer, number>();
  const bookOf = new Map<ProducerOffer, string>();
  for (const [key, rows] of books)
    rows.forEach((offer, rank) => {
      bookRank.set(offer, rank);
      bookOf.set(offer, key);
    });
  const seenSupplierIds = new Set<string>();
  const namedSuppliers = (
    ids: readonly string[],
    book: string,
    unitPrice: number | null
  ): ProducerOffer[] => {
    const named: ProducerOffer[] = [];
    seenSupplierIds.clear();
    for (const id of ids) {
      if (seenSupplierIds.has(id)) continue;
      seenSupplierIds.add(id);
      const offer = offersById.get(id);
      if (!offer || bookOf.get(offer) !== book) continue;
      if (unitPrice != null && !sameValueZero(offer.unitPrice, unitPrice)) continue;
      named.push(offer);
    }
    return named.sort((a, b) => bookRank.get(a)! - bookRank.get(b)!);
  };
  let fillIndex = 0;
  for (const fill of receipt.fills) {
    const index = fillIndex++;
    // Released stock was unavailable to later allocations in this clearing.
    // Replay the original reservation while reporting only the requested side.
    const reserved = fill.reservedUnits ?? fill.units;
    if (!Number.isFinite(reserved) || reserved < fill.units)
      throw new Error("Invalid producer trade reservation");
    const share = reserved > 0 ? fill.units / reserved : 0;
    if (fill.grid) {
      const offer = offersById.get(fill.grid.offerId),
        order = orders.get(fill.orderId);
      if (
        !offer ||
        !order ||
        offer.commodity !== "energy" ||
        order.commodity !== "energy" ||
        !Number.isFinite(fill.units) ||
        fill.units < 0 ||
        !Number.isFinite(fill.grid.dispatchedUnits) ||
        fill.grid.dispatchedUnits < fill.units - 1e-9 ||
        !Number.isFinite(fill.unitPrice) ||
        fill.unitPrice < 0 ||
        !Number.isFinite(fill.units * fill.unitPrice) ||
        bookKey(order.commodity, order.book) !== bookKey(offer.commodity, offer.book) ||
        (fill.kind === "internalTransfer") !== (order.accountId === offer.accountId) ||
        (fill.kind === "internalTransfer" && fill.unitPrice !== 0) ||
        (order.supplierOfferId != null && order.supplierOfferId !== offer.id) ||
        (eligibleSetOf(order) != null && !eligibleSetOf(order)!.has(offer.id))
      )
        throw Error("Invalid electricity receipt");
      const available = remaining.get(offer.id)!;
      const reservedDispatch = fill.grid.reservedDispatchedUnits ?? fill.grid.dispatchedUnits;
      if (
        !Number.isFinite(reservedDispatch) ||
        reservedDispatch < fill.grid.dispatchedUnits ||
        reservedDispatch > available + Math.max(1e-8, available * 1e-10)
      )
        throw Error("Electricity receipt exceeds supply");
      remaining.set(offer.id, Math.max(0, available - reservedDispatch));
      if (
        fill.units > 0 &&
        (!accountId || order.accountId === accountId || offer.accountId === accountId)
      ) {
        const trade: ProducerTradeFlow = {
          kind: fill.kind,
          offerId: offer.id,
          orderId: order.id,
          sellerAccountId: offer.accountId,
          buyerAccountId: order.accountId,
          commodity: order.commodity,
          book: order.book,
          units: fill.units,
          unitPrice: fill.unitPrice,
          amount: fill.units * fill.unitPrice,
          sellerCountry: offer.countryId,
          buyerCountry: order.countryId,
          dispatchedUnits: fill.grid.dispatchedUnits,
          gridPath: fill.grid.path,
        };
        yield withIds
          ? { id: JSON.stringify([receipt.turn, order.id, offer.id, "grid", index]), ...trade }
          : trade;
      }
      continue;
    }
    const order = orders.get(fill.orderId);
    if (!order) throw new Error("Missing producer trade order");
    const eligible = eligibleSetOf(order);
    const suppliers = fill.supplierOfferIds && new Set(fill.supplierOfferIds);
    const internal = fill.kind === "internalTransfer";
    const book = bookKey(order.commodity, fill.spillBook ?? order.book);
    const matchesOrder = (offer: ProducerOffer) =>
      (offer.accountId === order.accountId) === internal &&
      (receipt.pairRestrictionExemptCommodities?.includes(order.commodity) ||
        accountPairMayTrade(
          blockedPairs,
          order.accountId,
          offer.accountId,
          order.contractUnitPrice != null && order.supplierOfferId === offer.id
        )) &&
      (!order.supplierOfferId || offer.id === order.supplierOfferId) &&
      (!suppliers || suppliers.has(offer.id)) &&
      (!eligible || eligible.has(offer.id) || !!order.fallbackOfferIds?.includes(offer.id)) &&
      (!fill.sellerState || offer.stateId === fill.sellerState) &&
      (!fill.homeCountry || offer.countryId === order.countryId) &&
      (!fill.spillBook ||
        offer.countryId === order.countryId ||
        !!order.fallbackOfferIds?.includes(offer.id)) &&
      (fill.ownTier == null || ownTierOf(order, offer) === fill.ownTier) &&
      !(fill.skipOutsideFirst && offer.sellOutsideFirst);
    // Internal transfers and contract/supplier orders ignore the posted price
    // and keep the full-book scan. An ordinary public order takes exactly the
    // offers posted at the fill's price, which the bucket already holds.
    const atPostedPrice =
      !internal &&
      !fill.spillBook &&
      order.supplierOfferId == null &&
      order.contractUnitPrice == null;
    const canPool =
      !internal &&
      !fill.sellerState &&
      !fill.homeCountry &&
      !fill.spillBook &&
      !fill.supplierOfferIds &&
      !order.eligibleOfferIds &&
      (!restrictedAccounts.has(order.accountId) ||
        receipt.pairRestrictionExemptCommodities?.includes(order.commodity)) &&
      !order.supplierOfferId &&
      order.contractUnitPrice == null;
    const named = fill.supplierOfferIds
      ? namedSuppliers(fill.supplierOfferIds, book, atPostedPrice ? fill.unitPrice : null)
      : null;
    const group = atPostedPrice
      ? (named ?? priceBuckets.get(book)?.get(fill.unitPrice) ?? []).filter(matchesOrder)
      : (named ?? books.get(book) ?? []).filter(
          (offer) =>
            matchesOrder(offer) &&
            (internal || (order.contractUnitPrice ?? offer.unitPrice) === fill.unitPrice)
        );
    // A state-first fill draws on one state's offers individually, never on
    // the shared price pool, so its sellers are replayed one by one.
    const pooled = canPool ? poolByOffer.get(group[0]?.id) : undefined;
    const total = pooled?.total ?? group.reduce((sum, offer) => sum + remaining.get(offer.id)!, 0);
    // A replay group can drift from the clearing pass by rounding dust; share what it holds.
    if (!(total > 0)) continue;
    const fillUnits = Math.min(reserved, total);
    if (pooled && !(share > 0)) {
      pooled.take(fillUnits);
      continue;
    }
    const visible =
      pooled && accountId && order.accountId !== accountId
        ? group.filter((offer) => offer.accountId === accountId)
        : group;
    for (const offer of visible) {
      const available = remaining.get(offer.id)!;
      const units = Math.min(available, (fillUnits / total) * available);
      if (!(units > 0)) continue;
      if (!pooled) remaining.set(offer.id, Math.max(0, available - units));
      if (
        !(share > 0) ||
        (accountId && order.accountId !== accountId && offer.accountId !== accountId)
      )
        continue;
      const accepted = units * share;
      const trade: ProducerTradeFlow = {
        kind: fill.kind,
        offerId: offer.id,
        orderId: order.id,
        sellerAccountId: offer.accountId,
        buyerAccountId: order.accountId,
        commodity: order.commodity,
        book: order.book,
        units: accepted,
        unitPrice: fill.unitPrice,
        amount: accepted * fill.unitPrice,
        sellerCountry: offer.countryId,
        buyerCountry: order.countryId,
      };
      yield withIds ? { id: JSON.stringify([receipt.turn, order.id, offer.id]), ...trade } : trade;
    }
    if (pooled) pooled.take(fillUnits);
  }
}

/** Map key equality, which the price buckets use. */
const sameValueZero = (a: number, b: number) => a === b || (a !== a && b !== b);

export function nonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}

export const compareId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type ProducerQuotePolicy =
  | { kind: "manual"; unitPrice: number }
  | { kind: "costPlus"; markup: number }
  | { kind: "automatic"; targetMarkup: number };

export /** Price levels let every candidate use cumulative volumes instead of rescanning the book. */
function priceVolumes(rows: readonly { price: number; units: number }[], alreadySorted = false) {
  const levels = new Map<number, number>();
  for (const row of rows) {
    const price = nonNegative(row.price, "price level");
    levels.set(
      price,
      nonNegative((levels.get(price) ?? 0) + nonNegative(row.units, "level units"), "level volume")
    );
  }
  const prices = [...levels.keys()];
  if (!alreadySorted) prices.sort((a, b) => a - b);
  const before = Array<number>(prices.length + 1).fill(0);
  const after = Array<number>(prices.length + 1).fill(0);
  for (let i = 0; i < prices.length; i++)
    before[i + 1] = nonNegative(before[i] + levels.get(prices[i])!, "cumulative volume");
  for (let i = prices.length - 1; i >= 0; i--)
    after[i] = nonNegative(after[i + 1] + levels.get(prices[i])!, "cumulative volume");
  return {
    prices,
    at: (price: number) => {
      let low = 0,
        high = prices.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (prices[mid] < price) low = mid + 1;
        else high = mid;
      }
      return { cheaper: before[low], tied: levels.get(price) ?? 0, atOrAbove: after[low] };
    },
  };
}

/** Quote policy selects an asking price only; all policies settle identically. */
/** Share of the best expected profit a buyer tie-break may give up for more reachable demand. */
export const ASK_BUYER_TIE_PROFIT_SHARE = 0.01;

export function quoteProducer(input: {
  policy: ProducerQuotePolicy;
  referenceUnitPrice: number;
  /**
   * What buyers actually paid for this commodity in this book last turn. An
   * automatic ask anchors here; absent (no trade) it falls back to the reference.
   */
  clearingUnitPrice?: number;
  /**
   * The slow market price a non-zero posture is measured from
   * (postureAnchorRules). Absent falls back to the clearing price.
   */
  postureAnchorUnitPrice?: number;
  /** This output sold nothing last turn: an automatic ask drops its markup. */
  soldNothingLastTurn?: boolean;
  /** Realized sell-through collapsed last turn: release costFloor so the seller can clear. */
  lowSellThroughLastTurn?: boolean;
  variableUnitCost: number;
  /** External cash input cost for automatic costFloor; absent falls back to variableUnitCost. */
  costFloorUnitCost?: number;
  fixedCost: number;
  offeredUnits: number;
  /**
   * Sell-through memory for an automatic ask (see autoAskRules). When present,
   * the controller owns the price instead of the profit-maximum candidate
   * search, which is how a seller that sold its whole offer can ask for more
   * and how a raise the book rejected is given back. Absent keeps the
   * historical estimator, which cannot raise a price at all.
   */
  autoAsk?: {
    memory: { ask: number; previousAsk: number } | null;
    /** Units the last ask actually sold. */
    soldUnits: number;
    /** Units the last ask offered. */
    offeredUnits: number;
    /** Fractional raise per sell-out step; defaults inside the controller. */
    step?: number;
  };
  demand: readonly { maximumUnitPrice: number; units: number }[];
  competitors: readonly { unitPrice: number; units: number }[];
  /**
   * Buyer tie-break (gameConfig.producerAskBuyerTieStage). Among candidate
   * asks whose expected profit is within ASK_BUYER_TIE_PROFIT_SHARE of the
   * best, take the one the most demand can pay. Absent = off.
   */
  buyerTieBreak?: boolean;
  /**
   * Competitors match (producerAskBuyerTieStage >= 2). The estimate treats every
   * competitor quoted at or above a candidate as matching it, instead of holding
   * its opening quote. Absent = off.
   */
  competitorsMatch?: boolean;
  /** Skip sales estimates when only the asking price is used. */
  priceOnly?: boolean;
  demandSorted?: boolean;
  competitorsSorted?: boolean;
}): {
  unitPrice: number;
  breakEvenUnitPrice: number | null;
  expectedSoldUnits: number;
  expectedProfit: number;
} {
  const reference = nonNegative(input.referenceUnitPrice, "reference price");
  const variable = nonNegative(input.variableUnitCost, "variable unit cost");
  const fixed = nonNegative(input.fixedCost, "fixed cost");
  const units = nonNegative(input.offeredUnits, "offered units");
  const breakEven = units > 0 ? variable + fixed / units : null;
  if (input.priceOnly && input.policy.kind !== "automatic") {
    let unitPrice: number;
    if (input.policy.kind === "manual") {
      unitPrice = nonNegative(input.policy.unitPrice, "manual price");
    } else {
      if (!Number.isFinite(input.policy.markup) || input.policy.markup < -1)
        throw new Error("Invalid target markup");
      unitPrice = (breakEven ?? reference) * (1 + input.policy.markup);
    }
    return { unitPrice, breakEvenUnitPrice: breakEven, expectedSoldUnits: 0, expectedProfit: 0 };
  }
  const demandVolumes = priceVolumes(
    input.demand.map((o) => ({ price: o.maximumUnitPrice, units: o.units })),
    input.demandSorted
  );
  const supplyVolumes = priceVolumes(
    input.competitors.map((o) => ({ price: o.unitPrice, units: o.units })),
    input.competitorsSorted
  );
  const estimate = (price: number) => {
    const demand = demandVolumes.at(price).atOrAbove;
    const supply = supplyVolumes.at(price);
    const cheaper = supply.cheaper;
    // Opening quotes in a short lane sit at the shortage step, above the household
    // ceiling, so each seller read the business bids above that ceiling as its own.
    // On turn 708 every US food plant asked 913.12 against household ceilings of
    // 889.94 and 13k units went unsold. Sellers quoted above a price can match it.
    const tied = units + (input.competitorsMatch ? supply.atOrAbove : supply.tied);
    const sold = tied > 0 ? Math.min(units, (Math.max(0, demand - cheaper) * units) / tied) : 0;
    return {
      unitPrice: price,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: sold,
      expectedProfit: sold * price - variable * units - fixed,
    };
  };
  if (input.policy.kind === "manual")
    return estimate(nonNegative(input.policy.unitPrice, "manual price"));
  const markup = input.policy.kind === "costPlus" ? input.policy.markup : input.policy.targetMarkup;
  if (!Number.isFinite(markup) || markup < -1) throw new Error("Invalid target markup");
  if (input.policy.kind === "costPlus") return estimate((breakEven ?? reference) * (1 + markup));
  // An automatic seller prices off the market, never above what buyers paid last
  // turn plus its markup. The estimate treats every bid as reachable, so a
  // far-away ceiling in a short book looked like the best ask. The reference
  // price alone can sit above the clearing. A plant whose costs exceed the
  // market sells at the market and takes the loss.
  const clearing = input.clearingUnitPrice;
  const market =
    clearing != null && Number.isFinite(clearing) && clearing > 0 ? clearing : reference;
  // A chosen posture is measured from the slow anchor: a discount taken from a
  // clearing it set itself would compound every turn. Automatic sellers still
  // ask the market.
  const postureAnchor = input.postureAnchorUnitPrice;
  const anchor =
    markup !== 0 && postureAnchor != null && Number.isFinite(postureAnchor) && postureAnchor > 0
      ? postureAnchor
      : market;
  // A seller that sold nothing last turn asks no more than the clearing, so an ask
  // stuck above the book steps down instead of repeating.
  const undercut = anchor * (input.soldNothingLastTurn ? Math.min(1, 1 + markup) : 1 + markup);
  const postureFloor = belowMarketAskFloor({
    markup,
    marketUnitPrice: anchor,
    unitCost: breakEven,
  });
  const floorCost =
    input.costFloorUnitCost != null
      ? nonNegative(input.costFloorUnitCost, "cost floor unit cost")
      : variable;
  const costFloor =
    markup >= 0 &&
    reference > 0 &&
    !input.soldNothingLastTurn &&
    !input.lowSellThroughLastTurn &&
    Number.isFinite(floorCost) &&
    floorCost > 0
      ? Math.min(floorCost, reference * 3)
      : 0;
  const minAskFloor = Math.max(postureFloor, costFloor);
  const ceiling = Math.max(undercut, minAskFloor);
  // Sell-through feedback (autoAskRules). With ask memory the controller decides
  // the price: sold out climbs one step, the deadband holds, a shortfall reverts
  // to the previous ask or steps down. Without memory the estimator below still
  // runs. The controller replaces the profit search, so the demand book only
  // bounds the price through the ceiling and the ask moves one step per turn.
  // The loop closes where the caller stores `rememberAutoAsk(memory, decision)`
  // for next turn; nothing stores it yet, so no caller passes `autoAsk`. Note
  // that production.ts applies `markedDownAsk` after this returns, so the posted
  // price can sit below the one chosen here.
  if (input.autoAsk) {
    // Last turn's clearing includes this plant's own sales, so where it sets the
    // price a sell-out raise lifts the clearing and the ceiling with it, and the
    // step cap never binds. Bound the controller by the reference price too.
    const controllerCeiling = reference > 0 ? Math.min(ceiling, reference * (1 + markup)) : ceiling;
    const decided = nextAutoAsk({
      memory: input.autoAsk.memory,
      soldUnits: input.autoAsk.soldUnits,
      offeredUnits: input.autoAsk.offeredUnits,
      ...(input.autoAsk.step != null ? { step: input.autoAsk.step } : {}),
      ceiling: controllerCeiling,
    });
    // The controller reads a non-positive ceiling as unbounded, but here a zero
    // ceiling (no anchor price, or a -100% markup) is a real cap of zero.
    if (decided) return estimate(Math.min(decided.ask, controllerCeiling));
  }
  const positiveFloorOnly = minAskFloor === 0 && ceiling > 0;
  const effectiveFloor = positiveFloorOnly ? Number.MIN_VALUE : minAskFloor;
  if (units === 0 || (positiveFloorOnly && demandVolumes.at(effectiveFloor).atOrAbove === 0)) {
    return {
      unitPrice: ceiling,
      breakEvenUnitPrice: breakEven,
      expectedSoldUnits: 0,
      expectedProfit: 0 - variable * units - fixed,
    };
  }
  const candidates = new Set([reference, anchor, minAskFloor, ceiling]);
  for (const seller of input.competitors)
    candidates.add(nonNegative(seller.unitPrice, "competitor price"));
  for (const order of input.demand)
    candidates.add(nonNegative(order.maximumUnitPrice, "demand limit"));
  const scored = [...candidates]
    .filter((price) => price <= ceiling && price >= effectiveFloor)
    .map(estimate)
    .sort((a, b) => b.expectedProfit - a.expectedProfit || a.unitPrice - b.unitPrice);
  const best = scored[0];
  if (!input.buyerTieBreak || !best) return best;
  // The estimate assumes every competitor holds its opening quote, so a ceiling a
  // hair above a large buyer block looks as good as the block itself. Every seller
  // in the lane then posts it and the block buys nothing: on turn 700 US food sat
  // at 884.36 against household ceilings of 884.26 and 17k units went unsold. A
  // near-equal profit is not worth losing the buyers below it.
  const slack = Math.abs(best.expectedProfit) * ASK_BUYER_TIE_PROFIT_SHARE;
  const reach = (price: number) => demandVolumes.at(price).atOrAbove;
  return scored
    .filter((e) => e.expectedProfit >= best.expectedProfit - slack)
    .sort(
      (a, b) =>
        reach(b.unitPrice) - reach(a.unitPrice) ||
        b.expectedProfit - a.expectedProfit ||
        a.unitPrice - b.unitPrice
    )[0];
}
