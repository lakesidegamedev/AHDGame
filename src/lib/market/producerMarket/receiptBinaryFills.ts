import { createHash } from "node:crypto";
import { jsonStringByteLength } from "./receiptBinaryTables";
import type { ReceiptChunkEncoding } from "./rustBridge";

const MAGIC = Buffer.from([0, 0x50, 0x52, 0x46, 0x31]);
const OMITTED = 0xffffffff;
const ROW_BYTES = 56;
const ROWS_PER_CHUNK = 60_000;
const ROWS_PER_SEGMENT = 120_000;
const MAX_DICTIONARY_BYTES = 3_500_000;
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

export type NativeFillSource = {
  fillsU32: Uint32Array;
  fillsF64: Float64Array;
  supOffsets: Uint32Array;
  supElems: Uint32Array;
  orderIds: readonly string[];
  countryStrings: readonly string[];
  stateStrings: readonly string[];
  bookStrings: readonly string[];
  offerIds: readonly string[];
};

export type FillChunkOptions = {
  rowsPerChunk: number;
  rowsPerSegment: number;
  maxDictionaryBytes: number;
  level: number;
};

type RustBinaryFillsSource = {
  count: number;
  fillsU32: Uint32Array;
  fillsF64: Float64Array;
  orderIds: readonly string[];
  countries: readonly string[];
  states: readonly string[];
  books: readonly string[];
  supSetTable: readonly string[][];
  native?: NativeFillSource;
};
const rustBinaryFills = new WeakMap<readonly unknown[], RustBinaryFillsSource>();

export function registerRustBinaryFills(fills: readonly unknown[], source: RustBinaryFillsSource) {
  rustBinaryFills.set(fills, source);
}

export function encodeRegisteredBinaryFillsNative(
  fills: readonly unknown[],
  encode: (
    source: NativeFillSource,
    options: FillChunkOptions
  ) => Promise<ReceiptChunkEncoding[] | null> | null
): Promise<ReceiptChunkEncoding[] | null> | null {
  const source = rustBinaryFills.get(fills);
  if (!source?.native || source.count !== fills.length || source.count < 129) return null;
  const encoding = encode(source.native, {
    rowsPerChunk: ROWS_PER_CHUNK,
    rowsPerSegment: ROWS_PER_SEGMENT,
    maxDictionaryBytes: MAX_DICTIONARY_BYTES,
    level: -3,
  });
  return (
    encoding?.then((chunks) => {
      if (chunks && rustBinaryFills.get(fills) === source) rustBinaryFills.delete(fills);
      return chunks;
    }) ?? null
  );
}

const FILL_KEYS = new Set([
  "orderId",
  "kind",
  "unitPrice",
  "units",
  "reservedUnits",
  "sellerCountry",
  "buyerCountry",
  "sellerState",
  "homeCountry",
  "spillBook",
  "ownTier",
  "skipOutsideFirst",
  "supplierOfferIds",
]);

type Fill = Record<string, unknown>;
type Dictionary = {
  orderIds: string[];
  countries: string[];
  states: string[];
  books: string[];
  supSetTable: string[][];
};

type EncodedDictionary = Omit<Dictionary, "supSetTable"> & { supSetTable: string[] };
type EncodedSupplierList = { json: string; byteLength: number };

function encodeFillHeader({ supSetTable, ...strings }: EncodedDictionary): Buffer {
  const prefix = JSON.stringify(strings).slice(0, -1);
  return Buffer.concat([
    MAGIC,
    Buffer.from(`\0${prefix},"supSetTable":[${supSetTable.join(",")}]}`),
  ]);
}

function encodeSupplierList(
  list: unknown[],
  cache: WeakMap<readonly unknown[], EncodedSupplierList>
): EncodedSupplierList | undefined {
  let encoded = cache.get(list);
  if (!encoded) {
    if (!list.every((id) => typeof id === "string")) return undefined;
    const json = JSON.stringify(list);
    encoded = { json, byteLength: Buffer.byteLength(json) };
    cache.set(list, encoded);
  }
  return encoded;
}

function encodeRustBinaryFills(
  source: RustBinaryFillsSource,
  onChunk?: (chunk: Buffer, id?: string) => void
): Buffer[] | null {
  const { count, fillsU32, fillsF64 } = source;
  if (fillsU32.length !== count * 8 || fillsF64.length !== count * 3) return null;
  const remap = (length: number) => ({
    epoch: new Int32Array(length),
    mappedId: new Uint32Array(length),
    byteLengths: new Uint32Array(length),
  });
  const orders = remap(source.orderIds.length);
  const countries = remap(source.countries.length);
  const states = remap(source.states.length);
  const books = remap(source.books.length);
  const suppliers = remap(source.supSetTable.length);
  const bigEndianU32 = LITTLE_ENDIAN ? null : new Uint32Array(ROWS_PER_CHUNK * 8);
  const bigEndianF64 = LITTLE_ENDIAN ? null : new Float64Array(ROWS_PER_CHUNK * 3);
  let epoch = 0;
  const listReferences = new WeakMap<readonly unknown[], EncodedSupplierList>();
  const encodeRange = (
    start: number,
    end: number
  ): { chunks: Buffer[]; headerId: string; end: number } | "oversize" | null => {
    const segmentEpoch = ++epoch;
    let dictionaryEstimate = 64;
    const dictionary: EncodedDictionary = {
      orderIds: [],
      countries: [],
      states: [],
      books: [],
      supSetTable: [],
    };
    const mapValue = (
      sourceId: number,
      values: readonly string[],
      target: string[],
      ids: ReturnType<typeof remap>
    ) => {
      if (sourceId === OMITTED) return OMITTED;
      if (sourceId >= values.length || typeof values[sourceId] !== "string") return -1;
      if (ids.epoch[sourceId] !== segmentEpoch) {
        ids.epoch[sourceId] = segmentEpoch;
        ids.mappedId[sourceId] = target.length;
        target.push(values[sourceId]);
        const bytes =
          ids.byteLengths[sourceId] ||
          (ids.byteLengths[sourceId] = jsonStringByteLength(values[sourceId]) + 1);
        dictionaryEstimate += bytes;
      }
      return ids.mappedId[sourceId];
    };
    const chunks: Buffer[] = [];
    for (let chunkStart = start; chunkStart < end; chunkStart += ROWS_PER_CHUNK) {
      const sourceLength = Math.min(ROWS_PER_CHUNK, end - chunkStart);
      // Six leading bytes align both columns while keeping the on-disk header at 42 bytes.
      const storage = LITTLE_ENDIAN ? Buffer.allocUnsafeSlow(48 + sourceLength * ROW_BYTES) : null;
      const u32Scratch = storage
        ? new Uint32Array(storage.buffer, storage.byteOffset + 48, sourceLength * 8)
        : bigEndianU32!;
      const f64Scratch = storage
        ? new Float64Array(
            storage.buffer,
            storage.byteOffset + 48 + sourceLength * 32,
            sourceLength * 3
          )
        : bigEndianF64!;
      let length = sourceLength;
      for (let row = 0; row < length; row++) {
        const sourceRow = chunkStart + row;
        const u = sourceRow * 8;
        const f = sourceRow * 3;
        const flags = fillsU32[u + 1];
        const tier = (flags >>> 4) & 3;
        if ((flags & ~63) !== 0 || ((flags & 8) !== 0 && tier > 2)) return null;
        const price = fillsF64[f];
        const units = fillsF64[f + 1];
        const reserved = fillsF64[f + 2];
        if (
          !Number.isFinite(price) ||
          Object.is(price, -0) ||
          !Number.isFinite(units) ||
          Object.is(units, -0) ||
          (!Number.isNaN(reserved) && (!Number.isFinite(reserved) || Object.is(reserved, -0)))
        )
          return null;
        const order = mapValue(fillsU32[u], source.orderIds, dictionary.orderIds, orders);
        const sc = mapValue(fillsU32[u + 2], source.countries, dictionary.countries, countries);
        const bc = mapValue(fillsU32[u + 3], source.countries, dictionary.countries, countries);
        const ss = mapValue(fillsU32[u + 4], source.states, dictionary.states, states);
        const hc =
          (flags & 2) !== 0
            ? mapValue(fillsU32[u + 3], source.countries, dictionary.countries, countries)
            : OMITTED;
        const sb = mapValue(fillsU32[u + 5], source.books, dictionary.books, books);
        const sup = fillsU32[u + 6];
        if (
          order < 0 ||
          order === OMITTED ||
          sc < 0 ||
          bc < 0 ||
          ss < 0 ||
          hc < 0 ||
          sb < 0 ||
          (sup !== OMITTED && sup >= source.supSetTable.length)
        )
          return null;
        let supplier = OMITTED;
        if (sup !== OMITTED) {
          if (suppliers.epoch[sup] !== segmentEpoch) {
            const value = source.supSetTable[sup];
            if (!Array.isArray(value)) return null;
            const encoded = encodeSupplierList(value, listReferences);
            if (!encoded) return null;
            suppliers.epoch[sup] = segmentEpoch;
            suppliers.mappedId[sup] = dictionary.supSetTable.length;
            dictionary.supSetTable.push(encoded.json);
            dictionaryEstimate += encoded.byteLength + 1;
          }
          supplier = suppliers.mappedId[sup];
        }
        u32Scratch[row] = order;
        u32Scratch[length + row] = (flags & 7) | ((flags & 8) !== 0 ? (tier + 1) << 3 : 0);
        u32Scratch[length * 2 + row] = sc;
        u32Scratch[length * 3 + row] = bc;
        u32Scratch[length * 4 + row] = ss;
        u32Scratch[length * 5 + row] = hc;
        u32Scratch[length * 6 + row] = sb;
        u32Scratch[length * 7 + row] = supplier;
        f64Scratch[row] = price;
        f64Scratch[length + row] = units;
        f64Scratch[length * 2 + row] = reserved;
        if (dictionaryEstimate > MAX_DICTIONARY_BYTES - 64_000 && row + 1 < length) {
          length = row + 1;
          end = chunkStart + length;
          break;
        }
      }
      const direct = storage && length === sourceLength;
      const chunk = direct ? storage.subarray(6) : Buffer.allocUnsafe(42 + length * ROW_BYTES);
      MAGIC.copy(chunk);
      chunk[5] = 1;
      chunk.writeUInt32LE(length, 38);
      if (!direct) {
        for (let column = 0; column < 8; column++) {
          const values = u32Scratch.subarray(column * sourceLength, column * sourceLength + length);
          const offset = 42 + column * length * 4;
          if (LITTLE_ENDIAN)
            Buffer.from(values.buffer, values.byteOffset, values.byteLength).copy(chunk, offset);
          else for (let i = 0; i < length; i++) chunk.writeUInt32LE(values[i], offset + i * 4);
        }
        for (let column = 0; column < 3; column++) {
          const values = f64Scratch.subarray(column * sourceLength, column * sourceLength + length);
          const offset = 42 + length * 32 + column * length * 8;
          if (LITTLE_ENDIAN)
            Buffer.from(values.buffer, values.byteOffset, values.byteLength).copy(chunk, offset);
          else for (let i = 0; i < length; i++) chunk.writeDoubleLE(values[i], offset + i * 8);
        }
      }
      chunks.push(chunk);
      if (dictionaryEstimate > MAX_DICTIONARY_BYTES - 64_000 && chunkStart + length < end)
        end = chunkStart + length;
    }
    const header = encodeFillHeader(dictionary);
    if (header.length > MAX_DICTIONARY_BYTES) return "oversize";
    const id = createHash("sha256").update(header).digest();
    for (const chunk of chunks) id.copy(chunk, 6);
    return { chunks: [header, ...chunks], headerId: id.toString("hex"), end };
  };
  const chunks: Buffer[] = [];
  const appendRange = (start: number, end: number): number | null => {
    const encoded = encodeRange(start, end);
    if (encoded === "oversize" && end - start > 1024) {
      const mid = start + Math.floor((end - start) / 2);
      let cursor = appendRange(start, mid);
      while (cursor !== null && cursor < mid) cursor = appendRange(cursor, mid);
      return cursor === null ? null : appendRange(cursor, end);
    }
    if (!encoded || encoded === "oversize") return null;
    if (onChunk)
      encoded.chunks.forEach((bytes, index) =>
        onChunk(bytes, index === 0 ? encoded.headerId : undefined)
      );
    else chunks.push(...encoded.chunks);
    return encoded.end;
  };
  for (let start = 0; start < count;) {
    const next = appendRange(start, Math.min(start + ROWS_PER_SEGMENT, count));
    if (next === null) return null;
    start = next;
  }
  return chunks;
}

export function encodeBinaryFills(
  fills: readonly unknown[],
  onChunk?: (chunk: Buffer, id?: string) => void
): Buffer[] | null {
  const source = rustBinaryFills.get(fills);
  const length = fills.length;
  if (source) {
    rustBinaryFills.delete(fills);
    if (source.count === length)
      return length < 129 ? null : encodeRustBinaryFills(source, onChunk);
  }
  if (length < 129) return null;
  const orderByteLengths = new Map<string, number>();
  const listReferences = new WeakMap<readonly unknown[], EncodedSupplierList>();
  const encodeRange = (
    start: number,
    end: number
  ): { chunks: Buffer[]; headerId: string; end: number } | "oversize" | null => {
    let dictionaryEstimate = 64;
    const dictionary: EncodedDictionary = {
      orderIds: [],
      countries: [],
      states: [],
      books: [],
      supSetTable: [],
    };
    const maps = {
      orderIds: new Map<string, number>(),
      countries: new Map<string, number>(),
      states: new Map<string, number>(),
      books: new Map<string, number>(),
    };
    const supByReference = new WeakMap<string[], number>();
    const supByValue = new Map<string, number>();
    const index = (name: keyof typeof maps, value: unknown): number => {
      if (value === undefined) return OMITTED;
      if (typeof value !== "string") throw new Error("Invalid binary fill string");
      let found = maps[name].get(value);
      if (found === undefined) {
        found = dictionary[name].length;
        dictionary[name].push(value);
        maps[name].set(value, found);
        let bytes = name === "orderIds" ? orderByteLengths.get(value) : undefined;
        if (bytes === undefined) {
          bytes = jsonStringByteLength(value) + 1;
          if (name === "orderIds") orderByteLengths.set(value, bytes);
        }
        dictionaryEstimate += bytes;
      }
      return found;
    };
    const supIndex = (value: unknown): number => {
      if (value === undefined) return OMITTED;
      if (!Array.isArray(value)) throw new Error("Invalid binary fill suppliers");
      const cached = supByReference.get(value);
      if (cached !== undefined) return cached;
      const encoded = encodeSupplierList(value, listReferences);
      if (!encoded) throw new Error("Invalid binary fill suppliers");
      let found = supByValue.get(encoded.json);
      if (found === undefined) {
        found = dictionary.supSetTable.length;
        dictionary.supSetTable.push(encoded.json);
        supByValue.set(encoded.json, found);
        dictionaryEstimate += encoded.byteLength + 1;
      }
      supByReference.set(value, found);
      return found;
    };
    const chunks: Buffer[] = [];
    let chunk: Buffer | undefined;
    let chunkCount = 0;
    let row = 0;
    const writeU32 = (column: number, value: number) =>
      chunk!.writeUInt32LE(value, 42 + column * chunkCount * 4 + row * 4);
    const writeF64 = (column: number, value: number) =>
      chunk!.writeDoubleLE(value, 42 + chunkCount * 32 + column * chunkCount * 8 + row * 8);
    for (let i = start; i < end; i++) {
      const fill = fills[i] as Fill;
      if (
        !fill ||
        typeof fill !== "object" ||
        Array.isArray(fill) ||
        fill.grid !== undefined ||
        Object.getOwnPropertyNames(fill).some((key) => !FILL_KEYS.has(key)) ||
        Object.getOwnPropertySymbols(fill).length !== 0 ||
        typeof fill.orderId !== "string" ||
        (fill.kind !== "sale" && fill.kind !== "internalTransfer") ||
        typeof fill.unitPrice !== "number" ||
        !Number.isFinite(fill.unitPrice) ||
        Object.is(fill.unitPrice, -0) ||
        typeof fill.units !== "number" ||
        !Number.isFinite(fill.units) ||
        Object.is(fill.units, -0) ||
        (fill.reservedUnits !== undefined &&
          (typeof fill.reservedUnits !== "number" ||
            !Number.isFinite(fill.reservedUnits) ||
            Object.is(fill.reservedUnits, -0))) ||
        (fill.homeCountry !== undefined && fill.homeCountry !== true) ||
        (fill.skipOutsideFirst !== undefined && fill.skipOutsideFirst !== true) ||
        (fill.ownTier !== undefined &&
          fill.ownTier !== 0 &&
          fill.ownTier !== 1 &&
          fill.ownTier !== 2)
      )
        return null;
      if ((i - start) % ROWS_PER_CHUNK === 0) {
        chunkCount = Math.min(ROWS_PER_CHUNK, end - i);
        chunk = Buffer.allocUnsafe(42 + chunkCount * ROW_BYTES);
        MAGIC.copy(chunk);
        chunk[5] = 1;
        chunk.writeUInt32LE(chunkCount, 38);
        chunks.push(chunk);
      }
      row = (i - start) % ROWS_PER_CHUNK;
      try {
        writeU32(0, index("orderIds", fill.orderId));
        const flags =
          (fill.kind === "internalTransfer" ? 1 : 0) |
          (fill.homeCountry === true ? 2 : 0) |
          (fill.skipOutsideFirst === true ? 4 : 0) |
          (fill.ownTier === undefined ? 0 : ((fill.ownTier as number) + 1) << 3);
        writeU32(1, flags);
        writeU32(2, index("countries", fill.sellerCountry));
        writeU32(3, index("countries", fill.buyerCountry));
        writeU32(4, index("states", fill.sellerState));
        writeU32(5, index("countries", fill.homeCountry === true ? fill.buyerCountry : undefined));
        writeU32(6, index("books", fill.spillBook));
        writeU32(7, supIndex(fill.supplierOfferIds));
        writeF64(0, fill.unitPrice as number);
        writeF64(1, fill.units as number);
        writeF64(2, fill.reservedUnits === undefined ? NaN : (fill.reservedUnits as number));
      } catch {
        return null;
      }
      if (dictionaryEstimate > MAX_DICTIONARY_BYTES - 64_000 && i + 1 < end) {
        const count = row + 1;
        if (count < chunkCount) {
          const compact = Buffer.allocUnsafe(42 + count * ROW_BYTES);
          chunk!.copy(compact, 0, 0, 42);
          compact.writeUInt32LE(count, 38);
          for (let column = 0; column < 8; column++)
            chunk!.copy(
              compact,
              42 + column * count * 4,
              42 + column * chunkCount * 4,
              42 + column * chunkCount * 4 + count * 4
            );
          for (let column = 0; column < 3; column++)
            chunk!.copy(
              compact,
              42 + count * 32 + column * count * 8,
              42 + chunkCount * 32 + column * chunkCount * 8,
              42 + chunkCount * 32 + column * chunkCount * 8 + count * 8
            );
          chunks[chunks.length - 1] = compact;
        }
        end = i + 1;
        break;
      }
    }
    const header = encodeFillHeader(dictionary);
    if (header.length > MAX_DICTIONARY_BYTES) return "oversize";
    const id = createHash("sha256").update(header).digest();
    for (const chunk of chunks) id.copy(chunk, 6);
    return { chunks: [header, ...chunks], headerId: id.toString("hex"), end };
  };
  const chunks: Buffer[] = [];
  const appendRange = (start: number, end: number): number | null => {
    const encoded = encodeRange(start, end);
    if (encoded === "oversize" && end - start > 1024) {
      const mid = start + Math.floor((end - start) / 2);
      let cursor = appendRange(start, mid);
      while (cursor !== null && cursor < mid) cursor = appendRange(cursor, mid);
      return cursor === null ? null : appendRange(cursor, end);
    }
    if (!encoded || encoded === "oversize") return null;
    if (onChunk)
      encoded.chunks.forEach((bytes, index) =>
        onChunk(bytes, index === 0 ? encoded.headerId : undefined)
      );
    else chunks.push(...encoded.chunks);
    return encoded.end;
  };
  for (let start = 0; start < length;) {
    const next = appendRange(start, Math.min(start + ROWS_PER_SEGMENT, length));
    if (next === null) return null;
    start = next;
  }
  return chunks;
}

export function isBinaryFillChunk(bytes: Buffer): boolean {
  return bytes[0] === 0;
}

export function decodeBinaryDictionary(bytes: Buffer): Dictionary {
  if (bytes.length < 7 || !bytes.subarray(0, 5).equals(MAGIC) || bytes[5] !== 0)
    throw new Error("Invalid binary fill dictionary");
  const raw: unknown = JSON.parse(bytes.subarray(6).toString("utf8"));
  if (!raw || typeof raw !== "object") throw new Error("Invalid binary fill dictionary");
  const dict = raw as Dictionary;
  if (
    ![dict.orderIds, dict.countries, dict.states, dict.books].every(
      (rows) => Array.isArray(rows) && rows.every((value) => typeof value === "string")
    ) ||
    !Array.isArray(dict.supSetTable) ||
    !dict.supSetTable.every(
      (rows) => Array.isArray(rows) && rows.every((value) => typeof value === "string")
    )
  )
    throw new Error("Invalid binary fill dictionary");
  return dict;
}

export function binaryDictionaryId(bytes: Buffer): string {
  if (bytes.length < 42 || !bytes.subarray(0, 5).equals(MAGIC) || bytes[5] !== 1)
    throw new Error("Invalid binary fill chunk");
  return bytes.subarray(6, 38).toString("hex");
}

export function decodeBinaryFills(bytes: Buffer, dict: Dictionary): Fill[] {
  const count = bytes.readUInt32LE(38);
  if (count > ROWS_PER_CHUNK || bytes.length !== 42 + count * ROW_BYTES)
    throw new Error("Invalid binary fill chunk length");
  const lookup = (values: string[], id: number, required = false): string | undefined => {
    if (id === OMITTED && !required) return undefined;
    if (id >= values.length) throw new Error("Invalid binary fill dictionary index");
    return values[id];
  };
  const rows: Fill[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const readU32 = (column: number) => bytes.readUInt32LE(42 + column * count * 4 + i * 4);
    const readF64 = (column: number) =>
      bytes.readDoubleLE(42 + count * 32 + column * count * 8 + i * 8);
    const flags = readU32(1);
    if (flags & ~31) throw new Error("Invalid binary fill flags");
    const sc = lookup(dict.countries, readU32(2));
    const bc = lookup(dict.countries, readU32(3));
    const ss = lookup(dict.states, readU32(4));
    const hc = lookup(dict.countries, readU32(5));
    const sb = lookup(dict.books, readU32(6));
    const sup = readU32(7);
    if (sup !== OMITTED && sup >= dict.supSetTable.length)
      throw new Error("Invalid binary fill supplier index");
    if ((flags & 2) !== 0 && hc !== bc) throw new Error("Invalid binary fill home country");
    const reserved = readF64(2);
    rows[i] = {
      orderId: lookup(dict.orderIds, readU32(0), true)!,
      kind: flags & 1 ? "internalTransfer" : "sale",
      unitPrice: readF64(0),
      units: readF64(1),
      ...(!Number.isNaN(reserved) ? { reservedUnits: reserved } : {}),
      ...(sc !== undefined ? { sellerCountry: sc } : {}),
      ...(bc !== undefined ? { buyerCountry: bc } : {}),
      ...(ss !== undefined ? { sellerState: ss } : {}),
      ...(flags & 2 ? { homeCountry: true } : {}),
      ...(sb !== undefined ? { spillBook: sb } : {}),
      ...((flags >>> 3) & 3 ? { ownTier: ((flags >>> 3) & 3) - 1 } : {}),
      ...(flags & 4 ? { skipOutsideFirst: true } : {}),
      ...(sup !== OMITTED ? { supplierOfferIds: dict.supSetTable[sup] } : {}),
    };
  }
  return rows;
}
