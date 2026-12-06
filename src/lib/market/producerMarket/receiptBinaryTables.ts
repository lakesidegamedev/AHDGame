import { createHash } from "node:crypto";

const MAGIC = Buffer.from([0, 0x50, 0x52, 0x42, 0x32]);
const OMITTED = 0xffffffff;
const MAX_HEADER_BYTES = 3_500_000;
const MAX_ROW_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 60_000;
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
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

export function isBinaryTableChunk(bytes: Buffer): boolean {
  return bytes.length >= 5 && bytes.subarray(0, 5).equals(MAGIC);
}

function encodeBinaryTableSegment(
  rows: readonly unknown[],
  start: number,
  end: number,
  validStringLists: WeakSet<readonly unknown[]>,
  checkBudget?: () => void
): { chunks: Buffer[]; end: number } | "oversize" | null {
  const columns: Column[] = [];
  const columnIds = new Map<string, number>();
  const shapes: number[][] = [];
  const shapeIds = new Map<string, number>();
  const strings: string[] = [];
  const stringIds = new Map<string, number>();
  const lists: string[][] = [];
  const listIds = new Map<string, number>();
  const listReferences = new WeakMap<object, number>();
  const groups: Header["groups"] = [];
  const groupIds = new Map<string, number>();
  const encodedRows: { shape: number; cells: (number | null)[] }[] = [];
  const shapeScratch: number[] = [];
  const cellScratch: (number | null)[] = [];
  let headerEstimate = 64;
  let previousShape = -1;
  const intern = (value: string, values: string[], ids: Map<string, number>) => {
    let id = ids.get(value);
    if (id === undefined) {
      id = values.length;
      values.push(value);
      ids.set(value, id);
      headerEstimate += Buffer.byteLength(JSON.stringify(value)) + 1;
    }
    return id;
  };
  for (let rowIndex = start; rowIndex < end; rowIndex++) {
    if (((rowIndex - start) & 1023) === 0) checkBudget?.();
    const raw = rows[rowIndex];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (Object.getPrototypeOf(raw) !== Object.prototype) return null;
    const row = raw as Record<string, unknown>;
    shapeScratch.length = 0;
    cellScratch.length = 0;
    for (const name in row) {
      if (!Object.hasOwn(row, name)) continue;
      if (name === "__proto__" || name.startsWith("$producerReceipt")) return null;
      const value = row[name];
      if (value === undefined) continue;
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
        let id = listReferences.get(value);
        if (id === undefined) {
          if (!validStringLists.has(value)) {
            if (!value.every((cell) => typeof cell === "string")) return null;
            validStringLists.add(value);
          }
          const json = JSON.stringify(value);
          id = listIds.get(json);
          if (id === undefined) {
            id = lists.length;
            lists.push(value);
            listIds.set(json, id);
            headerEstimate += Buffer.byteLength(json) + 1;
          }
          listReferences.set(value, id);
        }
        encoded = id;
      } else if (value && typeof value === "object" && groupNames.has(name)) {
        if (Object.getPrototypeOf(value) !== Object.prototype) return null;
        const group = value as Record<string, unknown>;
        const limit = name === "spendGroup" ? "maximumSpend" : "maximumUnits";
        if (
          Object.keys(group).length !== 2 ||
          typeof group.id !== "string" ||
          typeof group[limit] !== "number" ||
          !Number.isFinite(group[limit]) ||
          Object.is(group[limit], -0) ||
          Object.keys(group).some((key) => key !== "id" && key !== limit)
        )
          return null;
        kind = "group";
        const json = JSON.stringify(group);
        let id = groupIds.get(json);
        if (id === undefined) {
          id = groups.length;
          groups.push({
            keys: Object.keys(group),
            id: intern(group.id as string, strings, stringIds),
            amount: group[limit] as number,
          });
          headerEstimate += Buffer.byteLength(JSON.stringify(groups[id])) + 1;
          groupIds.set(json, id);
        }
        encoded = id;
      } else return null;
      let column = columnIds.get(name);
      if (column === undefined) {
        column = columns.length;
        columnIds.set(name, column);
        columns.push({ name, kind, ...(kind === "null" ? { nullable: true } : {}) });
        headerEstimate += Buffer.byteLength(JSON.stringify(columns[column])) + 1;
      } else if (kind === "null") {
        columns[column].nullable = true;
      } else if (columns[column].kind === "null") {
        columns[column].kind = kind;
      } else if (columns[column].kind !== kind) return null;
      shapeScratch.push(column);
      cellScratch.push(encoded);
    }
    const previousColumns = shapes[previousShape];
    const sameShape =
      previousColumns !== undefined &&
      previousColumns.length === shapeScratch.length &&
      shapeScratch.every((column, index) => column === previousColumns[index]);
    let shapeId = sameShape ? previousShape : undefined;
    if (shapeId === undefined || shapeId < 0) {
      const shapeKey = shapeScratch.join(",");
      shapeId = shapeIds.get(shapeKey);
      if (shapeId === undefined) {
        shapeId = shapes.length;
        const shape = shapeScratch.slice();
        shapes.push(shape);
        shapeIds.set(shapeKey, shapeId);
        headerEstimate += Buffer.byteLength(JSON.stringify(shape)) + 1;
      }
    }
    previousShape = shapeId;
    encodedRows.push({ shape: shapeId, cells: cellScratch.slice() });
    if (headerEstimate > MAX_HEADER_BYTES - 64_000 && rowIndex + 1 < end) {
      end = rowIndex + 1;
      break;
    }
  }
  const header: Header = { columns, shapes, strings, lists, groups };
  const headerBytes = Buffer.from(JSON.stringify(header));
  if (headerBytes.length + 6 > MAX_HEADER_BYTES) return "oversize";
  const first = Buffer.concat([MAGIC, Buffer.from([0]), headerBytes]);
  const headerId = createHash("sha256").update(first).digest();
  const uintColumns = columns.flatMap((column, index) => (column.kind === "number" ? [] : [index]));
  const floatColumns = columns.flatMap((column, index) =>
    column.kind === "number" ? [index] : []
  );
  const perRow = 4 + uintColumns.length * 4 + floatColumns.length * 8;
  const rowsPerChunk = Math.min(MAX_ROWS, Math.floor((MAX_ROW_BYTES - 56) / perRow));
  if (rowsPerChunk < 1) return null;
  const chunks = [first];
  const shapePositions = shapes.map((shape) => {
    const positions = new Int32Array(columns.length).fill(-1);
    shape.forEach((column, index) => (positions[column] = index));
    return positions;
  });
  for (let chunkStart = 0; chunkStart < encodedRows.length; chunkStart += rowsPerChunk) {
    const count = Math.min(rowsPerChunk, encodedRows.length - chunkStart);
    const uintCount = count * (1 + uintColumns.length);
    const floatStart = 48 + Math.ceil((uintCount * 4) / 8) * 8;
    const chunk = Buffer.alloc(floatStart + count * floatColumns.length * 8);
    MAGIC.copy(chunk);
    chunk[5] = 1;
    headerId.copy(chunk, 6);
    chunk.writeUInt32LE(count, 38);
    const uints = new Uint32Array(uintCount);
    const floats = new Float64Array(count * floatColumns.length);
    for (let index = 0; index < count; index++) {
      const row = encodedRows[chunkStart + index];
      const positions = shapePositions[row.shape];
      uints[index] = row.shape;
      for (let col = 0; col < uintColumns.length; col++) {
        const position = positions[uintColumns[col]];
        uints[count * (col + 1) + index] =
          position < 0 ? OMITTED : (row.cells[position] ?? OMITTED);
      }
      for (let col = 0; col < floatColumns.length; col++) {
        const position = positions[floatColumns[col]];
        const cell = position < 0 ? undefined : row.cells[position];
        floats[count * col + index] = cell === null ? NaN : (cell ?? 0);
      }
    }
    if (LITTLE_ENDIAN) {
      Buffer.from(uints.buffer).copy(chunk, 48);
      Buffer.from(floats.buffer).copy(chunk, floatStart);
    } else {
      for (let index = 0; index < uints.length; index++)
        chunk.writeUInt32LE(uints[index], 48 + index * 4);
      for (let index = 0; index < floats.length; index++)
        chunk.writeDoubleLE(floats[index], floatStart + index * 8);
    }
    chunks.push(chunk);
  }
  return { chunks, end };
}

export function encodeBinaryTable(
  rows: readonly unknown[],
  checkBudget?: () => void,
  onChunk?: (chunk: Buffer) => void
): Buffer[] | null {
  if (rows.length < 129) return null;
  const segmentCount = Math.ceil(rows.length / 20_000);
  const segmentSize = Math.ceil(rows.length / segmentCount);
  const chunks: Buffer[] = [];
  const validStringLists = new WeakSet<readonly unknown[]>();
  const appendRange = (start: number, end: number): number | null => {
    const encoded = encodeBinaryTableSegment(rows, start, end, validStringLists, checkBudget);
    if (encoded === "oversize" && end - start > 256) {
      const mid = start + Math.floor((end - start) / 2);
      let cursor = appendRange(start, mid);
      while (cursor !== null && cursor < mid) cursor = appendRange(cursor, mid);
      return cursor === null ? null : appendRange(cursor, end);
    }
    if (!encoded || encoded === "oversize") return null;
    if (onChunk) encoded.chunks.forEach(onChunk);
    else chunks.push(...encoded.chunks);
    return encoded.end;
  };
  for (let start = 0; start < rows.length;) {
    const next = appendRange(start, Math.min(start + segmentSize, rows.length));
    if (next === null) return null;
    start = next;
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
