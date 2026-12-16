import type { LedgerEntry } from "@/lib/ledger/types";
import { BSON, ObjectId } from "mongodb";
import type { CompletedLedgerTurn } from "./repositories/ledgerTurnoverByTurn";
import type { Bond } from "./types/bond";
import type { CorporateSector, Corporation } from "./types/corporation";

const unsupported = new Error("Use the MongoDB decoder");
const Type = BSON.BSONType;
const CACHE_SIZE = 1 << 16;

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

// Only the common subset in turn projections. On an unfamiliar value or
// layout, discard the partial result and decode the entire original document
// with BSON, including its validation and default type promotion.
function readDocument(
  bytes: Buffer,
  start: number,
  end: number,
  array: boolean,
  depth: number,
  names: string[]
): BSON.Document {
  if (depth > 10 || end - start < 5 || bytes[end - 1] !== 0) throw unsupported;
  const result: BSON.Document = array ? [] : {};
  let index = 0;
  let offset = start + 4;
  while (offset < end - 1) {
    const type = bytes[offset++];
    const keyStart = offset;
    while (offset < end - 1 && bytes[offset] !== 0) offset++;
    if (offset >= end - 1) throw unsupported;
    const key = array ? index++ : readText(bytes, keyStart, offset, names);
    offset++;
    let value: unknown;
    switch (type) {
      case Type.double:
        value = bytes.readDoubleLE(offset);
        offset += 8;
        break;
      case Type.int:
        value = bytes.readInt32LE(offset);
        offset += 4;
        break;
      case Type.string: {
        const length = bytes.readInt32LE(offset);
        offset += 4;
        const next = offset + length;
        if (length < 1 || next >= end || bytes[next - 1] !== 0) throw unsupported;
        value = readText(bytes, offset, next - 1, names);
        offset = next;
        break;
      }
      case Type.object:
      case Type.array: {
        const length = bytes.readInt32LE(offset);
        if (length < 5 || offset + length >= end) throw unsupported;
        value = readDocument(bytes, offset, offset + length, type === Type.array, depth + 1, names);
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
        value = new Date(Number(bytes.readBigInt64LE(offset)));
        offset += 8;
        break;
      case Type.null:
        value = null;
        break;
      default:
        throw unsupported;
    }
    result[key] = value;
  }
  if (offset !== end - 1) throw unsupported;
  return result;
}

/** For the turn's projected snapshots with default BSON options only.
 * In-memory databases can return decoded documents even when raw was requested.
 */
function decodeSnapshots<
  T extends CorporateSector | Corporation | Bond | CompletedLedgerTurn | LedgerEntry,
>(rows: (Uint8Array | T)[]): T[] {
  if (rows.every((row): row is T => !(row instanceof Uint8Array))) return rows;
  const names = new Array<string>(CACHE_SIZE);
  return rows.map((row) => {
    if (!(row instanceof Uint8Array)) return row;
    if (Buffer.isBuffer(row) && row.length >= 5 && row.readInt32LE(0) === row.length) {
      try {
        return readDocument(row, 0, row.length, false, 0, names) as T;
      } catch (error) {
        if (error !== unsupported && !(error instanceof RangeError)) throw error;
      }
    }
    return BSON.deserialize(row) as T;
  });
}

export const decodeSectorSnapshots = decodeSnapshots<CorporateSector>;
export const decodeCorporationSnapshots = decodeSnapshots<Corporation>;
export const decodeBondSnapshots = decodeSnapshots<Bond>;
export const decodeLedgerTurnoverSnapshots = decodeSnapshots<CompletedLedgerTurn>;
export const decodeLedgerEntries = decodeSnapshots<LedgerEntry>;
