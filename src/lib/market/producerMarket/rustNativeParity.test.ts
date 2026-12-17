import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HF_OMIT_RECEIPT_FILLS,
  HF_SKIP_PRICES,
  HF_TRACK_TRADE_FLOWS,
  NONE,
  diffProducerMarketResults,
  hashAndCompressReceiptChunksNative,
  hashAndCompressReceiptChunksNativeAsync,
  encodeBinaryFillsChunksNative,
  marketOfferUnitsSlot,
  nativeBinaryTableEncoder,
  nativeLaneQuoter,
  packRustMarket,
  resetRustBridgeCacheForTest,
  runRustFeasibleProduction,
  runRustFeasibleProductionSparse,
  runRustSettleProducerMarket,
  rustMarketBinaryKernel,
  rustPreparedMarketKernel,
  rustProducerMarketBackend,
  unpackRustMarket,
  type RustMarketInput,
} from "./rustBridge";
import {
  binaryDictionaryId,
  decodeBinaryDictionary,
  decodeBinaryFills,
  encodeBinaryFills,
  encodeRegisteredBinaryFillsNative,
} from "./receiptBinaryFills";
import {
  binaryTableDictionaryId,
  decodeBinaryTable,
  decodeBinaryTableDictionary,
  encodeBinaryTable,
  type BinaryTableSegment,
} from "./receiptBinaryTables";
import {
  compileLaneQuoteBooks,
  quoteProducerOnLaneBook,
  quoteProducersOnLaneBooks,
} from "./laneQuoteBook";
import { quoteProducer } from "./producerQuotes";
import { settleProducerMarket } from "./rules";
import { indexQuoteVolumes } from "./productionPlan";
import { encodeReceiptAsync } from "./receiptStorage";

const nativeSupported = process.platform === "linux" && process.arch === "x64";
const addonPresent =
  nativeSupported &&
  existsSync(
    path.resolve(
      process.cwd(),
      "rust",
      "producer-market-napi",
      "pkg",
      "producer_market_napi.linux-x64-gnu.node"
    )
  );

function selectBackend(backend: "napi" | "wasm") {
  vi.stubEnv("AHD_RUST_PRODUCER_NATIVE", backend === "wasm" ? "off" : undefined);
  vi.stubEnv("AHD_RUST_THREADS", "4");
  resetRustBridgeCacheForTest();
  expect(rustProducerMarketBackend()).toBe(backend);
}

afterEach(() => {
  vi.unstubAllEnvs();
  resetRustBridgeCacheForTest();
});

const bytes = (view: Uint8Array | Float64Array) =>
  Buffer.from(view.buffer, view.byteOffset, view.byteLength);

function solveFeasibility() {
  // Two independent 19-row tableaux. The first pivot eliminates 18 other rows.
  const available: number[] = [];
  const values: number[] = [];
  const rowIdx: number[] = [];
  const vals: number[] = [];
  const colPtr = [0];
  for (let component = 0; component < 2; component++) {
    for (let row = 0; row < 19; row++) available.push(0.75 + row / 32);
    values.push(10 + component);
    for (let row = 0; row < 19; row++) {
      rowIdx.push(component * 19 + row);
      vals.push(1 + row / 64);
    }
    colPtr.push(vals.length);
    for (let row = 0; row < 19; row++) {
      values.push(0.75 + row / 32);
      rowIdx.push(component * 19 + row);
      vals.push(0.5 + row / 128);
      colPtr.push(vals.length);
    }
  }
  return {
    dense: runRustFeasibleProduction({
      activities: [
        { id: "food", value: 3.75 },
        { id: "steel", value: 5 },
      ],
      constraints: [{ available: 2, coefficients: [1.25, 2.5] }],
    }),
    sparse: runRustFeasibleProductionSparse({
      colPtr: Uint32Array.from(colPtr),
      rowIdx: Uint32Array.from(rowIdx),
      vals: Float64Array.from(vals),
      available: Float64Array.from(available),
      values: Float64Array.from(values),
    }),
  };
}

function marketFixture(cash: number, sharedGroups: boolean): RustMarketInput {
  const lanes = ["food", "steel", "electronics"];
  const offers: RustMarketInput["offers"] = lanes.flatMap((commodity) => [
    {
      id: `${commodity}:cheap`,
      accountId: "seller-us",
      commodity,
      book: "world",
      units: 90.75,
      unitPrice: 1.375,
      countryId: "US",
    },
    {
      id: `${commodity}:dear`,
      accountId: "seller-ca",
      commodity,
      book: "world",
      units: 85.125,
      unitPrice: 2.125,
      countryId: "CA",
    },
  ]);
  const orders: RustMarketInput["orders"] = [
    ...Array.from({ length: 140 }, (_, i) =>
      lanes.map((commodity, lane) => ({
        id: `${String(i).padStart(3, "0")}:fair:${lane}`,
        accountId: i % 2 ? "buyer" : "buyer-ca",
        commodity,
        book: "world",
        units: 0.875 + (i % 7) / 32,
        maximumUnitPrice: 3.75,
        maximumSpend: 4.875,
        ...(lane === 1 ? { eligibleOfferIds: ["steel:dear", "steel:cheap"] } : {}),
        ...(i === 0 || i === 2
          ? {
              spendGroup: {
                id: sharedGroups ? "common" : `spend:${i}:${lane}`,
                maximumSpend: 4.75,
              },
              quantityGroup: {
                id: sharedGroups ? `qty:${lane}` : `qty:${i}:${lane}`,
                maximumUnits: 1.75,
              },
            }
          : {}),
        countryId: i % 2 ? "US" : "CA",
        stateId: i % 2 ? "PA" : "ON",
        fairShare: true,
        priority: 2,
      }))
    ).flat(),
    {
      id: "internal",
      accountId: "seller-us",
      commodity: "food",
      book: "world",
      units: 1.125,
      maximumUnitPrice: 3.75,
      internalAccountingSiteId: "plant",
      stateId: "PA",
      countryId: "US",
      priority: 3,
    },
    {
      id: "spill",
      accountId: "buyer",
      commodity: "food",
      book: "state:PA",
      units: 2.75,
      maximumUnitPrice: 3.75,
      fallbackOfferIds: ["food:wide"],
      spillBooks: ["state:NY"],
      stateId: "PA",
      countryId: "US",
      priority: 1,
    },
  ];

  return {
    turn: 477,
    accounts: [
      { id: "buyer", cash },
      { id: "buyer-ca", cash },
      { id: "seller-us", cash: 0 },
      { id: "seller-ca", cash: 2.125 },
    ],
    offers: [
      ...offers,
      {
        id: "food:near",
        accountId: "seller-us",
        commodity: "food",
        book: "state:NY",
        units: 0.75,
        unitPrice: 1.875,
        stateId: "NY",
        countryId: "US",
      },
      {
        id: "food:wide",
        accountId: "seller-ca",
        commodity: "food",
        book: "wide",
        units: 5.5,
        unitPrice: 2.375,
        countryId: "CA",
      },
    ],
    orders,
    credit: { buyer: 12.125 },
    demandCurve: { priceSensitivity: 1.175, preferenceByAccount: { "seller-us": 1.15 } },
    ownSitesFirst: true,
    trackCountryBooks: true,
    trackInternalDeliveries: true,
    spilloverUnitsByOrder: new Map([["spill", 1.5]]),
  };
}

function runMarket(input: RustMarketInput) {
  const Kernel = rustPreparedMarketKernel(input)!;
  const settle = rustMarketBinaryKernel(input)!;
  const packed = packRustMarket(input, true);
  const market = new Kernel(packed.u32s, packed.f64s);
  const orderKinds = Uint32Array.from(input.orders, (_, index) => index % 2);
  const spill = packed.orderIdxById.get("spill")!;
  try {
    const stateless = settle(packed.u32s, packed.f64s);
    const result = runRustSettleProducerMarket(input)!;
    expect(result.internalDeliveries?.length).toBeGreaterThan(0);
    expect(result.regionalBooks?.length).toBeGreaterThan(0);

    market.set_trade_flow_kinds(orderKinds, 2);
    market.set_contract_pairs(
      Uint32Array.of(
        packed.acctIdxById.get("buyer")!,
        packed.acctIdxById.get("seller-ca")!,
        packed.commList.indexOf("steel"),
        NONE
      )
    );
    market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES, false);
    const planning = market.settle_planning();
    const readPlanning = market.read_planning_outputs();
    market.patch_cash(Float64Array.from(input.accounts, ({ cash }) => cash + 0.125));
    market.patch_credit(Uint32Array.of(0), Float64Array.of(10.625));
    market.patch_offers(Uint32Array.of(0), Float64Array.of(90.5));
    packed.f64s[marketOfferUnitsSlot(packed, 0)] = 90.5;
    market.patch_orders(Uint32Array.of(spill), Float64Array.of(3.125), Float64Array.of(0));
    market.patch_qty_groups(Uint32Array.of(0), Float64Array.of(1.625));
    market.patch_spend_groups(Uint32Array.of(0), Float64Array.of(4.625));
    market.patch_spillover(Float64Array.from(packed.spilloverOrderIndices, () => 1.25));
    const credit = market.settle_credit();
    const compact = market.settle_compact_credit!(true);
    const preview = market.settle_compact_preview!(true);
    const readPreview = market.read_compact_preview!();
    const store = market.settle_store(true);
    const full = market.settle_full(packed.u32s[0] | HF_TRACK_TRADE_FLOWS);
    const last = market.encode_last_output();
    const flow = market.trade_flow_summary(orderKinds, 2);
    const contract = market.contract_pair_flows();
    const wide = market.wide_seeded_fills(Uint32Array.of(packed.bookList.indexOf("wide")));
    expect(bytes(full)).toStrictEqual(bytes(last));
    expect(bytes(planning)).toStrictEqual(bytes(readPlanning));
    expect(bytes(preview)).toStrictEqual(bytes(readPreview));
    expect(flow.some((value) => value > 0)).toBe(true);
    const preparedInput = {
      ...input,
      orders: input.orders.map((order, index) =>
        index === spill ? { ...order, units: 3.125 } : order
      ),
    };
    const preparedResult = unpackRustMarket(preparedInput, packed, full);

    return {
      result,
      preparedResult,
      encoded: [
        stateless,
        planning,
        credit,
        compact,
        preview,
        store,
        full,
        flow,
        contract,
        wide,
      ].map(bytes),
    };
  } finally {
    market.free();
  }
}

function expectExactMarket(
  native: ReturnType<typeof runMarket>["result"],
  wasm: ReturnType<typeof runMarket>["result"]
) {
  expect(diffProducerMarketResults(wasm, native)).toEqual([]);
  expect(native.tradeReceipt.tradeCount).toBe(wasm.tradeReceipt.tradeCount);
  expect([...native.tradeReceipt.fills]).toStrictEqual([...wasm.tradeReceipt.fills]);
  expect(native.accounts).toStrictEqual(wasm.accounts);
  expect(native.orders).toStrictEqual(wasm.orders);
  expect(native.offers).toStrictEqual(wasm.offers);
  expect(native.countryBooks).toStrictEqual(wasm.countryBooks);
  expect(native.regionalBooks).toStrictEqual(wasm.regionalBooks);
  expect(native.internalDeliveries).toStrictEqual(wasm.internalDeliveries);
  expect(native.prices).toStrictEqual(wasm.prices);
}

describe("producer market native parity", () => {
  it("uses the WASM fallback when native loading is disabled", () => {
    selectBackend("wasm");
    expect(solveFeasibility().sparse?.values).toHaveLength(40);
    expect(hashAndCompressReceiptChunksNative([Uint8Array.of(1)], -3)).toBeNull();
    expect(hashAndCompressReceiptChunksNativeAsync([Uint8Array.of(1)], -3)).toBeNull();
    expect(nativeBinaryTableEncoder()).toBeUndefined();
    expect(nativeLaneQuoter()).toBeUndefined();
  });

  it.runIf(addonPresent)(
    "matches dense and sparse feasibility including independent pivots",
    () => {
      selectBackend("wasm");
      const wasm = solveFeasibility();
      expect(wasm.dense?.nonConverged).toBe(false);
      expect(wasm.sparse?.nonConverged).toBe(false);
      selectBackend("napi");
      expect(solveFeasibility()).toStrictEqual(wasm);
    }
  );

  for (const [label, cash, sharedGroups] of [
    ["slack shared buyers", 5_000.625, false],
    ["tight shared buyers", 25.875, false],
    ["shared quantity and spend groups", 5_000.625, true],
  ] as const) {
    it.runIf(addonPresent)(`matches settlement and prepared patches with ${label}`, () => {
      const input = marketFixture(cash, sharedGroups);
      selectBackend("wasm");
      const wasm = runMarket(input);
      selectBackend("napi");
      const native = runMarket(input);
      expect(native.encoded).toStrictEqual(wasm.encoded);
      expectExactMarket(native.result, wasm.result);
      expectExactMarket(native.preparedResult, wasm.preparedResult);
    });
  }

  it.runIf(addonPresent)(
    "matches JS table bytes across shapes and dictionary segments",
    async () => {
      selectBackend("napi");
      const encode = nativeBinaryTableEncoder()!;
      const shared = ["plant:x", "with\0separator", "🌿"];
      const group = { maximumUnits: 1.125, id: "group" };
      const rows = Array.from({ length: 20_001 }, (_, index) => {
        const row = {
          id: `order:${index}\ud800`,
          units: index % 7 === 0 ? null : index / 32,
          eligibleOfferIds: shared,
          quantityGroup: group,
        };
        return index % 3 === 0 ? { maximumSpend: index, ...row } : row;
      });
      for (const [name, table] of [
        ["orders", rows],
        [
          "offers",
          rows.map(({ id, units }, i) => ({
            id,
            units,
            unitPrice: i / 128,
            sellOutsideFirst: i % 2 === 0,
          })),
        ],
        [
          "orderOutcomes",
          rows.map(({ id, units }) => ({ id, deliveredUnits: units ?? undefined, cost: 0.125 })),
        ],
      ] as const) {
        const segments: BinaryTableSegment[] = [];
        const expected = encodeBinaryTable(table, undefined, undefined, name);
        expect(
          encodeBinaryTable(table, undefined, undefined, name, undefined, (segment) =>
            segments.push(segment)
          )
        ).toEqual([]);
        expect(segments).toHaveLength(2);
        const encoded = await encode(segments, -3);
        expect(encoded.map(({ data }) => zstdDecompressSync(data))).toStrictEqual(expected);
        expect(encoded.map(({ id }) => id)).toStrictEqual(
          expected!.map((chunk) => createHash("sha256").update(chunk).digest("hex"))
        );
      }
    }
  );

  it.runIf(addonPresent)(
    "matches the fallback manifest across native batches and a late unsupported row",
    async () => {
      // Five rows per dictionary and enough dictionaries to submit multiple batches.
      const content = "x".repeat(620_000);
      const orders: Record<string, unknown>[] = Array.from({ length: 130 }, (_, i) => ({
        id: String(i),
        description: i < 45 ? content + i : "tail",
      }));
      for (const unsupported of [false, true]) {
        if (unsupported) orders[129].extra = { nested: true };
        // Make direct chunks available for reuse before the table. Include
        // multibyte text and a shorter final chunk to catch stale trailing data.
        const targets = unsupported
          ? []
          : Array.from({ length: 1025 }, (_, i) => ({ id: i, site: "工".repeat(6100) }));
        const source = { targets, result: { tradeReceipt: { orders } } };
        selectBackend("wasm");
        const fallback = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
        selectBackend("napi");
        const native = await encodeReceiptAsync(source, undefined, { trustedPlain: true });
        expect(native.chunks.length).toBeGreaterThan(12);
        expect(native.chunks.map((chunk) => chunk._id)).toEqual(
          fallback.chunks.map((chunk) => chunk._id)
        );
        expect(native.digest).toBe(fallback.digest);
        for (const { _id, payload } of native.chunks) {
          const compressed =
            typeof payload === "string" ? Buffer.from(payload, "base64") : payload.buffer;
          expect(createHash("sha256").update(zstdDecompressSync(compressed)).digest("hex")).toBe(
            _id
          );
        }
      }
    }
  );

  it.runIf(addonPresent)("matches JS lane quotes across profit ties and owner exclusion", () => {
    selectBackend("napi");
    const native = nativeLaneQuoter()!;
    const lane = { commodity: "steel", book: "world" };
    const level = (ownerId: string, unitPrice: number, units: number) => ({
      ...lane,
      ownerId,
      unitPrice,
      units,
    });
    const request = (bid: number, buyerTieBreak: boolean, competitorsMatch: boolean) => {
      const demand = indexQuoteVolumes([
        level("buyer", 10, buyerTieBreak ? 1.25 : 1.125),
        level("second", bid, 1),
        level("seller", 100, 25),
      ]);
      const supply = indexQuoteVolumes([level("seller", 10, 1.25), level("other", 10, 0.15625)]);
      const book = compileLaneQuoteBooks(demand, supply).values().next().value;
      const input = {
        policy: { kind: "automatic" as const, targetMarkup: 0 },
        referenceUnitPrice: 10,
        variableUnitCost: 0,
        fixedCost: 0,
        offeredUnits: 1.25,
        demand: [{ units: 1.25, maximumUnitPrice: 10 }],
        competitors: [{ unitPrice: 10, units: 0.15625 }],
        priceOnly: true,
        buyerTieBreak,
        competitorsMatch,
      };
      return {
        input,
        book,
        sellerAccountId: "seller",
        ownPrice: 10,
        ownUnits: 1.25,
        exact: () => quoteProducer(input),
      };
    };
    const requests = [
      request(8, false, false),
      request(8 - 1e-12, false, false),
      request(8 + 1e-12, false, false),
      request(9.9 - 8 * Number.EPSILON, true, true),
      request(9.9 + 8 * Number.EPSILON, true, true),
      {
        ...request(8, true, true),
        input: { ...request(8, true, true).input, offeredUnits: 0 },
        ownUnits: 0,
      },
    ];
    expect(quoteProducersOnLaneBooks(requests, native)).toStrictEqual(
      requests.map(({ input, book, sellerAccountId, ownPrice, ownUnits, exact }) =>
        quoteProducerOnLaneBook(input, book, sellerAccountId, ownPrice, ownUnits, exact)
      )
    );
  });

  it.runIf(addonPresent)(
    "preserves PRF1 and PRB2 bytes through native receipt compression",
    async () => {
      const input = marketFixture(5_000.625, false);
      selectBackend("wasm");
      const wasm = runMarket(input).result;
      const source = (result: typeof wasm) => ({
        result: {
          ...result,
          requests: input.orders,
          orderOutcomes: result.orders.map(({ id, deliveredUnits, cost }) => ({
            id,
            deliveredUnits,
            cost,
          })),
        },
      });
      const wasmReceipt = await encodeReceiptAsync(source(wasm), undefined, { trustedPlain: true });

      selectBackend("napi");
      const native = runMarket(input).result;
      const nativeFills = await encodeRegisteredBinaryFillsNative(
        native.tradeReceipt.fills,
        encodeBinaryFillsChunksNative
      );
      const fills = encodeBinaryFills(native.tradeReceipt.fills)!;
      expect(nativeFills?.map(({ data }) => zstdDecompressSync(data))).toStrictEqual(fills);
      expect(nativeFills?.map(({ id }) => id)).toStrictEqual(
        fills.map((bytes) => createHash("sha256").update(bytes).digest("hex"))
      );
      const tables = encodeBinaryTable(native.orders)!;
      expect(fills).toStrictEqual(encodeBinaryFills(wasm.tradeReceipt.fills));
      expect(tables).toStrictEqual(encodeBinaryTable(wasm.orders));
      expect(fills[0].subarray(1, 5).toString()).toBe("PRF1");
      expect(tables[0].subarray(1, 5).toString()).toBe("PRB2");

      const raw = [...fills, ...tables, Buffer.alloc(0)];
      const chunks = hashAndCompressReceiptChunksNative(raw, -3)!;
      expect(await hashAndCompressReceiptChunksNativeAsync(raw, -3)).toStrictEqual(chunks);
      expect(chunks).toHaveLength(raw.length);
      for (const [index, plain] of raw.entries()) {
        expect(chunks[index].id).toBe(createHash("sha256").update(plain).digest("hex"));
        expect(zstdDecompressSync(chunks[index].data)).toStrictEqual(plain);
      }
      expect(binaryDictionaryId(fills[1])).toBe(chunks[0].id);
      expect(binaryTableDictionaryId(tables[1])).toBe(chunks[fills.length].id);
      expect(decodeBinaryFills(fills[1], decodeBinaryDictionary(fills[0]))).toStrictEqual(
        [...native.tradeReceipt.fills].slice(0, 60_000)
      );
      expect(decodeBinaryTable(tables[1], decodeBinaryTableDictionary(tables[0]))).toStrictEqual(
        native.orders
      );

      const staged: string[] = [];
      const nativeReceipt = await encodeReceiptAsync(source(runMarket(input).result), undefined, {
        trustedPlain: true,
        onCompressedBatch: async (batch) => {
          staged.push(...batch.map(({ _id }) => _id));
        },
      });
      const content = (receipt: typeof nativeReceipt) =>
        receipt.chunks.map(({ _id, payload }) => {
          const compressed =
            typeof payload === "string" ? Buffer.from(payload, "base64") : payload.buffer;
          return [_id, zstdDecompressSync(compressed)] as const;
        });
      expect(nativeReceipt.digest).toBe(wasmReceipt.digest);
      expect(content(nativeReceipt)).toStrictEqual(content(wasmReceipt));
      expect(new Set(staged)).toEqual(new Set(nativeReceipt.chunks.map(({ _id }) => _id)));
    }
  );

  it.runIf(addonPresent)("keeps local sellers aligned across a skipped middle price", () => {
    const lane = { commodity: "steel", book: "world", countryId: "US" };
    const input: RustMarketInput = {
      turn: 10,
      demandCurve: { priceSensitivity: 2, preferenceByAccount: {} },
      accounts: [
        { id: "seller", cash: 0 },
        { id: "buyer", cash: 100 },
      ],
      offers: [30, 0.000001, 12, 8].map((units, i) => ({
        ...lane,
        id: "offer" + i,
        accountId: "seller",
        units,
        unitPrice: Math.min(i + 1, 3),
      })),
      orders: [
        {
          ...lane,
          id: "order",
          accountId: "buyer",
          units: 15,
          maximumUnitPrice: 3,
          homeCountryFirst: true,
        },
      ],
    };
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const reference = settleProducerMarket(input);
    expect(reference.offers[0].deliveredUnits).toBeGreaterThan(0);
    expect(reference.offers[1].deliveredUnits).toBe(0);
    expect(reference.offers[2].deliveredUnits).toBeGreaterThan(0);
    expect(reference.offers[3].deliveredUnits).toBeGreaterThan(0);
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    for (const backend of ["wasm", "napi"] as const) {
      selectBackend(backend);
      expect(diffProducerMarketResults(runRustSettleProducerMarket(input)!, reference)).toEqual([]);
    }
  });

  it.runIf(addonPresent)("redistributes a capped buyer's share across routes at two prices", () => {
    const lane = { commodity: "steel", book: "world" };
    const input: RustMarketInput = {
      turn: 10,
      demandCurve: { priceSensitivity: 2, preferenceByAccount: {} },
      accounts: [
        { id: "seller", cash: 0 },
        { id: "limited", cash: 1.75 },
        { id: "group", cash: 100 },
        { id: "buyer", cash: 100 },
      ],
      offers: [
        { ...lane, id: "low", accountId: "seller", units: 41, unitPrice: 1 },
        { ...lane, id: "high", accountId: "seller", units: 19, unitPrice: 2 },
      ],
      orders: ["limited", "group", "group", "buyer"].map((accountId, i) => ({
        ...lane,
        id: String(i),
        accountId,
        units: 30 + i / 3,
        maximumUnitPrice: 2,
        fairShare: true,
        ...(i === 1 ? { eligibleOfferIds: ["low"] } : {}),
        ...(accountId === "group" ? { spendGroup: { id: "joint", maximumSpend: 13 } } : {}),
      })),
    };
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    const reference = settleProducerMarket(input);
    expect(reference.orders[0].cost).toBeCloseTo(1.75);
    expect(reference.orders[1].cost + reference.orders[2].cost).toBeCloseTo(13);
    expect(reference.orders[3].deliveredUnits).toBeGreaterThan(20);
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    for (const backend of ["wasm", "napi"] as const) {
      selectBackend(backend);
      expect(diffProducerMarketResults(runRustSettleProducerMarket(input)!, reference)).toEqual([]);
    }
  });

  it.runIf(addonPresent)(
    "prunes floating-point dust and overpriced tail fills with JS/WASM/N-API parity",
    () => {
      const input: RustMarketInput = {
        turn: 10,
        demandCurve: { priceSensitivity: 7, preferenceByAccount: {} },
        accounts: [
          { id: "s1", cash: 100 },
          { id: "s2", cash: 100 },
          { id: "s3", cash: 100 },
          { id: "b1", cash: 1_000_000 },
          { id: "b2", cash: 1_000_000 },
          { id: "b3", cash: 1_000_000 },
        ],
        offers: [
          {
            id: "o-cheap-1",
            accountId: "s1",
            commodity: "steel",
            book: "world",
            units: 100 / 3,
            unitPrice: 10,
            countryId: "US",
          },
          {
            id: "o-cheap-2",
            accountId: "s2",
            commodity: "steel",
            book: "world",
            units: 100 / 7,
            unitPrice: 10,
            countryId: "US",
          },
          {
            id: "o-tail",
            accountId: "s3",
            commodity: "steel",
            book: "world",
            units: 50,
            unitPrice: 100,
            countryId: "CA",
          },
        ],
        orders: [
          {
            id: "ord-1",
            accountId: "b1",
            commodity: "steel",
            book: "world",
            units: 100 / 3 + 5,
            maximumUnitPrice: 200,
            countryId: "US",
            fairShare: true,
            eligibleOfferIds: ["o-cheap-1", "o-cheap-2", "o-tail"],
          },
          {
            id: "ord-2",
            accountId: "b2",
            commodity: "steel",
            book: "world",
            units: 100 / 7 - 5,
            maximumUnitPrice: 200,
            countryId: "US",
            fairShare: true,
          },
          {
            id: "ord-3",
            accountId: "b3",
            commodity: "steel",
            book: "world",
            units: 10 / 3,
            maximumUnitPrice: 200,
            countryId: "US",
            fairShare: true,
          },
        ],
      };

      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
      const jsResult = settleProducerMarket(input);
      vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
      selectBackend("wasm");
      const wasmResult = runRustSettleProducerMarket(input)!;
      selectBackend("napi");
      const napiResult = runRustSettleProducerMarket(input)!;

      for (const res of [jsResult, wasmResult, napiResult]) {
        expect(res.tradeReceipt.fills.every((fill) => fill.units > 1e-11)).toBe(true);
      }
      expect(diffProducerMarketResults(wasmResult, jsResult)).toEqual([]);
      expect(diffProducerMarketResults(napiResult, jsResult)).toEqual([]);
    }
  );
});
