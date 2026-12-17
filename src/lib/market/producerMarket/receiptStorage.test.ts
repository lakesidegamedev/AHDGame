import { deepStrictEqual } from "node:assert/strict";
import { describe, expect, it, vi } from "vitest";
import { createCipheriv, createHash } from "node:crypto";
import { constants, gunzipSync, gzipSync, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { Binary, MongoNetworkError, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  decodeReceipt,
  encodeReceipt,
  encodeReceiptAsync,
  stageReceiptChunks,
} from "./receiptStorage";
import { encodeBinaryFills, registerRustBinaryFills } from "./receiptBinaryFills";

function asMongoDb(db: ReturnType<typeof createInMemoryDb>): Db {
  return db as typeof db & Db;
}

const decompress = (payload: Binary | string) => {
  const bytes =
    typeof payload === "string" ? Buffer.from(payload, "base64") : Buffer.from(payload.buffer);
  return bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd
    ? zstdDecompressSync(bytes)
    : gunzipSync(bytes);
};
// Compare complete decompressed chunks without visiting millions of byte
// offsets as individual object properties in the test runner.
const sameBytes = (actual: Buffer, expected: Buffer, label: string) => {
  expect(actual.equals(expected), label).toBe(true);
};
const sameContent = (
  left: ReturnType<typeof encodeReceipt>,
  right: ReturnType<typeof encodeReceipt>
) => {
  expect(left.digest).toBe(right.digest);
  expect(left.chunks.map((chunk) => chunk._id)).toEqual(right.chunks.map((chunk) => chunk._id));
  sameBytes(decompress(left.payload), decompress(right.payload), "receipt payload");
  left.chunks.forEach((chunk, index) =>
    sameBytes(
      decompress(chunk.payload),
      decompress(right.chunks[index].payload),
      `receipt chunk ${index}`
    )
  );
};

describe("chunked producer receipts", () => {
  it("round trips trusted binary fills with shared suppliers and omitted keys", async () => {
    const suppliers = ["offer:a", "offer:b"];
    const fills = Array.from({ length: 129 }, (_, index) => ({
      orderId: `order:${index}`,
      kind: "sale" as const,
      unitPrice: 3,
      units: index + 1,
      supplierOfferIds: suppliers,
    }));
    const source = { independentSuppliers: [...suppliers], result: { tradeReceipt: { fills } } };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(encoded.chunks.some((chunk) => decompress(chunk.payload)[0] === 0)).toBe(true);
    const db = createInMemoryDb();
    await stageReceiptChunks(asMongoDb(db), encoded.chunks);
    const restored = (await decodeReceipt(asMongoDb(db), encoded)) as typeof source;
    expect(restored).toEqual(source);
    expect(restored.result.tradeReceipt.fills[0].supplierOfferIds).toBe(
      restored.result.tradeReceipt.fills[128].supplierOfferIds
    );
    expect(restored.independentSuppliers).not.toBe(
      restored.result.tradeReceipt.fills[0].supplierOfferIds
    );
    expect("reservedUnits" in restored.result.tradeReceipt.fills[0]).toBe(false);
    expect("skipOutsideFirst" in restored.result.tradeReceipt.fills[0]).toBe(false);
  });

  it("stages consecutive full batches across fills and tables and drains the tail", async () => {
    const fills = Array.from({ length: 129 }, (_, index) => ({
      orderId: `order:${index}`,
      kind: "sale" as const,
      unitPrice: 1,
      units: 1,
    }));
    const source = {
      result: { tradeReceipt: { fills } },
      ...Object.fromEntries(
        Array.from({ length: 34 }, (_, table) => [
          `table:${table}`,
          Array.from({ length: 129 }, (_, row) => ({ id: `${table}:${row}`, amount: row })),
        ])
      ),
      targets: Array.from({ length: 129 }, (_, index) => ({ id: `target:${index}` })),
    };
    const db = asMongoDb(createInMemoryDb());
    const batchSizes: number[] = [];
    let active = 0;
    let peak = 0;
    const encoded = await encodeReceiptAsync(source, undefined, {
      trustedPlain: true,
      onCompressedBatch: async (chunks) => {
        batchSizes.push(chunks.length);
        peak = Math.max(peak, ++active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        await stageReceiptChunks(db, chunks);
        active--;
      },
    });
    expect(batchSizes).toEqual([12, 12, 12, 12, 12, 11]);
    expect(active).toBe(0);
    expect(peak).toBeLessThanOrEqual(4);
    expect(encoded.chunks).toHaveLength(71);
    expect(await decodeReceipt(db, encoded)).toStrictEqual(source);
  });

  it("shares the insert byte budget across wide streamed chunks", async () => {
    const cipher = createCipheriv("aes-128-ctr", Buffer.alloc(16), Buffer.alloc(16));
    const targets = Array.from({ length: 129 }, (_, id) => ({
      id,
      ...(id < 4 ? { data: cipher.update(Buffer.alloc(2_230_000)).toString("base64") } : {}),
    }));
    const memory = createInMemoryDb();
    const db = asMongoDb(memory);
    const writes = vi
      .spyOn(memory.collection("producerEconomyTurnChunks"), "insertMany")
      .mockResolvedValue({ insertedCount: 4, insertedIds: {} });
    const encoded = await encodeReceiptAsync({ targets }, undefined, {
      trustedPlain: true,
      stageBatchSize: 64,
      onCompressedBatch: (chunks) => stageReceiptChunks(db, chunks),
    });

    expect(writes).toHaveBeenCalledTimes(1);
    expect(writes.mock.calls[0][0].map(({ _id }) => _id).sort()).toEqual(
      encoded.chunks.map(({ _id }) => _id).sort()
    );
  });

  it("round trips chunked sector tail fields and binary close transfers", async () => {
    const shared = Array.from({ length: 130 }, (_, i) => `supplier:${i}`);
    const source = {
      version: 1,
      sectorTailFields: Object.fromEntries(
        Array.from({ length: 8_272 }, (_, i) => [
          `sector:${i}`,
          {
            "producerSettlement.zeroSalesCounted": true,
            score: i / 7,
            omitted: undefined,
            ...(i % 1024 === 0 ? { shared, optional: { negativeZero: -0, nan: NaN } } : {}),
          },
        ])
      ),
      result: {
        close: {
          transfers: Array.from({ length: 180 }, (_, i) => ({
            reason: "settlement",
            fromAccountId: "source",
            toAccountId: `target:${i}`,
            amountAnchor: i / 4,
          })),
        },
      },
    };
    const db = asMongoDb(createInMemoryDb());
    const encoded = await encodeReceiptAsync(source, undefined, {
      trustedPlain: true,
      onCompressedBatch: (chunks) => stageReceiptChunks(db, chunks),
    });
    const envelope = JSON.parse(decompress(encoded.payload).toString());
    expect(Object.keys(envelope.value.sectorTailFields)).toEqual(["$producerReceiptObject"]);
    const closeIds = envelope.value.result.close.transfers.$producerReceiptArray as string[];
    expect(closeIds).toHaveLength(2);
    expect(decompress(encoded.chunks.find((chunk) => chunk._id === closeIds[0])!.payload)[0]).toBe(
      0
    );
    expect(await decodeReceipt(db, encoded)).toStrictEqual(JSON.parse(JSON.stringify(source)));
  });

  it("stages receipt tables before the sector tail resolves and keeps the ordered digest", async () => {
    const source = Object.fromEntries(
      Array.from({ length: 16 }, (_, table) => [
        `table:${table}`,
        Array.from({ length: 129 }, (_, index) => ({ id: `${table}:${index}`, amount: index })),
      ])
    );
    const sectorTailFields = Object.fromEntries(
      Array.from({ length: 129 }, (_, index) => [`sector:${index}`, { amount: index }])
    );
    const baseline = await encodeReceiptAsync({ ...source, sectorTailFields }, undefined, {
      trustedPlain: true,
    });
    let publishTail!: (tail: typeof sectorTailFields) => void;
    const tail = new Promise<typeof sectorTailFields>((resolve) => {
      publishTail = resolve;
    });
    const staged: number[] = [];
    const overlapped = await encodeReceiptAsync(source, undefined, {
      trustedPlain: true,
      sectorTailFields: tail,
      onCompressedBatch: async (chunks) => {
        staged.push(chunks.length);
        publishTail(sectorTailFields);
      },
    });
    expect(staged).toEqual([12, 12, 9]);
    sameContent(overlapped, baseline);
  });

  it("keeps native JSON semantics and reserved-field validation for direct arrays", async () => {
    const rows = Array.from({ length: 130 }, (_, id) => ({
      id,
      nested: { negativeZero: -0, nan: NaN, infinity: Infinity, omitted: undefined },
      list: [undefined, -Infinity, -0],
    }));
    const source = {
      targets: rows,
      capacities: rows,
      request: { producers: rows },
      result: { producers: rows },
    };
    const db = asMongoDb(createInMemoryDb());
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toStrictEqual(JSON.parse(JSON.stringify(source)));
    const invalid = { targets: [...rows, { nested: { $producerReceiptFuture: undefined } }] };
    await expect(encodeReceiptAsync(invalid, undefined, { trustedPlain: true })).rejects.toThrow(
      "Reserved producer receipt field"
    );
  });

  it("keeps nested list chunks inside trusted direct arrays", async () => {
    const suppliers = Array.from({ length: 130 }, (_, id) => `supplier:${id}`);
    const source = { targets: Array.from({ length: 130 }, (_, id) => ({ id, suppliers })) };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const supplierHash = createHash("sha256").update(JSON.stringify(suppliers)).digest("hex");
    const db = asMongoDb(createInMemoryDb());

    expect(encoded.chunks.map((chunk) => chunk._id)).toContain(supplierHash);
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toStrictEqual(source);
  });

  it("round trips own tier two in binary fills", async () => {
    const fill = {
      orderId: "order:tier",
      kind: "internalTransfer" as const,
      unitPrice: 2,
      units: 3,
      ownTier: 2 as const,
    };
    const source = { result: { tradeReceipt: { fills: Array(129).fill(fill) } } };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const db = createInMemoryDb();
    await stageReceiptChunks(asMongoDb(db), encoded.chunks);
    expect(await decodeReceipt(asMongoDb(db), encoded)).toEqual(source);
  });

  it("matches Rust column buffers to plain JS receipt bytes", async () => {
    const suppliers = ["offer:a", "offer:b"];
    const fills = Array.from({ length: 130 }, (_, i) => ({
      orderId: `order:${i % 3}`,
      kind: i % 2 ? ("internalTransfer" as const) : ("sale" as const),
      unitPrice: i + 0.5,
      units: i + 1,
      ...(i % 3 ? { reservedUnits: i / 2 } : {}),
      sellerCountry: "US",
      buyerCountry: "CA",
      sellerState: "OH",
      ...(i % 2
        ? { homeCountry: true as const, ownTier: 2 as const, skipOutsideFirst: true as const }
        : {}),
      spillBook: "state:OH",
      supplierOfferIds: suppliers,
    }));
    const u32 = new Uint32Array(fills.length * 8);
    const f64 = new Float64Array(fills.length * 3);
    for (let i = 0; i < fills.length; i++) {
      const fill = fills[i];
      u32[i * 8] = i % 3;
      u32[i * 8 + 1] = i % 2 ? 1 | 2 | 4 | 8 | (2 << 4) : 0;
      u32[i * 8 + 2] = 0;
      u32[i * 8 + 3] = 1;
      u32[i * 8 + 4] = 0;
      u32[i * 8 + 5] = 0;
      u32[i * 8 + 6] = 0;
      f64[i * 3] = fill.unitPrice;
      f64[i * 3 + 1] = fill.units;
      f64[i * 3 + 2] = "reservedUnits" in fill ? fill.reservedUnits! : NaN;
    }
    registerRustBinaryFills(fills, {
      count: fills.length,
      fillsU32: u32,
      fillsF64: f64,
      orderIds: ["order:0", "order:1", "order:2"],
      countries: ["US", "CA"],
      states: ["OH"],
      books: ["state:OH"],
      supSetTable: [suppliers],
    });
    const source = { result: { tradeReceipt: { fills } } };
    const rust = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const js = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    sameContent(rust, js);
  });

  it("rejects invalid Rust binary flags without reading lazy fills", () => {
    const count = 129;
    const fills = new Proxy(new Array(count), {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key))
          throw new Error("Rust fill was materialized");
        return Reflect.get(target, key, receiver);
      },
    });
    const fillsU32 = new Uint32Array(count * 8);
    const fillsF64 = new Float64Array(count * 3);
    fillsU32[1] = 64;
    registerRustBinaryFills(fills, {
      count,
      fillsU32,
      fillsF64,
      orderIds: ["order"],
      countries: [],
      states: [],
      books: [],
      supSetTable: [],
    });
    expect(encodeBinaryFills(fills)).toBeNull();
    expect(Object.keys(fills)).toEqual([]);
  });

  it("keeps binary fill field order and falls back for grid data", async () => {
    const fill = {
      orderId: "order:a",
      kind: "internalTransfer" as const,
      unitPrice: 1.5,
      units: 2,
      reservedUnits: 1,
      sellerCountry: "US",
      buyerCountry: "US",
      sellerState: "OH",
      homeCountry: true as const,
      spillBook: "country:US",
      ownTier: 0 as const,
      skipOutsideFirst: true as const,
      supplierOfferIds: ["offer:a"],
    };
    const source = { result: { tradeReceipt: { fills: Array.from({ length: 129 }, () => fill) } } };
    const db = createInMemoryDb();
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    await stageReceiptChunks(asMongoDb(db), encoded.chunks);
    const restored = (await decodeReceipt(asMongoDb(db), encoded)) as typeof source;
    expect(Object.keys(restored.result.tradeReceipt.fills[0])).toEqual(Object.keys(fill));
    expect(restored).toEqual(source);

    const withGrid = {
      result: {
        tradeReceipt: {
          fills: [...source.result.tradeReceipt.fills, { ...fill, grid: { deliveredUnits: 1 } }],
        },
      },
    };
    const fallback = await encodeReceiptAsync(withGrid, undefined, { trustedPlain: true });
    expect(fallback.chunks.every((chunk) => decompress(chunk.payload)[0] !== 0)).toBe(true);
  });

  it("keeps large binary fill columns below the decode limit", async () => {
    const fill = { orderId: "order:a", kind: "sale" as const, unitPrice: 1, units: 2 };
    const source = { result: { tradeReceipt: { fills: Array(60_001).fill(fill) } } };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const binary = encoded.chunks
      .map((chunk) => decompress(chunk.payload))
      .filter((bytes) => bytes[0] === 0);
    expect(binary).toHaveLength(3);
    expect(binary.every((bytes) => bytes.length <= 3_500_000)).toBe(true);
  });

  it("round trips segmented Rust fills beyond one dictionary without reading the proxy", async () => {
    const count = 121_000;
    const orderIds = Array.from({ length: count }, (_, i) => `order:${i}:${"x".repeat(27)}`);
    orderIds[0] = "order:\uD800:🎮";
    const fillsU32 = new Uint32Array(count * 8);
    const fillsF64 = new Float64Array(count * 3);
    for (let i = 0; i < count; i++) {
      fillsU32[i * 8] = i;
      fillsU32[i * 8 + 1] = i % 2;
      fillsU32[i * 8 + 2] = 0xffffffff;
      fillsU32[i * 8 + 3] = 0xffffffff;
      fillsU32[i * 8 + 4] = 0xffffffff;
      fillsU32[i * 8 + 5] = 0xffffffff;
      fillsU32[i * 8 + 6] = 0xffffffff;
      fillsF64[i * 3] = i + 0.25;
      fillsF64[i * 3 + 1] = i + 0.5;
      fillsF64[i * 3 + 2] = NaN;
    }
    const fills = new Proxy(new Array(count), {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key))
          throw new Error("Rust fill was materialized");
        return Reflect.get(target, key, receiver);
      },
    });
    const source = {
      count,
      fillsU32,
      fillsF64,
      orderIds,
      countries: [],
      states: [],
      books: [],
      supSetTable: [],
      native: {
        fillsU32,
        fillsF64,
        orderIds,
        supOffsets: Uint32Array.of(0),
        supElems: new Uint32Array(0),
        countryStrings: [],
        stateStrings: [],
        bookStrings: [],
        offerIds: [],
      },
    };
    registerRustBinaryFills(fills, source);
    const expected = encodeBinaryFills(fills)!;
    registerRustBinaryFills(fills, source);
    const encoded = await encodeReceiptAsync({ result: { tradeReceipt: { fills } } }, undefined, {
      trustedPlain: true,
    });
    const chunks = encoded.chunks.map(({ payload }) => decompress(payload));
    expect(chunks).toHaveLength(expected.length);
    chunks.forEach((bytes, i) => sameBytes(bytes, expected[i], `fill chunk ${i}`));
    const headers = chunks.filter(
      (bytes) => bytes.subarray(0, 5).equals(Buffer.from([0, 80, 82, 70, 49])) && bytes[5] === 0
    );
    expect(headers.length).toBeGreaterThan(1);
    expect(headers.reduce((total, header) => total + header.length, 0)).toBeGreaterThan(3_500_000);
    expect(headers.every((header) => header.length <= 3_500_000)).toBe(true);
    expect(Object.keys(fills)).toEqual([]);
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    const restored = (await decodeReceipt(db, encoded)) as {
      result: {
        tradeReceipt: {
          fills: { orderId: string; kind: string; unitPrice: number; units: number }[];
        };
      };
    };
    expect(restored.result.tradeReceipt.fills).toHaveLength(count);
    for (let i = 0; i < count; i++) {
      deepStrictEqual(
        restored.result.tradeReceipt.fills[i],
        {
          orderId: orderIds[i],
          kind: i % 2 ? "internalTransfer" : "sale",
          unitPrice: i + 0.25,
          units: i + 0.5,
        },
        `restored fill ${i}`
      );
    }
    expect(Object.keys(fills)).toEqual([]);
  });

  it("splits oversized binary order headers and round trips their rows", async () => {
    const eligibleOfferIds = ["offer:a", "offer:b"];
    const orders = Array.from({ length: 20_000 }, (_, i) => ({
      id: `order:${i}:${"x".repeat(220)}`,
      commodity: "energy",
      units: i + 0.5,
      eligibleOfferIds,
      countryId: i % 2 ? null : "US",
      fallbackOfferIds: i % 3 ? undefined : null,
      spendGroup: { id: "group", maximumSpend: 100 },
      optional: undefined,
    }));
    const source = { result: { tradeReceipt: { orders } } };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const headers = encoded.chunks
      .map((chunk) => decompress(chunk.payload))
      .filter(
        (bytes) => bytes.subarray(0, 5).equals(Buffer.from([0, 80, 82, 66, 50])) && bytes[5] === 0
      );
    expect(headers).toHaveLength(2);
    expect(headers.every((header) => header.length <= 3_500_000)).toBe(true);
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(JSON.parse(JSON.stringify(source)));
  });

  it("halves oversized plain fill dictionaries without using JSON tables", async () => {
    const fills = Array.from({ length: 18_000 }, (_, i) => ({
      orderId: `order:${i}:${"x".repeat(200)}`,
      kind: "sale" as const,
      unitPrice: i + 0.25,
      units: i + 0.5,
    }));
    const source = { result: { tradeReceipt: { fills } } };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const headers = encoded.chunks
      .map((chunk) => decompress(chunk.payload))
      .filter(
        (bytes) => bytes.subarray(0, 5).equals(Buffer.from([0, 80, 82, 70, 49])) && bytes[5] === 0
      );
    expect(headers).toHaveLength(2);
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(source);
  });

  it("writes native zstd frames while accepting legacy gzip roots", async () => {
    const source = { turn: 8, rows: [1, 2, 3] };
    const encoded = encodeReceipt(source);
    expect(Buffer.from(encoded.payload, "base64").subarray(0, 4)).toEqual(
      Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
    );
    expect(await decodeReceipt(createInMemoryDb() as never, encoded)).toEqual(source);
    const json = decompress(encoded.payload);
    expect(
      await decodeReceipt(createInMemoryDb() as never, {
        ...encoded,
        payload: gzipSync(json).toString("base64"),
      })
    ).toEqual(source);
  });
  it("skips the fresh batch pre-read and verifies conflicts on replay", async () => {
    const memory = createInMemoryDb();
    const chunks = encodeReceipt({ rows: Array.from({ length: 300 }, (_, id) => ({ id })) }).chunks;
    const reads = vi.spyOn(memory.collection("producerEconomyTurnChunks"), "find");
    const writes = vi.spyOn(memory.collection("producerEconomyTurnChunks"), "insertMany");
    await stageReceiptChunks(memory as never, chunks);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledTimes(1);
    await stageReceiptChunks(asMongoDb(memory), chunks);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledTimes(2);
  });

  it("accepts a duplicate chunk inserted by another writer", async () => {
    const memory = createInMemoryDb();
    const chunks = encodeReceipt({ rows: Array.from({ length: 300 }, (_, id) => ({ id })) }).chunks;
    const collection = memory.collection("producerEconomyTurnChunks");
    const insert = collection.insertMany.bind(collection);
    vi.spyOn(collection, "insertMany").mockImplementationOnce(async (batch) => {
      await insert(batch);
      throw Object.assign(new Error("duplicate key"), { code: 11000 });
    });
    await expect(stageReceiptChunks(memory as never, chunks)).resolves.toBeUndefined();
    expect(collection.docs).toHaveLength(chunks.length);
  });

  it("reads only the conflicting IDs from an unordered batch with partial success", async () => {
    const memory = createInMemoryDb();
    const [existing, fresh] = encodeReceipt({
      a: Array.from({ length: 129 }, () => "existing"),
      b: Array.from({ length: 129 }, () => "fresh"),
    }).chunks;
    const collection = memory.collection("producerEconomyTurnChunks");
    await stageReceiptChunks(asMongoDb(memory), [existing]);
    const reads = vi.spyOn(collection, "find");
    vi.spyOn(collection, "insertMany").mockImplementationOnce(async () => {
      await collection.insertOne({ ...fresh });
      throw Object.assign(new Error("duplicate key"), {
        code: 11000,
        writeErrors: [{ index: 0, code: 11000 }],
        result: { insertedIds: { 1: fresh._id } },
      });
    });
    await stageReceiptChunks(asMongoDb(memory), [existing, fresh]);
    expect(reads).toHaveBeenCalledExactlyOnceWith(
      { _id: { $in: [existing._id] } },
      { projection: { _id: 1 } }
    );
  });

  it("checks stored bytes after an uncertain insert", async () => {
    const memory = createInMemoryDb();
    const [chunk] = encodeReceipt({ rows: Array.from({ length: 129 }, () => "receipt") }).chunks;
    const collection = memory.collection("producerEconomyTurnChunks");
    const insert = collection.insertMany.bind(collection);
    vi.spyOn(collection, "insertMany").mockImplementationOnce(async (batch) => {
      await insert(batch);
      throw new MongoNetworkError("lost write response");
    });
    const reads = vi.spyOn(collection, "find");
    await stageReceiptChunks(asMongoDb(memory), [chunk]);
    expect(reads).toHaveBeenCalledExactlyOnceWith({ _id: { $in: [chunk._id] } });
  });

  it("projects only selected arrays and loads their nested chunks without reading unrelated chunks", async () => {
    const memory = createInMemoryDb();
    const ids = Array.from({ length: 200 }, (_, i) => `supplier:${i}`);
    const selected = { rows: Array.from({ length: 200 }, (_, i) => ({ id: i, eligible: ids })) };
    const original = {
      selected,
      unrelated: Array.from({ length: 500 }, (_, i) => ({
        id: i,
        unused: "large unrelated value",
      })),
    };
    const encoded = encodeReceipt(original);
    const selectedChunks = encodeReceipt(selected).chunks;
    await stageReceiptChunks(memory as never, selectedChunks);
    expect(encoded.chunks.length).toBeGreaterThan(selectedChunks.length);
    expect(
      await decodeReceipt(memory as never, encoded, (root) => (root as typeof original).selected)
    ).toEqual(selected);
    await expect(decodeReceipt(memory as never, encoded)).rejects.toThrow(
      "Missing producer receipt chunk"
    );
  });

  it("stores nested route and supplier lists once and restores shared arrays", async () => {
    const memory = createInMemoryDb();
    const ids = Array.from({ length: 500 }, (_, i) => `supplier:${i}`);
    const original = {
      eligibility: { a: ids, b: ids },
      orders: Array.from({ length: 1000 }, (_, i) => ({ id: i, eligibleOfferIds: ids })),
      fills: Array.from({ length: 1000 }, (_, i) => ({ id: i, supplierOfferIds: [...ids] })),
    };
    const encoded = encodeReceipt(original);
    expect(encoded.chunks.length).toBeLessThan(10);
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    const restored = (await decodeReceipt(asMongoDb(memory), encoded)) as typeof original;
    expect(restored).toEqual(original);
    expect(restored.orders[0].eligibleOfferIds).toBe(restored.eligibility.a);
    expect(restored.fills[999].supplierOfferIds).toBe(restored.eligibility.a);
  });

  it("keeps manifest bytes for separately allocated equal supplier lists", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `supplier:${i.toString().padStart(3, "0")}`);
    const rows = Array.from({ length: 129 }, (_, id) => ({ id, supplierOfferIds: [...ids] }));
    const listJson = JSON.stringify(ids);
    const listId = createHash("sha256").update(listJson).digest("hex");
    const rowJson = JSON.stringify(
      rows.map((row) => ({
        id: row.id,
        supplierOfferIds: { $producerReceiptArray: [listId], count: ids.length },
      }))
    );
    const rowId = createHash("sha256").update(rowJson).digest("hex");
    const manifest = JSON.stringify({
      $producerReceiptVersion: 2,
      chunks: [listId, rowId],
      value: { rows: { $producerReceiptArray: [rowId], count: rows.length } },
    });
    const encoded = await encodeReceiptAsync({ rows });
    expect(encoded.chunks.map((chunk) => chunk._id)).toEqual([listId, rowId]);
    expect(encoded.digest).toBe(createHash("sha256").update(manifest).digest("hex"));
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual({ rows });
  });

  it("reuses market chunks staged with the earlier zstd setting on a retry", async () => {
    const memory = createInMemoryDb();
    const db = asMongoDb(memory);
    const orders = Array.from({ length: 1_000 }, (_, i) => ({
      id: `order-${i}`,
      commodity: "steel",
      units: i + 1,
    }));
    const original = { result: { tradeReceipt: { orders } } };
    const encoded = await encodeReceiptAsync(original, undefined, { trustedPlain: true });
    expect(encoded.chunks.length).toBeGreaterThan(0);
    const existing = encoded.chunks.map((chunk) => ({
      _id: chunk._id,
      payload: new Binary(
        zstdCompressSync(decompress(chunk.payload), {
          params: { [constants.ZSTD_c_compressionLevel]: -3 },
        })
      ),
    }));
    await stageReceiptChunks(db, existing);
    await stageReceiptChunks(db, encoded.chunks);
    expect(memory.collection("producerEconomyTurnChunks").docs).toHaveLength(existing.length);
    deepStrictEqual(await decodeReceipt(db, encoded), original);
  });

  it("accepts existing chunks encoded at another gzip level with the same content hash", async () => {
    const memory = createInMemoryDb();
    const original = { rows: Array.from({ length: 300 }, (_, id) => ({ id, value: id / 7 })) };
    const encoded = encodeReceipt(original);
    for (const chunk of encoded.chunks) {
      const json = decompress(chunk.payload);
      memory.collection("producerEconomyTurnChunks").docs.push({
        _id: chunk._id,
        payload: gzipSync(json, { level: 9 }).toString("base64"),
      });
    }
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    expect(await decodeReceipt(asMongoDb(memory), encoded)).toEqual(original);
    expect(memory.collection("producerEconomyTurnChunks").docs).toHaveLength(encoded.chunks.length);
  });

  it("round-trips more than 512 distinct shared string lists deterministically", async () => {
    const lists = Array.from({ length: 600 }, (_, i) =>
      Array.from({ length: 12 }, (_, j) => `supplier:${i}:${j}:${"x".repeat(16)}`)
    );
    const value = {
      rows: lists.flatMap((list, i) => [
        { id: i, list },
        { id: i, list: [...list] },
      ]),
    };
    const encoded = encodeReceipt(value);
    expect(encodeReceipt(value).digest).toBe(encoded.digest);
    expect(encoded.chunks.length).toBeGreaterThan(600);
    const memory = createInMemoryDb();
    const db = memory as never;
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(value);
  });

  it("keeps canonical string-list chunks, including escaping and UTF-8", async () => {
    const memory = createInMemoryDb();
    const ids = Array.from(
      { length: 1200 },
      (_, id) => `supplier:${id}:"\\\n${String.fromCodePoint(0x65e5, 0x672c)}`
    );
    const encoded = encodeReceipt({ ids });
    const digest = createHash("sha256").update(JSON.stringify(ids)).digest("hex");
    expect(encoded.chunks.map((chunk) => chunk._id)).toEqual([digest]);
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    expect(await decodeReceipt(asMongoDb(memory), encoded)).toEqual({ ids });
  });

  it("hashes primitive and custom toJSON rows exactly as native JSON", () => {
    const specialKey = `"\\\n${String.fromCharCode(0xd800)}`;
    const custom = Object.defineProperty({ raw: 1 }, "toJSON", {
      value: () => ({ serialized: "custom" }),
    });
    const rows = Array.from({ length: 130 }, (_, i) =>
      i === 129
        ? custom
        : {
            id: i,
            [specialKey]: `quote" backslash\\ newline\n ${String.fromCharCode(0xdc00)}`,
            negativeZero: -0,
            nan: NaN,
            infinity: Infinity,
            negativeInfinity: -Infinity,
            yes: true,
            no: false,
            empty: null,
            omitted: undefined,
          }
    );
    const json = JSON.stringify(rows);
    const id = createHash("sha256").update(json).digest("hex");
    const receipt = encodeReceipt({ rows });
    const manifest = JSON.stringify({
      $producerReceiptVersion: 2,
      chunks: [id],
      value: { rows: { $producerReceiptArray: [id], count: rows.length } },
    });
    expect(receipt.chunks.map((chunk) => chunk._id)).toEqual([id]);
    expect(decompress(receipt.chunks[0].payload)).toEqual(Buffer.from(json));
    expect(receipt.digest).toBe(createHash("sha256").update(manifest).digest("hex"));
  });

  it("keeps getter reads and proxy key order when serializing chunk rows", () => {
    let reads = 0;
    const accessor = {
      before: 1,
      get value() {
        this.before = 2;
        return ++reads;
      },
    };
    const proxy = new Proxy({ 1: "first", 2: "second" }, { ownKeys: () => ["2", "1"] });
    const rows = [...new Array<number>(128).fill(0), accessor, proxy];
    const expected = `[${"0,".repeat(128)}{"before":1,"value":1},{"2":"second","1":"first"}]`;
    const receipt = encodeReceipt(rows);
    expect(reads).toBe(1);
    expect(receipt.chunks[0]._id).toBe(createHash("sha256").update(expected).digest("hex"));
  });

  it("hashes nested plain fills and allocations exactly as native JSON", async () => {
    const rows = Array.from({ length: 130 }, (_, id) => ({
      id,
      route: { state: "origin", repaired: undefined },
      fills: [{ units: id, allocations: [{ seller: "example", cost: id / 3 }, null] }],
      tags: ["domestic", "routed"],
    }));
    const json = JSON.stringify(rows);
    const id = createHash("sha256").update(json).digest("hex");
    const receipt = await encodeReceiptAsync({ rows });
    sameContent(receipt, encodeReceipt({ rows }));
    expect(receipt.chunks.map((chunk) => chunk._id)).toEqual([id]);
    expect(decompress(receipt.chunks[0].payload).toString()).toBe(json);
  });

  it("uses the receipt traversal for special values inside chunk rows", async () => {
    const db = asMongoDb(createInMemoryDb());
    const special = JSON.parse('{"__proto__":{"keep":true}}') as Record<string, unknown>;
    const nested = {
      date: new Date(0),
      custom: { toJSON: () => ({ serialized: true }) },
      special,
    };
    const rows = [...new Array<number>(128).fill(0), { nested }];
    const receipt = await encodeReceiptAsync({ rows });
    await stageReceiptChunks(db, receipt.chunks);
    expect(await decodeReceipt(db, receipt)).toEqual({
      rows: [
        ...rows.slice(0, 128),
        { nested: { date: {}, custom: { serialized: true }, special } },
      ],
    });
    const reserved = [...rows.slice(0, 128), { nested: { $producerReceiptArray: [] } }];
    await expect(encodeReceiptAsync({ rows: reserved })).rejects.toThrow(
      "Reserved producer receipt field"
    );
  });

  it("compresses unique nested and multi-chunk rows asynchronously in manifest order", async () => {
    const db = asMongoDb(createInMemoryDb());
    const supplierIds = Array.from({ length: 200 }, (_, i) => `supplier:${i}`);
    const shortList = supplierIds.slice(0, 40);
    const rows = Array.from({ length: 500 }, (_, id) => ({
      id,
      supplierIds,
      shortList,
      text: '\\n"日本'.repeat(2500),
    }));
    const source = { rows, repeated: rows, shortList };
    const receipt = await encodeReceiptAsync(source);
    sameContent(receipt, encodeReceipt(source));
    expect(receipt.chunks.length).toBeGreaterThan(1);
    await stageReceiptChunks(db, receipt.chunks);
    const restored = (await decodeReceipt(db, receipt)) as typeof source;
    expect(restored).toEqual(source);
    expect(restored.rows).toBe(restored.repeated);
    expect(restored.rows[0].shortList).toBe(restored.shortList);
  });

  it("round trips trusted binary tables with shared supplier lists", async () => {
    const supplierOfferIds = Array.from({ length: 180 }, (_, i) => `supplier:${i}`);
    const rows = Array.from({ length: 240 }, (_, id) => ({
      id,
      supplierOfferIds,
      eligibleOfferIds: supplierOfferIds,
      amount: id / 7,
    }));
    const source = { supplierOfferIds, rows };
    const trusted = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(trusted.chunks.some((chunk) => chunk.payload instanceof Binary)).toBe(true);
    expect(
      trusted.chunks.some((chunk) =>
        decompress(chunk.payload)
          .subarray(0, 5)
          .equals(Buffer.from([0, 80, 82, 66, 50]))
      )
    ).toBe(true);
    const db = createInMemoryDb() as never;
    await stageReceiptChunks(db, trusted.chunks);
    expect(await decodeReceipt(db, trusted)).toEqual(source);
  });

  it("preserves the receipt when recovery shares external order lists", async () => {
    const eligibleOfferIds = Array.from({ length: 200 }, (_, i) => "supplier:" + i);
    const orders = Array.from({ length: 360 }, (_, i) => ({
      id: "order:" + i,
      eligibleOfferIds,
      quantityGroup: { id: "group:" + i, maximumUnits: 10 },
    }));
    const backgroundOrders = orders.slice(160);
    const source = (recovery: typeof orders) => ({
      request: { externalOrders: orders },
      result: {
        close: { meta: { fundedHost: { demand: { backgroundOrders: recovery } } } },
        tradeReceipt: { orders: orders.slice().reverse() },
      },
    });
    const copied = await encodeReceiptAsync(source(structuredClone(backgroundOrders)), undefined, {
      trustedPlain: true,
    });
    const shared = await encodeReceiptAsync(source(backgroundOrders), undefined, {
      trustedPlain: true,
    });
    sameContent(copied, shared);
  });

  it("preserves order, omitted keys, groups and shared lists in binary order tables", async () => {
    const eligibleOfferIds = ["offer:a", "offer:b"];
    const rows = Array.from({ length: 240 }, (_, index) =>
      index % 2 === 0
        ? {
            id: `order:${index}`,
            accountId: "account:shared",
            units: index + 0.5,
            eligibleOfferIds,
            spendGroup: { id: "household:shared", maximumSpend: 100 },
            optional: undefined,
          }
        : {
            spendGroup: { maximumSpend: 100, id: "household:shared" },
            eligibleOfferIds,
            units: index + 0.5,
            accountId: "account:shared",
            id: `order:${index}`,
          }
    );
    const source = { eligibleOfferIds, result: { tradeReceipt: { orders: rows } } };
    const first = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const second = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(first.digest).toBe(second.digest);
    expect(first.chunks.map((chunk) => chunk._id)).toEqual(second.chunks.map((chunk) => chunk._id));
    expect(
      first.chunks.some((chunk) =>
        decompress(chunk.payload)
          .subarray(0, 5)
          .equals(Buffer.from([0, 80, 82, 66, 50]))
      )
    ).toBe(true);
    const db = createInMemoryDb();
    await stageReceiptChunks(asMongoDb(db), first.chunks);
    const restored = (await decodeReceipt(asMongoDb(db), first)) as typeof source;
    expect(restored).toEqual(JSON.parse(JSON.stringify(source)));
    expect(Object.keys(restored.result.tradeReceipt.orders[0])).toEqual(
      Object.keys(rows[0]).filter((key) => key !== "optional")
    );
    expect(Object.keys(restored.result.tradeReceipt.orders[1])).toEqual(Object.keys(rows[1]));
    expect(restored.result.tradeReceipt.orders[0].eligibleOfferIds).toBe(
      restored.result.tradeReceipt.orders[1].eligibleOfferIds
    );
    expect(restored.result.tradeReceipt.orders[0].eligibleOfferIds).toBe(restored.eligibleOfferIds);
    expect("optional" in restored.result.tradeReceipt.orders[0]).toBe(false);
    const selected = (await decodeReceipt(
      asMongoDb(db),
      first,
      (root) => (root as typeof source).result.tradeReceipt.orders
    )) as typeof rows;
    expect(selected).toEqual(restored.result.tradeReceipt.orders);
    const binaryId = first.chunks.find((chunk) =>
      decompress(chunk.payload)
        .subarray(0, 5)
        .equals(Buffer.from([0, 80, 82, 66, 50]))
    )!._id;
    const binary = db
      .collection("producerEconomyTurnChunks")
      .docs.find((chunk) => chunk._id === binaryId)!;
    binary.payload = gzipSync("corrupt").toString("base64");
    await expect(decodeReceipt(asMongoDb(db), first)).rejects.toThrow("checksum");
  });

  it("round-trips large primitive tables with optional fields and row key order", async () => {
    const rows = Array.from({ length: 20_000 }, (_, id) =>
      id % 3 === 0
        ? { id, label: `row:${id}`, optional: undefined, active: true }
        : id % 3 === 1
          ? { active: false, id, optional: id / 7, label: null }
          : { id, label: "日本", active: true }
    );
    const source = { rows };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(encoded.chunks.length).toBeGreaterThan(0);
    const db = createInMemoryDb() as never;
    await stageReceiptChunks(db, encoded.chunks);
    const restored = (await decodeReceipt(db, encoded)) as {
      rows: Record<string, unknown>[];
    };
    expect(restored).toEqual(JSON.parse(JSON.stringify(source)));
    rows.forEach((row, index) => {
      expect(Object.keys(restored.rows[index])).toEqual(
        Object.keys(row).filter((key) => row[key as keyof typeof row] !== undefined)
      );
    });
  });

  it("packs array references into a columnar chunk beyond the JSON row limit", async () => {
    const supplierOfferIds = Array.from({ length: 60 }, (_, i) => `supplier:${i}`);
    const source = {
      fills: Array.from({ length: 8192 }, (_, i) => ({
        id: `fill:${i}:${"x".repeat(125)}`,
        supplierOfferIds,
      })),
    };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const table = encoded.chunks.find((chunk) => decompress(chunk.payload)[5] === 1);
    expect(table?.payload).toBeInstanceOf(Binary);
    expect(decompress(table!.payload).length).toBeLessThan(4 * 1024 * 1024);
    const db = createInMemoryDb() as never;
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(source);
  });

  it("decodes segmented binary tables with shared list references", async () => {
    const shared = ["offer:a", "offer:b"];
    const source = {
      orders: Array.from({ length: 20_001 }, (_, index) => ({
        id: `order:${index}`,
        accountId: `account:${index}`,
        units: index + 0.25,
        eligibleOfferIds: shared,
      })),
    };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    const headers = encoded.chunks.filter((chunk) => {
      const bytes = decompress(chunk.payload);
      return bytes.subarray(0, 5).equals(Buffer.from([0, 80, 82, 66, 50])) && bytes[5] === 0;
    });
    expect(headers).toHaveLength(2);
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    const restored = (await decodeReceipt(db, encoded)) as typeof source;
    expect(restored).toEqual(source);
    expect(restored.orders[0].eligibleOfferIds).toBe(restored.orders[20_000].eligibleOfferIds);
  });

  it("round trips direct nested producer and capacity arrays", async () => {
    const source = {
      request: {
        producers: Array.from({ length: 300 }, (_, index) => ({
          id: `producer:${index}`,
          inputs: [{ commodity: "steel", units: index + 0.5 }],
        })),
      },
      result: {
        producers: Array.from({ length: 300 }, (_, index) => ({
          id: `producer:${index}`,
          outputs: [{ commodity: "tools", units: index }],
        })),
      },
      targets: Array.from({ length: 300 }, (_, index) => ({
        id: `target:${index}`,
        capacity: { units: index },
      })),
      capacities: Array.from({ length: 300 }, (_, index) => ({
        id: `capacity:${index}`,
        closing: { available: index },
      })),
    };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(encoded.chunks).toHaveLength(4);
    expect(
      encoded.chunks.every((chunk) =>
        Array.isArray(JSON.parse(decompress(chunk.payload).toString()))
      )
    ).toBe(true);
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(source);
  });

  it("stages wide producer rows and nested close metadata", async () => {
    const inputs = Array.from({ length: 40 }, (_, i) => ({
      commodity: `commodity:${i}`,
      units: i,
    }));
    const producers = Array.from({ length: 130 }, (_, i) => ({ id: `producer:${i}`, inputs }));
    const attribution = producers.map(({ id }) => ({ id, sales: { households: 12, public: 15 } }));
    const stores = producers.map(({ id }) => ({ id, value: 17 }));
    const scopeById = producers.map(({ id }) => [id, { currency: "USD", kind: "households" }]);
    const retiredBookBySector = Object.fromEntries(producers.map(({ id }) => [id, 100]));
    const source = {
      request: { producers },
      result: {
        producers,
        countryBookAttribution: attribution,
        storeSales: { stores },
        close: { meta: { fundedHost: { scopeById }, retiredBookBySector } },
      },
    };
    const options = { trustedPlain: true };
    const encoded = await encodeReceiptAsync(source, undefined, options);
    sameContent(encoded, await encodeReceiptAsync(source, undefined, options));
    expect(encoded.chunks.map(({ _id }) => _id)).toContain(
      createHash("sha256").update(JSON.stringify(producers)).digest("hex")
    );
    expect(encoded.chunks.map(({ _id }) => _id)).toContain(
      createHash("sha256").update(JSON.stringify(scopeById)).digest("hex")
    );
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toStrictEqual(source);
  });

  it("keeps the original direct-array chunk boundaries across yielded batches", async () => {
    const targets = Array.from({ length: 1_200 }, (_, id) => ({ id, row: "x".repeat(4_200) }));
    const encoded = await encodeReceiptAsync({ targets }, undefined, { trustedPlain: true });
    const chunks = [targets.slice(0, 896), targets.slice(896)];
    expect(encoded.chunks.map(({ _id }) => _id)).toEqual(
      chunks.map((rows) => createHash("sha256").update(JSON.stringify(rows)).digest("hex"))
    );
    const db = asMongoDb(createInMemoryDb());
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toStrictEqual({ targets });
  });

  it("decodes table, generic, gzip and zstd chunks in one receipt", async () => {
    const source = {
      flat: Array.from({ length: 1000 }, (_, id) => ({ id, amount: id / 2 })),
      nested: Array.from({ length: 200 }, (_, id) => ({ id, data: { id } })),
    };
    const encoded = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
    expect(encoded.chunks.some((chunk) => decompress(chunk.payload)[0] === 0)).toBe(true);
    expect(
      encoded.chunks.some((chunk) => {
        const bytes = decompress(chunk.payload);
        return bytes[0] !== 0 && Array.isArray(JSON.parse(bytes.toString()));
      })
    ).toBe(true);
    const generic = encoded.chunks.find((chunk) => {
      const bytes = decompress(chunk.payload);
      return bytes[0] !== 0 && Array.isArray(JSON.parse(bytes.toString()));
    })!;
    generic.payload = gzipSync(decompress(generic.payload)).toString("base64");
    const db = createInMemoryDb() as never;
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual(source);
  });

  it("rejects reserved fields in trusted tables and falls back for mixed rows", async () => {
    await expect(
      encodeReceiptAsync(
        { rows: Array.from({ length: 200 }, () => ({ $producerReceiptTable: 1 })) },
        undefined,
        { trustedPlain: true }
      )
    ).rejects.toThrow("Reserved producer receipt field");
    await expect(
      encodeReceiptAsync(
        { rows: Array.from({ length: 200 }, () => ({ $producerReceiptFuture: 1 })) },
        undefined,
        { trustedPlain: true }
      )
    ).rejects.toThrow("Reserved producer receipt field");
    const rows = Array.from({ length: 200 }, (_, id) =>
      id === 100 ? { id, nested: { value: 1 } } : { id }
    );
    const encoded = await encodeReceiptAsync({ rows }, undefined, { trustedPlain: true });
    expect(JSON.parse(decompress(encoded.chunks[0].payload).toString())).toBeInstanceOf(Array);
    const db = createInMemoryDb() as never;
    await stageReceiptChunks(db, encoded.chunks);
    expect(await decodeReceipt(db, encoded)).toEqual({ rows });
  });

  it("rejects invalid rows and still checks the budget across async compression", async () => {
    const rows = new Array<number>(129).fill(0);
    await expect(
      encodeReceiptAsync(new Array(129).fill({ $producerReceiptVersion: 2 }))
    ).rejects.toThrow("Reserved producer receipt field");
    let traversalChecks = 0;
    encodeReceipt(rows, () => {
      traversalChecks++;
    });
    let checks = 0;
    await expect(
      encodeReceiptAsync(rows, () => {
        if (++checks > traversalChecks) throw new Error("deadline during compression");
      })
    ).rejects.toThrow("deadline during compression");
  });

  it("does not trust forged or mutated chunk identities during read-back", async () => {
    const memory = createInMemoryDb();
    const encoded = encodeReceipt({ rows: Array.from({ length: 200 }, (_, id) => String(id)) });
    const chunk = encoded.chunks[0];
    chunk._id = "0".repeat(64);
    await expect(stageReceiptChunks(asMongoDb(memory), [chunk])).rejects.toThrow("checksum");
    const forged = { ...chunk, _id: "1".repeat(64) };
    await expect(stageReceiptChunks(asMongoDb(memory), [forged])).rejects.toThrow("checksum");
  });

  it("keeps row boundaries when escaped string lists exceed a chunk", async () => {
    const ids = Array.from({ length: 130 }, () => "\n".repeat(5000));
    const expected = createHash("sha256").update(JSON.stringify(ids)).digest("hex");
    const encoded = encodeReceipt({ ids });
    expect(encoded.chunks.map((chunk) => chunk._id)).toEqual([expected]);
    const memory = createInMemoryDb();
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    expect(await decodeReceipt(asMongoDb(memory), encoded)).toEqual({ ids });
  });

  it("retains rejection of sparse large arrays", () => {
    expect(() => encodeReceipt(new Array(129))).toThrow("Unserializable");
  });

  it("checks deadlines repeatedly within a large traversal", () => {
    let checks = 0;
    expect(() =>
      encodeReceipt({ rows: Array.from({ length: 9000 }, (_, id) => ({ id })) }, () => {
        if (++checks === 2) throw new Error("deadline during traversal");
      })
    ).toThrow("deadline during traversal");
    expect(checks).toBe(2);
  });

  it("reads the legacy flat chunk format without migration", async () => {
    const memory = createInMemoryDb();
    const rows = [{ supplierOfferIds: ["a", "b"] }];
    const json = JSON.stringify(rows);
    const id = createHash("sha256").update(json).digest("hex");
    memory.collection("producerEconomyTurnChunks").docs.push({
      _id: id,
      payload: gzipSync(json).toString("base64"),
    });
    const root = JSON.stringify({ fills: { $producerReceiptArray: [id], count: 1 } });
    expect(
      await decodeReceipt(asMongoDb(memory), {
        payload: gzipSync(root).toString("base64"),
        digest: createHash("sha256").update(root).digest("hex"),
      })
    ).toEqual({ fills: rows });
  });

  it("rejects a missing nested supplier chunk before returning a receipt", async () => {
    const memory = createInMemoryDb();
    const encoded = encodeReceipt({
      orders: Array.from({ length: 129 }, (_, id) => ({
        id,
        suppliers: Array.from({ length: 129 }, (_, i) => `supplier:${i}`),
      })),
    });
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    memory.collection("producerEconomyTurnChunks").docs.splice(0, 1);
    await expect(decodeReceipt(asMongoDb(memory), encoded)).rejects.toThrow("Missing");
  });

  it("checks the host deadline during encoding", () => {
    expect(() =>
      encodeReceipt({ orders: [1] }, () => {
        throw new Error("deadline");
      })
    ).toThrow("deadline");
  });

  it("round-trips a complete receipt beyond a Mongo document without changing any rows", async () => {
    const memory = createInMemoryDb();
    const db = asMongoDb(memory);
    const original = {
      version: 1,
      trades: Array.from({ length: 20000 }, (_, i) => ({
        id: `trade:${i}`,
        units: i,
        note: "x".repeat(1024),
      })),
      accounts: [{ id: "a", cash: 1 }],
    };
    const encoded = encodeReceipt(original);
    expect(encoded.chunks.length).toBeGreaterThan(1);
    expect(Buffer.byteLength(encoded.payload)).toBeLessThan(1024 * 1024);
    for (const chunk of encoded.chunks)
      expect(
        chunk.payload instanceof Binary
          ? chunk.payload.buffer.length
          : Buffer.byteLength(chunk.payload)
      ).toBeLessThan(12 * 1024 * 1024);
    await stageReceiptChunks(db, encoded.chunks);
    await stageReceiptChunks(db, encoded.chunks);
    expect(memory.collection("producerEconomyTurnChunks").docs).toHaveLength(encoded.chunks.length);
    expect(await decodeReceipt(db, encoded)).toEqual(original);
  });

  it("fails closed for missing or corrupted chunks", async () => {
    const memory = createInMemoryDb();
    const db = asMongoDb(memory);
    const encoded = encodeReceipt({
      trades: Array.from({ length: 129 }, (_, i) => ({ units: i })),
    });
    await expect(decodeReceipt(db, encoded)).rejects.toThrow("Missing");
    await stageReceiptChunks(db, encoded.chunks);
    memory.collection("producerEconomyTurnChunks").docs[0].payload = encodeReceipt([1]).payload;
    await expect(decodeReceipt(db, encoded)).rejects.toThrow("checksum");
    await expect(stageReceiptChunks(db, encoded.chunks)).rejects.toThrow("checksum");
  });

  it("rejects a single oversized row before staging any receipt", () => {
    expect(() =>
      encodeReceipt(Array.from({ length: 129 }, () => "x".repeat(5 * 1024 * 1024)))
    ).toThrow("row exceeds");
  });
  it("hashes rows with no large array exactly as the plain JSON envelope", () => {
    const small = {
      a: [1, "two", { three: [3, null] }],
      b: { c: undefined, d: new Date(0), e: new Map([[1, 2]]) },
      f: Array.from({ length: 128 }, (_, i) => ({ i })),
    };
    const expected = createHash("sha256")
      .update(
        JSON.stringify({
          $producerReceiptVersion: 2,
          chunks: [],
          value: JSON.parse(JSON.stringify({ ...small, b: { d: {}, e: {} } })),
        })
      )
      .digest("hex");
    expect(encodeReceipt(small).digest).toBe(expected);
  });

  it("keeps an own __proto__ key and still encodes arrays nested in changed objects", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `s${i}`);
    const withProto = JSON.parse('{"__proto__":{"x":1},"keep":2}') as Record<string, unknown>;
    const original = { rows: [{ ids, tag: "a", nested: { ids } }], withProto };
    const encoded = encodeReceipt(original);
    expect(encoded.chunks).toHaveLength(1);
    const memory = createInMemoryDb();
    await stageReceiptChunks(asMongoDb(memory), encoded.chunks);
    const restored = (await decodeReceipt(asMongoDb(memory), encoded)) as typeof original;
    expect(restored.rows[0].ids).toEqual(ids);
    expect(Object.keys(restored.withProto)).toEqual(["__proto__", "keep"]);
    expect(Object.getPrototypeOf(restored.withProto)).toBe(Object.prototype);
  });
});
