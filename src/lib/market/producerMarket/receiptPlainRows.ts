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

export function serializePlainObjectRows(
  keys: readonly string[],
  values: readonly unknown[],
  start: number,
  end: number
): string {
  const parts: string[] = [];
  for (let i = start; i < end; i += 128) {
    const properties: string[] = [];
    for (let j = i; j < Math.min(i + 128, end); j++) {
      const value = JSON.stringify(values[j]);
      if (value !== undefined) properties.push(`${JSON.stringify(keys[j])}:${value}`);
    }
    parts.push(`{${properties.join(",")}}`);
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

export async function stageDirectRows(
  count: number,
  chunkBytes: number,
  serialize: (start: number, end: number) => string | undefined,
  save: (bytes: Buffer, ids: string[]) => void,
  checkBudget?: () => void
): Promise<ChunkArray | undefined> {
  const ids: string[] = [];
  const parts: string[] = [];
  let size = 2;
  let rows = 0;
  let sinceYield = 0;
  const flush = () => {
    if (!parts.length) return;
    save(Buffer.from(`[${parts.join(",")}]`), ids);
    parts.length = 0;
    size = 2;
  };
  for (let start = 0; start < count;) {
    checkBudget?.();
    let length = Math.min(512, count - start);
    for (;;) {
      const end = start + length;
      const body = serialize(start, end);
      if (body === undefined) return undefined;
      const bytes = Buffer.byteLength(body) + 1;
      if (size + bytes > chunkBytes && length > 128) {
        length = 128;
        continue;
      }
      if (bytes + 2 > chunkBytes) {
        if (length === 1) return undefined;
        length = Math.ceil(length / 2);
        continue;
      }
      if (size + bytes > chunkBytes) flush();
      parts.push(body);
      size += bytes;
      rows += Math.ceil(length / 128);
      start = end;
      break;
    }
    sinceYield += length;
    if (sinceYield >= 512) {
      sinceYield = 0;
      await setImmediate();
    }
  }
  flush();
  return { $producerReceiptArray: ids, count: rows };
}
