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

const EMPTY_EXCLUDED: readonly string[] = [];

/**
 * Restricts each order to offers whose landed price it will pay. Fixed offers
 * let the gate share restrictions across orders and planning passes.
 * Orders without a country, agreed prices and own-site deliveries are exempt.
 */
export function landedPriceGate(
  offers: readonly Pick<
    ProducerOffer,
    "id" | "accountId" | "commodity" | "book" | "unitPrice" | "countryId"
  >[],
  table: ImportTariffTable
): (orders: readonly PurchaseOrder[]) => PurchaseOrder[] {
  const gate = landedPriceOrderGate(offers, table);
  return (orders) => orders.map(gate);
}

export function landedPriceOrderGate(
  offers: readonly Pick<
    ProducerOffer,
    "id" | "accountId" | "commodity" | "book" | "unitPrice" | "countryId"
  >[],
  table: ImportTariffTable
): (order: PurchaseOrder) => PurchaseOrder {
  const tariffIndex = buildTariffLookup(table);
  if (tariffIndex.size === 0) return (order) => order;
  type PricedOffer = { unitPrice: number; index: number };
  type Restrictions = Map<readonly string[], readonly string[]>;
  type CountryExclusions = {
    routes: { rows: PricedOffer[]; multiplier: number }[];
    byPrice: Map<number, readonly string[]>;
    byCutoffs: Map<string, readonly string[]>;
  };
  const byBook = new Map<
    string,
    {
      ids: string[];
      byCountry: Map<string, PricedOffer[]>;
      byAccount: Map<string, string[]>;
      restrictions: Restrictions;
      excludedByCountry: Map<string, CountryExclusions>;
      excludedByIndexes: Map<string, readonly string[]>;
    }
  >();
  const ownerOf = new Map(offers.map((offer) => [offer.id, offer.accountId]));
  const uniqueOfferIds = ownerOf.size === offers.length;
  for (const offer of offers) {
    const key = `${offer.commodity}\0${offer.book}`;
    let book = byBook.get(key);
    if (!book) {
      book = {
        ids: [],
        byCountry: new Map(),
        byAccount: new Map(),
        restrictions: new Map(),
        excludedByCountry: new Map(),
        excludedByIndexes: new Map(),
      };
      byBook.set(key, book);
    }
    const accountId = ownerOf.get(offer.id)!;
    let owned = book.byAccount.get(accountId);
    if (!owned) book.byAccount.set(accountId, (owned = []));
    owned.push(offer.id);
    if (offer.countryId && !Number.isNaN(offer.unitPrice)) {
      let rows = book.byCountry.get(offer.countryId);
      if (!rows) book.byCountry.set(offer.countryId, (rows = []));
      rows.push({ unitPrice: offer.unitPrice, index: book.ids.length });
    }
    book.ids.push(offer.id);
  }
  for (const book of byBook.values())
    for (const rows of book.byCountry.values()) rows.sort((a, b) => b.unitPrice - a.unitPrice);

  type Book = NonNullable<ReturnType<typeof byBook.get>>;
  const indexesOf = new WeakMap<readonly string[], readonly number[]>();
  const internExcluded = (book: Book, indexes: readonly number[]): readonly string[] => {
    if (indexes.length === 0) return EMPTY_EXCLUDED;
    const key = indexes.join(",");
    let ids = book.excludedByIndexes.get(key);
    if (!ids) {
      ids = indexes.map((index) => book.ids[index]);
      book.excludedByIndexes.set(key, ids);
      indexesOf.set(ids, indexes);
    }
    return ids;
  };
  const excludedFor = (order: PurchaseOrder, book: Book): readonly string[] => {
    const country = order.countryId!;
    let exclusions = book.excludedByCountry.get(country);
    if (!exclusions) {
      const byExporter = tariffIndex.get(order.commodity)?.get(country);
      if (!byExporter) return EMPTY_EXCLUDED;
      const routes: CountryExclusions["routes"] = [];
      for (const [exporter, rate] of byExporter) {
        const rows = book.byCountry.get(exporter);
        if (rows) routes.push({ rows, multiplier: 1 + rate });
      }
      exclusions = { routes, byPrice: new Map(), byCutoffs: new Map() };
      book.excludedByCountry.set(country, exclusions);
    }
    const { routes, byPrice, byCutoffs } = exclusions;
    const cached = byPrice.get(order.maximumUnitPrice);
    if (cached) return cached;

    const limit = order.maximumUnitPrice * (1 + 1e-12);
    const cutoffs: number[] = [];
    for (const { rows, multiplier } of routes) {
      let lo = 0;
      let hi = rows.length;
      // Multiplication preserves the landed-price rounding at the boundary.
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (rows[mid].unitPrice * multiplier > limit) lo = mid + 1;
        else hi = mid;
      }
      cutoffs.push(lo);
    }
    const key = cutoffs.join(",");
    let ids = byCutoffs.get(key);
    if (!ids) {
      const indexes: number[] = [];
      for (let r = 0; r < routes.length; r++)
        for (let i = 0; i < cutoffs[r]; i++) indexes.push(routes[r].rows[i].index);
      indexes.sort((a, b) => a - b);
      ids = internExcluded(book, indexes);
      byCutoffs.set(key, ids);
    }
    byPrice.set(order.maximumUnitPrice, ids);
    return ids;
  };

  const setCache = new WeakMap<readonly string[], ReadonlySet<string>>();
  const setOf = (ids: readonly string[]): ReadonlySet<string> => {
    let set = setCache.get(ids);
    if (!set) setCache.set(ids, (set = new Set(ids)));
    return set;
  };
  const exclusionsByAccount = new WeakMap<readonly string[], Map<string, readonly string[]>>();
  const excludedExceptOwn = (
    book: Book,
    excluded: readonly string[],
    accountId: string,
    owned: readonly string[]
  ): readonly string[] => {
    let byAccount = exclusionsByAccount.get(excluded);
    if (!byAccount) exclusionsByAccount.set(excluded, (byAccount = new Map()));
    const cached = byAccount.get(accountId);
    if (cached) return cached;
    const drop = setOf(excluded);
    const ids = owned.some((id) => drop.has(id))
      ? internExcluded(
          book,
          indexesOf.get(excluded)!.filter((index) => ownerOf.get(book.ids[index]) !== accountId)
        )
      : excluded;
    byAccount.set(accountId, ids);
    return ids;
  };
  const restrictionsByPrior = new WeakMap<readonly string[], Restrictions>();
  const buildRestricted = (
    base: readonly string[],
    excluded: readonly string[],
    keepBaseIfUnchanged: boolean
  ): readonly string[] => {
    const drop = setOf(excluded);
    if (keepBaseIfUnchanged && !base.some((id) => drop.has(id))) return base;
    return base.filter((id) => !drop.has(id));
  };
  return (order) => {
    if (!order.countryId || order.supplierOfferId || order.contractUnitPrice != null) return order;
    const bookKey = `${order.commodity}\0${order.book}`;
    const book = byBook.get(bookKey);
    if (!book) return order;
    let excluded = excludedFor(order, book);
    if (excluded.length === 0) return order;
    const owned = book.byAccount.get(order.accountId);
    if (owned) excluded = excludedExceptOwn(book, excluded, order.accountId, owned);
    if (excluded.length === 0) return order;

    const prior = order.eligibleOfferIds;
    let restrictions = book.restrictions;
    if (prior) {
      let lists = restrictionsByPrior.get(prior);
      if (!lists) restrictionsByPrior.set(prior, (lists = new Map()));
      restrictions = lists;
    }
    let eligible = restrictions.get(excluded);
    if (!eligible) {
      if (!prior && uniqueOfferIds) {
        const kept: string[] = [];
        let next = 0;
        for (const index of indexesOf.get(excluded)!) {
          while (next < index) kept.push(book.ids[next++]);
          next++;
        }
        while (next < book.ids.length) kept.push(book.ids[next++]);
        eligible = kept;
      } else {
        eligible = buildRestricted(prior ?? book.ids, excluded, prior != null);
      }
      restrictions.set(excluded, eligible);
    }
    return eligible === prior ? order : { ...order, eligibleOfferIds: eligible };
  };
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
