import { createHash } from "node:crypto";

const MAGIC = Buffer.from([0, 0x50, 0x52, 0x46, 0x31]);
const OMITTED = 0xffffffff;
const ROW_BYTES = 56;
const ROWS_PER_CHUNK = 60_000;
const MAX_DICTIONARY_BYTES = 3_500_000;
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

type RustBinaryFillsSource = {
  count: number;
  fillsU32: Uint32Array;
  fillsF64: Float64Array;
  orderIds: readonly string[];
  countries: readonly string[];
  states: readonly string[];
  books: readonly string[];
  supSetTable: readonly string[][];
};
const rustBinaryFills = new WeakMap<readonly unknown[], RustBinaryFillsSource>();

export function registerRustBinaryFills(fills: readonly unknown[], source: RustBinaryFillsSource) {
  rustBinaryFills.set(fills, source);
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

function encodeRustBinaryFills(source: RustBinaryFillsSource): Buffer[] | null {
  const { count, fillsU32, fillsF64 } = source;
  if (fillsU32.length !== count * 8 || fillsF64.length !== count * 3) return null;
  const dictionary: Dictionary = {
    orderIds: [],
    countries: [],
    states: [],
    books: [],
    supSetTable: [],
  };
  const remap = (length: number) => new Uint32Array(length).fill(OMITTED);
  const orders = remap(source.orderIds.length);
  const countries = remap(source.countries.length);
  const states = remap(source.states.length);
  const books = remap(source.books.length);
  const suppliers = remap(source.supSetTable.length);
  const supplierCanonical = remap(source.supSetTable.length);
  const supplierValues = new Map<string, number>();
  for (let i = 0; i < source.supSetTable.length; i++) {
    const value = source.supSetTable[i];
    if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) return null;
    const key = JSON.stringify(value);
    let canonical = supplierValues.get(key);
    if (canonical === undefined) {
      canonical = i;
      supplierValues.set(key, canonical);
    }
    supplierCanonical[i] = canonical;
  }
  const mapValue = (
    sourceId: number,
    values: readonly string[],
    target: string[],
    ids: Uint32Array
  ) => {
    if (sourceId === OMITTED) return OMITTED;
    if (sourceId >= values.length || typeof values[sourceId] !== "string") return -1;
    let id = ids[sourceId];
    if (id === OMITTED) {
      id = target.length;
      target.push(values[sourceId]);
      ids[sourceId] = id;
    }
    return id;
  };
  const u32Scratch = new Uint32Array(ROWS_PER_CHUNK * 8);
  const f64Scratch = new Float64Array(ROWS_PER_CHUNK * 3);
  const chunks: Buffer[] = [];
  for (let start = 0; start < count; start += ROWS_PER_CHUNK) {
    const length = Math.min(ROWS_PER_CHUNK, count - start);
    const chunk = Buffer.allocUnsafe(42 + length * ROW_BYTES);
    MAGIC.copy(chunk);
    chunk[5] = 1;
    chunk.writeUInt32LE(length, 38);
    for (let row = 0; row < length; row++) {
      const sourceRow = start + row;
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
        (sup !== OMITTED && sup >= suppliers.length)
      )
        return null;
      let supplier = OMITTED;
      if (sup !== OMITTED) {
        const canonical = supplierCanonical[sup];
        supplier = suppliers[canonical];
        if (supplier === OMITTED) {
          supplier = dictionary.supSetTable.length;
          dictionary.supSetTable.push(source.supSetTable[canonical]);
          suppliers[canonical] = supplier;
        }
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
    }
    if (LITTLE_ENDIAN) {
      Buffer.from(u32Scratch.buffer, 0, length * 32).copy(chunk, 42);
      Buffer.from(f64Scratch.buffer, 0, length * 24).copy(chunk, 42 + length * 32);
    } else {
      for (let i = 0; i < length * 8; i++) chunk.writeUInt32LE(u32Scratch[i], 42 + i * 4);
      for (let i = 0; i < length * 3; i++)
        chunk.writeDoubleLE(f64Scratch[i], 42 + length * 32 + i * 8);
    }
    chunks.push(chunk);
  }
  const encoded = Buffer.from(JSON.stringify(dictionary));
  if (encoded.length + 6 > MAX_DICTIONARY_BYTES) return null;
  const header = Buffer.concat([MAGIC, Buffer.from([0]), encoded]);
  const id = createHash("sha256").update(header).digest();
  for (const chunk of chunks) id.copy(chunk, 6);
  return [header, ...chunks];
}

export function encodeBinaryFills(fills: readonly unknown[]): Buffer[] | null {
  const source = rustBinaryFills.get(fills);
  if (fills.length < 129) {
    if (source) rustBinaryFills.delete(fills);
    return null;
  }
  if (source) {
    const encoded = source.count === fills.length ? encodeRustBinaryFills(source) : null;
    rustBinaryFills.delete(fills);
    if (encoded) {
      return encoded;
    }
  }
  const dictionary: Dictionary = {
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
    }
    return found;
  };
  const supIndex = (value: unknown): number => {
    if (value === undefined) return OMITTED;
    if (!Array.isArray(value) || !value.every((id) => typeof id === "string"))
      throw new Error("Invalid binary fill suppliers");
    const cached = supByReference.get(value);
    if (cached !== undefined) return cached;
    const key = JSON.stringify(value);
    let found = supByValue.get(key);
    if (found === undefined) {
      found = dictionary.supSetTable.length;
      dictionary.supSetTable.push(value);
      supByValue.set(key, found);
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
  for (let i = 0; i < fills.length; i++) {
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
      (fill.ownTier !== undefined && fill.ownTier !== 0 && fill.ownTier !== 1 && fill.ownTier !== 2)
    )
      return null;
    if (i % ROWS_PER_CHUNK === 0) {
      chunkCount = Math.min(ROWS_PER_CHUNK, fills.length - i);
      chunk = Buffer.allocUnsafe(42 + chunkCount * ROW_BYTES);
      MAGIC.copy(chunk);
      chunk[5] = 1;
      chunk.writeUInt32LE(chunkCount, 38);
      chunks.push(chunk);
    }
    row = i % ROWS_PER_CHUNK;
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
  }
  const encoded = Buffer.from(JSON.stringify(dictionary));
  if (encoded.length + 6 > MAX_DICTIONARY_BYTES) return null;
  const header = Buffer.concat([MAGIC, Buffer.from([0]), encoded]);
  const id = createHash("sha256").update(header).digest();
  for (const chunk of chunks) id.copy(chunk, 6);
  return [header, ...chunks];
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
