import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  binaryTableDictionaryId,
  decodeBinaryTable,
  decodeBinaryTableDictionary,
  encodeBinaryTable,
  jsonStringByteLength,
  type TableReferences,
} from "./receiptBinaryTables";

function roundTrip(chunks: Buffer[]): Record<string, unknown>[] {
  const dictionaries = new Map(
    chunks
      .filter((chunk) => chunk[5] === 0)
      .map(
        (chunk) =>
          [
            createHash("sha256").update(chunk).digest("hex"),
            decodeBinaryTableDictionary(chunk),
          ] as const
      )
  );
  return chunks
    .filter((chunk) => chunk[5] === 1)
    .flatMap((chunk) => {
      const dictionary = dictionaries.get(binaryTableDictionaryId(chunk));
      if (!dictionary) throw new Error("Missing test dictionary");
      return decodeBinaryTable(chunk, dictionary);
    });
}

describe("binary receipt tables", () => {
  it("counts JSON bytes exactly for ASCII and escaped strings", () => {
    const strings = ["", " ~offer:1", '"', "\\", "\n\u0000", "\u007f", "日本", "🎮", "\uD800"];
    for (const value of strings) {
      expect(jsonStringByteLength(value)).toBe(Buffer.byteLength(JSON.stringify(value)));
    }
  });

  it("round trips wide tables with aligned column views and variable row widths", () => {
    const rows = Array.from({ length: 129 }, (_, index) => {
      const entries = Array.from({ length: index % 2 ? 14 : 12 }, (_, key) => [
        `cell:${key}`,
        (index + key) / 7,
      ]);
      return { id: `order:${index}`, ...Object.fromEntries(entries) };
    });
    expect(roundTrip(encodeBinaryTable(rows)!)).toStrictEqual(rows);
  });

  it("keeps unchanged columns after a reordered prefix and a shorter row", () => {
    const layouts = [
      { a: 1, b: 2, c: 3, d: 4 },
      { b: 5, a: 6, c: 7, d: 8 },
      { b: 9, a: 10 },
      { b: 11, a: 12, d: 13, c: 14 },
      { b: 15, a: 16, c: 17, d: 18 },
    ];
    const rows = Array.from({ length: 150 }, (_, i) => layouts[i % layouts.length]);
    const decoded = roundTrip(encodeBinaryTable(rows)!);
    expect(JSON.stringify(decoded)).toEqual(JSON.stringify(rows));
  });

  it("reuses string list and group metadata across segments", () => {
    const values = Array.from({ length: 64 }, (_, index) => `offer-${index}`);
    let validations = 0;
    const shared = new Proxy(values, {
      get(target, key, receiver) {
        if (key === "every") validations++;
        return Reflect.get(target, key, receiver);
      },
    });
    let groupKeyReads = 0;
    const spendGroup = new Proxy(
      { maximumSpend: 10, id: "shared-spend" },
      {
        ownKeys(target) {
          groupKeyReads++;
          return Reflect.ownKeys(target);
        },
      }
    );
    const rows = Array.from({ length: 20_001 }, (_, index) => ({
      id: `order-${index}`,
      eligibleOfferIds: shared,
      spendGroup,
    }));
    const chunks = encodeBinaryTable(rows);
    expect(chunks).not.toBeNull();
    expect(validations).toBe(1);
    expect(groupKeyReads).toBe(1);
    const decoded = roundTrip(chunks!);
    expect(decoded).toHaveLength(rows.length);
    expect(decoded[0]).toEqual(rows[0]);
    expect(decoded[10_000]).toEqual(rows[10_000]);
    expect(decoded[20_000]).toEqual(rows[20_000]);
  });

  it("keeps local dictionary indexes when sharing order references across tables", () => {
    const spendGroup = { id: "shared\0spend", maximumSpend: 10 };
    const eligibleOfferIds = ["shared"];
    const first = Array.from({ length: 129 }, (_, id) => ({ id, spendGroup, eligibleOfferIds }));
    const second = [
      { id: -1, spendGroup: { id: "other", maximumSpend: 10 }, eligibleOfferIds: ["other"] },
      ...first,
    ];
    const references: TableReferences = { lists: new WeakMap(), groups: new WeakMap(), segment: 0 };
    encodeBinaryTable(first, undefined, undefined, "externalOrders", references);
    const chunks = encodeBinaryTable(second, undefined, undefined, "orders", references)!;
    expect(chunks).toStrictEqual(encodeBinaryTable(second));
    expect(roundTrip(chunks)).toStrictEqual(second);
  });

  it("writes repeated UTF-8 routes in dictionary order and preserves their exact JSON", () => {
    const routes = ["東京".repeat(900), "a\nb", "🎮", "\uD800"];
    const short = ['"route"'];
    const references: TableReferences = { lists: new WeakMap(), groups: new WeakMap(), segment: 0 };
    for (const lists of [
      [routes, short],
      [short, routes],
    ]) {
      const rows = Array.from({ length: 129 }, (_, id) => ({
        id,
        // Include distinct arrays with identical encoded bytes as well as shared lists.
        eligibleOfferIds: id < 2 ? [...lists[id % 2]] : lists[id % 2],
      }));
      const chunks = encodeBinaryTable(rows, undefined, undefined, "orders", references)!;
      const expected = {
        columns: [
          { name: "id", kind: "number" },
          { name: "eligibleOfferIds", kind: "list" },
        ],
        shapes: [[0, 1]],
        strings: [],
        lists,
        groups: [],
      };
      expect(chunks[0].subarray(6).equals(Buffer.from(JSON.stringify(expected)))).toBe(true);
      expect(roundTrip(chunks)).toStrictEqual(rows);
    }
  });

  it("preserves bytes on fixed tables when optional fields disappear or change position", () => {
    const rows = Array.from({ length: 500 }, (_, i) => {
      if (i % 7 === 0) return { change: i, accountId: `account:${i}` };
      return { accountId: `account:${i}`, change: i % 11 === 0 ? undefined : i };
    });
    const fixed = encodeBinaryTable(rows, undefined, undefined, "cashChanges");
    expect(fixed).toStrictEqual(encodeBinaryTable(rows));
    expect(roundTrip(fixed!)).toStrictEqual(JSON.parse(JSON.stringify(rows)));
  });

  it("aligns defined columns across omitted keys and rejects reserved names before reading", () => {
    let reads = 0;
    const rows = Array.from({ length: 180 }, (_, i) => ({
      ...(i % 3 ? { before: undefined } : {}),
      get id() {
        reads++;
        return i;
      },
      ...(i % 2 ? { middle: undefined } : {}),
      units: i + 0.25,
    }));
    const chunks = encodeBinaryTable(rows, undefined, undefined, "orders")!;
    expect(reads).toBe(rows.length);
    expect(roundTrip(chunks)).toStrictEqual(rows.map((_, i) => ({ id: i, units: i + 0.25 })));
    Object.defineProperty(rows[1], "$producerReceiptArray", {
      enumerable: true,
      get() {
        throw new Error("reserved column was read");
      },
    });
    expect(encodeBinaryTable(rows, undefined, undefined, "orders")).toBeNull();
  });

  it("keeps no columns from a wider row when every optional value disappears", () => {
    const rows = Array.from({ length: 240 }, (_, i) => {
      switch (i % 5) {
        case 0:
          return { id: "a", units: i, active: true };
        case 1:
          return { id: "b", units: undefined, active: false };
        case 2:
          return { id: undefined, units: undefined, active: undefined };
        case 3:
          return { active: true };
        default:
          return { units: i, id: "c" };
      }
    });
    const chunks = encodeBinaryTable(rows, undefined, undefined, "orders")!;
    expect(roundTrip(chunks)).toStrictEqual(JSON.parse(JSON.stringify(rows)));
    expect(chunks).toStrictEqual(encodeBinaryTable(rows));
  });

  it("starts a new dictionary before a single large list crosses the header budget", () => {
    const shared = ["x".repeat(1_750_000)];
    const other = ["y".repeat(1_750_000)];
    const rows = Array.from({ length: 130 }, (_, i) => ({
      id: `order:${i}`,
      eligibleOfferIds: i < 100 ? shared : other,
      countryId: i < 100 ? null : "US",
    }));
    const chunks = encodeBinaryTable(rows, undefined, undefined, "orders")!;
    expect(chunks.filter((chunk) => chunk[5] === 0)).toHaveLength(2);
    expect(roundTrip(chunks)).toStrictEqual(rows);
  });

  it("preserves heterogeneous shapes, omitted values and key order", () => {
    const rows = Array.from({ length: 150 }, (_, index) => {
      if (index % 3 === 0) return { id: `row-${index}`, amount: null, active: true };
      if (index % 3 === 1) return { active: false, id: `row-${index}`, amount: index };
      return { id: `row-${index}`, amount: undefined, active: true };
    });
    const chunks = encodeBinaryTable(rows);
    expect(chunks).not.toBeNull();
    expect(roundTrip(chunks!)).toEqual(
      rows.map((row) => JSON.parse(JSON.stringify(row)) as Record<string, unknown>)
    );
  });

  it("splits a growing header before it exceeds the decode limit and streams chunks", () => {
    const rows = Array.from({ length: 14_000 }, (_, index) => ({
      id: `order-${index}`,
      note: `${index}-${"x".repeat(300)}`,
    }));
    const streamed: Buffer[] = [];
    const returned = encodeBinaryTable(rows, undefined, (chunk) => streamed.push(chunk));
    expect(returned).toEqual([]);
    expect(streamed.filter((chunk) => chunk[5] === 0).length).toBeGreaterThan(1);
    expect(streamed.every((chunk) => chunk.length <= 4 * 1024 * 1024)).toBe(true);
    expect(roundTrip(streamed)).toEqual(rows);
  });
});
