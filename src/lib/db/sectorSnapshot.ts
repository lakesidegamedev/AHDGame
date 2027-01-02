import type { NPP } from "./types/npp";
import type { ResetMetricSnapshot } from "@/lib/resetMetrics/rules/snapshot";
import type { LedgerEntry } from "@/lib/ledger/types";
import { BSON, ObjectId, type FindCursor } from "mongodb";
import type { CompletedLedgerTurn } from "./repositories/ledgerTurnoverByTurn";
import type { FundedSovereignCouponClaim } from "./types/budget";
import type { Bond } from "./types/bond";
import type { CorporateSector, Corporation } from "./types/corporation";
import type { IndexFundRedemptionQueueEntry } from "./types/indexFund";
import type { MacroMetricsDoc } from "./types/macroMetrics";
import type { StateMetrics } from "./types/stateMetrics";

type NppCashSnapshot = Pick<NPP, "_id" | "countryId" | "nppInvestmentCashAnchor">;
type CouponSnapshot = {
  budgetId: string;
  paidLocal?: number;
  paidScale?: number;
  claim: FundedSovereignCouponClaim;
};

type ProjectedSnapshot =
  | CorporateSector
  | Bond
  | CompletedLedgerTurn
  | NppCashSnapshot
  | LedgerEntry
  | MacroMetricsDoc
  | StateMetrics
  | ResetMetricSnapshot
  | CouponSnapshot
  | IndexFundRedemptionQueueEntry;

const unsupported = new Error("Use the MongoDB decoder");
const Type = BSON.BSONType;
const CACHE_SIZE = 1 << 16;
const FIELD_CACHE_SIZE = 1 << 13;

// Projected turn documents repeat millions of short field names, commodity names
// and book IDs. The slot is only a hint. Compare every ASCII byte before
// reusing a string, including when two strings collide.
function readText(bytes: Buffer, start: number, end: number, names: string[]) {
  const size = end - start;
  const slot =
    ((bytes[start] << 10) + (bytes[start + 1] << 5) + (size << 3) + bytes[end - 1]) &
    (CACHE_SIZE - 1);
  const cached = names[slot];
  if (cached && cached.length === size) {
    let i = 0;
    while (i < size && cached.charCodeAt(i) === bytes[start + i]) i++;
    if (i === size) return cached;
  }
  const key = bytes.toString("utf8", start, end);
  // Let BSON handle DBRefs, special property assignment and ambiguous UTF-8.
  if (key.startsWith("$") || key === "__proto__" || key.includes("\uFFFD")) throw unsupported;
  if (size <= 64 && size === key.length) names[slot] = key;
  return key;
}

// A batch of companies often has many copies of the same starting research.
// Length only selects a candidate. Match the entire BSON array before copying
// its strings, and keep each company's returned list independently editable.
type TechLists = Map<number, { bytes: Buffer; ids: string[] }>;

// Only ASCII field names reach this cache. Store complete words and the
// final word ending in the zero terminator. Keep no input buffers alive.
type Field = { key: string; words: number[]; last: number };

function rememberField(key: string, bytes: Buffer, offset: number): Field {
  const words: number[] = [];
  for (let i = 0; i + 4 <= key.length; i += 4) words.push(bytes.readInt32LE(offset + i));
  const last = key.length >= 3 ? bytes.readInt32LE(offset + key.length - 3) : 0;
  return { key, words, last };
}

function fieldMatches(expected: Field, bytes: Buffer, view: DataView, offset: number, end: number) {
  const { key, words, last } = expected;
  const stop = offset + key.length;
  if (stop >= end - 1) return false;
  if (key.length < 3) {
    if (bytes[stop] !== 0) return false;
    for (let i = 0; i < key.length; i++) if (bytes[offset + i] !== key.charCodeAt(i)) return false;
    return true;
  }
  // The final word covers the terminator and the last three bytes.
  // This can overlap the last complete word of the name.
  if (view.getInt32(stop - 3, true) !== last) return false;
  for (let w = 0; w < words.length; w++) {
    if (view.getInt32(offset + w * 4, true) !== words[w]) return false;
  }
  return true;
}

// Only the common subset in turn projections. On an unfamiliar value or
// layout, discard the partial result and decode the entire original document
// with BSON, including its validation and default type promotion.
function readDocument(
  view: DataView,
  bytes: Buffer,
  start: number,
  end: number,
  array: boolean,
  depth: number,
  names: string[],
  fields: Field[],
  patterns: Map<string, Field>,
  tech?: TechLists
): BSON.Document {
  if (depth > 10 || end - start < 5 || bytes[end - 1] !== 0) throw unsupported;
  // Large projections have many optional fields in varying orders. Build
  // those roots as dictionaries, then restore the normal BSON prototype.
  // Size is a hint only. Nested documents and arrays use the usual path.
  const wide = depth === 0 && end - start >= 2 * 1024;
  const result: BSON.Document = array ? [] : wide ? Object.create(null) : {};
  let index = 0;
  let offset = start + 4;
  let previous = 0;
  while (offset < end - 1) {
    const type = bytes[offset++];
    const keyStart = offset;
    let key: number | string;
    if (array) {
      key = index++;
      while (offset < end - 1 && bytes[offset] !== 0) offset++;
      if (offset >= end - 1) throw unsupported;
    } else {
      // Adjacent documents often repeat fields in the same order. Predict
      // the name from its predecessor and prefix to avoid a separate scan
      // for its terminator. Check every byte and the terminator on a hit.
      const field = (previous ^ (bytes[offset] << 6) ^ bytes[offset + 1]) & (FIELD_CACHE_SIZE - 1);
      const expected = fields[field];
      if (expected && fieldMatches(expected, bytes, view, offset, end)) {
        key = expected.key;
        offset += key.length;
      } else {
        while (offset < end - 1 && bytes[offset] !== 0) offset++;
        if (offset >= end - 1) throw unsupported;
        key = readText(bytes, keyStart, offset, names);
        if (key.length <= 64 && key.length === offset - keyStart) {
          let pattern = patterns.get(key);
          if (!pattern) {
            pattern = rememberField(key, bytes, keyStart);
            if (patterns.size < FIELD_CACHE_SIZE) patterns.set(key, pattern);
          }
          fields[field] = pattern;
        }
      }
      previous = (bytes[keyStart] << 3) + (key.length << 8) + bytes[offset - 1];
    }
    offset++;
    let value: unknown;
    switch (type) {
      case Type.double:
        value = view.getFloat64(offset, true);
        offset += 8;
        break;
      case Type.int:
        value = view.getInt32(offset, true);
        offset += 4;
        break;
      case Type.string: {
        const length = view.getInt32(offset, true);
        offset += 4;
        const next = offset + length;
        if (length < 1 || next >= end || bytes[next - 1] !== 0) throw unsupported;
        value = readText(bytes, offset, next - 1, names);
        offset = next;
        break;
      }
      case Type.object:
      case Type.array: {
        const length = view.getInt32(offset, true);
        if (length < 5 || offset + length >= end) throw unsupported;
        const source =
          tech && type === Type.array && key === "unlockedTechNodeIds" && length > 128
            ? bytes.subarray(offset, offset + length)
            : undefined;
        const prior = source && tech?.get(length);
        if (source && prior && source.equals(prior.bytes)) {
          value = prior.ids.slice();
        } else {
          value = readDocument(
            view,
            bytes,
            offset,
            offset + length,
            type === Type.array,
            depth + 1,
            names,
            fields,
            patterns
          );
          if (source && Array.isArray(value) && value.every((id) => typeof id === "string"))
            tech?.set(length, { bytes: source, ids: value });
        }
        offset += length;
        break;
      }
      case Type.objectId:
        if (offset + 12 >= end) throw unsupported;
        value = new ObjectId(bytes.subarray(offset, offset + 12));
        offset += 12;
        break;
      case Type.bool:
        if (bytes[offset] > 1) throw unsupported;
        value = bytes[offset++] === 1;
        break;
      case Type.date:
        value = new Date(
          view.getUint32(offset, true) + view.getInt32(offset + 4, true) * 4294967296
        );
        offset += 8;
        break;
      case Type.null:
        value = null;
        break;
      default:
        throw unsupported;
    }
    // Separate sequential array stores from named document properties.
    // The array branch advanced the index when it consumed the key.
    if (array) result[index - 1] = value;
    else result[key] = value;
  }
  if (offset !== end - 1) throw unsupported;
  if (wide) Object.setPrototypeOf(result, Object.prototype);
  return result;
}

/** For the turn's projected snapshots with default BSON options only.
 * In-memory databases can return decoded documents even when raw was requested.
 */
const sharedNames = new Array<string>(CACHE_SIZE);
const sharedFields = new Array<Field>(FIELD_CACHE_SIZE);
const sharedPatterns = new Map<string, Field>();

function createBatchDecoder<T extends ProjectedSnapshot | Corporation>(
  tech?: TechLists
): (rows: (Uint8Array | T)[]) => T[] {
  return (rows) => {
    const count = rows.length;
    if (count === 0) return rows as T[];
    let firstRaw = 0;
    while (firstRaw < count && !(rows[firstRaw] instanceof Uint8Array)) firstRaw++;
    if (firstRaw === count) return rows as T[];
    const out = new Array<T>(count);
    for (let i = 0; i < firstRaw; i++) out[i] = rows[i] as T;
    for (let i = firstRaw; i < count; i++) {
      const row = rows[i]!;
      if (!(row instanceof Uint8Array)) {
        out[i] = row;
        continue;
      }
      if (Buffer.isBuffer(row) && row.length >= 5 && row.readInt32LE(0) === row.length) {
        try {
          // Cursor rows can be slices of the same wire buffer. Restrict all
          // numeric reads, including nested fields, to this document.
          const view = new DataView(row.buffer, row.byteOffset, row.byteLength);
          out[i] = readDocument(
            view,
            row,
            0,
            row.length,
            false,
            0,
            sharedNames,
            sharedFields,
            sharedPatterns,
            tech
          ) as T;
          continue;
        } catch (error) {
          if (error !== unsupported && !(error instanceof RangeError)) throw error;
        }
      }
      out[i] = BSON.deserialize(row) as T;
    }
    return out;
  };
}

function decodeBatch<T extends ProjectedSnapshot | Corporation>(
  rows: (Uint8Array | T)[],
  tech?: TechLists
): T[] {
  return createBatchDecoder<T>(tech)(rows);
}

function decodeSnapshots<T extends ProjectedSnapshot>(rows: (Uint8Array | T)[]): T[] {
  return decodeBatch<T>(rows);
}

export const decodeSectorSnapshots = decodeSnapshots<CorporateSector>;
export function decodeCorporationSnapshots(rows: (Uint8Array | Corporation)[]) {
  return decodeBatch<Corporation>(rows, new Map());
}
export const decodeNppCashSnapshots = decodeSnapshots<NppCashSnapshot>;
export const decodeRedemptionSnapshots = decodeSnapshots<IndexFundRedemptionQueueEntry>;
export const decodeCouponSnapshots = decodeSnapshots<CouponSnapshot>;
export const decodeBondSnapshots = decodeSnapshots<Bond>;
export const decodeLedgerTurnoverSnapshots = decodeSnapshots<CompletedLedgerTurn>;
export const decodeLedgerEntries = decodeSnapshots<LedgerEntry>;
export const decodeMacroMetricSnapshots = decodeSnapshots<MacroMetricsDoc>;
export const decodeStateMetricSnapshots = decodeSnapshots<StateMetrics>;
export const decodeMetricSnapshots = decodeSnapshots<ResetMetricSnapshot>;

/**
 * For an untransformed raw sector cursor only. Drain each server batch in
 * order. While its bytes are decoded, let the driver fetch one more batch.
 * Only one operation owns the cursor at any time, including on failure.
 */
export async function readSectorSnapshots(cursor: FindCursor<Buffer>): Promise<CorporateSector[]> {
  // Test databases can supply only toArray and already-decoded documents.
  if (typeof cursor.readBufferedDocuments !== "function")
    return decodeSectorSnapshots(await cursor.toArray());

  const sectors: CorporateSector[] = [];
  const decodeBatch = createBatchDecoder<CorporateSector>();
  try {
    let more = await cursor.hasNext();
    while (more) {
      const rows = cursor.readBufferedDocuments();
      if (cursor.closed) {
        for (const row of decodeBatch(rows)) sectors.push(row);
        break;
      }
      const [next, batch] = await Promise.allSettled([
        cursor.hasNext(),
        // Give the driver a chance to send getMore before synchronous decoding.
        new Promise<void>((resolve) => setImmediate(resolve)).then(() => decodeBatch(rows)),
      ]);
      if (next.status === "rejected") throw next.reason;
      if (batch.status === "rejected") throw batch.reason;
      for (const row of batch.value) sectors.push(row);
      more = next.value;
    }
  } finally {
    await cursor.close();
  }
  return sectors;
}
