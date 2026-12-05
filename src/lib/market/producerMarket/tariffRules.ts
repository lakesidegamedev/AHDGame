/**
 * Import tariffs in the funded producer market (gameConfig.producerTariffStage).
 *
 * Each route's tariff (country-wide, sector or targeted, the same rate the
 * trade system uses) is read once into a table. Buyers judge imports at the
 * landed price (posted x (1 + tariff)), so higher tariffs push them to home
 * sellers. Each cross-border sale pays the tariff from the buyer to the
 * importing country's treasury, capped at what the buyer holds.
 *
 * Clearing within one price level stays in posted-price order, so a buyer can
 * still take a dearer-landed import first and pay the tariff.
 */
import type { ProducerOffer, ProducerTrade, PurchaseOrder } from "./rules";
import type { TariffTransfer } from "./routeRules";

/** Tariff fraction per route; only routes with a positive tariff are present. */
export type ImportTariffTable = Readonly<Record<string, number>>;

export function importTariffKey(commodity: string, exporter: string, importer: string): string {
  return JSON.stringify([commodity, exporter, importer]);
}

/** The importer's tariff fraction on one route; 0 for a domestic or untariffed route. */
export function importTariffRate(
  table: ImportTariffTable,
  commodity: string,
  exporter: string | undefined,
  importer: string | undefined
): number {
  if (!exporter || !importer || exporter === importer) return 0;
  const rate = table[importTariffKey(commodity, exporter, importer)];
  return rate !== undefined && Number.isFinite(rate) && rate > 0 ? rate : 0;
}

/**
 * The tariff table for every route that can carry a sale this turn: each
 * seller country of a good to each other buyer country. `importCostMultiplier`
 * is the trade system's one plus tariff; a closed route is left out, since no
 * sale crosses it.
 */
export function importTariffTable(input: {
  sellerCountriesByCommodity: ReadonlyMap<string, ReadonlySet<string>>;
  buyerCountries: ReadonlySet<string>;
  importCostMultiplier: (commodity: string, exporter: string, importer: string) => number;
  open: (commodity: string, exporter: string, importer: string) => boolean;
}): ImportTariffTable {
  const out: Record<string, number> = {};
  const commodities = [...input.sellerCountriesByCommodity.keys()].sort();
  const buyers = [...input.buyerCountries].filter(Boolean).sort();
  for (const commodity of commodities) {
    const sellers = [...input.sellerCountriesByCommodity.get(commodity)!].filter(Boolean).sort();
    for (const exporter of sellers)
      for (const importer of buyers) {
        if (exporter === importer || !input.open(commodity, exporter, importer)) continue;
        const rate = input.importCostMultiplier(commodity, exporter, importer) - 1;
        if (Number.isFinite(rate) && rate > 0)
          out[importTariffKey(commodity, exporter, importer)] = rate;
      }
  }
  return out;
}

const NO_LIST = Symbol("unrestricted");

/**
 * Builds a gate that restricts each order to the offers whose landed price it
 * will pay. Offers are fixed for the turn (their posted prices do not change
 * between planning passes), so one gate serves every pass and shares one list
 * per (good, book, buyer country, price limit, prior restriction).
 *
 * Left alone: orders without a country, contract and named-supplier orders
 * (their price is agreed), and a buyer's own offers (an internal delivery has
 * no sale to tax). An order no tariff excludes anything for keeps its list.
 */
const EMPTY_EXCLUDED: readonly string[] = [];

export function landedPriceGate(
  offers: readonly Pick<
    ProducerOffer,
    "id" | "accountId" | "commodity" | "book" | "unitPrice" | "countryId"
  >[],
  table: ImportTariffTable
): (orders: readonly PurchaseOrder[]) => PurchaseOrder[] {
  // Pre-index positive tariffs by commodity -> importer -> exporter once,
  // avoiding millions of JSON.stringify lookups across planning passes.
  const tariffIndex = new Map<string, Map<string, Map<string, number>>>();
  for (const [rawKey, rate] of Object.entries(table)) {
    if (!(Number.isFinite(rate) && rate > 0)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawKey);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length !== 3) continue;
    const [commodity, exporter, importer] = parsed as [string, string, string];
    if (!commodity || !exporter || !importer || exporter === importer) continue;
    let byImporter = tariffIndex.get(commodity);
    if (!byImporter) tariffIndex.set(commodity, (byImporter = new Map()));
    let byExporter = byImporter.get(importer);
    if (!byExporter) byImporter.set(importer, (byExporter = new Map()));
    byExporter.set(exporter, rate);
  }
  const byBook = new Map<string, (typeof offers)[number][]>();
  const byBookIds = new Map<string, readonly string[]>();
  for (const offer of offers) {
    const key = `${offer.commodity}\0${offer.book}`;
    let rows = byBook.get(key);
    if (!rows) byBook.set(key, (rows = []));
    rows.push(offer);
  }
  const ownerOf = new Map<string, string>();
  const sellersWithOffers = new Set<string>();
  for (const o of offers) {
    ownerOf.set(o.id, o.accountId);
    sellersWithOffers.add(o.accountId);
  }
  // Excluded offer ids per (good, book, buyer country, limit).
  const excludedCache = new Map<string, readonly string[]>();
  const excludedByContent = new Map<string, readonly string[]>();
  const excludedFor = (order: PurchaseOrder): readonly string[] => {
    const byExporter = tariffIndex.get(order.commodity)?.get(order.countryId!);
    if (!byExporter) return EMPTY_EXCLUDED;
    const key = `${order.commodity}\0${order.book}\0${order.countryId}\0${order.maximumUnitPrice}`;
    let ids = excludedCache.get(key);
    if (!ids) {
      const out: string[] = [];
      const limit = order.maximumUnitPrice * (1 + 1e-12);
      const bookOffers = byBook.get(`${order.commodity}\0${order.book}`);
      if (bookOffers) {
        for (let i = 0; i < bookOffers.length; i++) {
          const offer = bookOffers[i];
          if (!offer.countryId || offer.countryId === order.countryId) continue;
          const rate = byExporter.get(offer.countryId);
          if (rate === undefined) continue;
          if (offer.unitPrice * (1 + rate) > limit) out.push(offer.id);
        }
      }
      if (out.length > 0) {
        const contentKey = JSON.stringify(out);
        ids = excludedByContent.get(contentKey);
        if (!ids) {
          ids = out;
          excludedByContent.set(contentKey, ids);
        }
      } else {
        ids = EMPTY_EXCLUDED;
      }
      excludedCache.set(key, ids);
    }
    return ids;
  };
  // Restricted list per prior list (or none) and excluded set, shared by reference.
  // Common path keys directly by the cached `excluded` array reference (O(1),
  // avoiding joining thousands of offer IDs); the rare `hasOwn` filtered path
  // falls back to string-keyed lookup.
  const priorSetCache = new WeakMap<readonly string[], ReadonlySet<string>>();
  const priorSetOf = (ids: readonly string[]): ReadonlySet<string> => {
    let set = priorSetCache.get(ids);
    if (!set) {
      set = new Set(ids);
      priorSetCache.set(ids, set);
    }
    return set;
  };
  const listCacheByRef = new Map<
    readonly string[] | typeof NO_LIST,
    Map<readonly string[], readonly string[]>
  >();
  const listCacheByKey = new Map<
    readonly string[] | typeof NO_LIST,
    Map<string, readonly string[]>
  >();
  const buildRestricted = (
    prior: readonly string[] | typeof NO_LIST,
    bookK: string,
    excluded: readonly string[]
  ): readonly string[] => {
    const drop = new Set(excluded);
    let base: readonly string[];
    if (prior === NO_LIST) {
      let cachedIds = byBookIds.get(bookK);
      if (!cachedIds) {
        cachedIds = (byBook.get(bookK) ?? []).map((o) => o.id);
        byBookIds.set(bookK, cachedIds);
      }
      base = cachedIds;
    } else {
      base = prior;
    }
    return base.filter((id) => !drop.has(id));
  };
  const restricted = (
    order: PurchaseOrder,
    excluded: readonly string[],
    cachedExcludedRef: boolean
  ): readonly string[] => {
    const prior = order.eligibleOfferIds ?? NO_LIST;
    const bookK = `${order.commodity}\0${order.book}`;
    if (cachedExcludedRef) {
      let byRef = listCacheByRef.get(prior);
      if (!byRef) {
        byRef = new Map();
        listCacheByRef.set(prior, byRef);
      }
      let list = byRef.get(excluded);
      if (!list) {
        list = buildRestricted(prior, bookK, excluded);
        byRef.set(excluded, list);
      }
      return list;
    }
    const key = `${bookK}\0${excluded.join(",")}`;
    let byExcluded = listCacheByKey.get(prior);
    if (!byExcluded) {
      byExcluded = new Map();
      listCacheByKey.set(prior, byExcluded);
    }
    let list = byExcluded.get(key);
    if (!list) {
      list = buildRestricted(prior, bookK, excluded);
      byExcluded.set(key, list);
    }
    return list;
  };
  return (orders) =>
    orders.map((order) => {
      if (!order.countryId || order.supplierOfferId || order.contractUnitPrice != null)
        return order;
      let excluded = excludedFor(order);
      if (excluded.length === 0) return order;
      // A company's own foreign site is an internal delivery, not an import.
      let hasOwn = false;
      if (sellersWithOffers.has(order.accountId)) {
        for (let i = 0; i < excluded.length; i++) {
          if (ownerOf.get(excluded[i]) === order.accountId) {
            hasOwn = true;
            break;
          }
        }
      }
      if (hasOwn) excluded = excluded.filter((id) => ownerOf.get(id) !== order.accountId);
      if (excluded.length === 0) return order;
      if (order.eligibleOfferIds) {
        const byRef = listCacheByRef.get(order.eligibleOfferIds);
        const cached = !hasOwn ? byRef?.get(excluded) : undefined;
        if (cached) {
          if (cached === order.eligibleOfferIds) return order;
          return { ...order, eligibleOfferIds: cached };
        }
        const prior = priorSetOf(order.eligibleOfferIds);
        let hitsPrior = false;
        for (let i = 0; i < excluded.length; i++) {
          if (prior.has(excluded[i])) {
            hitsPrior = true;
            break;
          }
        }
        if (!hitsPrior) {
          if (!hasOwn) {
            const lists = byRef ?? new Map<readonly string[], readonly string[]>();
            lists.set(excluded, order.eligibleOfferIds);
            if (!byRef) listCacheByRef.set(order.eligibleOfferIds, lists);
          }
          return order;
        }
      }
      return { ...order, eligibleOfferIds: restricted(order, excluded, !hasOwn) };
    });
}

export interface FundedTariffs {
  transfers: TariffTransfer[];
  /** Tariff paid per buyer account, anchor units. */
  paidByAccount: Map<string, number>;
  /** Tariff collected per importing country, anchor units. */
  collectedByImporter: Map<string, number>;
  /** Tariff owed but not paid because the buyer had no cash left, anchor units. */
  shortfall: number;
}

/** Pre-indexed tariff lookup avoiding JSON.stringify per trade. */
export type TariffLookup = ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<string, number>>>;

export function buildTariffLookup(table: ImportTariffTable): TariffLookup {
  const index = new Map<string, Map<string, Map<string, number>>>();
  for (const [rawKey, rate] of Object.entries(table)) {
    if (!(Number.isFinite(rate) && rate > 0)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawKey);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed) || parsed.length !== 3) continue;
    const [commodity, exporter, importer] = parsed as [string, string, string];
    if (!commodity || !exporter || !importer || exporter === importer) continue;
    let byImporter = index.get(commodity);
    if (!byImporter) index.set(commodity, (byImporter = new Map()));
    let byExporter = byImporter.get(importer);
    if (!byExporter) byImporter.set(importer, (byExporter = new Map()));
    byExporter.set(exporter, rate);
  }
  return index;
}

export function lookupTariffRate(
  index: TariffLookup,
  commodity: string,
  exporter: string | undefined,
  importer: string | undefined
): number {
  if (!exporter || !importer || exporter === importer) return 0;
  return index.get(commodity)?.get(importer)?.get(exporter) ?? 0;
}

/**
 * Streaming accumulator for `fundedTariffs` that avoids materializing trade
 * arrays or re-running `JSON.stringify` on every trade.
 */
export function createFundedTariffsAccumulator(input: {
  table: ImportTariffTable;
  collectorOf: (country: string) => string | null;
  cashOf: (accountId: string) => number;
}) {
  const index = buildTariffLookup(input.table);
  const collectorCache = new Map<string, string | null>();
  const getCollector = (country: string): string | null => {
    let c = collectorCache.get(country);
    if (c === undefined) {
      c = input.collectorOf(country);
      collectorCache.set(country, c);
    }
    return c;
  };
  const owedByKey = new Map<string, TariffTransfer>();
  let totalOwed = 0;

  return {
    add(
      kind: string,
      buyerAccountId: string,
      commodity: string,
      amount: number,
      sellerCountry: string | undefined,
      buyerCountry: string | undefined
    ): void {
      if (kind !== "sale" || !(amount > 0)) return;
      if (!sellerCountry || !buyerCountry || sellerCountry === buyerCountry) return;
      const rate = lookupTariffRate(index, commodity, sellerCountry, buyerCountry);
      if (!(rate > 0)) return;
      const to = getCollector(buyerCountry);
      if (to) totalOwed += amount * rate;
      if (!to || to === buyerAccountId) return;
      const key = `${buyerAccountId}|${commodity}|${buyerCountry}`;
      let row = owedByKey.get(key);
      if (!row) {
        row = {
          fromAccountId: buyerAccountId,
          toAccountId: to,
          amount: 0,
          importer: buyerCountry,
          commodity,
        };
        owedByKey.set(key, row);
      }
      row.amount += amount * rate;
    },
    finish(): FundedTariffs {
      const remaining = new Map<string, number>();
      const transfers: TariffTransfer[] = [];
      const paidByAccount = new Map<string, number>();
      const collectedByImporter = new Map<string, number>();
      let paid = 0;
      const sorted = [...owedByKey.values()].sort((a, b) =>
        a.fromAccountId === b.fromAccountId
          ? a.commodity < b.commodity
            ? -1
            : 1
          : a.fromAccountId < b.fromAccountId
            ? -1
            : 1
      );
      for (const row of sorted) {
        const left =
          remaining.get(row.fromAccountId) ?? Math.max(0, input.cashOf(row.fromAccountId));
        const amount = Math.min(left, row.amount);
        remaining.set(row.fromAccountId, left - amount);
        if (!(amount > 0)) continue;
        paid += amount;
        transfers.push({ ...row, amount });
        paidByAccount.set(row.fromAccountId, (paidByAccount.get(row.fromAccountId) ?? 0) + amount);
        collectedByImporter.set(
          row.importer,
          (collectedByImporter.get(row.importer) ?? 0) + amount
        );
      }
      return {
        transfers,
        paidByAccount,
        collectedByImporter,
        shortfall: Math.max(0, totalOwed - paid),
      };
    },
  };
}

/**
 * Tariff owed on each settled cross-border sale, paid by the buyer to its
 * country's tariff account. Internal deliveries carry no sale and pay nothing.
 */
export function fundedTariffs(input: {
  trades: Iterable<
    Pick<
      ProducerTrade,
      "kind" | "buyerAccountId" | "commodity" | "amount" | "sellerCountry" | "buyerCountry"
    >
  >;
  table: ImportTariffTable;
  /** The importing country's tariff account, or null when it has none. */
  collectorOf: (country: string) => string | null;
  /** Buyer cash after settlement, anchor units. */
  cashOf: (accountId: string) => number;
}): FundedTariffs {
  const acc = createFundedTariffsAccumulator(input);
  for (const t of input.trades) {
    acc.add(t.kind, t.buyerAccountId, t.commodity, t.amount, t.sellerCountry, t.buyerCountry);
  }
  return acc.finish();
}
