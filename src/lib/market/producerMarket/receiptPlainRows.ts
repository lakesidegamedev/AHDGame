import { setImmediate } from "node:timers/promises";
import { types } from "node:util";

const lookupGetter = Reflect.get(Object.prototype, "__lookupGetter__") as (
  this: object,
  key: string | number
) => (() => unknown) | undefined;

const TRUSTED_PLAIN_ROWS = new WeakSet<object>();

export const MAX_INLINE_RECEIPT_ROWS = 128;

export function markTrustedPlainRows<T extends readonly unknown[]>(
  rows: T,
  scope = TRUSTED_PLAIN_ROWS
): T {
  scope.add(rows);
  return rows;
}

export function hasTrustedPlainRows(rows: readonly unknown[], scope?: WeakSet<object>): boolean {
  return rows.length > 0 && (TRUSTED_PLAIN_ROWS.has(rows) || scope?.has(rows) === true);
}

export function markTrustedPlainObject(value: object, scope: WeakSet<object>): void {
  scope.add(value);
}

// Both receipt writers must use the same fragment boundaries for stable chunk IDs.
// Only split a fragment if it cannot fit in an empty chunk.
export function encodeReceiptBatch(
  start: number,
  count: number,
  chunkBytes: number,
  serialize: (start: number, end: number) => string | undefined
) {
  let length = Math.min(MAX_INLINE_RECEIPT_ROWS, count - start);
  while (length > 0) {
    const body = serialize(start, start + length);
    if (body === undefined) return undefined;
    const bytes = Buffer.byteLength(body) + 1;
    if (bytes + 2 <= chunkBytes) return { body, bytes, length };
    if (length === 1) return undefined;
    length = Math.ceil(length / 2);
  }
  return undefined;
}

export function serializePlainObjectRows(
  keys: readonly string[],
  values: readonly unknown[],
  start: number,
  end: number
): string {
  const parts: string[] = [];
  for (let i = start; i < end; i += MAX_INLINE_RECEIPT_ROWS) {
    const fragment: Record<string, unknown> = Object.create(null);
    const limit = Math.min(i + MAX_INLINE_RECEIPT_ROWS, end);
    for (let j = i; j < limit; j++) fragment[keys[j]] = values[j];
    parts.push(JSON.stringify(fragment));
  }
  return parts.join(",");
}

type ChunkArray = { $producerReceiptArray: string[]; count: number };

export function createPlainReceiptValidator(chunkBytes: number) {
  const validated = new WeakSet<object>();
  const ancestors = new WeakSet<object>();

  function canInline(value: unknown): boolean {
    if (value === null || typeof value !== "object")
      return typeof value !== "bigint" && typeof value !== "function" && typeof value !== "symbol";
    if (validated.has(value)) return true;
    if (ancestors.has(value)) throw new Error("Circular producer receipt value");
    if (types.isProxy(value) || "toJSON" in value) return false;
    ancestors.add(value);
    const plain = Array.isArray(value) ? canInlineArray(value) : canInlineObject(value);
    ancestors.delete(value);
    if (plain) validated.add(value);
    return plain;
  }

  function canInlineArray(array: unknown[]): boolean {
    if (Object.getPrototypeOf(array) !== Array.prototype || array.length > MAX_INLINE_RECEIPT_ROWS)
      return false;
    let stringCharacters = array.length > 8 ? 2 : 0;
    for (let i = 0; i < array.length; i++) {
      if (!Object.hasOwn(array, i) || lookupGetter.call(array, i)) return false;
      const cell = array[i];
      if (!canInline(cell)) return false;
      if (typeof cell === "string" && stringCharacters > 0) stringCharacters += cell.length + 3;
      else stringCharacters = 0;
    }
    // Preserve independent manifest entries for lists shared between chunks.
    return stringCharacters <= 256 || stringCharacters > chunkBytes;
  }

  function canInlineObject(value: object): boolean {
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (
        key === "__proto__" ||
        key.startsWith("$producerReceipt") ||
        lookupGetter.call(record, key) ||
        !canInline(record[key])
      )
        return false;
    }
    return true;
  }

  return Object.assign(
    (rows: unknown[], start: number, end: number) => {
      if (hasTrustedPlainRows(rows)) return true;
      for (let i = start; i < end; i++)
        if (!Object.hasOwn(rows, i) || lookupGetter.call(rows, i) || !canInline(rows[i]))
          return false;
      return true;
    },
    { canInline }
  );
}

/** Each batch counted one comma. The last batch needs only the closing
 * bracket, already included in the initial two bytes. Write fragments
 * straight into the chunk without flattening a second large JSON string. */
export function encodeReceiptFragments(
  parts: readonly string[],
  size: number,
  allocate?: (size: number) => Buffer
): Buffer {
  const bytes = allocate ? allocate(size - 1) : Buffer.allocUnsafe(size - 1);
  let offset = 0;
  for (const part of parts) {
    bytes[offset] = offset === 0 ? 91 : 44; // Opening bracket or comma.
    offset++;
    offset += bytes.write(part, offset, "utf8");
  }
  if (offset !== bytes.length - 1) throw new Error("Producer receipt fragment size mismatch");
  bytes[offset] = 93;
  return bytes;
}

export async function stageDirectRows(
  count: number,
  chunkBytes: number,
  serialize: (start: number, end: number) => string | undefined,
  save: (bytes: Buffer, ids: string[]) => void,
  checkBudget?: () => void,
  allocate?: (size: number) => Buffer
): Promise<ChunkArray | undefined> {
  const ids: string[] = [];
  let buffer: Buffer | null = null;
  let offset = 0;
  let rows = 0;
  let sinceYield = 0;
  const flush = () => {
    if (!buffer || offset === 0) return;
    buffer[offset++] = 93; // Closing bracket.
    save(buffer.subarray(0, offset), ids);
    buffer = null;
    offset = 0;
  };
  for (let start = 0; start < count;) {
    checkBudget?.();
    let length = Math.min(MAX_INLINE_RECEIPT_ROWS, count - start);
    let body: string | undefined;
    let exactBytes = -1;
    while (length > 0) {
      body = serialize(start, start + length);
      if (body === undefined) return undefined;
      // Fast path: max UTF-8 expansion is 3 bytes per UTF-16 code unit.
      if (body.length * 3 + 3 <= chunkBytes) break;
      exactBytes = Buffer.byteLength(body) + 1;
      if (exactBytes + 2 <= chunkBytes) break;
      if (length === 1) return undefined;
      length = Math.ceil(length / 2);
      exactBytes = -1;
    }
    if (body === undefined || length <= 0) return undefined;
    // Match legacy `size + batch.bytes > chunkBytes` exactly (`size === offset + 2`).
    if (offset > 0 && offset + 2 + body.length * 3 + 1 > chunkBytes) {
      const needed = exactBytes >= 0 ? exactBytes : Buffer.byteLength(body) + 1;
      if (offset + 2 + needed > chunkBytes) flush();
    }
    buffer ??= allocate ? allocate(chunkBytes) : Buffer.allocUnsafe(chunkBytes);
    buffer[offset] = offset === 0 ? 91 : 44; // Opening bracket or comma.
    offset++;
    offset += buffer.write(body, offset, "utf8");
    rows++;
    start += length;
    sinceYield += length;
    if (sinceYield >= 512) {
      sinceYield = 0;
      await setImmediate();
    }
  }
  flush();
  return { $producerReceiptArray: ids, count: rows };
}
