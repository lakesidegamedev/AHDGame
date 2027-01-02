/** Turns a cleared producer market into per-producer operating results and closing accounts. */
import type { PlanningInputRow } from "./planningTables";
import type { ProducerEconomyInput } from "./productionTypes";
import type { ProducerOffer, PurchaseOrder } from "./rules";
import type { AskBracket } from "./autoAskRules";
import { buildInputReceipt, needOnlyForRun, type InputReceipt } from "./rules/inputReceipt";
import {
  OFFER_MISS_PRIORITY,
  OFFER_MISS_RANK,
  bestMissReason,
  indexedMissRank,
  unservedByReason,
  type OfferMissReason,
  type UnfilledDemand,
  type UnsoldEligibilitySplit,
} from "./rules/unfilledReasons";
import { eligibleSetOf } from "./producerQuotes";
import { summarizeProducerTradeFlows } from "./tradeFlowSummary";
import { type ProducerPayable, accrueProducerPayable } from "./payablesRules";
import { captiveMarketValue, laneClearingPrices, ownSiteCredit } from "./captiveMarketValueRules";
import { minorInputShortfallCost } from "./makeDoRules";
import { RESILIENT_MINOR_SHORTFALL_PREMIUM } from "./profitabilityRules";
import { deferredBillFraction } from "./salesAdvanceRules";
import { cappedStockUnitCost, writeDownUnits, stockCover } from "./stockCoverRules";
import { boundedClosingStock } from "./rules/coProductStockCap";
import { nextProbeFailures, probePaidForItself } from "./restartProbeRules";
import { decisionProfit } from "./internalTransferPricingRules";
import { payablesNotShrinkingSince } from "./producerCreditRules";
import {
  type ProductionPlan,
  type PurchasedStock,
  type ProducerOperatingResult,
  finite,
  recentSoldOf,
  idleUpkeep,
  type RunCutReason,
  type PriceFloorBasis,
} from "./productionPlan";
import type { ProducerMarketResult } from "@/lib/market/producerMarket/rules";
import { reconcileProducerCash, type ProducerCashChanges } from "./cashChangesRules";

import { productionMaintenance } from "./rules/overproductionMaintenance";

export interface ProducerOperatingPayment {
  labour: number;
  operating: number;
  arrears: number;
  eligibleUpkeep?: number;
}

/** Fills the operating results for each producer and returns the closing accounts. */
export function buildProducerOperatingResults({
  market,
  offerResults,
  outputOfferTemplates,
  input,
  postedOffers,
  askBrackets,
  priceFloors,
  plans,
  internalAccountingAccounts,
  physicalMaximum,
  storeResale,
  planPlanningInputs,
  payments,
  salesAdvance,
  clearingBudgets,
  plannedById,
  minorByPlan,
  closingPayables,
  carryLoss,
  oldBillsPaidByProducer,
  oldBillsRemainingByProducer,
  probeShare,
  results,
  proposedById,
  billedRunShare,
  shareOf,
  inputReserve,
  funding,
  creditAccounts,
  heldForPayables,
  originalCash,
  orderResults,
  resultsBySlot,
  buyersBySlot,
  buyerById,
  cashChanges,
  protectedAdvances,
}: {
  market: ProducerMarketResult;
  offerResults?: ReadonlyMap<string, ProducerMarketResult["offers"][number]>;
  outputOfferTemplates: readonly { posted: ProducerOffer }[];
  input: ProducerEconomyInput;
  postedOffers: Map<string, ProducerOffer>;
  /** Ask bracket each automatic offer was posted under (autoAskRules); stored on the receipt. */
  askBrackets?: ReadonlyMap<string, AskBracket>;
  /** The owner's lowest price on each offer that has one; stored on the receipt so the panel can show it. */
  priceFloors?: ReadonlyMap<string, PriceFloorBasis>;
  plans: ProductionPlan[];
  internalAccountingAccounts: Set<string>;
  physicalMaximum: Map<string, number>;
  storeResale: ReadonlyMap<string, number>;
  planPlanningInputs: readonly (readonly PlanningInputRow[])[];
  payments: Map<string, ProducerOperatingPayment>;
  salesAdvance: Map<string, number>;
  clearingBudgets: ReadonlyMap<string, number>;
  plannedById: Map<string, number>;
  minorByPlan: Map<string, boolean[]>;
  closingPayables: Map<string, ProducerPayable>;
  carryLoss: (commodity: string) => number;
  oldBillsPaidByProducer: Map<string, number>;
  oldBillsRemainingByProducer: Map<string, number>;
  probeShare: Map<string, number>;
  results: ProducerOperatingResult[];
  proposedById: Map<string, number>;
  billedRunShare: Map<string, number>;
  shareOf: (p: ProductionPlan) => number;
  inputReserve: Map<string, number>;
  funding: Map<string, number>;
  creditAccounts: Set<string>;
  heldForPayables: Map<string, number>;
  originalCash: Map<string, number>;
  protectedAdvances: ReadonlyMap<string, number>;
  orderResults: {
    get(id: string, receiptIndex?: number): ProducerMarketResult["orders"][number] | undefined;
  };
  resultsBySlot?: readonly (ProducerMarketResult["orders"][number] | undefined)[];
  buyersBySlot?: readonly (PurchaseOrder | undefined)[];
  buyerById: Pick<ReadonlyMap<string, PurchaseOrder>, "get">;
  cashChanges: ProducerCashChanges;
}) {
  let offersById: ReadonlyMap<string, ProducerMarketResult["offers"][number]>;
  if (offerResults) {
    offersById = offerResults;
  } else {
    const map = new Map<string, ProducerMarketResult["offers"][number]>();
    for (let i = 0; i < market.offers.length; i++) {
      const offer = market.offers[i];
      map.set(offer.id, offer);
    }
    offersById = map;
  }
  const ordersById = orderResults;
  // Packed slots precede sorting and template filtering. A rebuild or
  // spillover can change positions, so confirm the id before using a slot.
  const slots = resultsBySlot ?? market.orders;
  const inputResult = (row: PlanningInputRow, offset: number) => {
    const id = row.orderIds[offset];
    const index = row.orderIndexData[row.orderIndexOffset + offset];
    const result = index >= 0 ? slots[index] : undefined;
    return result?.id === id ? result : ordersById.get(id);
  };
  // Own-site deliveries at market value, for plans that opt in (never Free or priced companies).
  let captiveValue: ReturnType<typeof captiveMarketValue> | null = null;
  if (input.captiveMarketValue) {
    const valuedAccounts = new Set<string>();
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i];
      if (p.ownSiteMarketValue && !internalAccountingAccounts.has(p.accountId)) {
        valuedAccounts.add(p.accountId);
      }
    }
    captiveValue = captiveMarketValue({
      deliveries: market.internalDeliveries ?? [],
      offers: postedOffers,
      clearingByLane: laneClearingPrices(market.prices),
      valuedAccounts,
    });
  }
  // Same prices, valuation only, for accounts that book no entries of their own.
  const valuationValue = input.ownSiteValuationCredit
    ? ownSiteCredit({
        deliveries: market.internalDeliveries ?? [],
        offers: postedOffers,
        prices: market.prices,
        plans,
        pricedAccounts: internalAccountingAccounts,
        marketValueBooked: input.captiveMarketValue === true,
      })
    : null;
  // Unsold supply per book and ask, read back to name the input that cut a run.
  const bookKeyCache = new Map<string, Map<string, string>>();
  const bookKeyOf = (commodity: string, book: string): string => {
    let byBook = bookKeyCache.get(commodity);
    if (!byBook) bookKeyCache.set(commodity, (byBook = new Map()));
    let key = byBook.get(book);
    if (key === undefined) byBook.set(book, (key = `${commodity}\0${book}`));
    return key;
  };
  type UnsoldRow = { id: string; unitPrice: number; units: number };
  type UnsoldBookIndex = {
    rows: UnsoldRow[];
    prefixUnits: Float64Array;
    totalUnits: number;
  };
  const unsoldRawByBook = new Map<string, UnsoldRow[]>();
  const booksWithOffers = new Set<string>();
  for (let i = 0; i < market.tradeReceipt.offers.length; i++) {
    const offer = market.tradeReceipt.offers[i];
    const settled = offersById.get(offer.id);
    const key = bookKeyOf(offer.commodity, offer.book);
    booksWithOffers.add(key);
    const units = settled ? settled.offeredUnits - settled.deliveredUnits : 0;
    if (!(units > 0)) continue;
    let rows = unsoldRawByBook.get(key);
    if (!rows) {
      rows = [];
      unsoldRawByBook.set(key, rows);
    }
    rows.push({ id: offer.id, unitPrice: offer.unitPrice, units });
  }
  const unsoldIndexByBook = new Map<string, UnsoldBookIndex>();
  const getUnsoldIndex = (bookKey: string): UnsoldBookIndex | null => {
    const cached = unsoldIndexByBook.get(bookKey);
    if (cached) return cached;
    const rows = unsoldRawByBook.get(bookKey);
    if (!rows || rows.length === 0) return null;
    rows.sort((a, b) => a.unitPrice - b.unitPrice);
    const prefixUnits = new Float64Array(rows.length + 1);
    let acc = 0;
    for (let i = 0; i < rows.length; i++) {
      acc += rows[i].units;
      prefixUnits[i + 1] = acc;
    }
    const idx: UnsoldBookIndex = { rows, prefixUnits, totalUnits: acc };
    unsoldIndexByBook.set(bookKey, idx);
    return idx;
  };
  const unsoldWithinLimit = (idx: UnsoldBookIndex, maxPrice: number): number => {
    const { rows, prefixUnits } = idx;
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].unitPrice <= maxPrice) lo = mid + 1;
      else hi = mid;
    }
    return prefixUnits[lo];
  };
  const unsoldByEligibility = new Map<
    string,
    Map<ReadonlySet<string> | null, UnsoldEligibilitySplit>
  >();
  // What buyers still wanted at close, per book, read only when a short plant or
  // an unsold product needs a reason. Spend left is the order's own cap and the
  // account's remaining clearing budget (excluding same-turn sales revenue that
  // cannot fund clearing purchases), so a cash-exhausted buyer reads as one.
  const closingFunds = new Map<string, number>();
  for (const account of market.accounts) closingFunds.set(account.id, account.cash);
  const demandOf = (
    order: PurchaseOrder,
    result: ProducerMarketResult["orders"][number] | undefined
  ): UnfilledDemand | null => {
    const missingUnits = result ? result.requestedUnits - result.deliveredUnits : 0;
    if (!(missingUnits > 1e-9 * Math.max(1, order.units))) return null;
    const funds = clearingBudgets.get(order.accountId) ?? 0;
    const cap =
      order.maximumSpend != null ? Math.max(0, order.maximumSpend - (result?.cost ?? 0)) : Infinity;
    const spendLeft = Math.min(cap, funds);
    const eligible = eligibleSetOf(order);
    return order.supplierOfferId
      ? {
          missingUnits,
          maximumUnitPrice: order.maximumUnitPrice,
          eligible,
          supplierOfferId: order.supplierOfferId,
          spendLeft,
        }
      : {
          missingUnits,
          maximumUnitPrice: order.maximumUnitPrice,
          eligible,
          spendLeft,
        };
  };
  // Indexed unfilled demands per book: grouped by shared eligible-set reference
  // and pre-sorted on maximumUnitPrice + effective budget ceiling so unservedByReason
  // runs in O(G log D) per unsold offer instead of scanning every order linearly.
  type SortedPrefix = {
    keys: Float64Array;
    prefixUnits: Float64Array;
    totalUnits: number;
  };
  type DemandBucket = {
    eligible: ReadonlySet<string> | null;
    byMaxPrice: SortedPrefix;
    byEffectiveMax: SortedPrefix;
  };
  type BookDemandIndex = {
    buckets: DemandBucket[];
    namedByOffer: Map<string, UnfilledDemand[]>;
  };
  const buildSortedPrefix = (prices: Float64Array, demands: UnfilledDemand[]): SortedPrefix => {
    const n = prices.length;
    const indices = new Array<number>(n);
    for (let i = 0; i < n; i++) indices[i] = i;
    indices.sort((a, b) => prices[a] - prices[b]);
    const keys = new Float64Array(indices.length);
    const prefixUnits = new Float64Array(indices.length + 1);
    let acc = 0;
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i];
      keys[i] = prices[index];
      acc += demands[index].missingUnits;
      prefixUnits[i + 1] = acc;
    }
    return { keys, prefixUnits, totalUnits: acc };
  };
  const sumStrictlyBelow = (sp: SortedPrefix, p: number): number => {
    const { keys, prefixUnits } = sp;
    let lo = 0;
    let hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (keys[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    return prefixUnits[lo];
  };
  const sumAtLeast = (sp: SortedPrefix, p: number): number =>
    sp.totalUnits - sumStrictlyBelow(sp, p);
  let ordersByBook: Map<string, number[]> | undefined;
  const demandIndexByBook = new Map<string, BookDemandIndex>();
  const ensureDemandIndex = (key: string): BookDemandIndex => {
    const cached = demandIndexByBook.get(key);
    if (cached) return cached;
    if (!ordersByBook) {
      ordersByBook = new Map();
      const unsoldBooks = new Set<string>();
      for (const { posted } of outputOfferTemplates) {
        const sold = offersById.get(posted.id);
        if (sold && sold.offeredUnits - sold.deliveredUnits > 1e-9 * Math.max(1, sold.offeredUnits))
          unsoldBooks.add(bookKeyOf(posted.commodity, posted.book));
      }
      for (let i = 0; i < market.tradeReceipt.orders.length; i++) {
        const order = market.tradeReceipt.orders[i];
        const slot = slots[i];
        const res = slot?.id === order.id ? slot : ordersById.get(order.id, i);
        const missingUnits = res ? res.requestedUnits - res.deliveredUnits : 0;
        if (!(missingUnits > 1e-9 * Math.max(1, order.units))) continue;
        const book = bookKeyOf(order.commodity, order.book);
        if (!unsoldBooks.has(book)) continue;
        const rows = ordersByBook.get(book);
        if (rows) rows.push(i);
        else ordersByBook.set(book, [i]);
      }
    }
    const byElig = new Map<ReadonlySet<string> | null, UnfilledDemand[]>();
    const namedByOffer = new Map<string, UnfilledDemand[]>();
    const bookOrderIndices = ordersByBook.get(key);
    if (bookOrderIndices) {
      for (let idx = 0; idx < bookOrderIndices.length; idx++) {
        const i = bookOrderIndices[idx];
        const order = market.tradeReceipt.orders[i];
        const slot = slots[i];
        const res = slot?.id === order.id ? slot : ordersById.get(order.id, i);
        const demand = demandOf(order, res);
        if (!demand) continue;
        if (demand.supplierOfferId) {
          const list = namedByOffer.get(demand.supplierOfferId);
          if (list) list.push(demand);
          else namedByOffer.set(demand.supplierOfferId, [demand]);
        } else {
          const list = byElig.get(demand.eligible);
          if (list) list.push(demand);
          else byElig.set(demand.eligible, [demand]);
        }
      }
    }
    const buckets: DemandBucket[] = [];
    const budgetFactor = 1 - 1e-9;
    for (const [eligible, list] of byElig) {
      const maxPrices = new Float64Array(list.length);
      const effectivePrices = new Float64Array(list.length);
      for (let i = 0; i < list.length; i++) {
        const d = list[i];
        maxPrices[i] = d.maximumUnitPrice;
        const budgetCeiling =
          d.spendLeft === Infinity ? Infinity : d.spendLeft / (d.missingUnits * budgetFactor);
        effectivePrices[i] =
          budgetCeiling < d.maximumUnitPrice ? budgetCeiling : d.maximumUnitPrice;
      }
      buckets.push({
        eligible,
        byMaxPrice: buildSortedPrefix(maxPrices, list),
        byEffectiveMax: buildSortedPrefix(effectivePrices, list),
      });
    }
    const book = { buckets, namedByOffer };
    demandIndexByBook.set(key, book);
    return book;
  };
  const indexedUnservedByReason = (
    bookKey: string,
    offer: { id: string; unitPrice: number }
  ): Partial<Record<OfferMissReason, number>> => {
    const book = ensureDemandIndex(bookKey);
    let priceAbove = 0;
    let notEligible = 0;
    let buyerBudget = 0;
    let notDelivered = 0;
    const p = offer.unitPrice;
    for (let i = 0; i < book.buckets.length; i++) {
      const b = book.buckets[i];
      const total = b.byMaxPrice.totalUnits;
      const above = sumStrictlyBelow(b.byMaxPrice, p);
      priceAbove += above;
      if (b.eligible && !b.eligible.has(offer.id)) {
        notEligible += total - above;
      } else {
        const nd = sumAtLeast(b.byEffectiveMax, p);
        notDelivered += nd;
        const bb = total - above - nd;
        if (bb > 0) buyerBudget += bb;
      }
    }
    const named = book.namedByOffer.get(offer.id);
    if (named) {
      const namedReasons = unservedByReason(named, offer);
      priceAbove += namedReasons.price_above_limit ?? 0;
      notEligible += namedReasons.not_eligible ?? 0;
      buyerBudget += namedReasons.buyer_budget ?? 0;
      notDelivered += namedReasons.not_delivered ?? 0;
    }
    const out: Partial<Record<OfferMissReason, number>> = {};
    if (priceAbove > 0) out.price_above_limit = priceAbove;
    if (notEligible > 0) out.not_eligible = notEligible;
    if (buyerBudget > 0) out.buyer_budget = buyerBudget;
    if (notDelivered > 0) out.not_delivered = notDelivered;
    return out;
  };
  // Only the active result and its matching original bid can share a
  // solver slot. A rebuild may have moved either one.
  const inputBuyer = (row: PlanningInputRow, offset: number) => {
    const id = row.orderIds[offset];
    const index = row.orderIndexData[row.orderIndexOffset + offset];
    const buyer = buyersBySlot?.[index];
    return buyer?.id === id && slots[index]?.id === id ? buyer : buyerById.get(id);
  };
  const plantDemands = (row: PlanningInputRow): UnfilledDemand[] => {
    const demands: UnfilledDemand[] = [];
    for (let i = 0; i < row.orderIds.length; i++) {
      const order = inputBuyer(row, i);
      const demand = order ? demandOf(order, inputResult(row, i)) : null;
      if (demand) demands.push(demand);
    }
    return demands;
  };
  /** Buyers' unfilled units by why this product's ask missed them; only when some stayed unsold. */
  const unservedOf = (
    offerId: string,
    commodity: string,
    book: string,
    sold: { offeredUnits: number; deliveredUnits: number }
  ): Partial<Record<OfferMissReason, number>> | undefined => {
    if (!(sold.offeredUnits - sold.deliveredUnits > 1e-9 * Math.max(1, sold.offeredUnits)))
      return undefined;
    const ask = postedOffers.get(offerId)?.unitPrice;
    if (ask == null) return undefined;
    const unservedBy = indexedUnservedByReason(bookKeyOf(commodity, book), {
      id: offerId,
      unitPrice: ask,
    });
    return Object.keys(unservedBy).length > 0 ? unservedBy : undefined;
  };
  // Outside sales of each offer by buyer kind, computed once and shared via WeakMap.
  let soldToByOffer: Map<string, Record<string, number>> | null = null;
  const soldToOf = (offerId: string): Record<string, number> | undefined => {
    if (!soldToByOffer) {
      soldToByOffer = summarizeProducerTradeFlows(market.tradeReceipt).soldToByOffer;
    }
    return soldToByOffer.get(offerId);
  };
  const inputRunMaximum = (p: ProductionPlan): number => {
    const maximum = physicalMaximum.get(p.id)!;
    return Math.min(maximum, storeResale.get(p.id) ?? maximum);
  };
  type InputStock = ReadonlyMap<string, PurchasedStock>;
  const inputReceiptsOf = (
    p: ProductionPlan,
    minor: boolean[],
    stocks: InputStock,
    orders: readonly PlanningInputRow[],
    maximum: number,
    produced: number,
    inputCut: boolean,
    boughtUnitsArr: Float64Array,
    ownSiteUnitsArr: Float64Array
  ) => {
    let binding: string | undefined;
    let bindingRecipe: ProductionPlan["inputs"][number] | undefined;
    let lowest = 1 - 1e-9;
    const receipts: InputReceipt[] = [];
    // Inputs whose orders all filled with enough left on sale for the full run,
    // and what the run it made used of each.
    const filledNeeds: Array<{ receipt: InputReceipt; runUnits: number }> = [];
    for (let k = 0; k < p.inputs.length; k++) {
      const recipe = p.inputs[k];
      const need = maximum * recipe.unitsPerOutput;
      if (minor[k] || !(need > 0)) continue;
      const stockUnits = stocks.get(recipe.commodity)?.units ?? 0;
      const boughtUnits = boughtUnitsArr[k];
      const ownSiteUnits = ownSiteUnitsArr[k];
      const short = need - stockUnits - boughtUnits > 1e-9 * Math.max(1, need);
      let unsoldWithinLimitUnits = 0;
      let unsoldAboveLimitUnits = 0;
      let recorded: { nearestMiss: OfferMissReason | null; bookHadOffers: boolean } | undefined;
      let ordersFilled = false;
      if (short || inputCut) {
        const bookId = bookKeyOf(recipe.commodity, recipe.book);
        const unsoldIdx = getUnsoldIndex(bookId);
        const spare = unsoldIdx ? unsoldWithinLimit(unsoldIdx, recipe.maximumUnitPrice) : 0;
        // A tiny input can bind a cut run even below the receipt's absolute
        // shortfall threshold. Compare coverage independently, in recipe order.
        if (inputCut) {
          const cover = (stockUnits + boughtUnits + spare) / need;
          if (cover < lowest) {
            lowest = cover;
            binding = recipe.commodity;
            bindingRecipe = recipe;
          }
        }
        if (short) {
          unsoldWithinLimitUnits = spare;
          if (unsoldIdx) unsoldAboveLimitUnits = Math.max(0, unsoldIdx.totalUnits - spare);
          const demands = plantDemands(orders[k]);
          if (inputCut && demands.length === 0) {
            ordersFilled = stockUnits + boughtUnits + spare >= need;
            // All it ordered arrived, so scraps left on sale are no delivery failure.
            if (!ordersFilled) unsoldWithinLimitUnits = 0;
          }
          // Only a plant whose own orders went unfilled can name a specific
          // reason; a gap from stock alone keeps the inference above.
          if (demands.length > 0) {
            let nearest = OFFER_MISS_PRIORITY.length;
            if (unsoldIdx) {
              const dust = 1e-9 * Math.max(1, need);
              if (demands.length === 1 && !demands[0].supplierOfferId) {
                let bySet = unsoldByEligibility.get(bookId);
                if (!bySet) {
                  bySet = new Map();
                  unsoldByEligibility.set(bookId, bySet);
                }
                nearest = indexedMissRank(
                  unsoldIdx.rows,
                  demands[0],
                  recipe.maximumUnitPrice,
                  dust,
                  bySet
                );
              } else {
                const rows = unsoldIdx.rows;
                for (let ri = 0; ri < rows.length; ri++) {
                  const row = rows[ri];
                  if (row.unitPrice > recipe.maximumUnitPrice) {
                    nearest = Math.min(nearest, OFFER_MISS_RANK.price_above_limit);
                    break;
                  }
                  if (row.units <= dust) continue;
                  const reason = bestMissReason(demands, row);
                  if (reason) {
                    const idx = OFFER_MISS_RANK[reason];
                    if (idx < nearest) {
                      nearest = idx;
                      if (nearest === 0) break;
                    }
                  }
                }
              }
            }
            recorded = {
              nearestMiss:
                nearest < OFFER_MISS_PRIORITY.length ? OFFER_MISS_PRIORITY[nearest] : null,
              bookHadOffers: booksWithOffers.has(bookId),
            };
          }
        }
      }
      const receipt = buildInputReceipt({
        commodity: recipe.commodity,
        neededUnits: need,
        stockUnits,
        boughtUnits,
        ownSiteUnits: ownSiteUnits > 0 ? ownSiteUnits : undefined,
        unsoldWithinLimitUnits,
        unsoldAboveLimitUnits,
        recorded,
      });
      receipts.push(receipt);
      if (ordersFilled)
        filledNeeds.push({ receipt, runUnits: Math.min(need, produced * recipe.unitsPerOutput) });
    }
    // Another input has to stay short before these are cleared, so a run cut by
    // inputs never reads as having had everything.
    if (receipts.filter((receipt) => receipt.missingUnits > 0).length > filledNeeds.length)
      for (const { receipt, runUnits } of filledNeeds) needOnlyForRun(receipt, runUnits);
    return { receipts, binding, bindingRecipe };
  };
  // The run's sales pay the wages and site bills it deferred, pro rata, before
  // close; what they cannot cover stays owed as an ordinary payable.
  const settledCash = new Map(closingFunds);
  if (salesAdvance.size > 0) {
    const plansByAccount = new Map<string, ProductionPlan[]>();
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i];
      if (!salesAdvance.has(p.accountId)) continue;
      const owned = plansByAccount.get(p.accountId);
      if (owned) owned.push(p);
      else plansByAccount.set(p.accountId, [p]);
    }
    for (const id of salesAdvance.keys()) {
      const ownPlans = plansByAccount.get(id);
      if (!ownPlans || ownPlans.length === 0) continue;
      // Read after the input true-up, which already forgave the unmade share.
      let deferred = 0;
      for (let i = 0; i < ownPlans.length; i++) {
        const p = ownPlans[i];
        const paid = payments.get(p.id)!;
        deferred +=
          Math.max(0, p.labourCost - paid.labour) +
          Math.max(0, p.otherOperatingCost - paid.operating);
      }
      // Keep deferred-bill transfers within both settled cash and the actual
      // accumulated Kahan balance so tiny multi-plant float rounding cannot drive
      // closingProducerCash below zero.
      const kahanAvailable = Math.max(0, (originalCash.get(id) ?? 0) + cashChanges.changeFor(id));
      const budgetCap = Math.min(Math.max(0, settledCash.get(id) ?? 0), kahanAvailable);
      const fraction = deferredBillFraction(budgetCap, deferred);
      if (!(fraction > 0)) continue;
      for (let i = 0; i < ownPlans.length; i++) {
        const p = ownPlans[i];
        const paid = payments.get(p.id)!;
        const available = Math.min(
          Math.max(0, settledCash.get(id) ?? 0),
          Math.max(0, (originalCash.get(id) ?? 0) + cashChanges.changeFor(id))
        );
        const labour = Math.min(available, Math.max(0, p.labourCost - paid.labour) * fraction);
        const remainingAfterLabour = Math.max(0, available - labour);
        const due = Math.max(0, p.otherOperatingCost - paid.operating);
        const eligibleUpkeep =
          paid.eligibleUpkeep === undefined
            ? undefined
            : Math.max(0, (p.reserveEligibleUpkeep ?? 0) - paid.eligibleUpkeep) * fraction;
        const rawOperating =
          eligibleUpkeep === undefined
            ? due * fraction
            : eligibleUpkeep +
              Math.min(
                Math.max(0, due * fraction - eligibleUpkeep),
                Math.max(0, available - (protectedAdvances.get(id) ?? 0) - labour)
              );
        const operating = Math.min(remainingAfterLabour, rawOperating);
        if (!(labour + operating > 0)) continue;
        // Subtract only the transferred amount from settledCash so clamping
        // `available` to Kahan balance does not silently drop cash from the total.
        settledCash.set(id, settledCash.get(id)! - labour - operating);
        settledCash.set(
          p.labourRecipientAccountId,
          settledCash.get(p.labourRecipientAccountId)! + labour
        );
        settledCash.set(
          p.operatingRecipientAccountId,
          settledCash.get(p.operatingRecipientAccountId)! + operating
        );
        const nextPaid: ProducerOperatingPayment = {
          labour: paid.labour + labour,
          operating: paid.operating + operating,
          arrears: Math.max(0, paid.arrears - labour - operating),
        };
        if (eligibleUpkeep !== undefined) {
          nextPaid.eligibleUpkeep = paid.eligibleUpkeep! + eligibleUpkeep;
        }
        payments.set(p.id, nextPaid);
      }
      // Float noise from the pro rata split must not leave a sliver below zero.
      if (settledCash.get(id)! < 0) settledCash.set(id, 0);
    }
  }
  for (const value of settledCash.values())
    if (!(value >= 0)) throw new Error("Producer closed below zero after its sales advance");
  // Free cash after the deferred bills are settled; minor-input premiums are
  // paid from it below, and closing balances are read from it at the end.
  const freeCash = settledCash;
  // What the company's own sites asked for each good, shared across its plants
  // of that good by active capacity: the next run plan reads it so a plant that
  // supplies its own company ramps toward that demand (captiveDeliveryRules).
  // The opening checks require one output per commodity. Products below
  // follow the output recipe order. Index only goods the company produces,
  // keeping capacity and demand sums in plan order.
  type SiteShare = {
    planIndex: number;
    outputIndex: number;
    weight: number;
    ownUnits: number;
    referenceUnitPrice: number;
  };
  type Demand = { units: number; weight: number; sites: Map<string, SiteShare>; shortBid?: number };
  const demandByAccount = new Map<string, Map<string, Demand>>();
  for (let pi = 0; pi < plans.length; pi++) {
    const p = plans[pi];
    let products = demandByAccount.get(p.accountId);
    if (!products) demandByAccount.set(p.accountId, (products = new Map()));
    for (let i = 0; i < p.outputs.length; i++) {
      const output = p.outputs[i];
      let demand = products.get(output.commodity);
      if (!demand) {
        demand = { units: 0, weight: 0, sites: new Map() };
        products.set(output.commodity, demand);
      }
      const weight = p.capacityUnits * p.activeFraction * output.unitsPerOutput;
      demand.weight += weight;
      demand.sites.set(p.id, {
        planIndex: pi,
        outputIndex: i,
        referenceUnitPrice: output.referenceUnitPrice,
        weight,
        ownUnits: 0,
      });
    }
  }
  const markShort = (accountId: string, commodity: string, bid: number) => {
    const demand = demandByAccount.get(accountId)?.get(commodity);
    if (demand) demand.shortBid = Math.max(demand.shortBid ?? 0, bid);
  };
  const runCutReasons = (p: ProductionPlan, inputCut: boolean): RunCutReason[] | undefined => {
    const cashCut =
      shareOf(p) < 1 - 1e-12 ||
      (!inputReserve.has(p.accountId) &&
        !salesAdvance.has(p.accountId) &&
        (funding.get(p.accountId) ?? 1) < 1 - 1e-12);
    if (!cashCut && !inputCut) return undefined;
    const reasons: RunCutReason[] = [];
    if (cashCut) reasons.push("cash");
    if (inputCut) reasons.push("inputs");
    return reasons;
  };
  let outputOfferIndex = 0;
  let inputScratchCap = 32;
  let boughtUnitsArr = new Float64Array(inputScratchCap);
  let ownSiteUnitsArr = new Float64Array(inputScratchCap);
  let boughtCostArr = new Float64Array(inputScratchCap);
  let boughtInternalCostArr = new Float64Array(inputScratchCap);
  for (let pi = 0; pi < plans.length; pi++) {
    const p = plans[pi];
    const stocks = new Map<string, PurchasedStock>();
    const inputStockArr: PurchasedStock[] = [];
    for (let si = 0; si < p.inputStock.length; si++) {
      const stock = p.inputStock[si];
      let previous = stocks.get(stock.commodity);
      if (!previous) {
        previous = { commodity: stock.commodity, units: 0, value: 0 };
        stocks.set(stock.commodity, previous);
        inputStockArr.push(previous);
      }
      previous.units += stock.units;
      previous.value += stock.value;
    }
    // Make do: the plant produces its settled plan and uses up to what it has
    // of each input; a short input is used up rather than limiting output.
    const produced = plannedById.get(p.id)!;
    const inputMaximum = inputRunMaximum(p);
    const billedShare = billedRunShare.get(p.id);
    const inputCut =
      billedShare !== undefined &&
      (!storeResale.has(p.id) || produced < inputMaximum - 1e-9 * Math.max(1, inputMaximum));
    const inputOrders = planPlanningInputs[pi];
    const companyDemand = demandByAccount.get(p.accountId)!;
    const minor = minorByPlan.get(p.id)!;
    if (p.inputs.length > inputScratchCap) {
      inputScratchCap = Math.max(p.inputs.length, inputScratchCap * 2);
      boughtUnitsArr = new Float64Array(inputScratchCap);
      ownSiteUnitsArr = new Float64Array(inputScratchCap);
      boughtCostArr = new Float64Array(inputScratchCap);
      boughtInternalCostArr = new Float64Array(inputScratchCap);
    }
    for (let k = 0; k < p.inputs.length; k++) {
      const recipe = p.inputs[k];
      const inputOrderRow = inputOrders[k];
      const ids = inputOrderRow.orderIds;
      let boughtUnits = 0;
      let ownSiteUnits = 0;
      let boughtCost = 0;
      let boughtInternalCost = 0;
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const order = inputResult(inputOrderRow, i);
        // An excluded buyer (isolated after an overdraw retry) never entered
        // clearing, so its planned input order has no clearing result.
        if (!order) {
          const fallbackCharge = captiveValue?.chargeByOrder.get(id);
          if (fallbackCharge) boughtInternalCost += fallbackCharge;
          continue;
        }
        // Count only the first order for demand, but every unfilled bid
        // for captive valuation, while the settled row is already in hand.
        if (i === 0 && order.requestedUnits > 0) {
          const demand = companyDemand.get(recipe.commodity);
          if (demand) {
            demand.units += order.requestedUnits;
            const site = demand.sites.get(p.id);
            if (site) site.ownUnits += order.requestedUnits;
          }
        }
        if (
          input.captiveShortValue &&
          order.requestedUnits > order.deliveredUnits * (1 + 1e-9) + 1e-9
        ) {
          const buyer = inputBuyer(inputOrderRow, i);
          if (buyer) markShort(buyer.accountId, buyer.commodity, buyer.maximumUnitPrice);
        }
        boughtUnits += order.deliveredUnits;
        ownSiteUnits += order.internalDeliveredUnits ?? 0;
        boughtCost += order.cost;
        boughtInternalCost =
          boughtInternalCost +
          (order.internalCost ?? 0) +
          (captiveValue?.chargeByOrder.get(id) ?? 0);
      }
      boughtUnitsArr[k] = boughtUnits;
      ownSiteUnitsArr[k] = ownSiteUnits;
      boughtCostArr[k] = boughtCost;
      boughtInternalCostArr[k] = boughtInternalCost;
    }
    const {
      receipts: inputReceipts,
      binding,
      bindingRecipe,
    } = inputReceiptsOf(
      p,
      minor,
      stocks,
      inputOrders,
      inputMaximum,
      produced,
      inputCut,
      boughtUnitsArr,
      ownSiteUnitsArr
    );
    // A site may cut the run for lack of an input before it even orders.
    if (input.captiveShortValue && inputCut && bindingRecipe) {
      markShort(p.accountId, bindingRecipe.commodity, bindingRecipe.maximumUnitPrice);
    }
    let consumed = 0;
    // A minor input the plant ran without is improvised at a premium, paid to
    // the site's operating payee (makeDoRules.ts). Unpaid premium is owed.
    let minorInputPremium = 0;
    let purchases = 0;
    let internalSupplyCharge = 0;
    let valuationCharge = 0;
    for (let k = 0; k < p.inputs.length; k++) {
      const recipe = p.inputs[k];
      const inputOrderRow = inputOrders[k];
      const ids = inputOrderRow.orderIds;
      const boughtUnits = boughtUnitsArr[k];
      const boughtCost = boughtCostArr[k];
      const boughtInternalCost = boughtInternalCostArr[k];
      let stock = stocks.get(recipe.commodity);
      if (!stock) {
        stock = { commodity: recipe.commodity, units: 0, value: 0 };
        // Plan validation rejects duplicate input commodities. Once all orders
        // for this recipe have settled, no later recipe can add to this stock.
        stocks.set(recipe.commodity, stock);
        inputStockArr.push(stock);
      }
      stock.units += boughtUnits;
      stock.value += boughtCost;
      purchases += boughtCost;
      internalSupplyCharge += boughtInternalCost;
      if (valuationValue)
        for (let i = 0; i < ids.length; i++)
          valuationCharge += valuationValue.chargeByOrder.get(ids[i]) ?? 0;
      if (minor[k] && p.operatingRecipientAccountId !== p.accountId)
        minorInputPremium += minorInputShortfallCost({
          produced,
          unitsPerOutput: recipe.unitsPerOutput,
          available: stock.units,
          maximumUnitPrice: recipe.ordinaryUnitPrice ?? recipe.maximumUnitPrice,
          shortfallPremium: input.resilientProfitability
            ? RESILIENT_MINOR_SHORTFALL_PREMIUM
            : undefined,
        });
      const used = Math.min(stock.units, produced * recipe.unitsPerOutput);
      const exhausted = used >= stock.units * (1 - 1e-12);
      const cost = exhausted
        ? stock.value
        : stock.units > 0
          ? (stock.value * used) / stock.units
          : 0;
      stock.units = exhausted ? 0 : Math.max(0, stock.units - used);
      stock.value = exhausted ? 0 : Math.max(0, stock.value - cost);
      consumed += cost;
    }
    const premiumPaid = Math.min(
      minorInputPremium,
      Math.max(0, (freeCash.get(p.accountId) ?? 0) - (protectedAdvances.get(p.accountId) ?? 0))
    );
    if (premiumPaid > 0) {
      cashChanges.transfer(p.accountId, p.operatingRecipientAccountId, premiumPaid);
      freeCash.set(p.accountId, freeCash.get(p.accountId)! - premiumPaid);
      freeCash.set(
        p.operatingRecipientAccountId,
        (freeCash.get(p.operatingRecipientAccountId) ?? 0) + premiumPaid
      );
    }
    accrueProducerPayable(closingPayables, {
      debtorAccountId: p.accountId,
      creditorAccountId: p.operatingRecipientAccountId,
      producerId: p.id,
      kind: "operating",
      amount: Math.max(0, minorInputPremium - premiumPaid),
    });
    const paid = payments.get(p.id)!;
    const maintenance = p.overproductionMaintenance
      ? productionMaintenance(
          p.overproductionMaintenance,
          produced,
          p.otherOperatingCost - idleUpkeep(p)
        )
      : undefined;
    const maintenanceCost = maintenance?.cost ?? 0;
    const maintenancePaid = Math.min(freeCash.get(p.accountId) ?? 0, maintenanceCost);
    if (maintenancePaid > 0) {
      cashChanges.transfer(p.accountId, p.operatingRecipientAccountId, maintenancePaid);
      freeCash.set(p.accountId, freeCash.get(p.accountId)! - maintenancePaid);
      freeCash.set(
        p.operatingRecipientAccountId,
        (freeCash.get(p.operatingRecipientAccountId) ?? 0) + maintenancePaid
      );
    }
    const operatingCost = p.otherOperatingCost + maintenanceCost;
    const operatingPaid = paid.operating + maintenancePaid;
    const maintenanceArrears = maintenanceCost - maintenancePaid;
    const operatingArrears = paid.arrears + maintenanceArrears;
    let inventoryWriteOff = 0;
    for (const stock of stocks.values()) {
      const loss = carryLoss(stock.commodity);
      inventoryWriteOff += stock.value * loss;
      stock.units *= 1 - loss;
      stock.value *= 1 - loss;
    }
    let internalSupplyIncome = 0;
    let valuationCredit = 0;
    let revenue = 0,
      offeredUnits = 0,
      soldUnits = 0,
      deliveredUnits = 0,
      // Value-weighted share of this turn's output that went to stock unsold and stayed there.
      unsoldShare = 0;
    const products: ProducerOperatingResult["products"] = [];
    let outputValue = 0;
    for (let oi = 0; oi < p.outputs.length; oi++) {
      const row = p.outputs[oi];
      outputValue += row.unitsPerOutput * row.referenceUnitPrice;
    }
    let openingStock:
      Map<string, Map<string, { units: number; knownCost: boolean; value: number }>> | undefined;
    const singleOutputStock = p.outputStock.length === 1 && p.outputs.length === 1;
    if (p.outputStock.length > 0 && !singleOutputStock) {
      openingStock = new Map();
      for (let si = 0; si < p.outputStock.length; si++) {
        const stock = p.outputStock[si];
        let books = openingStock.get(stock.commodity);
        if (!books) openingStock.set(stock.commodity, (books = new Map()));
        let row = books.get(stock.book);
        if (!row) books.set(stock.book, (row = { units: 0, knownCost: true, value: 0 }));
        row.units += stock.units;
        if (stock.units > 0) {
          if (stock.quoteUnitCost == null) row.knownCost = false;
          else row.value += stock.units * stock.quoteUnitCost;
        }
      }
    }
    let activeOutputCount = 0;
    for (let oi = 0; oi < p.outputs.length; oi++) {
      if (p.outputs[oi].unitsPerOutput > 0) activeOutputCount++;
    }
    const isMultiProduct = activeOutputCount >= 2;
    const outputStock: ProducerOperatingResult["outputStock"] = [];
    for (let oi = 0; oi < p.outputs.length; oi++) {
      const output = p.outputs[oi];
      const offerId = outputOfferTemplates[outputOfferIndex++].posted.id;
      const sold = offersById.get(offerId)!;
      const marketValue = captiveValue?.incomeByOffer.get(sold.id) ?? 0;
      revenue += sold.revenue;
      internalSupplyIncome += (sold.internalValue ?? 0) + marketValue;
      valuationCredit += valuationValue?.incomeByOffer.get(sold.id) ?? 0;
      offeredUnits += sold.offeredUnits;
      soldUnits += sold.soldUnits;
      deliveredUnits += sold.deliveredUnits;
      let openingUnits = 0;
      let knownOpeningCost = true;
      let openingValue = 0;
      if (singleOutputStock) {
        const s = p.outputStock[0];
        if (s.commodity === output.commodity && s.book === output.book) {
          openingUnits = s.units;
          if (s.units > 0) {
            if (s.quoteUnitCost == null) knownOpeningCost = false;
            else openingValue = s.units * s.quoteUnitCost;
          }
        }
      } else if (openingStock) {
        const opening = openingStock.get(output.commodity)?.get(output.book);
        if (opening) {
          openingUnits = opening.units;
          knownOpeningCost = opening.knownCost;
          openingValue = opening.value;
        }
      }
      const available = openingUnits + produced * output.unitsPerOutput;
      const weight =
        outputValue > 0 ? (output.unitsPerOutput * output.referenceUnitPrice) / outputValue : 0;
      const made = produced * output.unitsPerOutput;
      // Preserve an unknown historical cost as unknown. A reference price or
      // this turn's fixed bill cannot manufacture the old stock's cost basis.
      const quoteUnitCost =
        available > 0 && knownOpeningCost && (made === 0 || outputValue > 0)
          ? cappedStockUnitCost(
              finite(
                (openingValue +
                  (made > 0
                    ? (consumed + minorInputPremium + p.labourCost + operatingCost) * weight
                    : 0)) /
                  available,
                "closing stock quote cost"
              ),
              output.referenceUnitPrice
            )
          : undefined;
      if (sold.deliveredUnits - available > Math.max(1e-8, available * 1e-12))
        throw new Error("Sold output exceeded input-backed production");
      const unsold = Math.max(0, available - sold.deliveredUnits);
      const carried =
        output.storable && sold.deliveredUnits < available * (1 - 1e-12)
          ? unsold * (1 - carryLoss(output.commodity))
          : 0;
      // Stock beyond the cover is written down a little each turn (stockCoverRules).
      const recentSoldOut = recentSoldOf(p, output.commodity, output.book);
      const writtenDown =
        recentSoldOut != null
          ? Math.min(
              carried,
              writeDownUnits(carried, stockCover(openingUnits, recentSoldOut), {
                coverTurns: input.stockCoverTurns ?? 0,
              })
            )
          : 0;
      const afterCoverWriteDown = carried - writtenDown;
      const kept = boundedClosingStock({
        carriedUnits: afterCoverWriteDown,
        openingUnits,
        producedUnits: made,
        deliveredUnits: sold.deliveredUnits,
        recentSoldUnits: recentSoldOut,
        coverTurns: input.stockCoverTurns ?? 0,
        isMultiProduct,
        runFullToStockpile: p.runFullToStockpile,
      });
      // Only this turn's output that is still in stock at close counts as stock
      // at cost. Unsold output of a good that cannot be stored, and units
      // written down or lost in carry, left the books: they are a loss, not stock.
      if (made > 0 && unsold > 0)
        unsoldShare += (weight * Math.max(0, made - sold.deliveredUnits) * (kept / unsold)) / made;
      // The written-down units leave stock without a second charge: their
      // production cost was expensed in `consumed`, labour and site bills on the
      // turn they were made, and finished stock is not capitalized.
      const askBracket = askBrackets?.get(offerId);
      const floor = priceFloors?.get(offerId);
      const unservedBy = unservedOf(offerId, output.commodity, output.book, sold);
      const soldTo = soldToOf(sold.id);
      const productRow = {
        commodity: output.commodity,
        book: output.book,
        producedUnits: produced * output.unitsPerOutput,
        offeredUnits: sold.offeredUnits,
        soldUnits: sold.soldUnits,
        internalDeliveredUnits: sold.internalDeliveredUnits,
        deliveredUnits: sold.deliveredUnits,
        revenue: sold.revenue,
        askingUnitPrice: postedOffers.get(offerId)!.unitPrice,
      } as ProducerOperatingResult["products"][number];
      if (askBracket) productRow.askBracket = askBracket;
      if (floor) productRow.priceFloor = floor;
      if (marketValue > 0 && sold.internalDeliveredUnits > 0) {
        productRow.captiveUnitValue = marketValue / sold.internalDeliveredUnits;
      }
      productRow.realizedUnitPrice = sold.soldUnits > 0 ? sold.revenue / sold.soldUnits : null;
      if (unservedBy) productRow.unservedBy = unservedBy;
      if (soldTo) productRow.soldTo = soldTo;
      productRow.unsoldUnits = unsold;
      productRow.lostUnits = unsold - kept;
      products.push(productRow);
      // A sold-out retained good (no longer in the recipe) leaves no row: next
      // turn's plan has no output for it, so an empty row would be unrecognized.
      if (kept > 0 || output.unitsPerOutput > 0) {
        outputStock.push(
          quoteUnitCost != null && kept > 0
            ? {
                commodity: output.commodity,
                book: output.book,
                units: kept,
                quoteUnitCost,
              }
            : {
                commodity: output.commodity,
                book: output.book,
                units: kept,
              }
        );
      }
    }
    const payableKey = `${p.accountId}\0${p.id}`;
    const arrearsPaid = oldBillsPaidByProducer.get(payableKey) ?? 0;
    accrueProducerPayable(closingPayables, {
      debtorAccountId: p.accountId,
      creditorAccountId: p.labourRecipientAccountId,
      producerId: p.id,
      kind: "labour",
      amount: Math.max(0, p.labourCost - paid.labour),
    });
    accrueProducerPayable(closingPayables, {
      debtorAccountId: p.accountId,
      creditorAccountId: p.operatingRecipientAccountId,
      producerId: p.id,
      kind: "operating",
      amount: Math.max(0, operatingCost - operatingPaid),
    });
    const closingArrears = (oldBillsRemainingByProducer.get(payableKey) ?? 0) + operatingArrears;

    finite(
      consumed + minorInputPremium + inventoryWriteOff + p.labourCost + operatingCost,
      "production expense"
    );
    // A probe that did not pay for itself counts toward its stop; one that
    // paid, or any run that paid, clears the count.
    let probed = false;
    let probeFailures = 0;
    if (input.restartProbes) {
      probed = probeShare.has(p.id);
      probeFailures = nextProbeFailures({
        priorFailures: p.restartProbeFailures,
        probed,
        // At market-valued own-site deliveries, a probe judged on its management
        // account: output its own company took counts as sold (decisionProfit).
        paid: probePaidForItself({
          revenue: revenue + (input.captiveMarketValue ? internalSupplyIncome : 0),
          profit: decisionProfit(
            {
              profit:
                revenue -
                consumed -
                minorInputPremium -
                inventoryWriteOff -
                p.labourCost -
                operatingCost,
              internalSupplyIncome,
              internalSupplyCharge,
            },
            input.captiveMarketValue === true
          ),
          idleOperatingCost: idleUpkeep(p),
        }),
      });
    }
    const runCutBy = runCutReasons(p, inputCut);
    const resultRow: ProducerOperatingResult = {
      id: p.id,
    } as ProducerOperatingResult;
    if (internalSupplyIncome > 0) resultRow.internalSupplyIncome = internalSupplyIncome;
    if (internalSupplyCharge > 0) resultRow.internalSupplyCharge = internalSupplyCharge;
    if (valuationCredit > 0) resultRow.valuationCredit = valuationCredit;
    if (valuationCharge > 0) resultRow.valuationCharge = valuationCharge;
    resultRow.capacityUnits = p.capacityUnits;
    resultRow.activeUnits = p.capacityUnits * p.activeFraction;
    resultRow.plannedUnits = proposedById.get(p.id)!;
    if (p.plannedRunShare != null) resultRow.plannedRunShare = p.plannedRunShare;
    if (p.priorGlutTurns != null) resultRow.priorGlutTurns = p.priorGlutTurns;
    if (probed) resultRow.restartProbe = true;
    if (probeFailures > 0) resultRow.restartProbeFailures = probeFailures;
    if (billedShare !== undefined) resultRow.billedRunShare = billedShare;
    if (inputReceipts.length > 0) resultRow.inputReceipts = inputReceipts;
    if (binding) resultRow.bindingInput = binding;
    if (runCutBy) resultRow.runCutBy = runCutBy;
    if (p.idleOperatingCost != null) {
      resultRow.idleOperatingCost = Math.min(
        p.otherOperatingCost,
        Math.max(0, p.idleOperatingCost)
      );
    }
    if (maintenance && (maintenance.cost > 0 || maintenance.wear > 0)) {
      resultRow.overproductionMaintenance = maintenance;
    }
    resultRow.producedUnits = produced;
    resultRow.offeredUnits = offeredUnits;
    resultRow.soldUnits = soldUnits;
    resultRow.deliveredUnits = deliveredUnits;
    resultRow.revenue = revenue;
    resultRow.purchases = purchases;
    resultRow.inputsConsumed = consumed;
    if (minorInputPremium > 0) resultRow.minorInputPremium = minorInputPremium;
    resultRow.inventoryWriteOff = inventoryWriteOff;
    resultRow.labourPaid = paid.labour;
    resultRow.otherOperatingPaid = operatingPaid;
    if (p.reserveEligibleUpkeep !== undefined) {
      resultRow.reserveEligibleUpkeepPaid =
        (paid.eligibleUpkeep ??
          (p.otherOperatingCost > 0
            ? (paid.operating * p.reserveEligibleUpkeep) / p.otherOperatingCost
            : 0)) + maintenancePaid;
    }
    resultRow.labourArrears = p.labourCost - paid.labour;
    resultRow.otherOperatingArrears = operatingCost - operatingPaid;
    resultRow.operatingArrears = operatingArrears;
    resultRow.arrearsPaid = arrearsPaid;
    resultRow.closingArrears = closingArrears;
    resultRow.profit =
      revenue - consumed - minorInputPremium - inventoryWriteOff - p.labourCost - operatingCost;
    resultRow.unsoldProductionCost = consumed * Math.min(1, Math.max(0, unsoldShare));
    resultRow.cashFlow =
      revenue - purchases - paid.labour - operatingPaid - premiumPaid - arrearsPaid;
    resultRow.inputStock = inputStockArr;
    resultRow.outputStock = outputStock;
    resultRow.products = products;
    results.push(resultRow);
  }
  if (creditAccounts.size > 0) {
    const owedAt = (claims: Iterable<ProducerPayable>) => {
      const owed = new Map<string, number>();
      for (const c of claims)
        owed.set(c.debtorAccountId, (owed.get(c.debtorAccountId) ?? 0) + c.amount);
      return owed;
    };
    const opening = owedAt(input.payables ?? []);
    const closing = owedAt(closingPayables.values());
    const priorSince = new Map<string, number>();
    for (const c of input.payables ?? [])
      if (c.notShrinkingSince != null)
        priorSince.set(
          c.debtorAccountId,
          Math.min(priorSince.get(c.debtorAccountId) ?? c.notShrinkingSince, c.notShrinkingSince)
        );
    const nextSinceByAccount = new Map<string, number | undefined>();
    for (const [id, claim] of closingPayables) {
      const debtorId = claim.debtorAccountId;
      if (!creditAccounts.has(debtorId)) continue;
      let nextSince = nextSinceByAccount.get(debtorId);
      if (nextSince === undefined && !nextSinceByAccount.has(debtorId)) {
        nextSince = payablesNotShrinkingSince({
          turn: input.turn,
          openingOwed: opening.get(debtorId) ?? 0,
          closingOwed: closing.get(debtorId) ?? 0,
          priorSince: priorSince.get(debtorId),
        });
        nextSinceByAccount.set(debtorId, nextSince);
      }
      closingPayables.set(id, { ...claim, notShrinkingSince: nextSince });
    }
  }
  const closingAccounts = new Array<ProducerMarketResult["accounts"][number]>(
    market.accounts.length
  );
  for (let i = 0; i < market.accounts.length; i++) {
    const account = market.accounts[i];
    closingAccounts[i] = {
      ...account,
      cash: (freeCash.get(account.id) ?? account.cash) + (heldForPayables.get(account.id) ?? 0),
    };
  }
  const reconcile = reconcileProducerCash(originalCash, closingAccounts);
  if (!reconcile.ok)
    throw new Error(`Producer market cash did not reconcile: ${reconcile.message}`);
  const resultById = new Map<string, ProducerOperatingResult>();
  for (let i = 0; i < results.length; i++) resultById.set(results[i].id, results[i]);
  for (const products of demandByAccount.values()) {
    for (const demand of products.values()) {
      if (!(demand.units > 0) && demand.shortBid == null) continue;
      for (const site of demand.sites.values()) {
        const product = results[site.planIndex].products[site.outputIndex];
        if (demand.weight > 0) {
          // A site's own input order is not demand on itself.
          const units = ((demand.units - site.ownUnits) * site.weight) / demand.weight;
          if (units > 0) product.ownSiteDemandUnits = units;
        }
        if (demand.shortBid != null && product.internalDeliveredUnits > 0)
          product.captiveUnitValue = Math.max(
            product.askingUnitPrice,
            Math.min(demand.shortBid, site.referenceUnitPrice)
          );
      }
    }
  }
  return { closingAccounts, resultById };
}
