import { BSON, ObjectId } from "mongodb";
import { describe, expect, it } from "vitest";
import { decodeSectorSnapshots } from "./sectorSnapshot";

function compare(rows: BSON.Document[]) {
  const buffers = rows.map((row) => BSON.serialize(row));
  const decoded = decodeSectorSnapshots(buffers);
  expect(decoded).toStrictEqual(buffers.map((bytes) => BSON.deserialize(bytes)));
  for (let i = 0; i < decoded.length; i++) {
    expect(BSON.serialize(decoded[i])).toEqual(buffers[i]);
  }
}

describe("projected sector snapshots", () => {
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
