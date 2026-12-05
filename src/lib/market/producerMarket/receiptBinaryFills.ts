import { createHash } from "node:crypto";

const MAGIC = Buffer.from([0, 0x50, 0x52, 0x46, 0x31]);
const OMITTED = 0xffffffff;
const ROW_BYTES = 56;
const ROWS_PER_CHUNK = 60_000;
const MAX_DICTIONARY_BYTES = 3_500_000;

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

export function encodeBinaryFills(fills: readonly unknown[]): Buffer[] | null {
  if (fills.length < 129) return null;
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
  for (let i = 0; i < fills.length; i++) {
    const fill = fills[i] as Fill;
    if (
      !fill ||
      typeof fill !== "object" ||
      Array.isArray(fill) ||
      fill.grid !== undefined ||
      Reflect.ownKeys(fill).some((key) => typeof key !== "string" || !FILL_KEYS.has(key)) ||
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
      chunk = Buffer.allocUnsafe(10 + chunkCount * ROW_BYTES);
      MAGIC.copy(chunk);
      chunk[5] = 1;
      chunk.writeUInt32LE(chunkCount, 6);
      chunks.push(chunk);
    }
    const row = i % ROWS_PER_CHUNK;
    const writeU32 = (column: number, value: number) =>
      chunk!.writeUInt32LE(value, 10 + column * chunkCount * 4 + row * 4);
    const writeF64 = (column: number, value: number) =>
      chunk!.writeDoubleLE(value, 10 + chunkCount * 32 + column * chunkCount * 8 + row * 8);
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
  for (let index = 0; index < chunks.length; index++) {
    const data = chunks[index];
    const withId = Buffer.allocUnsafe(data.length + 32);
    data.copy(withId, 0, 0, 6);
    id.copy(withId, 6);
    data.copy(withId, 38, 6);
    chunks[index] = withId;
  }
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
    if (flags & ~31 || ((flags >>> 3) & 3) === 3) throw new Error("Invalid binary fill flags");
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
