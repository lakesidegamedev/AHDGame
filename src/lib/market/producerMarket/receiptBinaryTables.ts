import { createHash } from "node:crypto";
import { types } from "node:util";
import { hasTrustedPlainRows } from "./receiptPlainRows";

const MAGIC = Buffer.from([0, 0x50, 0x52, 0x42, 0x32]);
const OMITTED = 0xffffffff;
const MAX_HEADER_BYTES = 3_500_000;
const MAX_ROW_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 60_000;
const ROWS_PER_DICTIONARY = 20_000;
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const NON_LITERAL_JSON_ASCII = /[^ -~]|["\\]/;
type Kind = "string" | "number" | "boolean" | "list" | "group" | "null";
type Column = { name: string; kind: Kind; nullable?: true };
type Header = {
  columns: Column[];
  shapes: number[][];
  strings: string[];
  lists: string[][];
  groups: { keys: string[]; id: number; amount: number }[];
  groupValues?: Record<string, unknown>[];
};

const groupNames = new Set(["spendGroup", "quantityGroup"]);
const listNames = new Set([
  "eligibleOfferIds",
  "fallbackOfferIds",
  "spillBooks",
  "supplierOfferIds",
]);

const fixedTableNames = new Set([
  "orders",
  "offers",
  "orderOutcomes",
  "cashChanges",
  "transfers",
  "externalOrders",
  "externalOffers",
  "accounts",
  "prices",
  "countryBooks",
  "regionalBooks",
  "internalDeliveries",
]);

type ShapeNode = { next: Map<number, ShapeNode>; id?: number };

function sameShape<T>(left: readonly T[], right: readonly T[], length = left.length): boolean {
  if (length !== right.length) return false;
  for (let i = 0; i < length; i++) if (left[i] !== right[i]) return false;
  return true;
}

type SegmentReference = { segment: number; index: number };
type EncodedList = SegmentReference & { json: string; byteLength: number };

// A route can recur in many dictionaries. Write its cached JSON directly
// into the header so the reference table retains just one copy per list.
function receiptDictionaryHeader(
  prefix: string,
  lists: readonly EncodedList[],
  suffix: string,
  allocate?: (size: number) => Buffer
): Buffer {
  let size =
    MAGIC.length +
    Buffer.byteLength(prefix) +
    Buffer.byteLength(suffix) +
    Math.max(0, lists.length - 1);
  for (const list of lists) size += list.byteLength;
  const header = allocate ? allocate(size) : Buffer.allocUnsafe(size);
  let offset = MAGIC.copy(header);
  offset += header.write(prefix, offset, "utf8");
  for (let i = 0; i < lists.length; i++) {
    if (i > 0) header[offset++] = 44;
    const list = lists[i];
    offset += header.write(list.json, offset, "utf8");
  }
  offset += header.write(suffix, offset, "utf8");
  if (offset !== size) throw new Error("Producer receipt dictionary size mismatch");
  return header;
}

type EncodedGroup = SegmentReference & {
  keys: string[];
  key: string;
  limit: string;
  id: string;
  amount: number;
};
export type TableReferences = {
  segment: number;
  lists: WeakMap<object, EncodedList>;
  groups: WeakMap<object, EncodedGroup>;
};

export function jsonStringByteLength(value: string): number {
  return NON_LITERAL_JSON_ASCII.test(value)
    ? Buffer.byteLength(JSON.stringify(value))
    : value.length + 2;
}

export function isBinaryTableChunk(bytes: Buffer): boolean {
  return bytes.length >= 5 && bytes.subarray(0, 5).equals(MAGIC);
}

export type BinaryTableSegment = {
  header: Buffer;
  columnCount: number;
  uintColumns: number;
  positions: Int32Array;
  rowShapes: Uint32Array;
  rowOffsets: Uint32Array;
  cells: Float64Array;
  rowsPerChunk: number;
};

function encodeBinaryTableSegment(
  rows: readonly unknown[],
  start: number,
  end: number,
  references: TableReferences,
  segment: number,
  fixedTable: boolean,
  trustedRows: boolean,
  rowHint: number,
  checkBudget?: () => void,
  native = false,
  allocate?: (size: number) => Buffer
): { chunks: Buffer[]; headerId?: string; end: number; segment?: BinaryTableSegment } | null {
  const columns: Column[] = [];
  const columnIds = new Map<string, number>();
  const shapes: number[][] = [];
  const shapeIds: ShapeNode = { next: new Map() };
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const lists: EncodedList[] = [];
  const listIds = new Map<string, number>();
  const groups: Header["groups"] = [];
  const groupIds = new Map<string, number>();
  const rowShapes = new Uint32Array(end - start);
  const rowOffsets = new Uint32Array(end - start);
  const firstRow = rows[start];
  if (!firstRow || typeof firstRow !== "object" || Array.isArray(firstRow)) return null;
  const firstKeys = Object.keys(firstRow);
  // A dictionary full of routes often reaches its byte limit long before
  // the row limit. Native compression retains each buffer until the whole
  // table is ready. Use the previous segment to size the next allocation.
  const estimatedRows = Math.min(rowHint, end - start);
  let cells = new Float64Array(Math.min(estimatedRows * firstKeys.length, MAX_ROW_BYTES / 8));
  let cellCount = 0;
  const shapeScratch: number[] = [];

  let headerEstimate = 6 + '{"columns":[],"shapes":[],"strings":[],"lists":[],"groups":[]}'.length;
  let previousShape = -1;
  let expectedKeys: string[] = [];
  let previousColumns: number[] = [];
  const changedColumns: { index: number; kind: Kind; nullable?: true }[] = [];
  const intern = (value: string, values: string[], ids: Map<string, number>) => {
    let id = ids.get(value);
    if (id === undefined) {
      id = values.length;
      values.push(value);
      ids.set(value, id);
      headerEstimate += jsonStringByteLength(value) + 1;
    }
    return id;
  };
  let trimmedCells: number | undefined;
  for (let rowIndex = start; rowIndex < end; rowIndex++) {
    if (((rowIndex - start) & 1023) === 0) checkBudget?.();
    const raw = rows[rowIndex];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (!trustedRows && Object.getPrototypeOf(raw) !== Object.prototype) return null;
    const row = raw as Record<string, unknown>;
    const columnCount = columns.length;
    const shapeCount = shapes.length;
    const stringCount = strings.length;
    const listCount = lists.length;
    const groupCount = groups.length;
    changedColumns.length = 0;
    // Reuse the backing array across rows. Only the current prefix belongs
    // to this row, including when every optional value is omitted.
    let shapeLength = 0;
    rowOffsets[rowIndex - start] = cellCount;
    const keys = rowIndex === start && trustedRows ? firstKeys : Object.keys(row);
    let knownShape =
      fixedTable &&
      expectedKeys.length > 0 &&
      (trustedRows || !types.isProxy(row)) &&
      sameShape(keys, expectedKeys);
    for (let i = 0; i < keys.length; i++) {
      const name = keys[i];
      if (!knownShape && (name === "__proto__" || name.startsWith("$producerReceipt"))) return null;
      const value = row[name];
      if (value === undefined) {
        if (knownShape) {
          knownShape = false;
          for (let j = 0; j < i; j++) shapeScratch[shapeLength++] = previousColumns[j];
        }
        continue;
      }
      let kind: Kind;
      let encoded: number | null;
      if (value === null) {
        kind = "null";
        encoded = null;
      } else if (typeof value === "string") {
        kind = "string";
        encoded = intern(value, strings, stringIds);
      } else if (typeof value === "number") {
        if (!Number.isFinite(value) || Object.is(value, -0)) return null;
        kind = "number";
        encoded = value;
      } else if (typeof value === "boolean") {
        kind = "boolean";
        encoded = value ? 1 : 0;
      } else if (Array.isArray(value) && listNames.has(name)) {
        kind = "list";
        let cached = references.lists.get(value);
        if (!cached) {
          if (!value.every((cell) => typeof cell === "string")) return null;
          const json = JSON.stringify(value);
          cached = { json, byteLength: Buffer.byteLength(json), segment: 0, index: 0 };
          references.lists.set(value, cached);
        }
        if (cached.segment !== segment) {
          let id = listIds.get(cached.json);
          if (id === undefined) {
            id = lists.length;
            lists.push(cached);
            listIds.set(cached.json, id);
            headerEstimate += cached.byteLength + 1;
          }
          cached.index = id;
          cached.segment = segment;
        }
        encoded = cached.index;
      } else if (value && typeof value === "object" && groupNames.has(name)) {
        const limit = name === "spendGroup" ? "maximumSpend" : "maximumUnits";
        let cached = references.groups.get(value);
        if (!cached) {
          if (Object.getPrototypeOf(value) !== Object.prototype) return null;
          const group = value as Record<string, unknown>;
          const keys = Object.keys(group);
          const { id } = group;
          const amount = group[limit];
          if (
            keys.length !== 2 ||
            typeof id !== "string" ||
            typeof amount !== "number" ||
            !Number.isFinite(amount) ||
            Object.is(amount, -0) ||
            keys.some((key) => key !== "id" && key !== limit)
          )
            return null;
          cached = {
            key: `${limit}${keys[0] === "id" ? 0 : 1}${id}\0${amount}`,
            keys,
            limit,
            id,
            amount,
            segment: 0,
            index: 0,
          };
          references.groups.set(value, cached);
        }
        if (cached.limit !== limit) return null;
        kind = "group";
        if (cached.segment !== segment) {
          let id = groupIds.get(cached.key);
          if (id === undefined) {
            id = groups.length;
            groups.push({
              keys: cached.keys,
              id: intern(cached.id, strings, stringIds),
              amount: cached.amount,
            });
            headerEstimate +=
              '{"keys":["id",""],"id":,"amount":}'.length +
              limit.length +
              String(groups[id].id).length +
              String(cached.amount).length +
              1;
            groupIds.set(cached.key, id);
          }
          cached.index = id;
          cached.segment = segment;
        }
        encoded = cached.index;
      } else return null;
      let column = knownShape ? previousColumns[i] : columnIds.get(name);
      if (column === undefined) {
        column = columns.length;
        columnIds.set(name, column);
        columns.push({ name, kind, ...(kind === "null" ? { nullable: true } : {}) });
        headerEstimate +=
          '{"name":,"kind":""}'.length +
          jsonStringByteLength(name) +
          kind.length +
          (kind === "null" ? ',"nullable":true'.length : 0) +
          1;
      } else {
        const definition = columns[column];
        if (kind === "null" && !definition.nullable) {
          changedColumns.push({ index: column, kind: definition.kind });
          definition.nullable = true;
          headerEstimate += ',"nullable":true'.length;
        } else if (kind !== "null" && definition.kind === "null") {
          changedColumns.push({ index: column, kind: "null", nullable: true });
          definition.kind = kind;
          headerEstimate += kind.length - "null".length;
        } else if (kind !== "null" && definition.kind !== kind) return null;
      }
      if (!knownShape) shapeScratch[shapeLength++] = column;
      if (cellCount === cells.length) {
        const grown = new Float64Array(Math.max(estimatedRows, cells.length * 2));
        grown.set(cells);
        cells = grown;
      }
      cells[cellCount++] = encoded ?? NaN;
    }
    let shapeId = previousShape;
    if (!knownShape && (shapeId < 0 || !sameShape(shapeScratch, shapes[shapeId], shapeLength))) {
      let node = shapeIds;
      for (let i = 0; i < shapeLength; i++) {
        const column = shapeScratch[i];
        let next = node.next.get(column);
        if (!next) {
          next = { next: new Map() };
          node.next.set(column, next);
        }
        node = next;
      }
      if (node.id === undefined) {
        node.id = shapes.length;
        const shape = shapeScratch.slice(0, shapeLength);
        shapes.push(shape);
        headerEstimate += 3;
        for (const column of shape) headerEstimate += String(column).length + 1;
      }
      shapeId = node.id;
    }
    if (!knownShape && fixedTable && keys.length > 0 && keys.length === shapeLength) {
      expectedKeys = keys;
      previousColumns = shapes[shapeId];
    } else if (!knownShape) {
      expectedKeys = [];
      previousColumns = [];
    }
    previousShape = shapeId;
    rowShapes[rowIndex - start] = shapeId;
    if (headerEstimate > MAX_HEADER_BYTES) {
      if (rowIndex === start) return null;
      // The current row belongs to the next dictionary. No encoded rows need to be rebuilt.
      for (const { index, kind, nullable } of changedColumns) {
        columns[index].kind = kind;
        if (nullable) columns[index].nullable = true;
        else delete columns[index].nullable;
      }
      columns.length = columnCount;
      shapes.length = shapeCount;
      strings.length = stringCount;
      lists.length = listCount;
      groups.length = groupCount;
      trimmedCells = rowOffsets[rowIndex - start];
      end = rowIndex;
      break;
    }
    if (headerEstimate > MAX_HEADER_BYTES - 64_000 && rowIndex + 1 < end) {
      end = rowIndex + 1;
      break;
    }
  }
  const header = JSON.stringify({ columns, shapes, strings }).slice(0, -1);
  const first = receiptDictionaryHeader(
    `\0${header},"lists":[`,
    lists,
    `],"groups":${JSON.stringify(groups)}}`,
    allocate
  );
  const uintColumns: number[] = [];
  const floatColumns: number[] = [];
  columns.forEach(({ kind }, index) =>
    (kind === "number" ? floatColumns : uintColumns).push(index)
  );
  const perRow = 4 + uintColumns.length * 4 + floatColumns.length * 8;
  const rowsPerChunk = Math.min(MAX_ROWS, Math.floor((MAX_ROW_BYTES - 56) / perRow));
  if (rowsPerChunk < 1) return null;
  const encodedColumns = new Uint32Array(columns.length);
  uintColumns.forEach((column, index) => (encodedColumns[column] = index));
  floatColumns.forEach((column, index) => (encodedColumns[column] = uintColumns.length + index));
  const rowCount = end - start;
  if (native) {
    const positions = new Int32Array(shapes.length * columns.length).fill(-1);
    shapes.forEach((shape, shapeIndex) => {
      const offset = shapeIndex * columns.length;
      shape.forEach((column, index) => (positions[offset + encodedColumns[column]] = index));
    });
    const segment: BinaryTableSegment = {
      header: first,
      columnCount: columns.length,
      uintColumns: uintColumns.length,
      positions,
      rowShapes: rowShapes.subarray(0, rowCount),
      rowOffsets: rowOffsets.subarray(0, rowCount),
      cells: cells.subarray(0, trimmedCells ?? cellCount),
      rowsPerChunk,
    };
    return { chunks: [], end, segment };
  }
  const shapePositions = shapes.map((shape) => {
    const positions = new Int32Array(columns.length).fill(-1);
    shape.forEach((column, index) => (positions[encodedColumns[column]] = index));
    return positions;
  });
  const headerId = createHash("sha256").update(first).digest();
  const chunks = [first];
  for (let chunkStart = 0; chunkStart < rowCount; chunkStart += rowsPerChunk) {
    const count = Math.min(rowsPerChunk, rowCount - chunkStart);
    const uintCount = count * (1 + uintColumns.length);
    const floatStart = 48 + Math.ceil((uintCount * 4) / 8) * 8;
    const chunk = Buffer.allocUnsafe(floatStart + count * floatColumns.length * 8);
    MAGIC.copy(chunk);
    chunk[5] = 1;
    headerId.copy(chunk, 6);
    chunk.writeUInt32LE(count, 38);
    chunk.fill(0, 42, 48);
    chunk.fill(0, 48 + uintCount * 4, floatStart);
    const floatCount = count * floatColumns.length;
    const uints = LITTLE_ENDIAN
      ? new Uint32Array(chunk.buffer, chunk.byteOffset + 48, uintCount)
      : new Uint32Array(uintCount);
    const floats = LITTLE_ENDIAN
      ? new Float64Array(chunk.buffer, chunk.byteOffset + floatStart, floatCount)
      : new Float64Array(floatCount);
    for (let index = 0; index < count; index++) {
      const shape = rowShapes[chunkStart + index];
      const offset = rowOffsets[chunkStart + index];
      const positions = shapePositions[shape];
      uints[index] = shape;
      let dest = count + index;
      for (let col = 0; col < uintColumns.length; col++, dest += count) {
        const position = positions[col];
        const cell = position < 0 ? NaN : cells[offset + position];
        uints[dest] = Number.isNaN(cell) ? OMITTED : cell;
      }
      dest = index;
      for (let col = uintColumns.length; col < positions.length; col++, dest += count) {
        const position = positions[col];
        floats[dest] = position < 0 ? 0 : cells[offset + position];
      }
    }
    if (!LITTLE_ENDIAN) {
      for (let index = 0; index < uints.length; index++)
        chunk.writeUInt32LE(uints[index], 48 + index * 4);
      for (let index = 0; index < floats.length; index++)
        chunk.writeDoubleLE(floats[index], floatStart + index * 8);
    }
    chunks.push(chunk);
  }
  return { chunks, headerId: headerId.toString("hex"), end };
}

export function encodeBinaryTable(
  rows: readonly unknown[],
  checkBudget?: () => void,
  onChunk?: (chunk: Buffer, id?: string) => void,
  tableName?: string,
  references: TableReferences = { lists: new WeakMap(), groups: new WeakMap(), segment: 0 },
  onSegment?: (segment: BinaryTableSegment) => void
): Buffer[] | null {
  const parts = binaryTableParts(rows, checkBudget, onChunk, tableName, references, !!onSegment);
  let part = parts.next();
  while (!part.done) {
    onSegment?.(part.value);
    part = parts.next();
  }
  return part.value;
}

// The async writer can submit complete dictionaries to Rust while preparing
// later rows. Keep cursor state and rollback identical to synchronous encoding.
export function* binaryTableParts(
  rows: readonly unknown[],
  checkBudget?: () => void,
  onChunk?: (chunk: Buffer, id?: string) => void,
  tableName?: string,
  references: TableReferences = { lists: new WeakMap(), groups: new WeakMap(), segment: 0 },
  native = true,
  allocate?: (size: number) => Buffer
): Generator<BinaryTableSegment, Buffer[] | null> {
  if (rows.length < 129) return null;
  // Dictionary boundaries are part of the content hash.
  const segmentCount = Math.ceil(rows.length / ROWS_PER_DICTIONARY);
  const segmentSize = Math.ceil(rows.length / segmentCount);
  const chunks: Buffer[] = [];
  const trustedRows = hasTrustedPlainRows(rows);
  const fixedTable = trustedRows || (tableName !== undefined && fixedTableNames.has(tableName));
  let rowHint = segmentSize;
  for (let start = 0; start < rows.length;) {
    const encoded = encodeBinaryTableSegment(
      rows,
      start,
      Math.min(start + segmentSize, rows.length),
      references,
      ++references.segment,
      fixedTable,
      trustedRows,
      rowHint,
      checkBudget,
      native,
      allocate
    );
    if (!encoded) return null;
    if (encoded.segment) yield encoded.segment;
    if (onChunk)
      encoded.chunks.forEach((bytes, index) =>
        onChunk(bytes, index === 0 ? encoded.headerId : undefined)
      );
    else chunks.push(...encoded.chunks);
    rowHint = Math.ceil((encoded.end - start) * 1.25);
    start = encoded.end;
  }
  return chunks;
}

export function binaryTableDictionaryId(bytes: Buffer): string {
  if (!isBinaryTableChunk(bytes) || bytes.length < 48 || bytes[5] !== 1)
    throw new Error("Invalid binary table chunk");
  return bytes.subarray(6, 38).toString("hex");
}

export function decodeBinaryTableDictionary(bytes: Buffer): Header {
  if (!isBinaryTableChunk(bytes) || bytes.length < 7 || bytes[5] !== 0)
    throw new Error("Invalid binary table dictionary");
  const raw: unknown = JSON.parse(bytes.subarray(6).toString("utf8"));
  if (!raw || typeof raw !== "object") throw new Error("Invalid binary table dictionary");
  const header = raw as Header;
  if (
    !Array.isArray(header.columns) ||
    !Array.isArray(header.shapes) ||
    !Array.isArray(header.strings) ||
    !Array.isArray(header.lists) ||
    !Array.isArray(header.groups) ||
    header.columns.some(
      (column) =>
        !column ||
        typeof column.name !== "string" ||
        column.name === "__proto__" ||
        column.name.startsWith("$producerReceipt") ||
        !["string", "number", "boolean", "list", "group", "null"].includes(column.kind) ||
        (column.nullable !== undefined && column.nullable !== true)
    ) ||
    new Set(header.columns.map((column) => column.name)).size !== header.columns.length ||
    header.shapes.some(
      (shape) =>
        !Array.isArray(shape) ||
        shape.some((id) => !Number.isInteger(id) || id < 0 || id >= header.columns.length) ||
        new Set(shape).size !== shape.length
    ) ||
    header.strings.some((value) => typeof value !== "string") ||
    header.lists.some(
      (list) => !Array.isArray(list) || list.some((value) => typeof value !== "string")
    ) ||
    header.groups.some(
      (group) =>
        !group ||
        !Array.isArray(group.keys) ||
        group.keys.length !== 2 ||
        !Number.isInteger(group.id) ||
        group.id < 0 ||
        group.id >= header.strings.length ||
        typeof group.amount !== "number" ||
        !Number.isFinite(group.amount) ||
        Object.is(group.amount, -0) ||
        !group.keys.includes("id") ||
        !(group.keys.includes("maximumSpend") || group.keys.includes("maximumUnits"))
    )
  )
    throw new Error("Invalid binary table dictionary");
  header.groupValues = header.groups.map((group) => {
    const value: Record<string, unknown> = {};
    for (const key of group.keys)
      value[key] = key === "id" ? header.strings[group.id] : group.amount;
    return value;
  });
  return header;
}

export function decodeBinaryTable(bytes: Buffer, header: Header): Record<string, unknown>[] {
  const count = bytes.readUInt32LE(38);
  const uintColumns = header.columns.flatMap((column, index) =>
    column.kind === "number" ? [] : [index]
  );
  const floatColumns = header.columns.flatMap((column, index) =>
    column.kind === "number" ? [index] : []
  );
  const uintCount = count * (1 + uintColumns.length);
  const floatStart = 48 + Math.ceil((uintCount * 4) / 8) * 8;
  if (
    count > MAX_ROWS ||
    bytes.length !== floatStart + count * floatColumns.length * 8 ||
    bytes.length > MAX_ROW_BYTES
  )
    throw new Error("Invalid binary table chunk length");
  const rows: Record<string, unknown>[] = new Array(count);
  for (let index = 0; index < count; index++) {
    const shape = header.shapes[bytes.readUInt32LE(48 + index * 4)];
    if (!shape) throw new Error("Invalid binary table shape");
    const row: Record<string, unknown> = {};
    for (const columnId of shape) {
      const column = header.columns[columnId];
      let value: unknown;
      if (column.kind === "number") {
        const offset = floatColumns.indexOf(columnId);
        value = bytes.readDoubleLE(floatStart + count * offset * 8 + index * 8);
        if (Number.isNaN(value) && column.nullable) value = null;
        else if (!Number.isFinite(value) || Object.is(value, -0))
          throw new Error("Invalid binary table number");
      } else {
        const offset = uintColumns.indexOf(columnId);
        const id = bytes.readUInt32LE(48 + count * (offset + 1) * 4 + index * 4);
        if (id === OMITTED && column.nullable) value = null;
        else if (id === OMITTED || column.kind === "null")
          throw new Error("Invalid binary table omitted cell");
        else if (column.kind === "string") value = header.strings[id];
        else if (column.kind === "list") value = header.lists[id];
        else if (column.kind === "group") value = header.groupValues?.[id];
        else value = id === 0 ? false : id === 1 ? true : undefined;
        if (value === undefined) throw new Error("Invalid binary table index");
      }
      row[column.name] = value;
    }
    rows[index] = row;
  }
  return rows;
}
