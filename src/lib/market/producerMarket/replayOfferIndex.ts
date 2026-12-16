import type { ProducerOffer } from "./producerQuotes";

const EMPTY_INT32 = new Int32Array(0);

/** Keep candidate order stable so proportional stock withdrawals round identically. */
export function indexReplayOffers(
  offers: readonly ProducerOffer[],
  bookOfferIdxs: number[][],
  offerAccountIdx: Int32Array,
  contractBookIds: ReadonlySet<number> | undefined,
  compare: (a: string, b: string) => number
) {
  const offerBookRank = new Int32Array(offers.length);
  // Sort each book once and build integer-indexed price buckets.
  const bookPriceBuckets: Array<Map<number, Int32Array>> = new Array(bookOfferIdxs.length);
  // Large price buckets are shared across fills. Subdivide only on demand,
  // preserving book order and leaving stock and eligibility checks per fill.
  const ownerBuckets = new Map<Int32Array, Map<number, Int32Array>>();
  const countryBuckets = new Map<Int32Array, Map<string | undefined, Int32Array>>();
  const stateBuckets = new Map<Int32Array, Map<string | undefined, Int32Array>>();
  const bookSortedIdxs: Int32Array[] = new Array(bookOfferIdxs.length);
  for (let bId = 0; bId < bookOfferIdxs.length; bId++) {
    if (contractBookIds && !contractBookIds.has(bId)) {
      bookPriceBuckets[bId] = new Map();
      bookSortedIdxs[bId] = new Int32Array(0);
      continue;
    }
    const idxs = bookOfferIdxs[bId]!;
    idxs.sort((ia, ib) => {
      const a = offers[ia]!;
      const b = offers[ib]!;
      return a.unitPrice - b.unitPrice || compare(a.id, b.id);
    });
    const byPriceTmp = new Map<number, number[]>();
    for (let rank = 0; rank < idxs.length; rank++) {
      const idx = idxs[rank]!;
      offerBookRank[idx] = rank;
      const p = offers[idx]!.unitPrice;
      let bucket = byPriceTmp.get(p);
      if (!bucket) {
        bucket = [];
        byPriceTmp.set(p, bucket);
      }
      bucket.push(idx);
    }
    const byPrice = new Map<number, Int32Array>();
    for (const [p, arr] of byPriceTmp) byPrice.set(p, Int32Array.from(arr));
    bookPriceBuckets[bId] = byPrice;
    bookSortedIdxs[bId] = Int32Array.from(idxs);
  }

  const offersFor = <K>(
    bucket: Int32Array,
    cache: Map<Int32Array, Map<K, Int32Array>>,
    key: K,
    keyOf: (idx: number) => K
  ) => {
    let groups = cache.get(bucket);
    if (!groups) {
      const rows = new Map<K, number[]>();
      for (const idx of bucket) {
        const id = keyOf(idx);
        let list = rows.get(id);
        if (!list) rows.set(id, (list = []));
        list.push(idx);
      }
      groups = new Map();
      for (const [id, list] of rows) groups.set(id, Int32Array.from(list));
      cache.set(bucket, groups);
    }
    return groups.get(key) ?? EMPTY_INT32;
  };

  const ownerOf = (idx: number) => offerAccountIdx[idx]!;
  const countryOf = (idx: number) => offers[idx]!.countryId;
  const stateOf = (idx: number) => offers[idx]!.stateId;
  function candidates(
    book: number,
    price: number | undefined,
    internal: boolean,
    owner: number,
    homeCountry: boolean,
    country: string | undefined,
    sellerState: string | undefined
  ) {
    const bucket =
      price === undefined
        ? bookSortedIdxs[book]!
        : (bookPriceBuckets[book]!.get(price) ?? EMPTY_INT32);
    if (bucket.length < 32) return bucket;
    if (internal) return offersFor(bucket, ownerBuckets, owner, ownerOf);
    if (homeCountry) return offersFor(bucket, countryBuckets, country, countryOf);
    if (sellerState) return offersFor(bucket, stateBuckets, sellerState, stateOf);
    return bucket;
  }
  return { offerBookRank, candidates };
}

export type BinaryFillView = {
  fillsU32: Uint32Array;
  fillsF64: Float64Array;
  supSetTable: readonly (readonly string[])[];
  eligibility?: {
    offerIds: readonly string[];
    indices: ReadonlyMap<readonly string[], number>;
    lists: readonly (readonly number[] | Uint32Array)[];
  };
  books: readonly string[];
  states: readonly string[];
};

export function indexPooledFills(
  binary: BinaryFillView,
  orderIndices: Uint32Array | undefined,
  orderBookIdArr: Int32Array,
  poolsByBook: readonly ReadonlyMap<number, number>[],
  lastPooledFill: Int32Array
): void {
  // Conservatively include every possible pooled price. Internal, home,
  // state, spill and named fills cannot take from a whole price pool.
  const { fillsU32: words, fillsF64 } = binary;
  const supplierCount = binary.supSetTable.length;
  for (let i = 0; i < fillsF64.length / 3; i++) {
    const u = i * 8;
    if (
      (words[u + 1] & 3) !== 0 ||
      (words[u + 4] !== 0xffffffff && binary.states[words[u + 4]]) ||
      (words[u + 5] !== 0xffffffff && binary.books[words[u + 5]]) ||
      words[u + 6] < supplierCount
    )
      continue;
    const slot = words[u];
    const order = orderIndices ? orderIndices[slot] : slot;
    const book = orderBookIdArr[order];
    const id = poolsByBook[book]?.get(fillsF64[i * 3]);
    if (id !== undefined) lastPooledFill[id] = i;
  }
}

/** Limit replay to books carrying a contracted supplier for at least one buyer. */
export function indexReplayContracts(
  offers: readonly ProducerOffer[],
  offerBookId: Int32Array,
  accountIdxById: ReadonlyMap<string, number>,
  contractSuppliersByBuyerCommodity:
    ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> | undefined,
  restrictBooks: boolean
) {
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
    restrictBooks && contractSuppliersByBuyerCommodity ? new Set<number>() : undefined;
  if (contractBookIds) {
    for (let i = 0; i < offers.length; i++) {
      const offer = offers[i]!;
      if (contractSupplierAccountsByCommodity.get(offer.commodity)?.has(offer.accountId))
        contractBookIds.add(offerBookId[i]!);
    }
  }

  return { contractSupplierIndices, contractBookIds };
}
