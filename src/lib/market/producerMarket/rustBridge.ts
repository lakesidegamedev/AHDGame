import { createRequire } from "node:module";
import path from "node:path";
import {
  rustProducerMarketMode,
  rustProducerNativeEnabled,
  type RustProducerMarketMode,
} from "@/lib/config/rustProducerMarket";
import { bookKey } from "./bookKey";
import { isCountryBookCommodity } from "@/lib/market/rules/commodityMarketScope";
import {
  registerRustBinaryFills,
  type NativeFillSource,
  type FillChunkOptions,
} from "./receiptBinaryFills";
import type { BinaryTableSegment } from "./receiptBinaryTables";
import { markTrustedPlainRows } from "./receiptPlainRows";
import { sortFundedCountryBookRows, type FundedCountryBookRow } from "./fundedBookRules";
import {
  compareId,
  nonNegative,
  rustBinaryFillViews,
  type ProducerTradeReceipt,
} from "./producerQuotes";
import type { ProducerMarketResult, SettleProducerMarketStageContext } from "./rules";

export { rustProducerMarketMode, type RustProducerMarketMode };

export type RustMarketInput = SettleProducerMarketStageContext["input"];

export type ReceiptChunkEncoding = { id: string; data: Uint8Array };

interface ProducerMarketRustModule {
  feasible_production_json(inputJson: string): string;
  feasible_production_sparse_bin(
    colPtr: Uint32Array,
    rowIdx: Uint32Array,
    vals: Float64Array,
    available: Float64Array,
    values: Float64Array,
    maxPivots: number
  ): Float64Array;
  settle_producer_market_json(inputJson: string): string;
  settle_producer_market_bin(u32s: Uint32Array, f64s: Float64Array): Uint8Array;
  hash_and_compress_chunks?(chunks: Uint8Array[], level: number): ReceiptChunkEncoding[];
  hash_and_compress_chunks_async?(
    chunks: Uint8Array[],
    level: number
  ): Promise<ReceiptChunkEncoding[]>;
  quote_lane_books?(
    candidates: Float64Array,
    demand: Float64Array,
    jobs: Float64Array,
    anchors: Float64Array,
    buyerTieShare: number
  ): Float64Array;
  encode_binary_table_chunks?(
    segments: BinaryTableSegment[],
    level: number
  ): Promise<ReceiptChunkEncoding[]>;
  supports_packed_fill_strings?(): boolean;
  encode_binary_fills_chunks?(
    source: NativeFillSource | PackedNativeFillSource,
    options: FillChunkOptions
  ): Promise<ReceiptChunkEncoding[] | null>;
  PreparedBinMarket?: new (u32s: Uint32Array, f64s: Float64Array) => PreparedBinMarketBinding;
}

export function runRustFeasibleProductionSparse(input: {
  values: Float64Array;
  available: Float64Array;
  colPtr: Uint32Array;
  rowIdx: Uint32Array;
  vals: Float64Array;
  maximumPivots?: number;
}): { values: number[]; nonConverged: boolean } | null {
  if (
    input.maximumPivots !== undefined &&
    (!Number.isSafeInteger(input.maximumPivots) ||
      input.maximumPivots < 1 ||
      input.maximumPivots > 0xffff_ffff)
  )
    throw new Error("Invalid production pivot limit");
  const mod = loadRustModule();
  if (!mod?.feasible_production_sparse_bin) return null;
  const result = mod.feasible_production_sparse_bin(
    input.colPtr,
    input.rowIdx,
    input.vals,
    input.available,
    input.values,
    input.maximumPivots ?? 0
  );
  return {
    values: Array.from(result.subarray(0, -1)),
    nonConverged: result[result.length - 1] !== 0,
  };
}

export interface PreparedBinMarketBinding {
  free(): void;
  set_flags(flags: number, wholeUnits: boolean): void;
  patch_offers(idxs: Uint32Array, avail: Float64Array): void;
  patch_orders(idxs: Uint32Array, units: Float64Array, maxSpend: Float64Array): void;
  patch_qty_groups(idxs: Uint32Array, maxUnits: Float64Array): void;
  patch_spend_groups(idxs: Uint32Array, maxSpend: Float64Array): void;
  patch_cash(cash: Float64Array): void;
  patch_credit(idxs: Uint32Array, credit: Float64Array): void;
  patch_spillover(units: Float64Array): void;
  settle_planning(): Float64Array;
  settle_credit(): Float64Array;
  settle_compact_credit?(seededFills: boolean): Float64Array;
  settle_store(recordCompactFallback: boolean): Float64Array;
  settle_full(flags: number): Uint8Array;
  settle_until_after_market?(flags: number): Float64Array;
  patch_after_market_orders?(idxs: Uint32Array, units: Float64Array, maxSpend: Float64Array): void;
  finish_after_market?(): Uint8Array;
  encode_last_output(): Uint8Array;
  trade_flow_summary(orderKinds: Uint32Array, kindCount: number): Float64Array;
  set_trade_flow_kinds(orderKinds: Uint32Array, kindCount: number): void;
  wide_seeded_fills(wideBookIds: Uint32Array): Float64Array;
  set_contract_pairs(pairs: Uint32Array): void;
  contract_pair_flows(): Float64Array;
  read_planning_outputs(): Float64Array;
  settle_compact_preview?(seededFills: boolean): Float64Array;
  read_compact_preview?(): Float64Array;
}

type RustBackend = "napi" | "wasm" | "none";
let cachedModule: ProducerMarketRustModule | null | undefined;
let backend: RustBackend = "none";

function loadRustModule(): ProducerMarketRustModule | null {
  if (cachedModule !== undefined) return cachedModule;
  const wasmPath = path.resolve(
    process.cwd(),
    "rust/producer-market-wasm/pkg/producer_market_wasm.js"
  );
  const req = createRequire(
    typeof __filename === "string" ? __filename : import.meta.url || wasmPath
  );
  if (rustProducerNativeEnabled() && process.platform === "linux" && process.arch === "x64") {
    const napiPath = path.resolve(
      process.cwd(),
      "rust",
      "producer-market-napi",
      "pkg",
      "producer_market_napi.linux-x64-gnu.node"
    );
    try {
      cachedModule = req(napiPath) as ProducerMarketRustModule;
      backend = "napi";
      return cachedModule;
    } catch {
      // The addon is optional in development and singleplayer.
    }
  }
  try {
    cachedModule = req(wasmPath) as ProducerMarketRustModule;
    backend = "wasm";
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

export function rustProducerMarketBackend(): RustBackend {
  loadRustModule();
  return backend;
}

export function resetRustBridgeCacheForTest(): void {
  cachedModule = undefined;
  backend = "none";
}

export function hashAndCompressReceiptChunksNative(
  chunks: Uint8Array[],
  level: number
): ReceiptChunkEncoding[] | null {
  const mod = loadRustModule();
  return backend === "napi" ? (mod?.hash_and_compress_chunks?.(chunks, level) ?? null) : null;
}

export function hashAndCompressReceiptChunksNativeAsync(
  chunks: Uint8Array[],
  level: number
): Promise<ReceiptChunkEncoding[]> | null {
  const mod = loadRustModule();
  return backend === "napi" ? (mod?.hash_and_compress_chunks_async?.(chunks, level) ?? null) : null;
}

type PackedFillStrings = { bytes: Buffer; offsets: Uint32Array };
type PackedNativeFillSource = {
  [K in keyof NativeFillSource]: NativeFillSource[K] extends readonly string[]
    ? NativeFillSource[K] | PackedFillStrings
    : NativeFillSource[K];
};

function packFillStrings(strings: readonly string[]): readonly string[] | PackedFillStrings {
  const offsets = new Uint32Array(strings.length + 1);
  let length = 0;
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i];
    // UTF-8 cannot represent a lone surrogate. Keep the UTF-16 ABI for that dictionary.
    if (typeof s.isWellFormed === "function" ? !s.isWellFormed() : /[\uD800-\uDFFF]/u.test(s))
      return strings;
    length += Buffer.byteLength(s);
    if (length > 0xffffffff) return strings;
    offsets[i + 1] = length;
  }
  const bytes = Buffer.allocUnsafe(length);
  for (let i = 0; i < strings.length; i++)
    bytes.write(strings[i], offsets[i], offsets[i + 1] - offsets[i], "utf8");
  return { bytes, offsets };
}

export function nativeLaneQuoter() {
  const mod = loadRustModule();
  return backend === "napi" ? mod?.quote_lane_books : undefined;
}

export function nativeBinaryTableEncoder() {
  const mod = loadRustModule();
  return backend === "napi" ? mod?.encode_binary_table_chunks : undefined;
}

export function encodeBinaryFillsChunksNative(
  source: NativeFillSource,
  options: FillChunkOptions
): Promise<ReceiptChunkEncoding[] | null> | null {
  const mod = loadRustModule();
  if (backend !== "napi" || !mod?.encode_binary_fills_chunks) return null;
  const packed = mod.supports_packed_fill_strings?.()
    ? {
        ...source,
        orderIds: packFillStrings(source.orderIds),
        countryStrings: packFillStrings(source.countryStrings),
        stateStrings: packFillStrings(source.stateStrings),
        bookStrings: packFillStrings(source.bookStrings),
        offerIds: packFillStrings(source.offerIds),
      }
    : source;
  return mod.encode_binary_fills_chunks(packed, options);
}

export function runRustFeasibleProduction(input: {
  activities: ReadonlyArray<{ id: string; value: number }>;
  constraints: ReadonlyArray<{ available: number; coefficients: readonly number[] }>;
  maximumPivots?: number;
}): { values: number[]; nonConverged: boolean } | null {
  const mod = loadRustModule();
  if (!mod) return null;
  const json = mod.feasible_production_json(JSON.stringify(input));
  return JSON.parse(json) as { values: number[]; nonConverged: boolean };
}

export const NONE = 0xffff_ffff;
const UNKNOWN_SUPPLIER = 0xffff_fffe;

export const OF_WHOLE_UNITS = 1 << 0;
const OF_AFTER_MARKET = 1 << 1;
const OF_FALLBACK_CASH_ONLY = 1 << 2;
const OF_HOME_COUNTRY_FIRST = 1 << 3;
const OF_FAIR_SHARE = 1 << 4;
const OF_STATE_FIRST_AFTER_HIGHER = 1 << 5;
const OF_HAS_INTERNAL_SITE = 1 << 6;
const OF_HAS_MAX_SPEND = 1 << 7;
const OF_HAS_CONTRACT_PRICE = 1 << 8;
const OF_HAS_SUPPLIER_OFFER_ID = 1 << 9;
const OF_HAS_DEMAND_STEP_POS = 1 << 10;

const FF_SELL_OUTSIDE_FIRST = 1 << 0;
const FF_HAS_INTERNAL_PRICE = 1 << 1;

export const HF_TRACK_COUNTRY_BOOKS = 1 << 0;
const HF_DEFER_WHOLE_ON_OVERDRAFT = 1 << 1;
const HF_OWN_SITES_FIRST = 1 << 2;
export const HF_TRACK_INTERNAL_DELIV = 1 << 3;
export const HF_OMIT_RECEIPT_FILLS = 1 << 4;
export const HF_SKIP_PRICES = 1 << 8;
export const HF_TRACK_TRADE_FLOWS = 1 << 9;
const HF_HAS_DEMAND_CURVE = 1 << 5;
const HF_HAS_PREF_FACTORS = 1 << 6;
const HF_HAS_BLOCKED_PAIRS = 1 << 7;

const FL_INTERNAL = 1 << 0;
const FL_HOME_COUNTRY = 1 << 1;
const FL_SKIP_OUTSIDE_FIRST = 1 << 2;
const FL_HAS_OWN_TIER = 1 << 3;

// Neither synchronous binding retains a view of packed inputs.
const newBinaryScratch = () => ({
  u32Scratch: new Uint32Array(0),
  f64Scratch: new Float64Array(0),
});
const sharedBinaryScratch = newBinaryScratch();

export const MARKET_OUTPUT_HEADER_BYTES = 64;
export const MARKET_OUTPUT_OFFER_WIDTH = 5;
export const MARKET_OUTPUT_ORDER_WIDTH = 4;
const OFFER_F64_WIDTH = 4;
const ORDER_F64_WIDTH = 5;
const OFFER_U32_WIDTH = 8;
const ORDER_U32_WIDTH = 16;
const ORDER_QUANTITY_GROUP = 9;

const sortById = <T extends { id: string }>(rows: T[], sorted: boolean): T[] =>
  sorted ? rows : rows.sort((a, b) => compareId(a.id, b.id));

function lazyRows<T>(backing: T[], materialize: (index: number) => T): T[] {
  const { length } = backing;
  const indexOf = (key: string | symbol): number => {
    if (typeof key !== "string") return -1;
    const index = Number(key);
    return Number.isInteger(index) && index >= 0 && index < length && String(index) === key
      ? index
      : -1;
  };
  return new Proxy(backing, {
    has(target, key) {
      return indexOf(key) >= 0 || Reflect.has(target, key);
    },
    get(target, key, receiver) {
      const index = indexOf(key);
      return index >= 0 ? materialize(index) : Reflect.get(target, key, receiver);
    },
  });
}

export function rustMarketBinaryKernel(input: Pick<RustMarketInput, "electricityNetwork">) {
  // Enforced electricity grid uses the TS grid ledger path.
  if (input.electricityNetwork?.mode === "enforced") return null;
  const mod = loadRustModule();
  return typeof mod?.settle_producer_market_bin === "function"
    ? mod.settle_producer_market_bin
    : null;
}

export function rustPreparedMarketKernel(input: Pick<RustMarketInput, "electricityNetwork">) {
  if (input.electricityNetwork?.mode === "enforced") return null;
  return loadRustModule()?.PreparedBinMarket ?? null;
}

export function runRustSettleProducerMarket(input: RustMarketInput): ProducerMarketResult | null {
  input.checkBudget?.();
  const settle = rustMarketBinaryKernel(input);
  if (!settle) return null;
  const packed = packRustMarket(input, false);
  return unpackRustMarket(input, packed, settle(packed.u32s, packed.f64s));
}

export function packRustMarket(
  input: RustMarketInput,
  owned: boolean,
  spilloverHouseholdIds?: ReadonlySet<string>
) {
  const scratch = owned ? newBinaryScratch() : sharedBinaryScratch;
  let { u32Scratch, f64Scratch } = scratch;
  if (!Number.isSafeInteger(input.turn) || input.turn < 0) throw new Error("Invalid market turn");

  const numAccounts = input.accounts.length;
  const numOffers = input.offers.length;
  const numOrders = input.orders.length;
  const rowLength = numOffers * OFFER_U32_WIDTH + numOrders * ORDER_U32_WIDTH;
  // Stage rows at the front of the output until the lane count is known.
  // Reserve the settlement index and room for typical eligibility lists.
  // Larger tails still grow to their exact size once we've indexed the orders.
  const headerLength = 22;
  const minimumLength = headerLength + rowLength + numOrders + 1;
  if (minimumLength > u32Scratch.length) {
    u32Scratch = new Uint32Array(minimumLength + Math.ceil(rowLength / 3));
  }
  const rows = u32Scratch.subarray(0, rowLength);
  const offerU32 = rows.subarray(0, numOffers * OFFER_U32_WIDTH);
  const orderU32 = rows.subarray(numOffers * OFFER_U32_WIDTH);

  const offerF64Start = numAccounts * 2;
  const orderF64Start = offerF64Start + numOffers * OFFER_F64_WIDTH;
  const baseF64Length = orderF64Start + numOrders * ORDER_F64_WIDTH;
  if (baseF64Length + 1 > f64Scratch.length) {
    // Every market appends a sensitivity slot, and each order can add a
    // quantity and a spend group. Avoid immediately doubling a fresh buffer.
    f64Scratch = new Float64Array(baseF64Length + 1 + 2 * numOrders);
  }
  const acctCredit = f64Scratch.subarray(numAccounts, offerF64Start);
  acctCredit.fill(0);
  const offerF64 = f64Scratch.subarray(offerF64Start, orderF64Start);
  const orderF64 = f64Scratch.subarray(orderF64Start, baseF64Length);

  // Each account, offer and order must grow its own ID index by one.
  // Check the size after insertion to avoid looking up every key twice.
  // A failed pack discards these local maps.
  // 1. Index accounts & validate
  const acctIdxById = new Map<string, number>();
  let accountsSortedById = true;
  for (let i = 0; i < numAccounts; i++) {
    const a = input.accounts[i];
    if (i > 0 && compareId(input.accounts[i - 1].id, a.id) > 0) accountsSortedById = false;
    acctIdxById.set(a.id, i);
    if (!a.id || acctIdxById.size !== i + 1) throw new Error("Duplicate or empty account id");
    f64Scratch[i] = nonNegative(a.cash, "operating cash");
  }
  if (input.credit) {
    for (const [id, line] of Object.entries(input.credit)) {
      const idx = acctIdxById.get(id);
      if (idx === undefined) throw new Error("Unknown credit account");
      const amount = nonNegative(line, "intra-turn credit");
      if (amount > 0) acctCredit[idx] = amount;
    }
  }

  // String interners for commodities, books, lanes, countries, states
  const commList: string[] = [];
  const commMap = new Map<string, number>();
  const internComm = (s: string): number => {
    let idx = commMap.get(s);
    if (idx === undefined) {
      idx = commList.length;
      commList.push(s);
      commMap.set(s, idx);
    }
    return idx;
  };
  const bookList: string[] = [];
  const bookMap = new Map<string, number>();
  const internBook = (s: string): number => {
    let idx = bookMap.get(s);
    if (idx === undefined) {
      idx = bookList.length;
      bookList.push(s);
      bookMap.set(s, idx);
    }
    return idx;
  };
  const laneComm: number[] = [];
  const laneBook: number[] = [];
  // A lane always uses the same commodity and book slots. Resolve the
  // three indices together on the first visit, in the original row order.
  type LaneSlots = { lane: number; ci: number; bi: number };
  const lanesByCommodity = new Map<string, Map<string, LaneSlots>>();
  const internLane = (commodity: string, book: string): LaneSlots => {
    let lanes = lanesByCommodity.get(commodity);
    if (!lanes) {
      lanes = new Map();
      lanesByCommodity.set(commodity, lanes);
    }
    let slots = lanes.get(book);
    if (!slots) {
      const ci = internComm(commodity);
      const bi = internBook(book);
      slots = { lane: laneComm.length, ci, bi };
      laneComm.push(ci);
      laneBook.push(bi);
      lanes.set(book, slots);
    }
    return slots;
  };
  const countryList: string[] = [];
  const countryMap = new Map<string, number>();
  const internCountry = (s: string | undefined): number => {
    if (!s) return NONE;
    let idx = countryMap.get(s);
    if (idx === undefined) {
      idx = countryList.length;
      countryList.push(s);
      countryMap.set(s, idx);
    }
    return idx;
  };
  const stateList: string[] = [];
  const stateMap = new Map<string, number>();
  const internState = (s: string | undefined): number => {
    if (!s) return NONE;
    let idx = stateMap.get(s);
    if (idx === undefined) {
      idx = stateList.length;
      stateList.push(s);
      stateMap.set(s, idx);
    }
    return idx;
  };

  // 2. Index offers & validate
  const offerIdxById = new Map<string, number>();
  const nextInLane = new Int32Array(numOffers).fill(-1);
  const lastInLane: number[] = [];
  const offerNames: string[] = [];
  for (let i = 0; i < numOffers; i++) {
    const offer = input.offers[i];
    offerIdxById.set(offer.id, i);
    if (!offer.id || offerIdxById.size !== i + 1) throw new Error("Duplicate or empty offer id");
    const aIdx = acctIdxById.get(offer.accountId);
    if (aIdx === undefined) throw new Error("Unknown seller account");
    const unitPrice = nonNegative(offer.unitPrice, "offer price");
    const hasInternal = offer.internalUnitPrice != null;
    const internalPrice = hasInternal
      ? nonNegative(offer.internalUnitPrice!, "internal offer price")
      : 0;
    const units = nonNegative(offer.units, "offer units");
    const avail = Math.min(
      units,
      offer.deliverableUnits == null
        ? units
        : nonNegative(offer.deliverableUnits, "delivery ceiling")
    );
    const { lane, ci, bi } = internLane(offer.commodity, offer.book);
    const previous = lastInLane[lane];
    if (previous !== undefined) nextInLane[previous] = i;
    lastInLane[lane] = i;
    offerNames.push(offer.id);
    const uBase = i * OFFER_U32_WIDTH;
    offerU32[uBase] = aIdx;
    offerU32[uBase + 1] = lane;
    offerU32[uBase + 2] = ci;
    offerU32[uBase + 3] = bi;
    offerU32[uBase + 4] = internCountry(offer.countryId);
    offerU32[uBase + 5] = internState(offer.stateId);
    offerU32[uBase + 6] =
      (offer.sellOutsideFirst ? FF_SELL_OUTSIDE_FIRST : 0) |
      (hasInternal ? FF_HAS_INTERNAL_PRICE : 0);
    offerU32[uBase + 7] = i; // filled with id rank below if not sorted
    const fBase = i * OFFER_F64_WIDTH;
    offerF64[fBase] = avail;
    offerF64[fBase + 1] = unitPrice;
    offerF64[fBase + 2] = internalPrice;
    offerF64[fBase + 3] = 0;
  }
  // Compute dense id rank for offers (O(N) fast path when already sorted by id)
  let offersSortedById = true;
  for (let i = 1; i < numOffers; i++) {
    if (compareId(offerNames[i - 1], offerNames[i]) > 0) {
      offersSortedById = false;
      break;
    }
  }
  if (!offersSortedById) {
    const order = Array.from({ length: numOffers }, (_, i) => i);
    order.sort((a, b) => compareId(offerNames[a], offerNames[b]));
    for (let rank = 0; rank < numOffers; rank++) {
      offerU32[order[rank] * OFFER_U32_WIDTH + 7] = rank;
    }
  }

  // 3. Index orders & validate
  const orderIdxById = new Map<string, number>();
  let ordersSortedById = true;

  // Reference the first order instead of duplicating its fields per group.
  const firstQuantityOrder = new Map<string, number>();
  const qtyGroupMax: number[] = [];
  const spendGroupMap = new Map<string, number>();
  const spendGroupMax: number[] = [];

  const eligSetByRef = new Map<readonly string[], number>();
  const eligSetLists: Uint32Array[] = [];
  let totalEligEntries = 0;

  const spillBookIdxs: number[] = [];
  const fbOfferIdxs: number[] = [];
  const fbSetByRef = new Map<readonly string[], { start: number; length: number }>();

  for (let i = 0; i < numOrders; i++) {
    const order = input.orders[i];
    if (ordersSortedById && i > 0 && compareId(input.orders[i - 1].id, order.id) > 0)
      ordersSortedById = false;
    orderIdxById.set(order.id, i);
    if (!order.id || orderIdxById.size !== i + 1) throw new Error("Duplicate or empty order id");
    const aIdx = acctIdxById.get(order.accountId);
    if (aIdx === undefined) throw new Error("Unknown buyer account");
    const units = nonNegative(order.units, "order units");
    const maxPrice = nonNegative(order.maximumUnitPrice, "limit price");
    let contractPrice = 0;
    const hasContract = order.contractUnitPrice != null;
    if (hasContract) {
      contractPrice = nonNegative(order.contractUnitPrice!, "contract price");
      if (!order.supplierOfferId || contractPrice > maxPrice)
        throw new Error("Contract price requires a named supplier within the buyer limit");
    }
    let qgIdx = NONE;
    if (order.quantityGroup) {
      const { id, maximumUnits } = order.quantityGroup;
      nonNegative(maximumUnits, "group quantity");
      if (!id) throw new Error("Missing purchase group identity");
      const first = firstQuantityOrder.get(id);
      if (first === undefined) {
        qgIdx = qtyGroupMax.length;
        qtyGroupMax.push(maximumUnits);
        firstQuantityOrder.set(id, i);
      } else {
        const prior = input.orders[first];
        qgIdx = orderU32[first * ORDER_U32_WIDTH + ORDER_QUANTITY_GROUP];
        if (
          prior.accountId !== order.accountId ||
          prior.commodity !== order.commodity ||
          prior.book !== order.book ||
          qtyGroupMax[qgIdx] !== maximumUnits ||
          prior.countryId !== order.countryId
        )
          throw new Error("Inconsistent purchase group");
      }
    }
    const hasMaxSpend = order.maximumSpend != null;
    const maxSpend = hasMaxSpend ? nonNegative(order.maximumSpend!, "order spending limit") : 0;
    const prio = order.priority ?? 0;
    if (order.priority != null && !Number.isFinite(order.priority))
      throw new Error("Invalid priority");
    let sgIdx = NONE;
    if (order.spendGroup) {
      nonNegative(order.spendGroup.maximumSpend, "spend group limit");
      const existing = spendGroupMap.get(order.spendGroup.id);
      if (existing === undefined) {
        sgIdx = spendGroupMax.length;
        spendGroupMax.push(order.spendGroup.maximumSpend);
        spendGroupMap.set(order.spendGroup.id, sgIdx);
      } else {
        sgIdx = existing;
      }
    }

    let eligIdx = NONE;
    if (order.eligibleOfferIds) {
      let existing = eligSetByRef.get(order.eligibleOfferIds);
      if (existing === undefined) {
        existing = eligSetLists.length;
        // The same slots feed both the u32 market input and receipt replay.
        // Keep duplicates in order, and drop unknown suppliers from the tail.
        const resolved = new Uint32Array(order.eligibleOfferIds.length);
        let count = 0;
        // Tariff exclusions usually leave long runs in the original book
        // order. Check the exact ID before using the next slot, including
        // after a skip, duplicate, reordered list or change of book.
        let expected = -1;
        for (let k = 0; k < order.eligibleOfferIds.length; k++) {
          const name = order.eligibleOfferIds[k];
          const fi: number | undefined =
            expected >= 0 && offerNames[expected] === name ? expected : offerIdxById.get(name);
          if (fi !== undefined) {
            resolved[count++] = fi;
            expected = nextInLane[fi];
          }
        }
        eligSetLists.push(count === resolved.length ? resolved : resolved.slice(0, count));
        totalEligEntries += count;
        eligSetByRef.set(order.eligibleOfferIds, existing);
      }
      eligIdx = existing;
    }

    const spillStart = spillBookIdxs.length;
    let spillLen = 0;
    if (order.spillBooks && order.spillBooks.length > 0) {
      for (let k = 0; k < order.spillBooks.length; k++) {
        spillBookIdxs.push(internBook(order.spillBooks[k]));
      }
      spillLen = order.spillBooks.length;
    }

    let fbStart = fbOfferIdxs.length;
    let fbLen = 0;
    if (order.fallbackOfferIds && order.fallbackOfferIds.length > 0) {
      const cached = fbSetByRef.get(order.fallbackOfferIds);
      if (cached) {
        fbStart = cached.start;
        fbLen = cached.length;
      } else {
        for (let k = 0; k < order.fallbackOfferIds.length; k++) {
          const fi = offerIdxById.get(order.fallbackOfferIds[k]);
          fbOfferIdxs.push(fi !== undefined ? fi : NONE);
        }
        fbLen = order.fallbackOfferIds.length;
        fbSetByRef.set(order.fallbackOfferIds, { start: fbStart, length: fbLen });
      }
    }

    const { lane, ci, bi } = internLane(order.commodity, order.book);
    const regStateStr = order.book.startsWith("state:") ? order.book.slice(6) : order.stateId;
    const supIdx = order.supplierOfferId
      ? (offerIdxById.get(order.supplierOfferId) ?? UNKNOWN_SUPPLIER)
      : NONE;

    let oflags = 0;
    if (order.wholeUnits) oflags |= OF_WHOLE_UNITS;
    if (order.afterMarket) oflags |= OF_AFTER_MARKET;
    if (order.fallbackCashOnly) oflags |= OF_FALLBACK_CASH_ONLY;
    if (order.homeCountryFirst) oflags |= OF_HOME_COUNTRY_FIRST;
    if (order.fairShare) oflags |= OF_FAIR_SHARE;
    if (order.stateFirstAfterHigherPriority) oflags |= OF_STATE_FIRST_AFTER_HIGHER;
    if (order.internalAccountingSiteId) oflags |= OF_HAS_INTERNAL_SITE;
    if (hasMaxSpend) oflags |= OF_HAS_MAX_SPEND;
    if (hasContract) oflags |= OF_HAS_CONTRACT_PRICE;
    if (order.supplierOfferId) oflags |= OF_HAS_SUPPLIER_OFFER_ID;
    if (order.demandStep && order.demandStep > 0) oflags |= OF_HAS_DEMAND_STEP_POS;

    const uBase = i * ORDER_U32_WIDTH;
    orderU32[uBase] = aIdx;
    orderU32[uBase + 1] = lane;
    orderU32[uBase + 2] = ci;
    orderU32[uBase + 3] = bi;
    orderU32[uBase + 4] = internCountry(order.countryId);
    orderU32[uBase + 5] = internState(order.stateId);
    orderU32[uBase + 6] = internState(regStateStr);
    orderU32[uBase + 7] = supIdx;
    orderU32[uBase + 8] = eligIdx;
    orderU32[uBase + ORDER_QUANTITY_GROUP] = qgIdx;
    orderU32[uBase + 10] = sgIdx;
    orderU32[uBase + 11] = spillStart;
    orderU32[uBase + 12] = spillLen;
    orderU32[uBase + 13] = fbStart;
    orderU32[uBase + 14] = fbLen;
    orderU32[uBase + 15] = oflags;

    const fBase = i * ORDER_F64_WIDTH;
    orderF64[fBase] = units;
    orderF64[fBase + 1] = maxPrice;
    orderF64[fBase + 2] = maxSpend;
    orderF64[fBase + 3] = contractPrice;
    orderF64[fBase + 4] = prio;
  }

  // Settlement order indices (O(N) check if already sorted)
  const compareOrders = (ia: number, ib: number) => {
    const a = input.orders[ia];
    const b = input.orders[ib];
    return (
      (b.priority ?? 0) - (a.priority ?? 0) ||
      Number(!!b.supplierOfferId) - Number(!!a.supplierOfferId) ||
      compareId(a.id, b.id)
    );
  };
  let ordersSorted = true;
  for (let i = 1; i < numOrders; i++) {
    if (compareOrders(i - 1, i) > 0) {
      ordersSorted = false;
      break;
    }
  }
  // Market-first accounts
  const marketFirstAccts: number[] = [];
  if (input.marketFirstAccounts) {
    for (const id of input.marketFirstAccounts) {
      const idx = acctIdxById.get(id);
      if (idx !== undefined) marketFirstAccts.push(idx);
    }
  }

  // Blocked pairs
  const blockedEdges: number[] = [];
  if (input.blockedAccountPairs) {
    for (const [acct, blocked] of input.blockedAccountPairs) {
      const a = acctIdxById.get(acct);
      if (a === undefined) continue;
      for (const other of blocked) {
        const b = acctIdxById.get(other);
        if (b !== undefined) {
          blockedEdges.push(a, b);
        }
      }
    }
  }

  // Spillover units by order
  const spOrderIdxs: number[] = [];
  const spUnits: number[] = [];
  if (owned) {
    for (const [id, oi] of orderIdxById) {
      const order = input.orders[oi];
      if (
        spilloverHouseholdIds &&
        (!spilloverHouseholdIds.has(order.accountId) || (order.demandStep ?? 0) > 0)
      )
        continue;
      spOrderIdxs.push(oi);
      spUnits.push(input.spilloverUnitsByOrder?.get(id) ?? 0);
    }
  } else if (input.spilloverUnitsByOrder && input.trackCountryBooks) {
    for (const [id, u] of input.spilloverUnitsByOrder) {
      const oi = orderIdxById.get(id);
      if (oi !== undefined) {
        spOrderIdxs.push(oi);
        spUnits.push(u);
      }
    }
  }

  // Demand curve preference factors
  const prefAcctIdxs: number[] = [];
  const prefVals: number[] = [];
  if (input.demandCurve?.preferenceByAccount) {
    for (const [id, val] of Object.entries(input.demandCurve.preferenceByAccount)) {
      const ai = acctIdxById.get(id);
      if (ai !== undefined) {
        prefAcctIdxs.push(ai);
        prefVals.push(val);
      }
    }
  }

  let hflags = 0;
  if (input.trackCountryBooks === true) hflags |= HF_TRACK_COUNTRY_BOOKS;
  if (input.deferWholePurchasesOnOverdraft) hflags |= HF_DEFER_WHOLE_ON_OVERDRAFT;
  if (input.ownSitesFirst) hflags |= HF_OWN_SITES_FIRST;
  if (input.trackInternalDeliveries) hflags |= HF_TRACK_INTERNAL_DELIV;
  if (input.omitReceiptFills) hflags |= HF_OMIT_RECEIPT_FILLS;
  if (input.demandCurve) hflags |= HF_HAS_DEMAND_CURVE;
  if (prefAcctIdxs.length > 0) hflags |= HF_HAS_PREF_FACTORS;
  if (blockedEdges.length > 0) hflags |= HF_HAS_BLOCKED_PAIRS;

  const numLanes = laneComm.length;
  const numEligSets = eligSetLists.length;
  const numBlockedEdges = blockedEdges.length / 2;

  const rowStart = headerLength + numLanes * 2;
  const totalU32 =
    rowStart +
    rowLength +
    numOrders +
    (numEligSets + 1) +
    totalEligEntries +
    spillBookIdxs.length +
    fbOfferIdxs.length +
    marketFirstAccts.length +
    blockedEdges.length +
    spOrderIdxs.length +
    prefAcctIdxs.length;

  if (totalU32 > u32Scratch.length) {
    u32Scratch = new Uint32Array(totalU32);
  }
  const u32s = u32Scratch.subarray(0, totalU32);
  // TypedArray.set handles overlapping ranges. Move both tables before
  // writing the header, even if a large tail required a new backing store.
  u32s.set(rows, rowStart);
  u32s[0] = hflags;
  u32s[1] = numAccounts;
  u32s[2] = numOffers;
  u32s[3] = numOrders;
  u32s[4] = numLanes;
  u32s[5] = commList.length;
  u32s[6] = bookList.length;
  u32s[7] = countryList.length;
  u32s[8] = stateList.length;
  u32s[9] = qtyGroupMax.length;
  u32s[10] = spendGroupMax.length;
  u32s[11] = numEligSets;
  u32s[12] = commMap.get("freight") ?? NONE;
  u32s[13] = commMap.get("energy") ?? NONE;
  u32s[14] = numBlockedEdges;
  u32s[15] = totalEligEntries;
  u32s[16] = spillBookIdxs.length;
  u32s[17] = fbOfferIdxs.length;
  u32s[18] = marketFirstAccts.length;
  u32s[19] = spOrderIdxs.length;
  u32s[20] = prefAcctIdxs.length;
  let stateFirstCommMask = 0;
  for (let ci = 0; ci < commList.length && ci < 32; ci++) {
    if (isCountryBookCommodity(commList[ci])) {
      stateFirstCommMask |= 1 << ci;
    }
  }
  u32s[21] = stateFirstCommMask >>> 0;

  u32s.set(laneComm, headerLength);
  u32s.set(laneBook, headerLength + numLanes);
  const orderU32Start = rowStart + numOffers * OFFER_U32_WIDTH;
  let u = rowStart + rowLength;
  if (ordersSorted) {
    for (let i = 0; i < numOrders; i++) u32s[u + i] = i;
  } else {
    const indices = Array.from({ length: numOrders }, (_, i) => i).sort(compareOrders);
    u32s.set(indices, u);
  }
  u += numOrders;

  let eOff = 0;
  u32s[u++] = 0;
  for (let i = 0; i < numEligSets; i++) {
    eOff += eligSetLists[i].length;
    u32s[u++] = eOff;
  }
  for (let i = 0; i < numEligSets; i++) {
    u32s.set(eligSetLists[i], u);
    u += eligSetLists[i].length;
  }
  u32s.set(spillBookIdxs, u);
  u += spillBookIdxs.length;
  u32s.set(fbOfferIdxs, u);
  u += fbOfferIdxs.length;
  u32s.set(marketFirstAccts, u);
  u += marketFirstAccts.length;
  u32s.set(blockedEdges, u);
  u += blockedEdges.length;
  u32s.set(spOrderIdxs, u);
  u += spOrderIdxs.length;
  u32s.set(prefAcctIdxs, u);

  const totalF64 =
    baseF64Length +
    qtyGroupMax.length +
    spendGroupMax.length +
    spUnits.length +
    1 +
    prefVals.length;
  if (totalF64 > f64Scratch.length) {
    const grown = new Float64Array(Math.max(totalF64, f64Scratch.length * 2));
    grown.set(f64Scratch.subarray(0, baseF64Length));
    f64Scratch = grown;
  }
  const f64s = f64Scratch.subarray(0, totalF64);
  let f = baseF64Length;
  f64s.set(qtyGroupMax, f);
  f += qtyGroupMax.length;
  f64s.set(spendGroupMax, f);
  f += spendGroupMax.length;
  const spilloverF64Start = f;
  f64s.set(spUnits, f);
  f += spUnits.length;
  f64s[f++] = input.demandCurve?.priceSensitivity ?? 0;
  f64s.set(prefVals, f);

  if (!owned) Object.assign(sharedBinaryScratch, { u32Scratch, f64Scratch });
  return {
    u32s,
    f64s,
    acctIdxById,
    orderIdxById,
    // Preserve the already resolved, immutable route lists for buyer replay.
    // These are independent of both the packed buffer and shared scratch.
    resolvedEligibility: eligSetByRef.size
      ? { indices: eligSetByRef, lists: eligSetLists }
      : undefined,
    accountsSortedById,
    offersSortedById,
    ordersSortedById,
    orderU32Start,
    offerF64Start,
    orderF64Start,
    quantityGroupF64Start: baseF64Length,
    spilloverF64Start,
    spilloverOrderIndices: spOrderIdxs,
    commList,
    bookList,
    countryList,
    stateList,
  };
}

export type PackedRustMarket = ReturnType<typeof packRustMarket>;

export function marketOfferUnitsSlot(packed: PackedRustMarket, index: number) {
  return packed.offerF64Start + index * OFFER_F64_WIDTH;
}

export function marketOrderUnitsSlot(packed: PackedRustMarket, index: number) {
  return packed.orderF64Start + index * ORDER_F64_WIDTH;
}

export function marketOrderAccountIndex(packed: PackedRustMarket, index: number) {
  return packed.u32s[packed.orderU32Start + index * ORDER_U32_WIDTH];
}

export function marketOrderFlagsSlot(packed: PackedRustMarket, index: number) {
  return packed.orderU32Start + index * ORDER_U32_WIDTH + 15;
}

export function marketQuantityGroup(packed: PackedRustMarket, index: number) {
  return packed.u32s[packed.orderU32Start + index * ORDER_U32_WIDTH + ORDER_QUANTITY_GROUP];
}

export function marketSpendGroup(packed: PackedRustMarket, index: number) {
  return packed.u32s[packed.orderU32Start + index * ORDER_U32_WIDTH + 10];
}

export function unpackRustMarket(
  input: RustMarketInput,
  packed: PackedRustMarket,
  outBytes: Uint8Array,
  activeOrderMask?: Uint8Array,
  orderSlots?: {
    bySlot: (ProducerMarketResult["orders"][number] | undefined)[];
    slotsById?: readonly number[];
  }
): ProducerMarketResult {
  const { f64s, commList, bookList, countryList, stateList } = packed;
  // Decode output directly via aligned typed array views
  const hdr = new Uint32Array(outBytes.buffer, outBytes.byteOffset, 16);
  const outNumAccounts = hdr[0];
  const outNumOffers = hdr[1];
  const outNumOrders = hdr[2];
  const outNumPrices = hdr[3];
  const outNumFills = hdr[4];
  const outNumSupSets = hdr[5];
  const outTotalSupElems = hdr[6];
  const outNumIntDeliv = hdr[7];
  const outNumCBooks = hdr[8];
  const outNumRBooks = hdr[9];
  const tradeCount = hdr[10] + hdr[11] * 4294967296;

  const outTotalF64 =
    outNumAccounts +
    outNumOffers * MARKET_OUTPUT_OFFER_WIDTH +
    outNumOrders * MARKET_OUTPUT_ORDER_WIDTH +
    outNumPrices * 3 +
    outNumFills * 3 +
    outNumIntDeliv +
    outNumCBooks * 8 +
    outNumRBooks * 2;
  const outF64 = new Float64Array(
    outBytes.buffer,
    outBytes.byteOffset + MARKET_OUTPUT_HEADER_BYTES,
    outTotalF64
  );
  const u32ByteOff = outBytes.byteOffset + MARKET_OUTPUT_HEADER_BYTES + outTotalF64 * 8;
  const outTotalU32 =
    outNumPrices * 2 +
    outNumFills * 8 +
    (outNumSupSets + 1) +
    outTotalSupElems +
    outNumIntDeliv * 2 +
    outNumCBooks * 2 +
    outNumRBooks * 2;
  const outU32 = new Uint32Array(outBytes.buffer, u32ByteOff, outTotalU32);

  let rf = 0;
  const accountsOut: ProducerMarketResult["accounts"] = new Array(outNumAccounts);
  for (let i = 0; i < outNumAccounts; i++) {
    accountsOut[i] = { id: input.accounts[i].id, cash: outF64[rf++] };
  }

  const offersOut: ProducerMarketResult["offers"] = new Array(outNumOffers);
  const offerIds = new Array<string>(outNumOffers);
  for (let i = 0; i < outNumOffers; i++) {
    const soldUnits = outF64[rf++];
    const internalDeliveredUnits = outF64[rf++];
    const deliveredUnits = outF64[rf++];
    const revenue = outF64[rf++];
    const internalValue = outF64[rf++];
    const row: ProducerMarketResult["offers"][number] = {
      id: (offerIds[i] = input.offers[i].id),
      offeredUnits: f64s[marketOfferUnitsSlot(packed, i)],
      soldUnits,
      internalDeliveredUnits,
      deliveredUnits,
      revenue,
    };
    if (!Number.isNaN(internalValue)) row.internalValue = internalValue;
    offersOut[i] = row;
  }

  const ordersOut: ProducerMarketResult["orders"] = [];
  const slotsById = orderSlots?.slotsById;
  const receiptOrders: RustMarketInput["orders"][number][] = [];
  const orderIds = new Array<string>(outNumOrders);
  for (let i = 0; i < outNumOrders; i++) {
    const deliveredUnits = outF64[rf++];
    const cost = outF64[rf++];
    const internalCost = outF64[rf++];
    const internalDeliveredUnits = outF64[rf++];
    orderIds[i] = input.orders[i].id;
    if (activeOrderMask && activeOrderMask[i] === 0) continue;
    const row: ProducerMarketResult["orders"][number] = {
      id: orderIds[i],
      requestedUnits: input.orders[i].units,
      deliveredUnits,
      cost,
    };
    if (!Number.isNaN(internalCost)) row.internalCost = internalCost;
    if (!Number.isNaN(internalDeliveredUnits)) row.internalDeliveredUnits = internalDeliveredUnits;
    // Keep the solver positions for planning inputs before sorting the public rows.
    if (orderSlots) orderSlots.bySlot[i] = row;
    if (!slotsById) ordersOut.push(row);
    if (activeOrderMask) receiptOrders.push(input.orders[i]);
  }

  // A prepared preview already sorted the fixed slots. An inactive
  // template has no result in this pass, even if it appeared earlier.
  if (orderSlots && slotsById) {
    for (const slot of slotsById) {
      const row = orderSlots.bySlot[slot];
      if (row) ordersOut.push(row);
    }
  }

  let ru = 0;
  const pricesOut: ProducerMarketResult["prices"] = new Array(outNumPrices);
  for (let i = 0; i < outNumPrices; i++) {
    const units = outF64[rf++];
    const value = outF64[rf++];
    const unitPrice = outF64[rf++];
    const ci = outU32[ru++];
    const bi = outU32[ru++];
    pricesOut[i] = {
      commodity: commList[ci],
      book: bookList[bi],
      units,
      value,
      unitPrice,
    };
  }
  pricesOut.sort((a, b) => compareId(bookKey(a.commodity, a.book), bookKey(b.commodity, b.book)));

  // Decode supplier offer sets table first so fills share exact array references
  const fillsU32Base = ru;
  ru += outNumFills * 8;
  const supOffsetsBase = ru;
  ru += outNumSupSets + 1;
  const supElemsBase = ru;
  const supplierRows: string[][] = new Array(outNumSupSets);
  const supplierIds = (s: number): string[] => {
    const existing = supplierRows[s];
    if (existing) return existing;
    const s0 = outU32[supOffsetsBase + s];
    const s1 = outU32[supOffsetsBase + s + 1];
    const ids: string[] = new Array(s1 - s0);
    for (let k = s0; k < s1; k++) ids[k - s0] = offerIds[outU32[supElemsBase + k]];
    return (supplierRows[s] = ids);
  };
  const supSetTable = outNumSupSets > 0 ? lazyRows(supplierRows, supplierIds) : supplierRows;
  ru += outTotalSupElems;

  const fillsF64 = outF64.subarray(rf, rf + outNumFills * 3);
  const fillsU32 = outU32.subarray(fillsU32Base, fillsU32Base + outNumFills * 8);
  const backing: ProducerTradeReceipt["fills"] = new Array(outNumFills);
  const materializeFill = (i: number): ProducerTradeReceipt["fills"][number] => {
    const existing = backing[i];
    if (existing) return existing;
    const fb = i * 3;
    const unitPrice = fillsF64[fb];
    const units = fillsF64[fb + 1];
    const reservedUnits = fillsF64[fb + 2];
    const ub = fillsU32Base + i * 8;
    const oi = outU32[ub];
    const fl = outU32[ub + 1];
    const sc = outU32[ub + 2];
    const bc = outU32[ub + 3];
    const ss = outU32[ub + 4];
    const sb = outU32[ub + 5];
    const supSetIdx = outU32[ub + 6];
    const fill: ProducerTradeReceipt["fills"][number] = {
      orderId: orderIds[oi],
      kind: (fl & FL_INTERNAL) !== 0 ? "internalTransfer" : "sale",
      unitPrice,
      units,
    };
    if (reservedUnits === reservedUnits) fill.reservedUnits = reservedUnits;
    if (sc !== NONE) fill.sellerCountry = countryList[sc];
    if (bc !== NONE) fill.buyerCountry = countryList[bc];
    if (ss !== NONE) fill.sellerState = stateList[ss];
    if ((fl & FL_HOME_COUNTRY) !== 0) fill.homeCountry = true;
    if (sb !== NONE) fill.spillBook = bookList[sb];
    if (fl !== 0) {
      if ((fl & FL_HAS_OWN_TIER) !== 0) fill.ownTier = ((fl >> 4) & 3) as 0 | 1 | 2;
      if ((fl & FL_SKIP_OUTSIDE_FIRST) !== 0) fill.skipOutsideFirst = true;
    }
    if (supSetIdx !== NONE) fill.supplierOfferIds = supplierIds(supSetIdx);
    backing[i] = fill;
    return fill;
  };
  const fills = outNumFills < 129 ? backing : lazyRows(backing, materializeFill);
  if (outNumFills < 129) for (let i = 0; i < outNumFills; i++) materializeFill(i);
  rf += outNumFills * 3;
  rustBinaryFillViews.set(fills, {
    fillsU32,
    fillsF64,
    supSetTable,
    eligibility: packed.resolvedEligibility && { ...packed.resolvedEligibility, offerIds },
    books: bookList,
    states: stateList,
  });
  registerRustBinaryFills(fills, {
    count: outNumFills,
    fillsU32,
    fillsF64,
    orderIds,
    countries: countryList,
    states: stateList,
    books: bookList,
    supSetTable,
    native: {
      fillsU32,
      fillsF64,
      orderIds,
      countryStrings: countryList,
      stateStrings: stateList,
      bookStrings: bookList,
      offerIds,
      supOffsets: outU32.subarray(supOffsetsBase, supElemsBase),
      supElems: outU32.subarray(supElemsBase, supElemsBase + outTotalSupElems),
    },
  });

  let internalDeliveries: ProducerMarketResult["internalDeliveries"];
  if (input.trackInternalDeliveries) {
    const arr: NonNullable<ProducerMarketResult["internalDeliveries"]> = new Array(outNumIntDeliv);
    for (let i = 0; i < outNumIntDeliv; i++) {
      const units = outF64[rf++];
      const fi = outU32[ru++];
      const oi = outU32[ru++];
      arr[i] = { offerId: offerIds[fi], orderId: orderIds[oi], units };
    }
    arr.sort((a, b) => compareId(a.offerId, b.offerId) || compareId(a.orderId, b.orderId));
    internalDeliveries = markTrustedPlainRows(arr);
  }

  let countryBooks: FundedCountryBookRow[] | undefined;
  let regionalBooks: ProducerMarketResult["regionalBooks"];
  if (input.trackCountryBooks === true) {
    const cRows: FundedCountryBookRow[] = new Array(outNumCBooks);
    for (let i = 0; i < outNumCBooks; i++) {
      const supply = outF64[rf++];
      const demand = outF64[rf++];
      const imports = outF64[rf++];
      const exports = outF64[rf++];
      const requested = outF64[rf++];
      const funded = outF64[rf++];
      const filled = outF64[rf++];
      const spilloverRequested = outF64[rf++];
      const cIdx = outU32[ru++];
      const commIdx = outU32[ru++];
      const row: FundedCountryBookRow = {
        countryId: countryList[cIdx],
        commodity: commList[commIdx],
        supply,
        demand,
        imports,
        exports,
      };
      if (!Number.isNaN(requested)) row.requested = requested;
      if (!Number.isNaN(funded)) row.funded = funded;
      if (!Number.isNaN(filled)) row.filled = filled;
      if (!Number.isNaN(spilloverRequested)) row.spilloverRequested = spilloverRequested;
      cRows[i] = row;
    }
    countryBooks = markTrustedPlainRows(sortFundedCountryBookRows(cRows));
    if (outNumRBooks > 0) {
      const rRows: NonNullable<ProducerMarketResult["regionalBooks"]> = new Array(outNumRBooks);
      for (let i = 0; i < outNumRBooks; i++) {
        const funded = outF64[rf++];
        const filled = outF64[rf++];
        const sIdx = outU32[ru++];
        const commIdx = outU32[ru++];
        rRows[i] = { stateId: stateList[sIdx], commodity: commList[commIdx], funded, filled };
      }
      rRows.sort((a, b) => compareId(a.stateId, b.stateId) || compareId(a.commodity, b.commodity));
      regionalBooks = markTrustedPlainRows(rRows);
    }
  }

  const tradeReceipt: ProducerTradeReceipt = {
    turn: input.turn,
    offers: input.offers,
    orders: activeOrderMask ? receiptOrders : input.orders,
    ...(!input.omitReceiptFills && input.blockedAccountPairs?.size
      ? {
          blockedAccountPairs: [...input.blockedAccountPairs].map(
            ([account, blocked]) => [account, [...blocked]] as const
          ),
        }
      : {}),
    fills,
    tradeCount,
  };

  return {
    accounts: markTrustedPlainRows(sortById(accountsOut, packed.accountsSortedById)),
    tradeReceipt,
    offers: markTrustedPlainRows(sortById(offersOut, packed.offersSortedById)),
    orders: markTrustedPlainRows(
      sortById(ordersOut, packed.ordersSortedById || slotsById !== undefined)
    ),
    ...(internalDeliveries ? { internalDeliveries } : {}),
    prices: markTrustedPlainRows(pricesOut),
    ...(countryBooks ? { countryBooks } : {}),
    ...(regionalBooks ? { regionalBooks } : {}),
  };
}

function approxEqual(a: number, b: number, relTol = 1e-9, absTol = 1e-9): boolean {
  if (a === b) return true;
  const diff = Math.abs(a - b);
  return diff <= Math.max(absTol, relTol * Math.max(Math.abs(a), Math.abs(b)));
}

export function diffProducerMarketResults(
  ts: ProducerMarketResult,
  rust: ProducerMarketResult
): string[] {
  const diffs: string[] = [];
  if (ts.accounts.length !== rust.accounts.length) {
    diffs.push(`accounts.length ts=${ts.accounts.length} rust=${rust.accounts.length}`);
  } else {
    for (let i = 0; i < ts.accounts.length; i++) {
      const a = ts.accounts[i];
      const b = rust.accounts[i];
      if (a.id !== b.id || !approxEqual(a.cash, b.cash)) {
        diffs.push(`account[${i}] ts=${a.id}:${a.cash} rust=${b.id}:${b.cash}`);
        if (diffs.length >= 10) return diffs;
      }
    }
  }
  if (ts.orders.length !== rust.orders.length) {
    diffs.push(`orders.length ts=${ts.orders.length} rust=${rust.orders.length}`);
  } else {
    for (let i = 0; i < ts.orders.length; i++) {
      const a = ts.orders[i];
      const b = rust.orders[i];
      if (
        a.id !== b.id ||
        !approxEqual(a.deliveredUnits, b.deliveredUnits) ||
        !approxEqual(a.cost, b.cost)
      ) {
        diffs.push(
          `order[${i}] ${a.id} ts=(${a.deliveredUnits},${a.cost}) rust=(${b.deliveredUnits},${b.cost})`
        );
        if (diffs.length >= 10) return diffs;
      }
    }
  }
  return diffs;
}
