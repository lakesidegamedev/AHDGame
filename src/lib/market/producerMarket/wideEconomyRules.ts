/**
 * The wider economy: a background buyer and seller in every plant-country
 * state. Sized once from a market baseline (a share of each good's demand),
 * split by real GDP share and grown only with real GDP. It trades only after
 * the market has cleared: the buyer takes output no real buyer bought, the
 * seller fills orders no plant could fill (withWideEconomyFallback).
 *
 * Pure: market baseline, states, prices and book mapping in, orders out.
 */
import {
  rustBinaryFillViews,
  rustBinaryReceiptOrderIndices,
  type ProducerOffer,
  type ProducerTradeReceipt,
  type PurchaseOrder,
} from "./producerQuotes";
import { memoizeMarketLane } from "./laneKey";
import { fundedBuyerKind } from "./fundedBuyerDemandRules";
import type { RegionalGovernmentPurchases } from "./regionalGovernmentPurchases";
import type { ProducerMarketResult } from "./rules";
import type { WideEconomySale } from "./productionTypes";
import { sortFundedCountryBookRows } from "./fundedBookRules";

/** Liquidity floor so thin markets do not cliff-zero while shortages and gluts remain felt. */
export const WIDE_ECONOMY_DEMAND_SHARE = 0.06;

/** The background buyer is this much larger than the background seller. */
export const WIDE_ECONOMY_SUPPLY_HEADROOM = 1.1;

/** The background seller asks a clear premium over reference, so real plants clear first. */
export const WIDE_ECONOMY_SELLER_MARKUP = 1.25;

/** Goods the wider economy never trades: military goods are bought by governments only. */
export const WIDE_ECONOMY_EXCLUDED = new Set(["ordnance"]);

/** Settled turns averaged into the baseline. */
export const WIDE_ECONOMY_BASELINE_TURNS = 3;

export interface WideEconomyState {
  stateId: string;
  countryId: string;
  /** Annual state GDP deflated by its country's price index, in local currency. */
  realGdp: number;
  /** The same real GDP in the anchor currency, so states of different countries compare. */
  anchorGdp?: number;
}

/** One settled turn's world supply and demand of a good, in settlement units per turn. */
export interface WideEconomyMarketRow {
  commodity: string;
  supply: number;
  demand: number;
}

export interface WideEconomyBaseline {
  /** Units per turn the background seller offers of each good at baseline real GDP. */
  units: Record<string, number>;
  /** Baseline real GDP of each plant-country state, in its own currency. */
  realGdp: Record<string, number>;
  /** Country of each baseline state. */
  countryOfState: Record<string, string>;
  /**
   * Each state's share of the baseline, from real GDP in the anchor currency.
   * A baseline without it split by local-currency GDP, which gave countries
   * with many units to the anchor almost everything (wideEconomyWeights).
   */
  weight?: Record<string, number>;
}

/** Each state's share of the baseline: its real GDP in the anchor currency over the total. */
export function wideEconomyWeights(
  realGdp: Readonly<Record<string, number>>,
  countryOfState: Readonly<Record<string, string>>,
  localPerAnchor: (countryId: string) => number | null | undefined
): Record<string, number> {
  const anchor: [string, number][] = [];
  for (const stateId of Object.keys(realGdp).sort()) {
    const rate = localPerAnchor(countryOfState[stateId] ?? "");
    const gdp = finitePositive(realGdp[stateId]!);
    if (rate == null || !(finitePositive(rate) > 0) || !(gdp > 0)) continue;
    anchor.push([stateId, gdp / rate]);
  }
  const total = anchor.reduce((sum, [, v]) => sum + v, 0);
  return total > 0 ? Object.fromEntries(anchor.map(([id, v]) => [id, v / total])) : {};
}

const finitePositive = (x: number) => (Number.isFinite(x) && x > 0 ? x : 0);

/**
 * The baseline from recent settled turns: a share of everything ordered per
 * good, summed per turn, then averaged over the turns.
 */
export function wideEconomyBaseline(input: {
  turns: readonly (readonly WideEconomyMarketRow[])[];
  states: readonly WideEconomyState[];
}): WideEconomyBaseline {
  const turns = input.turns.filter((rows) => rows.length > 0);
  const demand = new Map<string, number>();
  for (const rows of turns)
    for (const r of rows)
      demand.set(r.commodity, (demand.get(r.commodity) ?? 0) + finitePositive(r.demand));
  const units: Record<string, number> = {};
  if (turns.length > 0)
    for (const commodity of [...demand.keys()].sort()) {
      if (WIDE_ECONOMY_EXCLUDED.has(commodity)) continue;
      const d = demand.get(commodity)! / turns.length;
      if (d > 0) units[commodity] = WIDE_ECONOMY_DEMAND_SHARE * d;
    }
  const realGdp: Record<string, number> = {};
  const countryOfState: Record<string, string> = {};
  const anchorGdp: Record<string, number> = {};
  for (const s of [...input.states].sort((a, b) => (a.stateId < b.stateId ? -1 : 1))) {
    const gdp = finitePositive(s.realGdp);
    if (!(gdp > 0) || !s.countryId) continue;
    realGdp[s.stateId] = gdp;
    countryOfState[s.stateId] = s.countryId;
    const anchor = finitePositive(s.anchorGdp ?? 0);
    if (anchor > 0) anchorGdp[s.stateId] = anchor;
  }
  const anchorTotal = Object.values(anchorGdp).reduce((sum, v) => sum + v, 0);
  // Shares need one currency; without anchor GDP for every state, split as before.
  const weight =
    anchorTotal > 0 && Object.keys(anchorGdp).length === Object.keys(realGdp).length
      ? Object.fromEntries(Object.entries(anchorGdp).map(([id, v]) => [id, v / anchorTotal]))
      : undefined;
  return { units, realGdp, countryOfState, ...(weight ? { weight } : {}) };
}

export function wideEconomyOrderId(countryId: string, commodity: string, book: string): string {
  return JSON.stringify(["wide", countryId, commodity, book]);
}

export function wideEconomyOfferId(countryId: string, commodity: string, book: string): string {
  return JSON.stringify(["wide", "offer", countryId, commodity, book]);
}

interface WideEconomyLine {
  countryId: string;
  commodity: string;
  book: string;
  units: number;
  price: number;
}

interface WideEconomyLineInput {
  baseline: WideEconomyBaseline;
  /** Current real GDP per state; states not in the baseline are ignored. */
  realGdpNow: ReadonlyMap<string, number>;
  /** Reference price of a good; the state id is empty for a world-book good. */
  referencePrice: (commodity: string, stateId: string) => number | null;
  isStateScoped: (commodity: string) => boolean;
  mapBook: (book: string, commodity: string, countryId: string) => string;
}

/**
 * A state's share of a good is the baseline units times its baseline weight
 * (its share of real GDP in the anchor currency), grown by its own real GDP
 * in its own currency since the baseline, so exchange rates never read as
 * growth. State-scoped goods
 * trade on the state's book (then `mapBook`, as public orders do); every other
 * good trades once per country on the world book. A shared book takes the
 * lowest of its states' prices.
 */
function wideEconomyLines(input: WideEconomyLineInput): WideEconomyLine[] {
  const states = Object.keys(input.baseline.realGdp).sort();
  const totalGdp0 = states.reduce((sum, id) => sum + input.baseline.realGdp[id]!, 0);
  if (!(totalGdp0 > 0)) return [];
  const byKey = new Map<string, WideEconomyLine>();
  const add = (line: WideEconomyLine) => {
    const key = `${line.countryId}\0${line.commodity}\0${line.book}`;
    const same = byKey.get(key);
    if (!same) return void byKey.set(key, { ...line });
    same.units += line.units;
    same.price = Math.min(same.price, line.price);
  };
  for (const commodity of Object.keys(input.baseline.units).sort()) {
    if (WIDE_ECONOMY_EXCLUDED.has(commodity)) continue;
    const units0 = finitePositive(input.baseline.units[commodity]!);
    if (!(units0 > 0)) continue;
    const scoped = input.isStateScoped(commodity);
    const worldUnits = new Map<string, number>();
    for (const stateId of states) {
      const now = finitePositive(input.realGdpNow.get(stateId) ?? 0);
      const weight = input.baseline.weight;
      const units = weight
        ? (units0 * finitePositive(weight[stateId] ?? 0) * now) / input.baseline.realGdp[stateId]!
        : (units0 * now) / totalGdp0;
      if (!(units > 0)) continue;
      const countryId = input.baseline.countryOfState[stateId]!;
      if (!scoped) {
        worldUnits.set(countryId, (worldUnits.get(countryId) ?? 0) + units);
        continue;
      }
      const price = input.referencePrice(commodity, stateId);
      if (price == null || !(finitePositive(price) > 0)) continue;
      add({
        countryId,
        commodity,
        book: input.mapBook(`state:${stateId}`, commodity, countryId),
        units,
        price,
      });
    }
    if (scoped) continue;
    const price = input.referencePrice(commodity, "");
    if (price == null || !(finitePositive(price) > 0)) continue;
    for (const [countryId, units] of [...worldUnits].sort(([a], [b]) => (a < b ? -1 : 1)))
      add({ countryId, commodity, book: "world", units, price });
  }
  return [...byKey.values()];
}

/** This turn's background buyer: 1.1x the seller, bidding the reference price at most. */
export function wideEconomyOrders(
  input: WideEconomyLineInput & { accountId: (countryId: string) => string }
): PurchaseOrder[] {
  return wideEconomyLines(input).map((line) => {
    const units = line.units * WIDE_ECONOMY_SUPPLY_HEADROOM;
    return {
      id: wideEconomyOrderId(line.countryId, line.commodity, line.book),
      accountId: input.accountId(line.countryId),
      commodity: line.commodity,
      book: line.book,
      units,
      maximumUnitPrice: line.price,
      maximumSpend: units * line.price,
      countryId: line.countryId,
      // Counted as demand only for what it buys (see productionOrderOutcomes).
      demandStep: 1,
    };
  });
}

/** This turn's background seller, asking a little above the reference price. */
export function wideEconomyOffers(
  input: WideEconomyLineInput & { accountId: (countryId: string) => string }
): ProducerOffer[] {
  return wideEconomyLines(input).map((line) => ({
    id: wideEconomyOfferId(line.countryId, line.commodity, line.book),
    accountId: input.accountId(line.countryId),
    commodity: line.commodity,
    book: line.book,
    units: line.units,
    unitPrice: line.price * WIDE_ECONOMY_SELLER_MARKUP,
    countryId: line.countryId,
  }));
}

/**
 * The extra seller units a persistently short lane gets on top of its base
 * line (wideEconomyShortageBoost), as separate offers at the same ask. Only
 * final buyers and background countries' imports may fall back on them, never
 * a plant's inputs, so plants keep planning on the base share alone and the
 * extra never reshapes real production.
 */
export function wideEconomyBoostOffers(
  base: readonly ProducerOffer[],
  boostByLane: ReadonlyMap<string, number>,
  laneKey: (commodity: string, book: string) => string
): ProducerOffer[] {
  return base.flatMap((o) => {
    const factor = boostByLane.get(laneKey(o.commodity, o.book)) ?? 1;
    const extra = o.units * (factor - 1);
    return extra > 0
      ? [{ ...o, id: JSON.stringify([...JSON.parse(o.id), "boost"]), units: extra }]
      : [];
  });
}

/** Book the wider economy's seller offers on, apart from the real market. */
export function wideEconomyFillBook(book: string): string {
  return `wide:${book}`;
}

/**
 * The seller's offers for this turn, moved onto their own book so no real
 * buyer meets them in the ordinary passes. Goods in `skip` are left out.
 */
export function wideEconomyFallbackOffers(
  lines: readonly ProducerOffer[],
  skip: (commodity: string) => boolean = () => false
): ProducerOffer[] {
  return lines
    .filter((o) => !skip(o.commodity) && !!o.countryId && finitePositive(o.units) > 0)
    .map((o) => ({ ...o, book: wideEconomyFillBook(o.book) }));
}

/**
 * Real orders with the wider economy's seller as their last resort. An order
 * may fall back on its own country's seller for its own lane, when it bids at
 * least the seller's ask. A background country's import order (`exportTo`)
 * may fall back on any plant country's seller on its world lane, after home
 * buyers (settleProducerOrders). Named-supplier and contract orders keep their
 * supplier, and the wider economy never buys from itself.
 */
export function withWideEconomyFallback(
  orders: readonly PurchaseOrder[],
  offers: readonly ProducerOffer[],
  laneKey: (commodity: string, book: string) => string,
  exportTo: ReadonlySet<string> = new Set()
): PurchaseOrder[] {
  return orders.map(wideEconomyFallbackOrder(offers, laneKey, exportTo));
}

export function wideEconomyFallbackOrder(
  offers: readonly ProducerOffer[],
  laneKey: (commodity: string, book: string) => string,
  exportTo: ReadonlySet<string> = new Set()
): (order: PurchaseOrder) => PurchaseOrder {
  if (offers.length === 0) return (order) => order;
  const prefix = wideEconomyFillBook("");
  const byLane = new Map<string, Map<string | undefined, ProducerOffer[]>>();
  const worldByLane = new Map<string, ProducerOffer[]>();
  const sellers = new Set<string>();
  for (const offer of offers) {
    sellers.add(offer.accountId);
    const book = offer.book.slice(prefix.length);
    const lane = laneKey(offer.commodity, book);
    let countries = byLane.get(lane);
    if (!countries) {
      countries = new Map();
      byLane.set(lane, countries);
    }
    let countryOffers = countries.get(offer.countryId);
    if (!countryOffers) {
      countryOffers = [];
      countries.set(offer.countryId, countryOffers);
    }
    countryOffers.push(offer);
    if (book === "world") {
      let worldOffers = worldByLane.get(lane);
      if (!worldOffers) {
        worldOffers = [];
        worldByLane.set(lane, worldOffers);
      }
      worldOffers.push(offer);
    }
  }
  const fallbackCache = new Map<string, Map<string, Map<number, readonly string[]>>>();
  return (o) => {
    if (!o.countryId || o.afterMarket || sellers.has(o.accountId)) return o;
    if (o.supplierOfferId || o.contractUnitPrice != null) return o;
    const lane = laneKey(o.commodity, o.book);
    const isExport = exportTo.has(o.accountId);
    const candidates = isExport ? worldByLane.get(lane) : byLane.get(lane)?.get(o.countryId);
    if (!candidates) return o;
    const key = (isExport ? "1" : "0") + lane;
    let byCountry = fallbackCache.get(key);
    if (!byCountry) fallbackCache.set(key, (byCountry = new Map()));
    let byLimit = byCountry.get(o.countryId);
    if (!byLimit) byCountry.set(o.countryId, (byLimit = new Map()));
    // Numeric keys share signed zero and retain every distinct price threshold.
    let ids = byLimit.get(o.maximumUnitPrice);
    if (!ids) {
      const eligible: string[] = [];
      for (const offer of candidates)
        if ((!isExport || offer.countryId !== o.countryId) && o.maximumUnitPrice >= offer.unitPrice)
          eligible.push(offer.id);
      byLimit.set(o.maximumUnitPrice, (ids = eligible));
    }
    return ids.length > 0 ? { ...o, fallbackOfferIds: ids } : o;
  };
}

/** A lane is short when its real unmet share is above this... */
export const WIDE_ECONOMY_SHORT_THRESHOLD = 0.15;
/** ...in each of this many recent settled turns. */
export const WIDE_ECONOMY_SHORT_TURNS = 3;
/** A short lane's seller grows to leave about this share of demand unmet... */
export const WIDE_ECONOMY_TARGET_SHORTAGE = 0.1;
/** ...but never beyond this share of demand. */
export const WIDE_ECONOMY_MAX_SHARE = 0.4;

// Re-exported for existing callers; defined alongside rustBinaryFillViews in producerQuotes.
export { rustBinaryReceiptOrderIndices };

function backgroundOrderAccounts(
  orders: ProducerTradeReceipt["orders"],
  backgroundAccounts: ReadonlySet<string>
): Map<string, string> {
  const accounts = new Map<string, string>();
  if (backgroundAccounts.size)
    for (const order of orders)
      if (backgroundAccounts.has(order.accountId)) accounts.set(order.id, order.accountId);
  return accounts;
}

function recordBackgroundSpend(
  spent: Map<string, number>,
  account: string,
  units: number,
  unitPrice: number
) {
  const amount = units * unitPrice;
  if (amount > 0) spent.set(account, (spent.get(account) ?? 0) + amount);
}

export function backgroundSpendForReceipt(
  receipt: ProducerTradeReceipt,
  backgroundAccounts: ReadonlySet<string>
): Map<string, number> {
  const binary = summarizeBinaryReceiptFills(receipt, backgroundAccounts, false, false);
  if (binary) return binary.spent;
  const byOrder = backgroundOrderAccounts(receipt.orders, backgroundAccounts);
  const spent = new Map<string, number>();
  for (const fill of receipt.fills) {
    const account = byOrder.get(fill.orderId);
    if (account) recordBackgroundSpend(spent, account, fill.units, fill.unitPrice);
  }
  return spent;
}

function healthcareFillSummary(receipt: ProducerTradeReceipt) {
  const orders = receipt.orders;
  const isHealthcare = new Uint8Array(orders.length);
  const latest = new Map<string, number>();
  const earlier: [number, number][] = [];
  const kinds = new Map<string, ReturnType<typeof fundedBuyerKind>>();
  for (let i = 0; i < orders.length; i++) {
    const order = orders[i];
    const previous = latest.get(order.id);
    if (previous !== undefined) earlier.push([previous, i]);
    latest.set(order.id, i);
    if (typeof order.commodity !== "string" || typeof order.accountId !== "string") {
      isHealthcare[i] = 2;
    } else if (order.commodity === "healthcare_services") {
      let kind = kinds.get(order.accountId);
      if (kind === undefined) {
        kind = fundedBuyerKind(order.accountId);
        kinds.set(order.accountId, kind);
      }
      if (kind === "publicBuyer") isHealthcare[i] = 1;
    }
  }
  for (let i = earlier.length - 1; i >= 0; i--) {
    const [prior, next] = earlier[i];
    isHealthcare[prior] = isHealthcare[next];
  }
  const total: RegionalGovernmentPurchases = { byState: {}, unlocated: 0 };
  let offers: Map<string, ProducerTradeReceipt["offers"][number]> | undefined;
  const record = (index: number, units: number, spill: string | undefined, hasSpill: boolean) => {
    const order = orders[index];
    const book = hasSpill ? spill : order.book;
    if (!Number.isFinite(units) || units < 0 || typeof book !== "string" || !book) return false;
    const match = /^(?:wide:)?state:([A-Za-z0-9_-]+)$/.exec(book);
    if (book.startsWith("wide:")) {
      offers ??= new Map(receipt.offers.map((offer) => [offer.id, offer]));
      if (
        !match ||
        !hasSpill ||
        !order.fallbackOfferIds?.some((id) => {
          const offer = offers?.get(id);
          return offer?.book === book && offer.commodity === order.commodity;
        })
      )
        return false;
    }
    if (match) total.byState[match[1]] = (total.byState[match[1]] ?? 0) + units;
    else total.unlocated += units;
    return true;
  };
  return { isHealthcare, total, record };
}

/** Collect the funded tail's three binary fill summaries in receipt order. */
export function summarizeBinaryReceiptFills(
  receipt: ProducerTradeReceipt,
  backgroundAccounts: ReadonlySet<string>,
  wide: boolean,
  government = true
) {
  if (!receipt) return null;
  const binary = rustBinaryFillViews.get(receipt.fills);
  if (!binary) return null;
  const { books, fillsU32, fillsF64 } = binary;
  const orders = receipt.orders;
  const orderIndices = rustBinaryReceiptOrderIndices.get(receipt.fills);
  const count = fillsF64.length / 3;
  const spent = new Map<string, number>();
  const seeded = new Map<string, number>();
  const byOrder = backgroundOrderAccounts(orders, backgroundAccounts);
  const accounts = [...backgroundAccounts];
  const accountIndex = new Map(accounts.map((account, index) => [account, index + 1]));
  const traders = byOrder.size
    ? Int32Array.from(orders, (order) => accountIndex.get(byOrder.get(order.id) ?? "") ?? 0)
    : undefined;
  const prefix = wideEconomyFillBook("");
  const isWide = wide
    ? Uint8Array.from(books, (book) => Number(book.startsWith(prefix)))
    : undefined;
  let healthcare: ReturnType<typeof healthcareFillSummary> | undefined;
  try {
    if (government && Array.isArray(orders) && Array.isArray(receipt.offers))
      healthcare = healthcareFillSummary(receipt);
  } catch {
    // Incomplete receipts do not prevent the other market summaries.
  }
  for (let i = 0; i < count; i++) {
    const u = i * 8;
    const f = i * 3;
    const slot = fillsU32[u];
    const orderIndex = orderIndices ? orderIndices[slot] : slot;
    const spill = fillsU32[u + 5];
    const units = fillsF64[f + 1];
    const trader = traders?.[orderIndex];
    if (trader) recordBackgroundSpend(spent, accounts[trader - 1], units, fillsF64[f]);
    if (isWide?.[spill]) {
      const order = orders[orderIndex];
      if (order) seeded.set(order.id, (seeded.get(order.id) ?? 0) + finitePositive(units));
    }
    if (!healthcare) continue;
    const kind = healthcare.isHealthcare[orderIndex];
    if (kind === undefined || kind === 2) healthcare = undefined;
    else if (kind === 1 && (fillsU32[u + 1] & 1) === 0) {
      try {
        if (!healthcare.record(orderIndex, units, books[spill], spill !== 0xffffffff))
          healthcare = undefined;
      } catch {
        healthcare = undefined;
      }
    }
  }
  return { spent, seeded, government: healthcare?.total ?? null };
}

/**
 * Each lane's real unmet share for one settled turn: what real buyers ordered
 * and did not get from real sellers, over what they ordered. What the wider
 * economy's seller filled counts as unmet here, so a lane it props up still
 * reads as short until real supply grows. The wider economy's own buyer is
 * not a real buyer.
 */
export function wideEconomyLaneShortage(
  input: {
    outcomes: readonly {
      accountId: string;
      commodity: string;
      book: string;
      requestedUnits: number;
      deliveredUnits: number;
      spilloverRequestedUnits?: number;
      spilloverOrderId?: string;
    }[];
    orders: readonly Pick<PurchaseOrder, "id" | "commodity" | "book">[];
    fills: readonly { orderId: string; units: number; spillBook?: string }[];
    isWideAccount: (accountId: string) => boolean;
    laneKey: (commodity: string, book: string) => string;
  },
  seededFills?: ReadonlyMap<string, number>
): Record<string, number> {
  const prefix = wideEconomyFillBook("");
  const spilloverIds = new Set<string>();
  for (const outcome of input.outcomes)
    if (outcome.spilloverOrderId) spilloverIds.add(outcome.spilloverOrderId);
  const seededByOrder = new Map<string, number>();
  const seededByRealOrder = new Map<string, number>();
  const seededByLane = new Map<string, number>();
  const recordSeeded = (orderId: string, units: number) => {
    const totals = spilloverIds.has(orderId) ? seededByOrder : seededByRealOrder;
    totals.set(orderId, (totals.get(orderId) ?? 0) + finitePositive(units));
  };
  const binary = rustBinaryFillViews.get(input.fills);
  if (seededFills) {
    for (const [id, units] of seededFills)
      (spilloverIds.has(id) ? seededByOrder : seededByRealOrder).set(id, units);
  } else if (binary) {
    const { books, fillsU32, fillsF64 } = binary;
    const orderIndices = rustBinaryReceiptOrderIndices.get(input.fills);
    const isWideBook = Uint8Array.from(books, (book) => Number(book.startsWith(prefix)));
    const count = fillsF64.length / 3;
    for (let i = 0; i < count; i++) {
      const u = i * 8;
      if (!isWideBook[fillsU32[u + 5]]) continue;
      const index = fillsU32[u];
      const order = input.orders[orderIndices ? orderIndices[index] : index];
      if (order) recordSeeded(order.id, fillsF64[i * 3 + 1]);
    }
  } else {
    for (const f of input.fills)
      if (f.spillBook?.startsWith(prefix)) recordSeeded(f.orderId, f.units);
  }
  // The last matching order owns the fill. Stop once every seeded order was found.
  for (let i = input.orders.length - 1; i >= 0 && seededByRealOrder.size > 0; i--) {
    const order = input.orders[i];
    const units = seededByRealOrder.get(order.id);
    if (units === undefined) continue;
    const lane = input.laneKey(order.commodity, order.book);
    seededByLane.set(lane, (seededByLane.get(lane) ?? 0) + units);
    seededByRealOrder.delete(order.id);
  }
  const totals = new Map<string, { asked: number; got: number }>();
  const lookup = memoizeMarketLane((commodity, book) => {
    const lane = input.laneKey(commodity, book);
    const total = totals.get(lane) ?? { asked: 0, got: 0 };
    totals.set(lane, total);
    return total;
  });
  for (const o of input.outcomes) {
    if (input.isWideAccount(o.accountId)) continue;
    const total = lookup(o.commodity, o.book);
    const req = finitePositive(o.requestedUnits);
    const firstChoice = Math.max(
      0,
      req - Math.min(req, finitePositive(o.spilloverRequestedUnits ?? 0))
    );
    total.asked += firstChoice;
    const fallback = o.spilloverOrderId ? (seededByOrder.get(o.spilloverOrderId) ?? 0) : 0;
    const delivered = Math.max(0, finitePositive(o.deliveredUnits) - fallback);
    total.got += Math.min(firstChoice, delivered);
  }
  const out: Record<string, number> = {};
  for (const lane of [...totals.keys()].sort()) {
    const { asked, got } = totals.get(lane)!;
    if (!(asked > 0)) continue;
    const real = Math.min(asked, Math.max(0, got - (seededByLane.get(lane) ?? 0)));
    out[lane] = Math.min(1, Math.max(0, (asked - real) / asked));
  }
  return out;
}

/**
 * How much bigger each persistently short lane's seller is than the base
 * share. A lane short by more than the threshold in each of the recent turns
 * gets a seller of its smallest recent shortage less the target, between the
 * base share and the cap; any other lane stays at the base share. It shrinks
 * by itself as real supply grows.
 */
export function wideEconomyShortageBoost(
  history: readonly Readonly<Record<string, number>>[]
): Map<string, number> {
  const boost = new Map<string, number>();
  if (history.length < WIDE_ECONOMY_SHORT_TURNS) return boost;
  const recent = history.slice(0, WIDE_ECONOMY_SHORT_TURNS);
  for (const lane of Object.keys(recent[0]!).sort()) {
    const shortages = recent.map((turn) => turn[lane]);
    if (shortages.some((u) => u == null || !(u > WIDE_ECONOMY_SHORT_THRESHOLD))) continue;
    const u = Math.min(...(shortages as number[]));
    const share = Math.min(
      WIDE_ECONOMY_MAX_SHARE,
      Math.max(WIDE_ECONOMY_DEMAND_SHARE, u - WIDE_ECONOMY_TARGET_SHORTAGE)
    );
    if (share > WIDE_ECONOMY_DEMAND_SHARE) boost.set(lane, share / WIDE_ECONOMY_DEMAND_SHARE);
  }
  return boost;
}

/** A lane is oversupplied when this share of its new plant output goes unsold... */
export const WIDE_ECONOMY_SURPLUS_THRESHOLD = 0.15;
/** ...in each of this many recent settled turns. */
export const WIDE_ECONOMY_SURPLUS_TURNS = 3;
/** An oversupplied lane's buyer grows to leave about this share of new output unsold... */
export const WIDE_ECONOMY_TARGET_SURPLUS = 0.1;
/** ...but never beyond this share of demand (2.5x the base buyer). */
export const WIDE_ECONOMY_MAX_BUYER_SHARE = 0.25;

/**
 * Each lane's unsold share of new plant output for one settled turn: what
 * plants made this turn and neither real buyers nor the company's own sites
 * took, over what they made. Sales count against new output first, so stock
 * carried from earlier turns never makes a lane read as oversupplied. What the wider economy's own buyer
 * bought counts as unsold here, so a lane it props up still reads as
 * oversupplied until real demand grows. A lane where real buyers went short
 * is never oversupplied: its unsold output was priced out, not unwanted.
 */
export function wideEconomyLaneSurplus(input: {
  products: Iterable<{
    commodity: string;
    book: string;
    producedUnits?: number;
    soldUnits?: number;
    internalDeliveredUnits?: number;
  }>;
  outcomes: readonly {
    accountId: string;
    commodity: string;
    book: string;
    deliveredUnits: number;
    requestedUnits?: number;
    spilloverRequestedUnits?: number;
  }[];
  isWideAccount: (accountId: string) => boolean;
  laneKey: (commodity: string, book: string) => string;
}): Record<string, number> {
  const made = new Map<string, number>();
  const realShort = new Set<string>();
  const sold = new Map<string, number>();
  for (const p of input.products) {
    const lane = input.laneKey(p.commodity, p.book);
    made.set(lane, (made.get(lane) ?? 0) + finitePositive(p.producedUnits ?? 0));
    sold.set(
      lane,
      (sold.get(lane) ?? 0) +
        finitePositive(p.soldUnits ?? 0) +
        finitePositive(p.internalDeliveredUnits ?? 0)
    );
  }
  for (const o of input.outcomes) {
    const lane = input.laneKey(o.commodity, o.book);
    if (!input.isWideAccount(o.accountId)) {
      const req = finitePositive(o.requestedUnits ?? 0);
      const asked = Math.max(
        0,
        req - Math.min(req, finitePositive(o.spilloverRequestedUnits ?? 0))
      );
      if (asked - finitePositive(o.deliveredUnits) > 1e-6 * Math.max(1, asked)) realShort.add(lane);
      continue;
    }
    sold.set(lane, (sold.get(lane) ?? 0) - finitePositive(o.deliveredUnits));
  }
  const out: Record<string, number> = {};
  for (const lane of [...made.keys()].sort()) {
    const m = made.get(lane)!;
    if (!(m > 0)) continue;
    const realSold = Math.max(0, sold.get(lane) ?? 0);
    out[lane] = realShort.has(lane) ? 0 : Math.min(1, Math.max(0, (m - realSold) / m));
  }
  return out;
}

/**
 * How much bigger each persistently oversupplied lane's buyer is than the
 * base line. A lane whose new output went unsold beyond the threshold in each
 * of the recent turns gets a buyer of its smallest recent unsold share less
 * the target, between the base share and the cap; any other lane stays at
 * the base. It shrinks by itself as real demand catches up.
 */
export function wideEconomySurplusBoost(
  history: readonly Readonly<Record<string, number>>[]
): Map<string, number> {
  const boost = new Map<string, number>();
  if (history.length < WIDE_ECONOMY_SURPLUS_TURNS) return boost;
  const recent = history.slice(0, WIDE_ECONOMY_SURPLUS_TURNS);
  for (const lane of Object.keys(recent[0]!).sort()) {
    const surpluses = recent.map((turn) => turn[lane]);
    if (surpluses.some((u) => u == null || !(u > WIDE_ECONOMY_SURPLUS_THRESHOLD))) continue;
    const u = Math.min(...(surpluses as number[]));
    const share = Math.min(
      WIDE_ECONOMY_MAX_BUYER_SHARE,
      Math.max(WIDE_ECONOMY_DEMAND_SHARE, u - WIDE_ECONOMY_TARGET_SURPLUS)
    );
    if (share > WIDE_ECONOMY_DEMAND_SHARE) boost.set(lane, share / WIDE_ECONOMY_DEMAND_SHARE);
  }
  return boost;
}

/** The buyer's lines with each oversupplied lane scaled up (wideEconomySurplusBoost). */
export function wideEconomyBoostedOrders(
  base: readonly PurchaseOrder[],
  boostByLane: ReadonlyMap<string, number>,
  laneKey: (commodity: string, book: string) => string
): PurchaseOrder[] {
  return base.map((o) => {
    const factor = boostByLane.get(laneKey(o.commodity, o.book)) ?? 1;
    if (!(factor > 1)) return o;
    return {
      ...o,
      units: o.units * factor,
      ...(o.maximumSpend != null ? { maximumSpend: o.maximumSpend * factor } : {}),
    };
  });
}

interface SettledOffer {
  offeredUnits: number;
  deliveredUnits: number;
}

/**
 * The buyer's after-market orders: each line scaled to the plant output left
 * unsold on its lane at or below its bid, clearing after every other order
 * (afterMarket), so it never takes a unit a real buyer would have bought.
 */
export function residualWideEconomyBuyers(input: {
  buyerLines: readonly PurchaseOrder[];
  /** Real plant offers as posted, and how much of each sold. */
  plantOffers: readonly ProducerOffer[];
  offerResults: ReadonlyMap<string, SettledOffer>;
  laneKey: (commodity: string, book: string) => string;
  skip?: (commodity: string) => boolean;
}): PurchaseOrder[] {
  const skip = input.skip ?? (() => false);
  const lane = (x: { commodity: string; book: string }) => input.laneKey(x.commodity, x.book);
  const lines = input.buyerLines.filter((o) => !skip(o.commodity));
  const bidByLane = new Map<string, number>();
  const wantByLane = new Map<string, number>();
  for (const o of lines) {
    const k = lane(o);
    bidByLane.set(k, Math.max(bidByLane.get(k) ?? 0, finitePositive(o.maximumUnitPrice)));
    wantByLane.set(k, (wantByLane.get(k) ?? 0) + finitePositive(o.units));
  }
  const unsoldByLane = new Map<string, number>();
  for (const offer of input.plantOffers) {
    const k = lane(offer);
    const bid = bidByLane.get(k);
    if (bid == null || !(offer.unitPrice <= bid)) continue;
    const r = input.offerResults.get(offer.id);
    const left = r ? Math.max(0, r.offeredUnits - r.deliveredUnits) : 0;
    if (left > 0) unsoldByLane.set(k, (unsoldByLane.get(k) ?? 0) + left);
  }
  return lines.flatMap((o) => {
    const want = wantByLane.get(lane(o)) ?? 0;
    const free = unsoldByLane.get(lane(o)) ?? 0;
    if (!(want > 0) || !(free > 0)) return [];
    const share = Math.min(1, free / want);
    return [
      {
        ...o,
        units: o.units * share,
        ...(o.maximumSpend != null ? { maximumSpend: o.maximumSpend * share } : {}),
        afterMarket: true,
      },
    ];
  });
}

/**
 * The settled market as the rest of the turn reads it. The wider economy's
 * seller counts as supply in its country only for what it sold, and its own
 * book carries no clearing price, so it never moves a real lane's price or
 * the next turn's asks.
 */
export function withWideEconomyFills(
  market: ProducerMarketResult,
  sellerOffers: readonly ProducerOffer[],
  offerResults: ReadonlyMap<string, SettledOffer> = new Map(market.offers.map((o) => [o.id, o]))
): ProducerMarketResult {
  if (sellerOffers.length === 0) return market;
  const prefix = wideEconomyFillBook("");
  const prices = market.prices.filter((p) => !p.book.startsWith(prefix));
  if (!market.countryBooks) return { ...market, prices };
  const rows = new Map(
    market.countryBooks.map((r) => [`${r.countryId}\0${r.commodity}`, { ...r }])
  );
  for (const offer of sellerOffers) {
    const r = offerResults.get(offer.id);
    const row = rows.get(`${offer.countryId}\0${offer.commodity}`);
    if (!r || !row) continue;
    row.supply = Math.max(0, row.supply - Math.max(0, r.offeredUnits - r.deliveredUnits));
  }
  return { ...market, prices, countryBooks: sortFundedCountryBookRows([...rows.values()]) };
}

/**
 * What the wider economy's seller sold this clearing, one row per offer that
 * sold anything: the units the country book counts as its supply.
 */
export function wideEconomySales(
  market: Pick<ProducerMarketResult, "offers">,
  sellerOffers: readonly ProducerOffer[],
  offerResults: ReadonlyMap<string, SettledOffer> = new Map(market.offers.map((o) => [o.id, o]))
): WideEconomySale[] {
  const out: WideEconomySale[] = [];
  for (const offer of sellerOffers) {
    const units = offerResults.get(offer.id)?.deliveredUnits ?? 0;
    if (!(units > 0) || !offer.countryId) continue;
    out.push({
      accountId: offer.accountId,
      countryId: offer.countryId,
      commodity: offer.commodity,
      book: offer.book,
      units,
    });
  }
  return out;
}

/** Units and spend each order got from the wider economy's seller this clearing. */
export function wideEconomySeededFills(
  fills: readonly { orderId: string; units: number; unitPrice: number; spillBook?: string }[]
): Map<string, { units: number; cost: number }> {
  const prefix = wideEconomyFillBook("");
  const out = new Map<string, { units: number; cost: number }>();
  for (const f of fills) {
    if (!f.spillBook?.startsWith(prefix)) continue;
    const row = out.get(f.orderId) ?? { units: 0, cost: 0 };
    row.units += f.units;
    row.cost += f.units * f.unitPrice;
    out.set(f.orderId, row);
  }
  return out;
}
