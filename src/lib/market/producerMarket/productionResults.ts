/** Turns a cleared producer market into per-producer operating results and closing accounts. */
import type { ProducerEconomyInput } from "./productionTypes";
import type { ProducerOffer, PurchaseOrder } from "./rules";
import type { AskBracket } from "./autoAskRules";
import { buildInputReceipt, type InputReceipt } from "./rules/inputReceipt";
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
import { minorInputs, minorInputShortfallCost } from "./makeDoRules";
import { RESILIENT_MINOR_SHORTFALL_PREMIUM } from "./profitabilityRules";
import { deferredBillFraction } from "./salesAdvanceRules";
import { cappedStockUnitCost, writeDownUnits, stockCover } from "./stockCoverRules";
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
  type CostPlusAskBasis,
} from "./productionPlan";
import type { ProducerMarketResult } from "@/lib/market/producerMarket/rules";
import type { ProducerCashChanges } from "./cashChangesRules";

/** Fills the operating results for each producer and returns the closing accounts. */
export function buildProducerOperatingResults({
  market,
  offerResults,
  outputOfferTemplates,
  input,
  postedOffers,
  askBrackets,
  costPlusAsks,
  plans,
  internalAccountingAccounts,
  physicalMaximum,
  storeResale,
  orderIdsForInput,
  payments,
  salesAdvance,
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
  buyerById,
  cashChanges,
}: {
  market: ProducerMarketResult;
  offerResults?: ReadonlyMap<string, ProducerMarketResult["offers"][number]>;
  outputOfferTemplates: readonly { posted: ProducerOffer }[];
  input: ProducerEconomyInput;
  postedOffers: Map<string, ProducerOffer>;
  /** Ask bracket each automatic offer was posted under (autoAskRules); stored on the receipt. */
  askBrackets?: ReadonlyMap<string, AskBracket>;
  /** Cost-plus basis of each cost-plus offer; stored on the receipt so the panel can show it. */
  costPlusAsks?: ReadonlyMap<string, CostPlusAskBasis>;
  plans: ProductionPlan[];
  internalAccountingAccounts: Set<string>;
  physicalMaximum: Map<string, number>;
  storeResale: ReadonlyMap<string, number>;
  orderIdsForInput: (producerId: string, commodity: string) => string[];
  payments: Map<string, { labour: number; operating: number; arrears: number }>;
  salesAdvance: Map<string, number>;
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
  orderResults: Map<string, ProducerMarketResult["orders"][number]>;
  buyerById: Map<string, PurchaseOrder>;
  cashChanges: ProducerCashChanges;
}) {
  const offersById = offerResults ?? new Map(market.offers.map((offer) => [offer.id, offer]));
  const ordersById = orderResults;
  // Own-site deliveries at market value, for plans that opt in (never Free or priced companies).
  const captiveValue = input.captiveMarketValue
    ? captiveMarketValue({
        deliveries: market.internalDeliveries ?? [],
        offers: postedOffers,
        clearingByLane: laneClearingPrices(market.prices),
        valuedAccounts: new Set(
          plans
            .filter((p) => p.ownSiteMarketValue && !internalAccountingAccounts.has(p.accountId))
            .map((p) => p.accountId)
        ),
      })
    : null;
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
  type UnsoldRow = { id: string; unitPrice: number; units: number };
  type UnsoldBookIndex = {
    rows: UnsoldRow[];
    prefixUnits: Float64Array;
    totalUnits: number;
  };
  const unsoldRawByBook = new Map<string, UnsoldRow[]>();
  const booksWithOffers = new Set<string>();
  for (const offer of market.tradeReceipt.offers) {
    const settled = offersById.get(offer.id);
    const key = `${offer.commodity}\0${offer.book}`;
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
  // account's closing funds, so a buyer that spent its way dry reads as one.
  const closingFunds = new Map<string, number>();
  for (const account of market.accounts) closingFunds.set(account.id, account.cash);
  const demandOf = (order: PurchaseOrder): UnfilledDemand | null => {
    const result = ordersById.get(order.id);
    const missingUnits = result ? result.requestedUnits - result.deliveredUnits : 0;
    if (!(missingUnits > 1e-9 * Math.max(1, order.units))) return null;
    const funds =
      Math.max(0, closingFunds.get(order.accountId) ?? 0) +
      (salesAdvance.get(order.accountId) ?? 0);
    const cap =
      order.maximumSpend != null ? Math.max(0, order.maximumSpend - (result?.cost ?? 0)) : Infinity;
    return {
      missingUnits,
      maximumUnitPrice: order.maximumUnitPrice,
      eligible: eligibleSetOf(order),
      ...(order.supplierOfferId ? { supplierOfferId: order.supplierOfferId } : {}),
      spendLeft: Math.min(cap, funds),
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
    const indices = Array.from({ length: prices.length }, (_, i) => i);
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
  let ordersByBook: Map<string, PurchaseOrder[]> | undefined;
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
          unsoldBooks.add(`${posted.commodity}\0${posted.book}`);
      }
      for (const order of market.tradeReceipt.orders) {
        const book = `${order.commodity}\0${order.book}`;
        if (!unsoldBooks.has(book)) continue;
        const rows = ordersByBook.get(book);
        if (rows) rows.push(order);
        else ordersByBook.set(book, [order]);
      }
    }
    const byElig = new Map<ReadonlySet<string> | null, UnfilledDemand[]>();
    const namedByOffer = new Map<string, UnfilledDemand[]>();
    for (const order of ordersByBook.get(key) ?? []) {
      const demand = demandOf(order);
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
  const plantDemands = (ids: readonly string[]): UnfilledDemand[] => {
    const demands: UnfilledDemand[] = [];
    for (const id of ids) {
      const order = buyerById.get(id);
      const demand = order ? demandOf(order) : null;
      if (demand) demands.push(demand);
    }
    return demands;
  };
  /** Buyers' unfilled units by why this product's ask missed them; only when some stayed unsold. */
  const unservedFields = (
    offerId: string,
    commodity: string,
    book: string,
    sold: { offeredUnits: number; deliveredUnits: number }
  ) => {
    if (!(sold.offeredUnits - sold.deliveredUnits > 1e-9 * Math.max(1, sold.offeredUnits)))
      return {};
    const ask = postedOffers.get(offerId)?.unitPrice;
    if (ask == null) return {};
    const unservedBy = indexedUnservedByReason(`${commodity}\0${book}`, {
      id: offerId,
      unitPrice: ask,
    });
    return Object.keys(unservedBy).length > 0 ? { unservedBy } : {};
  };
  // Outside sales of each offer by buyer kind, computed once and shared via WeakMap.
  let soldToByOffer: Map<string, Record<string, number>> | null = null;
  const soldToOf = (offerId: string): { soldTo?: Record<string, number> } => {
    if (!soldToByOffer) {
      soldToByOffer = summarizeProducerTradeFlows(market.tradeReceipt).soldToByOffer;
    }
    const soldTo = soldToByOffer.get(offerId);
    return soldTo ? { soldTo } : {};
  };
  const inputRunMaximum = (p: ProductionPlan): number => {
    const maximum = physicalMaximum.get(p.id)!;
    return Math.min(maximum, storeResale.get(p.id) ?? maximum);
  };
  type InputStock = ReadonlyMap<string, PurchasedStock>;
  type InputOrders = ReadonlyMap<string, string[]>;
  const inputReceiptsOf = (
    p: ProductionPlan,
    stocks: InputStock,
    orders: InputOrders
  ): InputReceipt[] => {
    const maximum = inputRunMaximum(p);
    const minor =
      minorByPlan.get(p.id) ??
      minorInputs(
        p.inputs.map((r) => ({ unitsPerOutput: r.unitsPerOutput, unitValue: r.maximumUnitPrice }))
      );
    const receipts: InputReceipt[] = [];
    for (const [k, recipe] of p.inputs.entries()) {
      const need = maximum * recipe.unitsPerOutput;
      if (minor[k] || !(need > 0)) continue;
      const stockUnits = stocks.get(recipe.commodity)?.units ?? 0;
      const ids = orders.get(recipe.commodity)!;
      let boughtUnits = 0;
      let ownSiteUnits = 0;
      for (let oi = 0; oi < ids.length; oi++) {
        const res = ordersById.get(ids[oi]);
        if (res) {
          boughtUnits += res.deliveredUnits;
          ownSiteUnits += res.internalDeliveredUnits ?? 0;
        }
      }
      // Scanning the unsold book is only needed to name a blocker, so plants
      // that got everything skip it; this runs for every plant every turn.
      let unsoldWithinLimitUnits = 0;
      let unsoldAboveLimitUnits = 0;
      let recorded: { nearestMiss: OfferMissReason | null; bookHadOffers: boolean } | undefined;
      if (need - stockUnits - boughtUnits > 1e-9 * Math.max(1, need)) {
        const bookId = `${recipe.commodity}\0${recipe.book}`;
        const unsoldIdx = getUnsoldIndex(bookId);
        if (unsoldIdx) {
          unsoldWithinLimitUnits = unsoldWithinLimit(unsoldIdx, recipe.maximumUnitPrice);
          unsoldAboveLimitUnits = Math.max(0, unsoldIdx.totalUnits - unsoldWithinLimitUnits);
        }
        const demands = plantDemands(ids);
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
            nearestMiss: nearest < OFFER_MISS_PRIORITY.length ? OFFER_MISS_PRIORITY[nearest] : null,
            bookHadOffers: booksWithOffers.has(bookId),
          };
        }
      }
      receipts.push(
        buildInputReceipt({
          commodity: recipe.commodity,
          neededUnits: need,
          stockUnits,
          boughtUnits,
          ...(ownSiteUnits > 0 ? { ownSiteUnits } : {}),
          unsoldWithinLimitUnits,
          unsoldAboveLimitUnits,
          ...(recorded ? { recorded } : {}),
        })
      );
    }
    return receipts;
  };
  /**
   * The scarcest input of a plant short inputs cut: the major input whose
   * stock, purchases and unsold supply within its limit price cover the least
   * of its physical maximum run. Undefined when every input could have covered it.
   */
  const bindingInputOf = (
    p: ProductionPlan,
    stocks: InputStock,
    orders: InputOrders
  ): string | undefined => {
    const maximum = inputRunMaximum(p);
    const minor =
      minorByPlan.get(p.id) ??
      minorInputs(
        p.inputs.map((r) => ({ unitsPerOutput: r.unitsPerOutput, unitValue: r.maximumUnitPrice }))
      );
    let binding: string | undefined;
    let lowest = 1 - 1e-9;
    for (const [k, recipe] of p.inputs.entries()) {
      const need = maximum * recipe.unitsPerOutput;
      if (minor[k] || !(need > 0)) continue;
      const stock = stocks.get(recipe.commodity)?.units ?? 0;
      const ids = orders.get(recipe.commodity)!;
      let bought = 0;
      for (let oi = 0; oi < ids.length; oi++) {
        bought += ordersById.get(ids[oi])?.deliveredUnits ?? 0;
      }
      const unsoldIdx = getUnsoldIndex(`${recipe.commodity}\0${recipe.book}`);
      const spare = unsoldIdx ? unsoldWithinLimit(unsoldIdx, recipe.maximumUnitPrice) : 0;
      const cover = (stock + bought + spare) / need;
      if (cover < lowest) {
        lowest = cover;
        binding = recipe.commodity;
      }
    }
    return binding;
  };
  // The run's sales pay the wages and site bills it deferred, pro rata, before
  // close; what they cannot cover stays owed as an ordinary payable.
  const settledCash = new Map(closingFunds);
  const unpaidBills = (p: ProductionPlan) => {
    const paid = payments.get(p.id)!;
    return (
      Math.max(0, p.labourCost - paid.labour) + Math.max(0, p.otherOperatingCost - paid.operating)
    );
  };
  const plansByAccount = new Map<string, ProductionPlan[]>();
  for (const p of plans) {
    const owned = plansByAccount.get(p.accountId);
    if (owned) owned.push(p);
    else plansByAccount.set(p.accountId, [p]);
  }
  for (const id of salesAdvance.keys()) {
    const ownPlans = plansByAccount.get(id) ?? [];
    // Read after the input true-up, which already forgave the unmade share.
    const deferred = ownPlans.reduce((sum, p) => sum + unpaidBills(p), 0);
    const fraction = deferredBillFraction(settledCash.get(id) ?? 0, deferred);
    if (!(fraction > 0)) continue;
    for (const p of ownPlans) {
      const paid = payments.get(p.id)!;
      const labour = Math.max(0, p.labourCost - paid.labour) * fraction;
      const operating = Math.max(0, p.otherOperatingCost - paid.operating) * fraction;
      if (!(labour + operating > 0)) continue;
      settledCash.set(id, settledCash.get(id)! - labour - operating);
      settledCash.set(
        p.labourRecipientAccountId,
        settledCash.get(p.labourRecipientAccountId)! + labour
      );
      settledCash.set(
        p.operatingRecipientAccountId,
        settledCash.get(p.operatingRecipientAccountId)! + operating
      );
      payments.set(p.id, {
        labour: paid.labour + labour,
        operating: paid.operating + operating,
        arrears: Math.max(0, paid.arrears - labour - operating),
      });
    }
    // Float noise from the pro rata split must not leave a sliver below zero.
    if (settledCash.get(id)! < 0) settledCash.set(id, 0);
  }
  for (const value of settledCash.values())
    if (!(value >= 0)) throw new Error("Producer closed below zero after its sales advance");
  // Free cash after the deferred bills are settled; minor-input premiums are
  // paid from it below, and closing balances are read from it at the end.
  const freeCash = settledCash;
  let outputOfferIndex = 0;
  for (const p of plans) {
    const stocks = new Map<string, PurchasedStock>();
    for (const stock of p.inputStock) {
      const previous = stocks.get(stock.commodity) ?? {
        commodity: stock.commodity,
        units: 0,
        value: 0,
      };
      previous.units += stock.units;
      previous.value += stock.value;
      stocks.set(stock.commodity, previous);
    }
    // Make do: the plant produces its settled plan and uses up to what it has
    // of each input; a short input is used up rather than limiting output.
    const produced = plannedById.get(p.id)!;
    const inputMaximum = inputRunMaximum(p);
    const inputCut =
      billedRunShare.has(p.id) &&
      (!storeResale.has(p.id) || produced < inputMaximum - 1e-9 * Math.max(1, inputMaximum));
    const inputOrders = new Map(
      p.inputs.map((recipe) => [recipe.commodity, orderIdsForInput(p.id, recipe.commodity)])
    );
    const inputReceipts = inputReceiptsOf(p, stocks, inputOrders);
    const binding = inputCut ? bindingInputOf(p, stocks, inputOrders) : undefined;
    let purchases = 0;
    let internalSupplyCharge = 0;
    let valuationCharge = 0;
    for (const recipe of p.inputs) {
      const ids = inputOrders.get(recipe.commodity)!;
      let boughtUnits = 0;
      let boughtCost = 0;
      let boughtInternalCost = 0;
      for (const id of ids) {
        const order = ordersById.get(id)!;
        boughtUnits += order.deliveredUnits;
        boughtCost += order.cost;
        boughtInternalCost =
          boughtInternalCost +
          (order.internalCost ?? 0) +
          (captiveValue?.chargeByOrder.get(id) ?? 0);
      }
      const stock = stocks.get(recipe.commodity) ?? {
        commodity: recipe.commodity,
        units: 0,
        value: 0,
      };
      stock.units += boughtUnits;
      stock.value += boughtCost;
      purchases += boughtCost;
      internalSupplyCharge += boughtInternalCost;
      for (const id of ids) valuationCharge += valuationValue?.chargeByOrder.get(id) ?? 0;
      stocks.set(recipe.commodity, stock);
    }
    let consumed = 0;
    // A minor input the plant ran without is improvised at a premium, paid to
    // the site's operating payee (makeDoRules.ts). Unpaid premium is owed.
    let minorInputPremium = 0;
    const minor = minorByPlan.get(p.id)!;
    for (const [k, recipe] of p.inputs.entries()) {
      const stock = stocks.get(recipe.commodity)!;
      if (minor[k] && p.operatingRecipientAccountId !== p.accountId)
        minorInputPremium += minorInputShortfallCost({
          produced,
          unitsPerOutput: recipe.unitsPerOutput,
          available: stock.units,
          maximumUnitPrice: recipe.maximumUnitPrice,
          ...(input.resilientProfitability
            ? { shortfallPremium: RESILIENT_MINOR_SHORTFALL_PREMIUM }
            : {}),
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
    const premiumPaid = Math.min(minorInputPremium, Math.max(0, freeCash.get(p.accountId) ?? 0));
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
    const outputValue = p.outputs.reduce(
      (sum, row) => sum + row.unitsPerOutput * row.referenceUnitPrice,
      0
    );
    const openingStock = new Map<
      string,
      Map<
        string,
        {
          units: number;
          knownCost: boolean;
          value: number;
        }
      >
    >();
    for (const stock of p.outputStock) {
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
    const outputStock = p.outputs.map((output) => {
      const offerId = outputOfferTemplates[outputOfferIndex++].posted.id;
      const sold = offersById.get(offerId)!;
      const marketValue = captiveValue?.incomeByOffer.get(sold.id) ?? 0;
      revenue += sold.revenue;
      internalSupplyIncome += (sold.internalValue ?? 0) + marketValue;
      valuationCredit += valuationValue?.incomeByOffer.get(sold.id) ?? 0;
      offeredUnits += sold.offeredUnits;
      soldUnits += sold.soldUnits;
      deliveredUnits += sold.deliveredUnits;
      const opening = openingStock.get(output.commodity)?.get(output.book);
      const openingUnits = opening?.units ?? 0;
      const available = openingUnits + produced * output.unitsPerOutput;
      const weight =
        outputValue > 0 ? (output.unitsPerOutput * output.referenceUnitPrice) / outputValue : 0;
      const made = produced * output.unitsPerOutput;
      // Preserve an unknown historical cost as unknown. A reference price or
      // this turn's fixed bill cannot manufacture the old stock's cost basis.
      const knownOpeningCost = opening?.knownCost ?? true;
      const quoteUnitCost =
        available > 0 && knownOpeningCost && (made === 0 || outputValue > 0)
          ? cappedStockUnitCost(
              finite(
                ((opening?.value ?? 0) +
                  (made > 0
                    ? (consumed + minorInputPremium + p.labourCost + p.otherOperatingCost) * weight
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
      const kept = carried - writtenDown;
      // Only this turn's output that is still in stock at close counts as stock
      // at cost. Unsold output of a good that cannot be stored, and units
      // written down or lost in carry, left the books: they are a loss, not stock.
      if (made > 0 && unsold > 0)
        unsoldShare += (weight * Math.max(0, made - sold.deliveredUnits) * (kept / unsold)) / made;
      // The written-down units leave stock without a second charge: their
      // production cost was expensed in `consumed`, labour and site bills on the
      // turn they were made, and finished stock is not capitalized.
      const askBracket = askBrackets?.get(offerId);
      const costPlus = costPlusAsks?.get(offerId);
      products.push({
        commodity: output.commodity,
        book: output.book,
        producedUnits: produced * output.unitsPerOutput,
        offeredUnits: sold.offeredUnits,
        soldUnits: sold.soldUnits,
        internalDeliveredUnits: sold.internalDeliveredUnits,
        deliveredUnits: sold.deliveredUnits,
        revenue: sold.revenue,
        askingUnitPrice: postedOffers.get(offerId)!.unitPrice,
        ...(askBracket ? { askBracket } : {}),
        ...(costPlus ? { costPlus } : {}),
        ...(marketValue > 0 && sold.internalDeliveredUnits > 0
          ? { captiveUnitValue: marketValue / sold.internalDeliveredUnits }
          : {}),
        realizedUnitPrice: sold.soldUnits > 0 ? sold.revenue / sold.soldUnits : null,
        ...unservedFields(offerId, output.commodity, output.book, sold),
        ...soldToOf(sold.id),
        unsoldUnits: unsold,
        lostUnits: unsold - kept,
      });
      return {
        commodity: output.commodity,
        book: output.book,
        units: kept,
        ...(quoteUnitCost != null && kept > 0 ? { quoteUnitCost } : {}),
      };
    });
    const paid = payments.get(p.id)!;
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
      amount: Math.max(0, p.otherOperatingCost - paid.operating),
    });
    const closingArrears = (oldBillsRemainingByProducer.get(payableKey) ?? 0) + paid.arrears;

    finite(
      consumed + minorInputPremium + inventoryWriteOff + p.labourCost + p.otherOperatingCost,
      "production expense"
    );
    // A probe that did not pay for itself counts toward its stop; one that
    // paid, or any run that paid, clears the count.
    const probeFields = (() => {
      if (!input.restartProbes) return {};
      const probed = probeShare.has(p.id);
      const failures = nextProbeFailures({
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
                p.otherOperatingCost,
              internalSupplyIncome,
              internalSupplyCharge,
            },
            input.captiveMarketValue === true
          ),
          idleOperatingCost: idleUpkeep(p),
        }),
      });
      return {
        ...(probed ? { restartProbe: true } : {}),
        ...(failures > 0 ? { restartProbeFailures: failures } : {}),
      };
    })();
    results.push({
      id: p.id,
      ...(internalSupplyIncome > 0 ? { internalSupplyIncome } : {}),
      ...(internalSupplyCharge > 0 ? { internalSupplyCharge } : {}),
      ...(valuationCredit > 0 ? { valuationCredit } : {}),
      ...(valuationCharge > 0 ? { valuationCharge } : {}),
      capacityUnits: p.capacityUnits,
      activeUnits: p.capacityUnits * p.activeFraction,
      plannedUnits: proposedById.get(p.id)!,
      ...(p.plannedRunShare != null ? { plannedRunShare: p.plannedRunShare } : {}),
      ...(p.priorGlutTurns != null ? { priorGlutTurns: p.priorGlutTurns } : {}),
      ...probeFields,
      ...(billedRunShare.has(p.id) ? { billedRunShare: billedRunShare.get(p.id)! } : {}),
      ...(inputReceipts.length > 0 ? { inputReceipts } : {}),
      ...(binding ? { bindingInput: binding } : {}),
      ...(() => {
        const reasons: RunCutReason[] = [];
        if (
          shareOf(p) < 1 - 1e-12 ||
          (!inputReserve.has(p.accountId) &&
            !salesAdvance.has(p.accountId) &&
            (funding.get(p.accountId) ?? 1) < 1 - 1e-12)
        )
          reasons.push("cash");
        if (inputCut) reasons.push("inputs");
        return reasons.length > 0 ? { runCutBy: reasons } : {};
      })(),
      ...(p.idleOperatingCost != null
        ? { idleOperatingCost: Math.min(p.otherOperatingCost, Math.max(0, p.idleOperatingCost)) }
        : {}),
      producedUnits: produced,
      offeredUnits,
      soldUnits,
      deliveredUnits,
      revenue,
      purchases,
      inputsConsumed: consumed,
      ...(minorInputPremium > 0 ? { minorInputPremium } : {}),
      inventoryWriteOff,
      labourPaid: paid.labour,
      otherOperatingPaid: paid.operating,
      labourArrears: p.labourCost - paid.labour,
      otherOperatingArrears: p.otherOperatingCost - paid.operating,
      operatingArrears: paid.arrears,
      arrearsPaid,
      closingArrears,
      profit:
        revenue -
        consumed -
        minorInputPremium -
        inventoryWriteOff -
        p.labourCost -
        p.otherOperatingCost,
      unsoldProductionCost: consumed * Math.min(1, Math.max(0, unsoldShare)),
      cashFlow: revenue - purchases - paid.labour - paid.operating - premiumPaid - arrearsPaid,
      inputStock: [...stocks.values()],
      // A sold-out retained good (no longer in the recipe) leaves no row: next
      // turn's plan has no output for it, so an empty row would be unrecognized.
      outputStock: outputStock.filter(
        (stock, i) => stock.units > 0 || p.outputs[i].unitsPerOutput > 0
      ),
      products,
    });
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
    for (const [id, claim] of closingPayables)
      if (creditAccounts.has(claim.debtorAccountId))
        closingPayables.set(id, {
          ...claim,
          notShrinkingSince: payablesNotShrinkingSince({
            turn: input.turn,
            openingOwed: opening.get(claim.debtorAccountId) ?? 0,
            closingOwed: closing.get(claim.debtorAccountId) ?? 0,
            priorSince: priorSince.get(claim.debtorAccountId),
          }),
        });
  }
  const closingAccounts = market.accounts.map((account) => ({
    ...account,
    cash: (freeCash.get(account.id) ?? account.cash) + (heldForPayables.get(account.id) ?? 0),
  }));
  const openingTotal = [...originalCash.values()].reduce((n, v) => n + v, 0);
  const closingTotal = closingAccounts.reduce((n, account) => n + account.cash, 0);
  if (
    !Number.isFinite(closingTotal) ||
    Math.abs(openingTotal - closingTotal) > Math.max(1e-7, Math.abs(openingTotal) * 1e-12)
  )
    throw new Error("Producer market cash did not reconcile");
  const resultById = new Map(results.map((x) => [x.id, x]));
  // What the company's own sites asked for each good, shared across its plants
  // of that good by active capacity: the next run plan reads it so a plant that
  // supplies its own company ramps toward that demand (captiveDeliveryRules).
  {
    const asked = new Map<string, { units: number; bySite: Map<string, number> }>();
    for (const p of plans)
      for (const recipe of p.inputs) {
        const o = ordersById.get(orderIdsForInput(p.id, recipe.commodity)[0]);
        if (!o || !(o.requestedUnits > 0)) continue;
        const key = p.accountId + "|" + recipe.commodity;
        const row = asked.get(key) ?? { units: 0, bySite: new Map<string, number>() };
        row.units += o.requestedUnits;
        row.bySite.set(p.id, (row.bySite.get(p.id) ?? 0) + o.requestedUnits);
        asked.set(key, row);
      }
    if (asked.size > 0) {
      const weight = new Map<string, number>();
      const weightOf = (p: (typeof plans)[number], commodity: string) =>
        p.outputs
          .filter((o) => o.commodity === commodity)
          .reduce((n, o) => n + o.unitsPerOutput, 0) * (resultById.get(p.id)?.activeUnits ?? 0);
      for (const p of plans)
        for (const commodity of new Set(p.outputs.map((o) => o.commodity))) {
          const key = p.accountId + "|" + commodity;
          if (!asked.has(key)) continue;
          weight.set(key, (weight.get(key) ?? 0) + weightOf(p, commodity));
        }
      for (const p of plans) {
        const r = resultById.get(p.id);
        if (!r) continue;
        const seen = new Set<string>();
        for (const product of r.products) {
          // One share per good, on its first row, so a good on two books is not counted twice.
          if (seen.has(product.commodity)) continue;
          seen.add(product.commodity);
          const key = p.accountId + "|" + product.commodity;
          const row = asked.get(key);
          const total = weight.get(key) ?? 0;
          if (!row || !(total > 0)) continue;
          // A site's own input order for a good it makes is not demand on itself.
          const others = row.units - (row.bySite.get(p.id) ?? 0);
          const units = (others * weightOf(p, product.commodity)) / total;
          if (units > 0) product.ownSiteDemandUnits = units;
        }
      }
    }
  }
  // A company whose own sites were cut short by a good it also makes values what
  // its plants sent them at what those sites bid (capped at the reference, never
  // under the ask), not at a market price below its cost
  // (captiveDeliveryRules, producerCaptiveDeliveryStage >= 2).
  if (input.captiveShortValue) {
    const shortBid = new Map<string, number>();
    const markShort = (accountId: string, commodity: string, bid: number) => {
      const key = accountId + "|" + commodity;
      shortBid.set(key, Math.max(shortBid.get(key) ?? 0, bid));
    };
    // Short by the order: an own input order the book left partly unfilled.
    for (const p of plans)
      for (const recipe of p.inputs)
        for (const id of orderIdsForInput(p.id, recipe.commodity)) {
          const order = buyerById.get(id);
          const settled = ordersById.get(id);
          if (
            order &&
            settled &&
            settled.requestedUnits > settled.deliveredUnits * (1 + 1e-9) + 1e-9
          )
            markShort(order.accountId, order.commodity, order.maximumUnitPrice);
        }
    for (const p of plans) {
      const r = resultById.get(p.id);
      if (!r?.runCutBy?.includes("inputs") || !r.bindingInput) continue;
      // Short by the run: the input cut what the site could make before it ordered.
      const recipe = p.inputs.find((i) => i.commodity === r.bindingInput);
      if (!recipe) continue;
      markShort(p.accountId, recipe.commodity, recipe.maximumUnitPrice);
    }
    if (shortBid.size > 0)
      for (const p of plans) {
        const r = resultById.get(p.id);
        if (!r) continue;
        for (const product of r.products) {
          const bid = shortBid.get(p.accountId + "|" + product.commodity);
          const output = p.outputs.find((o) => o.commodity === product.commodity);
          if (bid == null || !output || !(product.internalDeliveredUnits > 0)) continue;
          product.captiveUnitValue = Math.max(
            product.askingUnitPrice,
            Math.min(bid, output.referenceUnitPrice)
          );
        }
      }
  }
  return { closingAccounts, resultById };
}
