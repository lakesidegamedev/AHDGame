import { BSON, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { decodeCorporationSnapshots, decodeSectorSnapshots } from "./sectorSnapshot";

function compare(rows: BSON.Document[]) {
  const buffers = rows.map((row) => BSON.serialize(row));
  const decoded = decodeSectorSnapshots(buffers);
  expect(decoded).toStrictEqual(buffers.map((bytes) => BSON.deserialize(bytes)));
  for (let i = 0; i < decoded.length; i++) {
    expect(BSON.serialize(decoded[i])).toEqual(buffers[i]);
  }
}

describe("projected sector snapshots", () => {
  it("checks all four-byte groups and every trailing byte before reusing a field", () => {
    const rows: BSON.Document[] = [];
    for (const size of [3, 4, 5, 6, 7, 8, 15, 16, 63, 64]) {
      const field = "a".repeat(size);
      for (let i = 2; i < size; i++) {
        const other = field.slice(0, i) + "b" + field.slice(i + 1);
        rows.push({ [field]: 1 }, { [field]: 2 }, { [other]: 3 }, { [field]: 4 });
      }
    }
    compare(rows);
  });

  it("checks the terminator when a field shares a prefix with a longer name", () => {
    const rows: BSON.Document[] = [];
    for (let length = 0; length <= 64; length++) {
      const field = "a".repeat(length);
      rows.push({ [field]: 0 }, { [field + "a"]: 1 }, { [field]: 2 });
    }
    compare(rows);
  });

  it("keeps array positions separate from numeric and empty document keys", () => {
    const values = Array.from({ length: 112 }, (_, i) =>
      i % 2 ? [{ "": i, "0": [null, i] }, i + 0.25] : []
    );
    compare([{ "": values, "1": [values, [], null] }, { values }, { "0": [], values: [0] }]);
  });

  it("reads nested numbers within each offset row of a larger buffer", () => {
    const rows = [
      { capitalStock: -2, detail: { unitCost: 0.125, items: [1, 2.75, -3] } },
      { capitalStock: 22, detail: { unitCost: 123.75, items: [-0, 0.5] } },
    ].map((row) => BSON.serialize(row));
    const buffer = Buffer.concat([Buffer.alloc(7, 255), ...rows, Buffer.alloc(13, 42)]);
    const first = buffer.subarray(7, 7 + rows[0].length);
    const second = buffer.subarray(7 + rows[0].length, buffer.length - 13);
    const decoded = decodeSectorSnapshots([first, second]);
    expect(decoded).toStrictEqual(rows.map((row) => BSON.deserialize(row)));
    expect(decoded.map((row) => BSON.serialize(row))).toEqual(rows);
  });

  it("keeps key order, colliding field names, typed IDs and nested stock rows", () => {
    const id = new ObjectId();
    const rows = Array.from({ length: 64 }, (_, i) => ({
      _id: new ObjectId(),
      corporationId: id,
      createdAt: new Date(i - 32),
      // Identical length, first two bytes and final byte.
      aa1z: i,
      aa2z: 0.125,
      région: "Québec 🏭",
      producerInventory: {
        worldEpoch: "demo",
        turn: 8,
        inputStock: [{ commodity: "food", units: i === 0 ? -0 : i / 3 }],
        outputStock: [],
      },
      live: i % 2 === 0,
      queue: [null, {}, false, ["", true, 0, "a\0b"]],
    }));
    compare(rows);
  });

  it("checks the entire field name and terminator across repeated field sequences", () => {
    const names = ["price", "prices", "pride", "pr", "précis", "price", "", "p", "price"];
    compare(
      names.map((name, i) => ({
        lead: i,
        [name]: i + 1,
        tail: [
          { lead: true, price: i },
          { lead: false, [name]: i + 2 },
        ],
      }))
    );
  });

  it("returns ordinary objects for wide projections with varying field order", () => {
    const fields = Array.from({ length: 96 }, (_, i) => [`projectedSectorMetric${i}`, i / 3]);
    const wide = Object.fromEntries(fields);
    const rows = [
      { ...wide, inventory: [{ units: 1 }] },
      { ...Object.fromEntries(fields.reverse()), constructor: "field", toString: 3 },
      { ...wide, ["__proto__"]: { value: 1 } },
      { ...wide, uncommon: BSON.Long.MAX_VALUE },
    ];
    compare(rows);
    const decoded = decodeSectorSnapshots(rows.map((row) => BSON.serialize(row)));
    for (const row of decoded) expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
    expect(Object.hasOwn(decoded[2], "__proto__")).toBe(true);
  });

  it("uses the driver for uncommon types, special keys and deep values", () => {
    let nested: BSON.Document = {};
    for (let i = 0; i < 12; i++) nested = { next: nested };
    compare([
      { nested },
      { amount: BSON.Decimal128.fromString("1.234") },
      { data: new BSON.Binary(Buffer.from([0, 1, 2])) },
      { large: BSON.Long.MAX_VALUE },
      { $unknown: 4, missing: "\uFFFD" },
    ]);
    const special = BSON.serialize({ ["__proto__"]: { value: 1 } });
    const [sector] = decodeSectorSnapshots([special]);
    expect(sector).toStrictEqual(BSON.deserialize(special));
    expect(Object.getPrototypeOf(sector)).toBe(Object.prototype);
    expect(Object.hasOwn(sector, "__proto__")).toBe(true);
  });

  it("rejects malformed bytes including invalid UTF-8 just like the driver", () => {
    const data = BSON.serialize({ stock: { name: "food" } });
    const invalid = Buffer.from(data);
    invalid[invalid.indexOf("food")] = 255;
    const size = Buffer.from(data);
    size.writeInt32LE(4, size.indexOf("stock") + 6);
    const flag = Buffer.from(BSON.serialize({ active: true }));
    flag[flag.length - 2] = 3;
    for (const row of [data.subarray(0, data.length - 1), invalid, size, flag]) {
      expect(() => BSON.deserialize(row)).toThrow();
      expect(() => decodeSectorSnapshots([row])).toThrow();
    }
  });
});

describe("projected company snapshots", () => {
  it("compares complete research arrays and never shares mutable company data", () => {
    const ids = Array.from({ length: 60 }, (_, i) => "research-" + i);
    const changed = ids.slice();
    changed[30] = "research-31";
    const mixed = [...ids, { nested: 1 }];
    const rows = [ids, ids, changed, ids, mixed, mixed].map((unlockedTechNodeIds) =>
      BSON.serialize({ unlockedTechNodeIds })
    );
    const actual = decodeCorporationSnapshots(rows);
    expect(actual).toStrictEqual(rows.map((row) => BSON.deserialize(row)));
    expect(actual[0].unlockedTechNodeIds).not.toBe(actual[1].unlockedTechNodeIds);
    expect(actual[4].unlockedTechNodeIds?.[60]).not.toBe(actual[5].unlockedTechNodeIds?.[60]);
    actual[0].unlockedTechNodeIds?.pop();
    expect(actual[1].unlockedTechNodeIds).toStrictEqual(ids);
  });

  it("preserves empty board seats, history order and driver fallback within one batch", () => {
    const rows = [
      {
        _id: new ObjectId(),
        name: "Fábrica",
        boardOfDirectors: [{}, { directorCharacterId: new ObjectId() }, {}],
        earningsHistory: [
          { turn: 8, profit: -3.25 },
          { turn: 9, profit: 2 },
        ],
        createdAt: new Date(42),
      },
      { _id: new ObjectId(), escrow: BSON.Decimal128.fromString("123.45") },
      { _id: new ObjectId(), name: "Company", boardOfDirectors: [] },
    ];
    const buffers = rows.map((row) => BSON.serialize(row));
    const decoded = decodeCorporationSnapshots(buffers);
    expect(decoded).toStrictEqual(buffers.map((bytes) => BSON.deserialize(bytes)));
    expect(decoded.map((row) => BSON.serialize(row))).toEqual(buffers);
    expect(decodeCorporationSnapshots(decoded)[0]).toBe(decoded[0]);
  });
});
