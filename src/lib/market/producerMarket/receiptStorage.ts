/** Immutable content-addressed chunks keep full turn receipts below Mongo's document limit. */
import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import { promisify, types } from "node:util";
import {
  gunzipSync,
  zstdCompress,
  zstdCompressSync,
  zstdDecompressSync,
  constants,
} from "node:zlib";
import { Binary, type Db } from "mongodb";
import { producerEconomyTurnChunksCollection } from "@/lib/db/repositories/producerEconomyTurnChunks";
import { runInLanes } from "@/lib/turn/settlementLanes";
import {
  binaryDictionaryId,
  decodeBinaryDictionary,
  decodeBinaryFills,
  encodeBinaryFills,
  encodeRegisteredBinaryFillsNative,
  isBinaryFillChunk,
} from "./receiptBinaryFills";
import {
  binaryTableDictionaryId,
  decodeBinaryTable,
  decodeBinaryTableDictionary,
  encodeBinaryTable,
  isBinaryTableChunk,
  type TableReferences,
} from "./receiptBinaryTables";
import {
  createPlainReceiptValidator,
  hasTrustedPlainRows,
  markTrustedPlainObject,
  markTrustedPlainRows,
  serializePlainObjectRows,
  stageDirectRows,
} from "./receiptPlainRows";
import {
  encodeBinaryFillsChunksNative,
  hashAndCompressReceiptChunksNativeAsync,
  rustProducerMarketBackend,
} from "./rustBridge";

interface ReceiptChunk {
  _id: string;
  payload: Binary | string;
}
export interface EncodedReceipt {
  payload: string;
  digest: string;
  chunks: ReceiptChunk[];
}
// Only chunks hashed and encoded by this call path can use byte-for-byte
// read-back verification. Reconstructed or mutated chunks still need decoding.
const encodedChunks = new WeakMap<ReceiptChunk, { id: string; payload: Binary | string }>();
const newChunk = (id: string, payload: Binary | string): ReceiptChunk => {
  const chunk = { _id: id, payload };
  encodedChunks.set(chunk, { id, payload: chunk.payload });
  return chunk;
};
const ARRAY_CHUNK_BYTES = 4 * 1024 * 1024;
const TABLE_CHUNK_BYTES = ARRAY_CHUNK_BYTES;
const TABLE_ROWS_PER_CHUNK = 8192;
const DOCUMENT_LIMIT = 12 * 1024 * 1024;
const ROOT_DECODE_LIMIT = 16 * 1024 * 1024;
const CHUNK_DECODE_LIMIT = 2 * TABLE_CHUNK_BYTES;
const COMPRESSION_LANES = 12;
const NATIVE_BATCH_BYTES = 32 * 1024 * 1024;
const NATIVE_BATCH_CHUNKS = 64;
const NATIVE_MIN_CHUNK_BYTES = 64 * 1024;
const STAGE_BATCH_SIZE = 32;
const STAGE_LANES = 4;
const ZSTD_CHUNK_OPTIONS = { params: { [constants.ZSTD_c_compressionLevel]: -3 } };
const ZSTD_OPTIONS = { params: { [constants.ZSTD_c_compressionLevel]: -1 } };
const ZSTD_DOCUMENT_FALLBACK = { params: { [constants.ZSTD_c_compressionLevel]: 1 } };
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const compressAsync = promisify(zstdCompress);
const chunkBytes = (payload: Binary | string): Buffer => {
  if (typeof payload === "string") return Buffer.from(payload, "base64");
  if (payload instanceof Binary) return Buffer.from(payload.buffer);
  // The in-memory DB copies BSON values as plain objects in tests.
  const copied = payload as { buffer?: Record<string, number> };
  if (copied.buffer && typeof copied.buffer === "object")
    return Buffer.from(Object.values(copied.buffer));
  throw new Error("Invalid producer receipt chunk payload");
};
const decode = (payload: Binary | string, limit: number) => {
  const bytes = chunkBytes(payload);
  return bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
    ? zstdDecompressSync(bytes, { maxOutputLength: limit })
    : gunzipSync(bytes, { maxOutputLength: limit });
};

// Inspect accessors without creating a property descriptor for each field.
const lookupGetter = Reflect.get(Object.prototype, "__lookupGetter__") as (
  this: object,
  key: string | number
) => (() => unknown) | undefined;

const PLAIN_DIRECT = 0;
const NEEDS_VISIT = 1;
const EXOTIC = 2;
type VisitClass = typeof PLAIN_DIRECT | typeof NEEDS_VISIT | typeof EXOTIC;

function serializePlainPrimitiveObject(item: object): string | null {
  if (Object.getPrototypeOf(item) !== Object.prototype) return null;
  const rec = item as Record<string, unknown>;
  if (
    "$producerReceiptArray" in rec ||
    "$producerReceiptVersion" in rec ||
    "$producerReceiptObject" in rec ||
    "$producerReceiptTable" in rec
  )
    throw new Error("Reserved producer receipt field");
  if (typeof rec.toJSON === "function") return null;
  const proxy = types.isProxy(rec);
  const serializedFields: string[] | undefined = proxy ? [] : undefined;
  // Snapshot exotic rows so stringify does not read their getters a second time.
  let snapshot: Record<string, unknown> | undefined;
  if (
    !proxy &&
    "toJSON" in rec &&
    !Object.hasOwn(Object.getOwnPropertyDescriptor(rec, "toJSON") ?? {}, "value")
  )
    snapshot = Object.create(null) as Record<string, unknown>;
  for (const key in rec) {
    if (key.startsWith("$producerReceipt")) throw new Error("Reserved producer receipt field");
    const descriptor = proxy ? undefined : Object.getOwnPropertyDescriptor(rec, key);
    if (proxy ? !Object.hasOwn(rec, key) : !descriptor) continue;
    if (key === "__proto__") return null;
    if (!snapshot && descriptor?.get) {
      snapshot = Object.create(null) as Record<string, unknown>;
      for (const previous in rec) {
        if (previous === key) break;
        if (Object.hasOwn(rec, previous)) snapshot[previous] = rec[previous];
      }
    }
    const val = descriptor && !descriptor.get ? descriptor.value : rec[key];
    const t = typeof val;
    if (t === "object" && val !== null) return null;
    if (t === "function" || t === "symbol" || t === "bigint") return null;
    if (snapshot) snapshot[key] = val;
    // A proxy can enumerate integer keys out of order.
    if (serializedFields && val !== undefined)
      serializedFields.push(`${JSON.stringify(key)}:${JSON.stringify(val)}`);
  }
  if (serializedFields) return `{${serializedFields.join(",")}}`;
  return JSON.stringify(snapshot ?? rec);
}

type RawChunk = { id: string; bytes: Buffer };
function prepareTableChunk(
  rows: unknown[],
  start: number,
  visitCell: (value: object) => unknown
): { json: string; count: number } | null {
  const end = Math.min(rows.length, start + TABLE_ROWS_PER_CHUNK);
  const first = rows[start];
  if (!first || typeof first !== "object" || Array.isArray(first)) return null;
  const keys: string[][] = [];
  const shapes = new Map<string, number>();
  const values: unknown[][] = [];
  let lastNames: string[] | undefined;
  let lastPosition = -1;
  for (let index = start; index < end; index++) {
    const row = rows[index];
    if (row === null || typeof row !== "object" || Array.isArray(row)) {
      if (values.length >= 129) break;
      return null;
    }
    const record = row as Record<string, unknown>;
    const entries = Object.keys(record);
    const names: string[] = [];
    const cells: unknown[] = [];
    let compatible = true;
    for (const key of entries) {
      if (key === "__proto__" || key.startsWith("$producerReceipt")) {
        compatible = false;
        break;
      }
      let value: unknown = record[key];
      if (Array.isArray(value)) {
        if (
          value.length > 128 ||
          !value.every(
            (cell) =>
              cell === null ||
              typeof cell === "string" ||
              typeof cell === "number" ||
              typeof cell === "boolean"
          )
        )
          value = visitCell(value);
      }
      if (value === undefined) continue;
      if (
        value !== null &&
        typeof value !== "string" &&
        typeof value !== "number" &&
        typeof value !== "boolean" &&
        !(typeof value === "object" && "$producerReceiptArray" in value) &&
        !(
          Array.isArray(value) &&
          value.every(
            (cell) =>
              cell === null ||
              typeof cell === "string" ||
              typeof cell === "number" ||
              typeof cell === "boolean"
          )
        )
      ) {
        compatible = false;
        break;
      }
      names.push(key);
      cells.push(value);
    }
    if (!compatible) {
      if (values.length >= 129) break;
      return null;
    }
    const sameShape =
      lastNames?.length === names.length && names.every((name, i) => name === lastNames?.[i]);
    const shape = sameShape ? undefined : JSON.stringify(names);
    let position = sameShape ? lastPosition : shapes.get(shape!);
    if (position === undefined) {
      position = keys.length;
      shapes.set(shape!, position);
      keys.push(names);
    }
    lastNames = names;
    lastPosition = position;
    values.push([position, ...cells]);
  }
  if (values.length < 129) return null;
  let count = values.length;
  let json = JSON.stringify({ $producerReceiptTable: 1, keys, rows: values });
  while (Buffer.byteLength(json) > TABLE_CHUNK_BYTES && count > 129) {
    count = Math.ceil(count / 2);
    json = JSON.stringify({ $producerReceiptTable: 1, keys, rows: values.slice(0, count) });
  }
  return Buffer.byteLength(json) <= TABLE_CHUNK_BYTES ? { json, count } : null;
}

function decodeTableChunk(value: unknown): unknown[] | null {
  if (!value || typeof value !== "object" || !("$producerReceiptTable" in value)) return null;
  if (value.$producerReceiptTable !== 1 || !("keys" in value) || !("rows" in value))
    throw new Error("Invalid producer receipt table chunk");
  const { keys, rows } = value;
  if (
    !Array.isArray(keys) ||
    !Array.isArray(rows) ||
    keys.some(
      (shape) =>
        !Array.isArray(shape) ||
        shape.some(
          (key) =>
            typeof key !== "string" || key === "__proto__" || key.startsWith("$producerReceipt")
        ) ||
        new Set(shape).size !== shape.length
    )
  )
    throw new Error("Invalid producer receipt table chunk");
  return rows.map((cells: unknown) => {
    if (
      !Array.isArray(cells) ||
      typeof cells[0] !== "number" ||
      !Number.isInteger(cells[0]) ||
      !keys[cells[0]]
    )
      throw new Error("Invalid producer receipt table row");
    const shape = keys[cells[0]];
    if (cells.length !== shape.length + 1) throw new Error("Invalid producer receipt table row");
    const row: Record<string, unknown> = {};
    for (let index = 0; index < shape.length; index++) {
      const cell = cells[index + 1];
      if (
        cell !== null &&
        !["string", "number", "boolean"].includes(typeof cell) &&
        !(cell && typeof cell === "object" && "$producerReceiptArray" in cell) &&
        !(
          Array.isArray(cell) &&
          cell.every(
            (value) =>
              value === null ||
              typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"
          )
        )
      )
        throw new Error("Invalid producer receipt table row");
      row[shape[index]] = cell;
    }
    return row;
  });
}

type ChunkArray = { $producerReceiptArray: string[]; count: number };
type ChunkObject = { $producerReceiptObject: ChunkArray };

function prepareReceipt(
  value: unknown,
  checkBudget?: () => void,
  options?: {
    trustedPlain?: boolean;
    onChunk?: (id: string, bytes: Buffer) => void;
    preencodedBinary?: { $producerReceiptArray: string[]; count: number } | null;
    initialChunkIds?: readonly string[];
    preencodedTables?: WeakMap<unknown[], ChunkArray>;
    failedBinaryTables?: WeakSet<unknown[]>;
    failedBinaryTablePrefixes?: WeakMap<unknown[], string[]>;
    preencodedObjects?: WeakMap<object, ChunkObject>;
  }
) {
  const chunkIds = new Set<string>(options?.initialChunkIds);
  const chunks: RawChunk[] = [];
  const stringListChunks = new Map<string, { $producerReceiptArray: string[]; count: number }>();
  function saveChunk(json: string, encoded?: Buffer, prehashed?: string): string {
    const bytes = encoded ?? Buffer.from(json, "utf8");
    const id = prehashed ?? hash(bytes);
    if (!chunkIds.has(id)) {
      chunkIds.add(id);
      if (options?.onChunk) options.onChunk(id, bytes);
      else chunks.push({ id, bytes });
    }
    return id;
  }
  const arrays = new WeakMap<unknown[], unknown>();
  const directArrays = new WeakSet<unknown[]>();
  let sectorTailFields: unknown;
  if (options?.trustedPlain && value && typeof value === "object") {
    const root = value as Record<string, unknown>;
    const request = root.request as Record<string, unknown> | undefined;
    const result = root.result as Record<string, unknown> | undefined;
    sectorTailFields = root.sectorTailFields;
    for (const candidate of [root.targets, root.capacities, request?.producers, result?.producers])
      if (Array.isArray(candidate)) directArrays.add(candidate);
  }
  let inspected = 0;
  function canSerializeDirectly(item: unknown, depth = 0): boolean {
    if (checkBudget && (inspected++ & 1023) === 0) checkBudget();
    if (!item || typeof item !== "object")
      return typeof item !== "bigint" && typeof item !== "function" && typeof item !== "symbol";
    if (depth > 32 || "toJSON" in item) return false;
    if (Array.isArray(item)) {
      if (arrays.has(item) || (depth > 0 && item.length > 128)) return false;
      let stringCharacters = depth > 0 && item.length > 8 ? 2 : 0;
      for (let index = 0; index < item.length; index++) {
        const cell: unknown = item[index];
        if (
          (cell === undefined && !Object.hasOwn(item, index)) ||
          (cell !== null && typeof cell === "object" && !canSerializeDirectly(cell, depth + 1)) ||
          typeof cell === "bigint" ||
          typeof cell === "function" ||
          typeof cell === "symbol"
        )
          return false;
        if (typeof cell === "string" && stringCharacters > 0) stringCharacters += cell.length + 3;
        else stringCharacters = 0;
      }
      return stringCharacters <= 256 || stringCharacters > ARRAY_CHUNK_BYTES;
    }
    const record = item as Record<string, unknown>;
    if (
      record.constructor !== Object ||
      "$producerReceiptArray" in record ||
      "$producerReceiptVersion" in record ||
      "$producerReceiptObject" in record ||
      "$producerReceiptTable" in record
    )
      return false;
    for (const key of Object.keys(record)) {
      if (key === "__proto__" || (key[0] === "$" && key.startsWith("$producerReceipt")))
        return false;
      const cell = record[key];
      if (cell !== null && typeof cell === "object") {
        if (!canSerializeDirectly(cell, depth + 1)) return false;
      } else if (typeof cell === "bigint" || typeof cell === "function" || typeof cell === "symbol")
        return false;
    }
    return true;
  }
  type JsonRows = { body: string; bytes: number };
  function saveBatches(batches: Iterable<JsonRows>): string[] {
    const ids: string[] = [];
    let parts: string[] = [];
    let size = 2;
    const flush = () => {
      if (!parts.length) return;
      checkBudget?.();
      ids.push(saveChunk(`[${parts.join(",")}]`));
      parts = [];
      size = 2;
    };
    for (const { body, bytes } of batches) {
      if (size + bytes > ARRAY_CHUNK_BYTES) flush();
      parts.push(body);
      size += bytes;
    }
    flush();
    return ids;
  }
  function* directBatches(rows: unknown[]): Iterable<JsonRows> {
    for (let start = 0; start < rows.length;) {
      checkBudget?.();
      let count = Math.min(128, rows.length - start);
      for (;;) {
        const body = JSON.stringify(rows.slice(start, start + count)).slice(1, -1);
        const bytes = Buffer.byteLength(body) + 1;
        if (bytes + 2 <= ARRAY_CHUNK_BYTES) {
          yield { body, bytes };
          break;
        }
        if (count === 1) throw new Error("Producer receipt row exceeds chunk limit");
        count = Math.ceil(count / 2);
      }
      start += count;
    }
  }
  function stageSectorTail(item: Record<string, unknown>) {
    const keys = Object.keys(item);
    if (keys.length <= 128) return undefined;
    const fragments: JsonRows[] = [];
    for (let start = 0; start < keys.length;) {
      let count = Math.min(128, keys.length - start);
      for (;;) {
        const fragment: Record<string, unknown> = {};
        for (let index = start; index < start + count; index++) {
          const key = keys[index];
          if (key === "__proto__")
            Object.defineProperty(fragment, key, {
              value: item[key],
              enumerable: true,
              writable: true,
              configurable: true,
            });
          else fragment[key] = item[key];
        }
        const body = JSON.stringify(canSerializeDirectly(fragment) ? fragment : visit(fragment));
        const bytes = Buffer.byteLength(body) + 1;
        if (bytes + 2 <= ARRAY_CHUNK_BYTES) {
          fragments.push({ body, bytes });
          break;
        }
        if (count === 1) return undefined;
        count = Math.ceil(count / 2);
      }
      start += count;
    }
    return {
      $producerReceiptObject: {
        $producerReceiptArray: saveBatches(fragments),
        count: fragments.length,
      },
    };
  }
  const binaryFills =
    options?.trustedPlain &&
    value &&
    typeof value === "object" &&
    "result" in value &&
    value.result &&
    typeof value.result === "object" &&
    "tradeReceipt" in value.result &&
    value.result.tradeReceipt &&
    typeof value.result.tradeReceipt === "object" &&
    "fills" in value.result.tradeReceipt &&
    Array.isArray(value.result.tradeReceipt.fills)
      ? value.result.tradeReceipt.fills
      : undefined;
  let binaryMarker =
    options && "preencodedBinary" in options ? options.preencodedBinary : undefined;
  if (binaryMarker === undefined && binaryFills) {
    const ids: string[] = [];
    const binary = encodeBinaryFills(binaryFills, (bytes, id) =>
      ids.push(saveChunk("", bytes, id))
    );
    if (binary)
      binaryMarker = {
        $producerReceiptArray: ids,
        count: binaryFills.length,
      };
  }
  function saveStringList(json: string, count: number): unknown {
    const cached = stringListChunks.get(json);
    if (cached) return cached;
    const bytes = Buffer.from(json, "utf8");
    if (bytes.length + 1 > ARRAY_CHUNK_BYTES) return undefined;
    const id = saveChunk(json, bytes);
    const marker = { $producerReceiptArray: [id], count };
    if (stringListChunks.size >= 16_384) stringListChunks.clear();
    stringListChunks.set(json, marker);
    return marker;
  }
  let visited = 0;
  const checkTraversal = () => {
    // Route graphs contain millions of scalar ids. Check in bounded traversal
    // batches rather than reading the host clock for every scalar.
    if ((visited++ & 1023) === 0) checkBudget?.();
  };
  function needsVisit(item: object): VisitClass {
    checkTraversal();
    if (types.isProxy(item)) return EXOTIC;
    const array = Array.isArray(item);
    const proto = Object.getPrototypeOf(item);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      return EXOTIC;
    if (
      "$producerReceiptArray" in item ||
      "$producerReceiptVersion" in item ||
      "$producerReceiptObject" in item ||
      "toJSON" in item
    )
      return EXOTIC;
    if (array) {
      if (arrays.has(item as unknown[])) return NEEDS_VISIT;
      const len = item.length;
      if (len > 128) return NEEDS_VISIT;
      let stringCharacters = len > 8 ? 2 : 0;
      for (let index = 0; index < len; index++) {
        const value: unknown = item[index];
        if (typeof value === "string" && stringCharacters > 0) stringCharacters += value.length + 3;
        else stringCharacters = 0;
        if (value !== null && typeof value === "object" && needsVisit(value) !== PLAIN_DIRECT)
          return NEEDS_VISIT;
      }
      return stringCharacters > 256 && stringCharacters <= ARRAY_CHUNK_BYTES
        ? NEEDS_VISIT
        : PLAIN_DIRECT;
    }
    const record = item as Record<string, unknown>;
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      if (
        key === "__proto__" ||
        (key[0] === "$" && key.startsWith("$producerReceipt")) ||
        lookupGetter.call(record, key)
      )
        return EXOTIC;
      const value = record[key];
      if (value !== null && typeof value === "object") {
        if (Array.isArray(value) && arrays.has(value)) return NEEDS_VISIT;
        if (Array.isArray(value) && value.length > 8) return NEEDS_VISIT;
        if (needsVisit(value) !== PLAIN_DIRECT) return NEEDS_VISIT;
      }
    }
    return PLAIN_DIRECT;
  }
  function visit(item: object): unknown {
    checkTraversal();
    if (Array.isArray(item)) {
      if (item === binaryFills && binaryMarker) return binaryMarker;
      const cached = arrays.get(item);
      if (cached !== undefined) return cached;
      const len = item.length;
      if (len > 128) {
        const preencoded = options?.preencodedTables?.get(item);
        if (preencoded) {
          for (const id of preencoded.$producerReceiptArray) chunkIds.add(id);
          arrays.set(item, preencoded);
          return preencoded;
        }
        if (options?.trustedPlain && item !== binaryFills) {
          // A nested list may already have a chunk id or require its own
          // chunk. Keeping that boundary also keeps the manifest hash stable.
          if (directArrays.has(item) && canSerializeDirectly(item)) {
            const marker = {
              $producerReceiptArray: saveBatches(directBatches(item)),
              count: len,
            };
            arrays.set(item, marker);
            return marker;
          }
          const prefix = options.failedBinaryTablePrefixes?.get(item);
          if (prefix) for (const id of prefix) chunkIds.add(id);
          if (!directArrays.has(item) && !options.failedBinaryTables?.has(item)) {
            const ids: string[] = [];
            const table = encodeBinaryTable(item, checkBudget, (bytes, id) =>
              ids.push(saveChunk("", bytes, id))
            );
            if (table) {
              const marker = {
                $producerReceiptArray: ids,
                count: len,
              };
              arrays.set(item, marker);
              return marker;
            }
          }
        }
        // Supplier/route lists are plain ids and normally fit one chunk. Native
        // array serialization avoids stringify + allocation for every individual id.
        // Keep the original row accounting (including its trailing comma allowance)
        // so existing content hashes and chunk boundaries remain unchanged.
        let stringCharacters = 2;
        let allStringsFit = true;
        for (let index = 0; index < len; index++) {
          if ((index & 1023) === 0) checkBudget?.();
          const row = item[index];
          if (typeof row !== "string") {
            allStringsFit = false;
            break;
          }
          stringCharacters += row.length + 3;
          if (stringCharacters > ARRAY_CHUNK_BYTES) {
            allStringsFit = false;
            break;
          }
        }
        if (allStringsFit) {
          checkBudget?.();
          const json = JSON.stringify(item);
          const marker = saveStringList(json, len);
          if (marker) {
            checkBudget?.();
            arrays.set(item, marker);
            return marker;
          }
        }
        const ids: string[] = [];
        let rows: string[] = [],
          bytes = 2;
        function flush(): void {
          if (!rows.length) return;
          checkBudget?.();
          const json = `[${rows.join(",")}]`;
          const id = saveChunk(json);
          checkBudget?.();
          ids.push(id);
          rows = [];
          bytes = 2;
        }
        for (let index = 0; index < len; index++) {
          if (options?.trustedPlain && rows.length === 0) {
            const table = prepareTableChunk(item, index, visit);
            if (table) {
              checkBudget?.();
              ids.push(saveChunk(table.json));
              index += table.count - 1;
              continue;
            }
          }
          if (options?.trustedPlain && index + 16 <= len) {
            let valid = true;
            for (let offset = 0; offset < 16; offset++) {
              const row = item[index + offset];
              if (row === undefined || typeof row === "function" || typeof row === "symbol") {
                valid = false;
                break;
              }
            }
            if (valid) {
              const batch = new Array<unknown>(16);
              for (let offset = 0; offset < 16; offset++) {
                const row = item[index + offset];
                batch[offset] = row !== null && typeof row === "object" ? visit(row) : row;
              }
              const serialized = JSON.stringify(batch);
              if (serialized !== undefined) {
                const body = serialized.slice(1, -1);
                const size = Buffer.byteLength(body, "utf8") + 1;
                if (bytes + size <= ARRAY_CHUNK_BYTES) {
                  rows.push(body);
                  bytes += size;
                  index += 15;
                  continue;
                }
              }
            }
          }
          // Compact nested supplier lists before serializing their containing row.
          // Otherwise every order/fill repeats the complete route graph.
          const row = item[index];
          let json: string | undefined;
          if (row !== null && typeof row === "object") {
            if (options?.trustedPlain) {
              json = JSON.stringify(visit(row));
            } else {
              const classification = needsVisit(row);
              if (classification === PLAIN_DIRECT) {
                json = JSON.stringify(row);
              } else {
                const fast = classification === EXOTIC ? serializePlainPrimitiveObject(row) : null;
                json = fast ?? JSON.stringify(visit(row));
              }
            }
          } else {
            json = JSON.stringify(row);
          }
          if (json === undefined) throw new Error("Unserializable producer receipt row");
          const size = Buffer.byteLength(json, "utf8") + 1;
          if (size + 2 > ARRAY_CHUNK_BYTES)
            throw new Error("Producer receipt row exceeds chunk limit");
          if (bytes + size > ARRAY_CHUNK_BYTES) flush();
          rows.push(json);
          bytes += size;
        }
        flush();
        const marker = { $producerReceiptArray: ids, count: len };
        arrays.set(item, marker);
        return marker;
      }
      if (len > 8 && len <= 128) {
        // Deduplicate repeated string-id lists (e.g. supplierOfferIds on routed fills)
        // when their inline JSON exceeds the marker overhead. Object arrays stay inline
        // up to 128 elements to preserve existing envelope hashing.
        let stringCharacters = 2;
        let allStrings = true;
        for (let index = 0; index < len; index++) {
          const row = item[index];
          if (typeof row !== "string") {
            allStrings = false;
            break;
          }
          stringCharacters += row.length + 3;
        }
        if (allStrings && stringCharacters > 256 && stringCharacters <= ARRAY_CHUNK_BYTES) {
          const json = JSON.stringify(item);
          const marker = saveStringList(json, len);
          if (marker) {
            arrays.set(item, marker);
            return marker;
          }
        }
      }
      // Rows that hold no large array come back as the same reference, so the
      // common case allocates nothing and stringifies the original.
      let copy: unknown[] | undefined;
      for (let i = 0; i < len; i++) {
        const el = item[i];
        const next = el !== null && typeof el === "object" ? visit(el) : el;
        if (copy) copy[i] = next;
        else if (next !== el) {
          copy = item.slice(0, i);
          copy[i] = next;
        }
      }
      const out = copy ?? item;
      if (!options?.trustedPlain || len > 8 || out !== item) arrays.set(item, out);
      return out;
    }
    if (options?.trustedPlain) {
      const rec = item as Record<string, unknown>;
      if (
        "$producerReceiptArray" in rec ||
        "$producerReceiptVersion" in rec ||
        "$producerReceiptObject" in rec ||
        "$producerReceiptTable" in rec
      )
        throw new Error("Reserved producer receipt field");
      const preencoded = options.preencodedObjects?.get(item);
      if (preencoded) {
        for (const id of preencoded.$producerReceiptObject.$producerReceiptArray) chunkIds.add(id);
        return preencoded;
      }
      if (item === sectorTailFields && item !== value && !("toJSON" in item)) {
        const marker = stageSectorTail(rec);
        if (marker) return marker;
      }
      let copy: Record<string, unknown> | undefined;
      for (const key of Object.keys(rec)) {
        if (key.startsWith("$producerReceipt")) throw new Error("Reserved producer receipt field");
        const original = rec[key];
        const next =
          original !== null && typeof original === "object"
            ? Array.isArray(original) && arrays.has(original)
              ? arrays.get(original)
              : visit(original)
            : original;
        if (next !== original) {
          copy ??= { ...rec };
          copy[key] = next;
        }
      }
      return copy ?? item;
    }
    if (
      "$producerReceiptArray" in item ||
      "$producerReceiptVersion" in item ||
      "$producerReceiptObject" in item ||
      "$producerReceiptTable" in item
    )
      throw new Error("Reserved producer receipt field");
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) {
      const entries = Object.entries(item);
      const out: Record<string, unknown> = {};
      for (let i = 0; i < entries.length; i++) {
        const [key, entry] = entries[i];
        out[key] = entry !== null && typeof entry === "object" ? visit(entry) : entry;
      }
      return out;
    }
    const rec = item as Record<string, unknown>;
    let copy: Record<string, unknown> | undefined;
    for (const key in rec) {
      if (!Object.prototype.hasOwnProperty.call(rec, key)) continue;
      if (key.startsWith("$producerReceipt")) throw new Error("Reserved producer receipt field");
      const original = rec[key];
      const next = original !== null && typeof original === "object" ? visit(original) : original;
      if (copy) {
        copy[key] = next;
      } else if (next !== original || key === "__proto__") {
        copy = {};
        for (const prevKey in rec) {
          if (!Object.prototype.hasOwnProperty.call(rec, prevKey)) continue;
          if (prevKey === key) break;
          copy[prevKey] = rec[prevKey];
        }
        if (key === "__proto__") {
          Object.defineProperty(copy, key, {
            value: next,
            enumerable: true,
            configurable: true,
            writable: true,
          });
        } else {
          copy[key] = next;
        }
      }
    }
    return copy ?? item;
  }
  const root = value !== null && typeof value === "object" ? visit(value) : value;
  return (tail?: Record<string, unknown>) => {
    let completed = root;
    if (tail !== undefined) {
      sectorTailFields = tail;
      completed = { ...(root as Record<string, unknown>), sectorTailFields: visit(tail) };
    }
    // One complete dependency manifest keeps decoding a single batched read,
    // even when a chunk contains references to another chunk.
    const ids = [...chunkIds];
    const json = JSON.stringify({ $producerReceiptVersion: 2, chunks: ids, value: completed });
    if (Buffer.byteLength(json) > ROOT_DECODE_LIMIT)
      throw new Error("Producer receipt manifest exceeds limit");
    return { json, chunks, ids };
  };
}

function finishReceipt(json: string, payload: string, chunks: ReceiptChunk[]): EncodedReceipt {
  if (Buffer.byteLength(payload) > DOCUMENT_LIMIT)
    throw new Error("Producer receipt document exceeds limit");
  return { payload, digest: hash(json), chunks };
}

export function encodeReceipt(value: unknown, checkBudget?: () => void): EncodedReceipt {
  const chunks: ReceiptChunk[] = [];
  const { json, chunks: rawChunks } = prepareReceipt(value, checkBudget)();
  for (const { id, bytes } of rawChunks)
    chunks.push(newChunk(id, new Binary(zstdCompressSync(bytes, ZSTD_CHUNK_OPTIONS))));
  checkBudget?.();
  let payload = zstdCompressSync(json, ZSTD_OPTIONS).toString("base64");
  if (payload.length > DOCUMENT_LIMIT)
    payload = zstdCompressSync(json, ZSTD_DOCUMENT_FALLBACK).toString("base64");
  checkBudget?.();
  return finishReceipt(json, payload, chunks);
}

export async function encodeReceiptAsync(
  value: unknown,
  checkBudget?: () => void,
  options?: {
    trustedPlain?: boolean;
    onCompressedBatch?: (chunks: ReceiptChunk[]) => Promise<void>;
    // Preparation can proceed while verification supplies the final root field.
    sectorTailFields?: Promise<Record<string, unknown> | undefined>;
  }
): Promise<EncodedReceipt> {
  const chunks = new Map<string, ReceiptChunk>();
  const tail = options?.sectorTailFields;
  void tail?.catch(() => undefined);
  const scheduled = new Set<string>();
  const writeBatch = options?.onCompressedBatch;
  const completed: ReceiptChunk[] = [];
  const flushes = new Set<Promise<void>>();
  let writeFailure: { error: unknown } | undefined;
  const flush = async (minimum: number) => {
    if (!writeBatch) return;
    while (completed.length >= minimum && !writeFailure) {
      if (flushes.size >= STAGE_LANES) {
        await Promise.race(flushes);
        continue;
      }
      const batch = completed.splice(0, STAGE_BATCH_SIZE);
      const job: Promise<void> = Promise.resolve()
        .then(() => writeBatch(batch))
        .catch((error: unknown) => {
          writeFailure ??= { error };
        })
        .finally(() => {
          flushes.delete(job);
        });
      flushes.add(job);
    }
  };
  const lanes: Promise<void>[] = Array.from({ length: COMPRESSION_LANES }, () => Promise.resolve());
  let failure: { index: number; error: unknown } | undefined;
  let json: string;
  let manifestIds: string[] = [];
  const scheduleChunk = (id: string, bytes: Buffer | null, compressed?: Uint8Array) => {
    if (scheduled.has(id)) return;
    const slot = scheduled.size;
    scheduled.add(id);
    const lane = slot % COMPRESSION_LANES;
    const compression = compressed
      ? lanes[lane]!.then(() => compressed)
      : slot < COMPRESSION_LANES
        ? compressAsync(bytes!, ZSTD_CHUNK_OPTIONS)
        : lanes[lane]!.then(() => compressAsync(bytes!, ZSTD_CHUNK_OPTIONS));
    lanes[lane] = compression
      .then(async (compressed) => {
        checkBudget?.();
        const chunk = newChunk(id, new Binary(compressed));
        chunks.set(id, chunk);
        if (writeBatch && !writeFailure) {
          completed.push(chunk);
          if (completed.length >= STAGE_BATCH_SIZE) await flush(STAGE_BATCH_SIZE);
        }
      })
      .catch((error: unknown) => {
        if (!failure || slot < failure.index) failure = { index: slot, error };
      });
  };
  const native = options?.trustedPlain && rustProducerMarketBackend() === "napi";
  let pending: { bytes: Buffer; ids?: string[]; index: number; prehashed?: string }[] = [];
  let pendingBytes = 0;
  let nativeWork = Promise.resolve();
  let nativeFailure: { error: unknown } | undefined;
  const compressPending = () => {
    if (!pending.length) return nativeWork;
    const batch = pending;
    const useNative = batch.length > 1 || pendingBytes >= NATIVE_MIN_CHUNK_BYTES;
    pending = [];
    pendingBytes = 0;
    nativeWork = nativeWork
      .then(async () => {
        if (nativeFailure) return;
        checkBudget?.();
        const encoded = useNative
          ? await hashAndCompressReceiptChunksNativeAsync(
              batch.map(({ bytes }) => bytes),
              -3
            )
          : null;
        for (let i = 0; i < batch.length; i++) {
          const { bytes, ids, index, prehashed } = batch[i];
          const result = encoded?.[i];
          const id = prehashed ?? result?.id ?? hash(bytes);
          if (ids) ids[index] = id;
          scheduleChunk(id, bytes, result?.data);
        }
      })
      .catch((error: unknown) => {
        nativeFailure = { error };
      });
    return nativeWork;
  };
  const drainNative = async () => {
    await compressPending();
    if (nativeFailure) throw nativeFailure.error;
  };
  const saveStaged = (bytes: Buffer, ids?: string[], prehashed?: string) => {
    if (!native) {
      const id = prehashed ?? hash(bytes);
      ids?.push(id);
      scheduleChunk(id, bytes);
      return;
    }
    if (pendingBytes + bytes.length > NATIVE_BATCH_BYTES || pending.length >= NATIVE_BATCH_CHUNKS)
      void compressPending();
    const index = ids?.length ?? 0;
    ids?.push("");
    pending.push({ bytes, ids, index, prehashed });
    pendingBytes += bytes.length;
  };
  const preencode = (
    encodeChunks: (onChunk: (bytes: Buffer, id?: string) => void) => Buffer[] | null,
    onFailure?: (ids: string[]) => void
  ) => {
    const ids: string[] = [];
    const encoded = encodeChunks((bytes, prehashed) => saveStaged(bytes, ids, prehashed));
    if (!encoded) onFailure?.(ids);
    return encoded ? ids : null;
  };
  try {
    let preencodedBinary: { $producerReceiptArray: string[]; count: number } | null | undefined;
    const root = value && typeof value === "object" ? (value as Record<string, unknown>) : null;
    const result = root?.result;
    const tradeReceipt =
      result && typeof result === "object"
        ? (result as Record<string, unknown>).tradeReceipt
        : null;
    const fills =
      tradeReceipt && typeof tradeReceipt === "object"
        ? (tradeReceipt as Record<string, unknown>).fills
        : null;
    if (options?.trustedPlain && Array.isArray(fills)) {
      const encoded = native
        ? await encodeRegisteredBinaryFillsNative(fills, encodeBinaryFillsChunksNative)
        : null;
      const ids = encoded
        ? encoded.map(({ id, data }) => {
            scheduleChunk(id, null, data);
            return id;
          })
        : preencode((onChunk) => encodeBinaryFills(fills, onChunk));
      preencodedBinary = ids ? { $producerReceiptArray: ids, count: fills.length } : null;
      await setImmediate();
    }
    const preencodedTables = new WeakMap<unknown[], ChunkArray>();
    const failedBinaryTables = new WeakSet<unknown[]>();
    const failedBinaryTablePrefixes = new WeakMap<unknown[], string[]>();
    const orderReferences: TableReferences = {
      lists: new WeakMap(),
      groups: new WeakMap(),
      segment: 0,
    };
    const preencodedObjects = new WeakMap<object, ChunkObject>();
    const canStagePlainRows = createPlainReceiptValidator(ARRAY_CHUNK_BYTES);
    const trusted = new WeakSet<object>();
    const directRows = async (rows: unknown[]) => {
      if (
        rows.length <= 128 ||
        preencodedTables.has(rows) ||
        types.isProxy(rows) ||
        Object.getPrototypeOf(rows) !== Array.prototype ||
        "toJSON" in rows
      )
        return;
      if (!hasTrustedPlainRows(rows, trusted)) {
        for (let start = 0; start < rows.length; start += 512) {
          checkBudget?.();
          if (!canStagePlainRows(rows, start, Math.min(start + 512, rows.length))) return;
          await setImmediate();
        }
        markTrustedPlainRows(rows, trusted);
      }
      const marker = await stageDirectRows(
        rows.length,
        ARRAY_CHUNK_BYTES,
        (start, end) => JSON.stringify(rows.slice(start, end)).slice(1, -1),
        saveStaged,
        checkBudget
      );
      if (marker) preencodedTables.set(rows, { ...marker, count: rows.length });
    };
    const prepareObject = async (row: Record<string, unknown> | undefined) => {
      if (
        !row ||
        preencodedObjects.has(row) ||
        types.isProxy(row) ||
        Object.getPrototypeOf(row) !== Object.prototype ||
        "toJSON" in row
      )
        return;
      const keys = Object.keys(row);
      if (keys.length <= 128 || keys.some((key) => key.startsWith("$producerReceipt"))) return;
      if (!trusted.has(row)) {
        if (!canStagePlainRows.canInline(row)) return;
        markTrustedPlainObject(row, trusted);
      }
      const values = Object.values(row);
      const marker = await stageDirectRows(
        keys.length,
        ARRAY_CHUNK_BYTES,
        (start, end) => serializePlainObjectRows(keys, values, start, end),
        saveStaged,
        checkBudget
      );
      if (marker) preencodedObjects.set(row, { $producerReceiptObject: marker });
    };
    if (options?.trustedPlain && root) {
      const request =
        root.request && typeof root.request === "object"
          ? (root.request as Record<string, unknown>)
          : null;
      const resultRecord =
        result && typeof result === "object" ? (result as Record<string, unknown>) : null;
      const close = resultRecord?.close as Record<string, unknown> | undefined;
      const stores = resultRecord?.storeSales as Record<string, unknown> | undefined;
      const meta = close?.meta as Record<string, unknown> | undefined;
      const host = meta?.fundedHost as Record<string, unknown> | undefined;
      const hostDemand = host?.demand as Record<string, unknown> | undefined;
      const containers = [
        root,
        request,
        resultRecord,
        close,
        stores,
        meta,
        host,
        hostDemand,
        tradeReceipt && typeof tradeReceipt === "object"
          ? (tradeReceipt as Record<string, unknown>)
          : null,
      ];
      const direct = new Set([
        root.targets,
        root.capacities,
        request?.producers,
        resultRecord?.producers,
        resultRecord?.countryBookAttribution,
        stores?.stores,
        fills,
      ]);
      for (const rows of direct) if (Array.isArray(rows) && rows !== fills) await directRows(rows);
      if (root.sectorTailFields && typeof root.sectorTailFields === "object")
        await prepareObject(root.sectorTailFields as Record<string, unknown>);
      for (const container of containers) {
        if (!container) continue;
        for (const [name, candidate] of Object.entries(container)) {
          if (
            container === meta &&
            candidate &&
            typeof candidate === "object" &&
            !Array.isArray(candidate)
          )
            await prepareObject(candidate as Record<string, unknown>);
          if (
            !Array.isArray(candidate) ||
            candidate.length <= 128 ||
            direct.has(candidate) ||
            preencodedTables.has(candidate) ||
            failedBinaryTables.has(candidate)
          )
            continue;
          const shared =
            (container === request && name === "externalOrders") ||
            (container === tradeReceipt && name === "orders");
          const ids = preencode(
            (onChunk) =>
              encodeBinaryTable(
                candidate,
                checkBudget,
                onChunk,
                name,
                shared ? orderReferences : undefined
              ),
            (prefix) => {
              failedBinaryTables.add(candidate);
              if (prefix.length) failedBinaryTablePrefixes.set(candidate, prefix);
            }
          );
          if (ids)
            preencodedTables.set(candidate, {
              $producerReceiptArray: ids,
              count: candidate.length,
            });
          if (!ids && (container === meta || container === host || container === hostDemand))
            await directRows(candidate);
          await setImmediate();
        }
      }
    }
    // Resolve every chunk ID before the manifest or another chunk can refer to it.
    await drainNative();
    const finish = prepareReceipt(value, checkBudget, {
      trustedPlain: options?.trustedPlain,
      ...(preencodedBinary !== undefined ? { preencodedBinary } : {}),
      initialChunkIds: preencodedBinary?.$producerReceiptArray,
      preencodedTables,
      failedBinaryTables,
      failedBinaryTablePrefixes,
      preencodedObjects,
      onChunk: (id, bytes) => saveStaged(bytes, undefined, id),
    });
    void compressPending();
    const resolvedTail = await tail;
    if (options?.trustedPlain) await prepareObject(resolvedTail);
    await drainNative();
    ({ json, ids: manifestIds } = finish(resolvedTail));
    await drainNative();
  } finally {
    await nativeWork;
    await Promise.all(lanes);
    await flush(1);
    await Promise.all(flushes);
  }
  if (failure) throw failure.error;
  if (writeFailure) throw writeFailure.error;
  const orderedChunks = manifestIds.map((id) => chunks.get(id)!);
  checkBudget?.();
  let payload = (await compressAsync(json, ZSTD_OPTIONS)).toString("base64");
  if (payload.length > DOCUMENT_LIMIT)
    payload = (await compressAsync(json, ZSTD_DOCUMENT_FALLBACK)).toString("base64");
  checkBudget?.();
  return finishReceipt(json, payload, orderedChunks);
}

function isDuplicateChunkError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("err" in error && error.err) return false;
  if ("writeErrors" in error && Array.isArray(error.writeErrors) && error.writeErrors.length)
    return error.writeErrors.every(
      (write: unknown) =>
        !!write && typeof write === "object" && "code" in write && write.code === 11000
    );
  return "code" in error && error.code === 11000;
}

/** All chunks land before the caller atomically claims the complete manifest. */
export async function stageReceiptChunks(
  db: Db,
  chunks: readonly ReceiptChunk[],
  checkBudget?: () => void
): Promise<void> {
  if (!chunks.length) return;
  checkBudget?.();
  // Content hash is the primary key. Mongo's built-in unique _id index is sufficient.
  // Split large chunk sets into bounded parallel batches to overlap wire and server time.
  const collection = producerEconomyTurnChunksCollection<ReceiptChunk>(db);
  const inserted = new Set<string>();
  const ambiguous = new Set<string>();
  const sizeOf = ({ payload }: ReceiptChunk) =>
    typeof payload === "string" ? Buffer.byteLength(payload) : payload.length();
  const CHUNK_WRITE_LANES = 8;
  const unique = [...new Map(chunks.map((row) => [row._id, row])).values()];
  const lanes = Array.from({ length: CHUNK_WRITE_LANES }, () => ({
    bytes: 0,
    batchBytes: 0,
    batches: [] as ReceiptChunk[][],
  }));
  for (const chunk of unique.length <= 8 ? [] : [...unique].sort((a, b) => sizeOf(b) - sizeOf(a))) {
    const lane = lanes.reduce((best, candidate) =>
      candidate.bytes < best.bytes ? candidate : best
    );
    const size = sizeOf(chunk);
    let batch = lane.batches.at(-1);
    if (!batch || lane.batchBytes + size > 5 * 1024 * 1024) {
      batch = [];
      lane.batches.push(batch);
      lane.batchBytes = 0;
    }
    batch.push(chunk);
    lane.bytes += size;
    lane.batchBytes += size;
  }
  const insertBatch = async (batch: ReceiptChunk[], retry = false) => {
    checkBudget?.();
    try {
      await collection.insertMany(batch, { ordered: false });
      for (const chunk of batch) inserted.add(chunk._id);
    } catch (error) {
      if (!isDuplicateChunkError(error)) throw error;
      const duplicate = error as {
        insertedIds?: Record<number, unknown>;
        result?: { insertedIds?: Record<number, unknown> };
        writeErrors?: { index?: number }[];
      };
      const ids = duplicate.insertedIds ?? duplicate.result?.insertedIds;
      if (ids) for (const id of Object.values(ids)) inserted.add(String(id));
      else if (
        duplicate.writeErrors?.length &&
        duplicate.writeErrors.every(({ index }) => Number.isInteger(index))
      ) {
        const failed = new Set(duplicate.writeErrors.map(({ index }) => index));
        batch.forEach((chunk, index) => {
          if (!failed.has(index)) inserted.add(chunk._id);
        });
      } else if (!retry) {
        for (const chunk of batch) ambiguous.add(chunk._id);
      }
    }
  };
  const batches = unique.length <= 8 ? [unique] : lanes.flatMap(({ batches }) => batches);
  await runInLanes(batches, CHUNK_WRITE_LANES, (batch) => insertBatch(batch));
  const verify = unique.filter((chunk) => {
    const encoded = encodedChunks.get(chunk);
    return (
      !inserted.has(chunk._id) || encoded?.id !== chunk._id || encoded.payload !== chunk.payload
    );
  });
  if (!verify.length) return;
  const readBack = async (rows: ReceiptChunk[]) => {
    const expected = new Map(rows.map((chunk) => [chunk._id, encodedChunks.get(chunk)]));
    const stored = collection.find({ _id: { $in: [...expected.keys()] } }).batchSize(64);
    const found = new Set<string>();
    for await (const chunk of stored) {
      checkBudget?.();
      found.add(chunk._id);
      const encoded = expected.get(chunk._id);
      if (
        encoded?.id === chunk._id &&
        (encoded.payload === chunk.payload ||
          (encoded.payload instanceof Binary &&
            chunk.payload instanceof Binary &&
            Buffer.compare(encoded.payload.buffer, chunk.payload.buffer) === 0))
      )
        continue;
      if (hash(decode(chunk.payload, CHUNK_DECODE_LIMIT)) !== chunk._id)
        throw new Error("Staged producer receipt chunk checksum mismatch");
    }
    return rows.filter((chunk) => !found.has(chunk._id));
  };
  let missing = await readBack(verify);
  if (missing.length && missing.every((chunk) => ambiguous.has(chunk._id))) {
    // A duplicate without write details may have interrupted a partial insert.
    await insertBatch(missing, true);
    missing = missing.filter((chunk) => {
      const encoded = encodedChunks.get(chunk);
      return (
        !inserted.has(chunk._id) || encoded?.id !== chunk._id || encoded.payload !== chunk.payload
      );
    });
    if (missing.length) missing = await readBack(missing);
  }
  if (missing.length) throw new Error("Missing staged producer receipt chunk");
}

export async function decodeReceipt(
  db: Db,
  record: Pick<EncodedReceipt, "payload" | "digest">,
  select?: (root: unknown) => unknown
): Promise<unknown> {
  const bytes = decode(record.payload, ROOT_DECODE_LIMIT);
  if (hash(bytes) !== record.digest) throw new Error("Producer receipt checksum mismatch");
  const envelope: unknown = JSON.parse(bytes.toString("utf8"));
  const versioned =
    envelope != null && typeof envelope === "object" && "$producerReceiptVersion" in envelope;
  if (versioned && envelope.$producerReceiptVersion !== 2)
    throw new Error("Unsupported producer receipt version");
  if (versioned && (!("value" in envelope) || !("chunks" in envelope)))
    throw new Error("Invalid producer receipt envelope");
  const fullRoot: unknown = versioned && "value" in envelope ? envelope.value : envelope;
  const root = select ? select(fullRoot) : fullRoot;
  const required = new Set<string>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    if (!value || typeof value !== "object") return;
    if ("$producerReceiptArray" in value) {
      const ids = value.$producerReceiptArray;
      if (
        !Array.isArray(ids) ||
        ids.some((id) => typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id))
      )
        throw new Error("Invalid producer receipt chunk reference");
      ids.forEach((id: string) => required.add(id));
    } else Object.values(value).forEach(collect);
  };
  if (!select && versioned && "chunks" in envelope) {
    collect({ $producerReceiptArray: envelope.chunks });
  }
  collect(root);
  // New receipts can reference arrays inside chunk rows. Load each unique
  // content hash once, in bounded cursor batches, including nested references.
  const chunks = new Map<string, unknown[]>();
  const dictionaries = new Map<string, ReturnType<typeof decodeBinaryDictionary>>();
  const tableDictionaries = new Map<string, ReturnType<typeof decodeBinaryTableDictionary>>();
  const canonicalLists = new Map<string, string[]>();
  const registerLists = (lists: string[][]) => {
    for (const list of lists) {
      const key = JSON.stringify(list);
      if (!canonicalLists.has(key)) canonicalLists.set(key, list);
    }
  };
  const loadChunks = async (depth: number): Promise<void> => {
    const pending = [...required].filter((id) => !chunks.has(id));
    if (!pending.length) return;
    if (depth > 32) throw new Error("Producer receipt nesting exceeds limit");
    const stored = producerEconomyTurnChunksCollection<ReceiptChunk>(db)
      .find({ _id: { $in: pending } })
      .batchSize(64);
    const binaryChunks: { id: string; bytes: Buffer }[] = [];
    const tableChunks: { id: string; bytes: Buffer }[] = [];
    for await (const chunk of stored) {
      const decoded = decode(chunk.payload, CHUNK_DECODE_LIMIT);
      if (hash(decoded) !== chunk._id) throw new Error("Producer receipt chunk checksum mismatch");
      if (isBinaryTableChunk(decoded)) {
        if (decoded.length < 6) throw new Error("Invalid binary table chunk");
        if (decoded[5] === 0) {
          const dictionary = decodeBinaryTableDictionary(decoded);
          tableDictionaries.set(chunk._id, dictionary);
          registerLists(dictionary.lists);
          chunks.set(chunk._id, []);
        } else tableChunks.push({ id: chunk._id, bytes: decoded });
        continue;
      }
      if (isBinaryFillChunk(decoded)) {
        if (decoded.length < 6) throw new Error("Invalid binary fill chunk");
        if (decoded[5] === 0) {
          const dictionary = decodeBinaryDictionary(decoded);
          dictionaries.set(chunk._id, dictionary);
          chunks.set(chunk._id, []);
        } else binaryChunks.push({ id: chunk._id, bytes: decoded });
        continue;
      }
      const parsed: unknown = JSON.parse(decoded.toString("utf8"));
      const rows = decodeTableChunk(parsed) ?? parsed;
      if (!Array.isArray(rows)) throw new Error("Invalid producer receipt array chunk");
      chunks.set(chunk._id, rows);
      collect(rows);
    }
    for (const { id, bytes } of binaryChunks) {
      const dictionary = dictionaries.get(binaryDictionaryId(bytes));
      if (!dictionary) throw new Error("Missing binary fill dictionary");
      chunks.set(id, decodeBinaryFills(bytes, dictionary));
    }
    for (const { id, bytes } of tableChunks) {
      const dictionary = tableDictionaries.get(binaryTableDictionaryId(bytes));
      if (!dictionary) throw new Error("Missing binary table dictionary");
      chunks.set(id, decodeBinaryTable(bytes, dictionary));
    }
    if (pending.some((id) => !chunks.has(id))) throw new Error("Missing producer receipt chunk");
    await loadChunks(depth + 1);
  };
  await loadChunks(0);
  if (tableDictionaries.size)
    for (const dictionary of dictionaries.values()) registerLists(dictionary.supSetTable);
  const restored = new Map<string, unknown[]>();
  const arraysByMarker = new Map<string, unknown[]>();
  const plainArrays = new WeakMap<object, unknown[]>();
  const restoring = new Set<string>();
  const restore = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      const cached = plainArrays.get(value);
      if (cached) return cached;
      if (canonicalLists.size && value.every((cell) => typeof cell === "string")) {
        const canonical = canonicalLists.get(JSON.stringify(value));
        if (canonical) {
          plainArrays.set(value, canonical);
          return canonical;
        }
      }
      const rows: unknown[] = [];
      plainArrays.set(value, rows);
      for (const cell of value) rows.push(restore(cell));
      return rows;
    }
    if (!value || typeof value !== "object") return value;
    if ("$producerReceiptObject" in value) {
      const fragments = restore(value.$producerReceiptObject);
      if (!Array.isArray(fragments)) throw new Error("Invalid producer receipt object chunk");
      return Object.fromEntries(
        fragments.flatMap((fragment: unknown) => {
          if (!fragment || typeof fragment !== "object" || Array.isArray(fragment))
            throw new Error("Invalid producer receipt object chunk");
          return Object.entries(fragment);
        })
      );
    }
    if ("$producerReceiptArray" in value) {
      const marker = value as { $producerReceiptArray: string[]; count: number };
      const key = JSON.stringify(marker.$producerReceiptArray);
      const cached = arraysByMarker.get(key);
      if (cached) {
        if (cached.length !== marker.count) throw new Error("Producer receipt row count mismatch");
        return cached;
      }
      const result: unknown[] = [];
      for (const id of marker.$producerReceiptArray) {
        const chunk = chunks.get(id);
        if (!chunk) throw new Error("Missing producer receipt chunk");
        let rows = restored.get(id);
        if (!rows) {
          if (restoring.has(id)) throw new Error("Cyclic producer receipt chunk");
          restoring.add(id);
          rows = chunk.map(restore);
          restoring.delete(id);
          restored.set(id, rows);
        }
        for (const row of rows) result.push(row);
      }
      if (result.length !== marker.count) throw new Error("Producer receipt row count mismatch");
      const canonical =
        canonicalLists.size && result.every((cell) => typeof cell === "string")
          ? canonicalLists.get(JSON.stringify(result))
          : undefined;
      arraysByMarker.set(key, canonical ?? result);
      return canonical ?? result;
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, restore(entry)]));
  };
  return restore(root);
}
