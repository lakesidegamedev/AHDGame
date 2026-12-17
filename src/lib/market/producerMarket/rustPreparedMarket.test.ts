import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceProducerEconomy, type ProductionPlan } from "./production";
import type { ProducerEconomyInput } from "./productionTypes";
import {
  HF_OMIT_RECEIPT_FILLS,
  HF_SKIP_PRICES,
  OF_WHOLE_UNITS,
  marketOfferUnitsSlot,
  marketOrderFlagsSlot,
  marketOrderUnitsSlot,
  packRustMarket,
  rustMarketBinaryKernel,
  rustPreparedMarketKernel,
  runRustSettleProducerMarket,
  type RustMarketInput,
} from "./rustBridge";
import { decodeBinaryDictionary, decodeBinaryFills, encodeBinaryFills } from "./receiptBinaryFills";
import * as buyerDemand from "./fundedBuyerDemandRules";
import { summarizeProducerTradeFlows } from "./tradeFlowSummary";
import * as preparedMarket from "./rustPreparedMarket";
import type { ProducerOffer, PurchaseOrder } from "./rules";
import type { StageTimings } from "./stageTimings";
import { wideEconomySeededFills } from "./wideEconomyRules";
import { closePlanningCredit } from "./planningCreditClosure";
import { settleWithinProducerCredit } from "./creditClearing";
import { fundedSupplySettlementSummary } from "@/lib/turn/corporation/rules/contractFundedDeliveries";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const offer = (id: string, commodity: string, units: number, unitPrice: number): ProducerOffer => ({
  id,
  accountId: "supplier",
  commodity,
  book: "world",
  units,
  unitPrice,
  countryId: "US",
});

describe("prepared WASM market", () => {
  it.each([0, 76, 77])("classifies buyers in order with %i idle accounts", (idle) => {
    const household = JSON.stringify(["scope", "households", "US"]);
    const company = "a".repeat(24);
    const buyers = [household, company, household, "unclassified", company];
    const classify = vi.spyOn(buyerDemand, "fundedBuyerKind");
    const market = preparedMarket.prepareRustSettleProducerMarket({
      turn: 8,
      accounts: [
        company,
        "supplier",
        "unclassified",
        ...Array.from({ length: idle }, (_, i) => `idle-${i}`),
        household,
      ].map((id) => ({ id, cash: 100 })),
      offers: [offer("food", "food", 20, 1)],
      orders: buyers.map((accountId, i) => ({
        id: String(i),
        accountId,
        commodity: "food",
        book: "world",
        units: i + 2,
        maximumUnitPrice: 1,
      })),
    })!;
    try {
      expect(classify.mock.calls.map(([id]) => id)).toEqual([household, company, "unclassified"]);
      const { tradeReceipt } = market.settleFullPass();
      expect(summarizeProducerTradeFlows(tradeReceipt).soldToByOffer.get("food")).toEqual({
        households: 6,
        companies: 9,
        other: 5,
      });
    } finally {
      market.dispose();
    }
  });

  it("prepares accounts without classifying buyers when there are no orders", () => {
    const classify = vi.spyOn(buyerDemand, "fundedBuyerKind");
    const market = preparedMarket.prepareRustSettleProducerMarket({
      turn: 8,
      accounts: Array.from({ length: 256 }, (_, i) => ({ id: `idle-${i}`, cash: 1 })),
      offers: [],
      orders: [],
    })!;
    try {
      expect(classify).not.toHaveBeenCalled();
      const result = market.settleFullPass();
      expect(result.accounts).toHaveLength(256);
      expect(result.tradeReceipt.fills).toHaveLength(0);
    } finally {
      market.dispose();
    }
  });

  it("decodes shared supplier sets on demand for binary receipts and JS fills", () => {
    const input: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 300 },
      ],
      offers: [offer("b", "food", 140, 1), offer("a", "food", 140, 1), offer("c", "food", 140, 1)],
      orders: Array.from({ length: 130 }, (_, i) => ({
        id: `buy-${i}`,
        accountId: "buyer",
        commodity: "food",
        book: "world",
        units: 1,
        maximumUnitPrice: 1,
        eligibleOfferIds: ["b", "a"],
        fairShare: true,
      })),
    };
    const market = preparedMarket.prepareRustSettleProducerMarket(input)!;
    try {
      const { tradeReceipt } = market.settleFullPass();
      const fills = tradeReceipt.fills;
      expect(fills).toHaveLength(130);
      expect(Object.keys(fills)).toEqual([]);
      const [dictionary, ...chunks] = encodeBinaryFills(fills)!;
      expect(Object.keys(fills)).toEqual([]);
      const decoded = chunks.flatMap((chunk) =>
        decodeBinaryFills(chunk, decodeBinaryDictionary(dictionary))
      );
      expect(decoded).toEqual([...fills]);
      expect(fills[0].supplierOfferIds).toEqual(["b", "a"]);
      expect(fills[0].supplierOfferIds).toBe(fills[129].supplierOfferIds);
    } finally {
      market.dispose();
    }
  });

  it("reads the last fractional credit pass without running another settlement", () => {
    const prepared = preparedMarket.prepareRustSettleProducerMarket({
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 2 },
      ],
      offers: [offer("food", "food", 2, 1)],
      orders: [
        {
          id: "buy",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1.5,
          maximumUnitPrice: 1,
          wholeUnits: true,
        },
      ],
    })!;
    const credit = prepared.settlePlanningCreditPass();
    const output = prepared.readPlanningOutputs();
    expect(output.accountCash(1)).toBe(credit.accountCash(1));
    expect(output.deliveredUnits(0)).toBe(1.5);
    expect([...output.deliveredBySlot()]).toEqual([1.5]);
    expect(output.cost(0)).toBe(1.5);
    prepared.dispose();
  });
  it("seeds contract pair totals from settled Rust flows with replay parity", () => {
    const accounts = ["S", "T", "B", "X"].map((id) => ({ id, cash: 100 }));
    const offers: ProducerOffer[] = [
      { ...offer("s-us", "steel", 3, 2), accountId: "S", stateId: "US", book: "world" },
      { ...offer("s-ca", "steel", 3, 2), accountId: "S", stateId: "CA", book: "world" },
      { ...offer("t-us", "steel", 2, 2), accountId: "T", stateId: "US", book: "world" },
      { ...offer("s-local", "steel", 2, 3), accountId: "S", stateId: "US", book: "local" },
      { ...offer("s-neighbor", "steel", 2, 3), accountId: "S", stateId: "CA", book: "neighbor" },
    ];
    const orders: PurchaseOrder[] = [
      {
        id: "b-world",
        accountId: "B",
        commodity: "steel",
        book: "world",
        units: 7.5,
        maximumUnitPrice: 3,
        wholeUnits: true,
      },
      {
        id: "b-local",
        accountId: "B",
        commodity: "steel",
        book: "local",
        units: 1,
        maximumUnitPrice: 3,
      },
      {
        id: "x-world",
        accountId: "X",
        commodity: "steel",
        book: "world",
        units: 1,
        maximumUnitPrice: 3,
      },
      {
        id: "z-spill",
        accountId: "B",
        commodity: "steel",
        book: "world",
        units: 1,
        maximumUnitPrice: 3,
        countryId: "US",
        spillBooks: ["neighbor"],
      },
    ];
    const agreements = [
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", stateId: "US", volumeCap: 1 },
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", stateId: "CA", volumeCap: 2 },
      { supplierCorpId: "S", buyerCorpId: "B", commodity: "steel", volumeCap: 4 },
      { supplierCorpId: "T", buyerCorpId: "B", commodity: "steel", volumeCap: 4 },
    ];
    const prepared = preparedMarket.prepareRustSettleProducerMarket(
      { turn: 8, accounts, offers, orders },
      orders.map((order) => order.id),
      [],
      undefined,
      agreements
    )!;
    const settled = prepared.settleFullPass();
    const receipt = settled.tradeReceipt;
    expect(receipt.fills.some((fill) => fill.spillBook === "neighbor")).toBe(true);
    expect(settled.orders.find((order) => order.id === "b-world")?.deliveredUnits).toBe(7);
    expect(fundedSupplySettlementSummary(receipt, agreements)).toStrictEqual(
      fundedSupplySettlementSummary({ ...receipt }, agreements)
    );
    prepared.dispose();
  });
  it("closes a credit-only tail with fewer physical planning passes and the same settlement", () => {
    const base: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 0 },
      ],
      offers: [offer("food", "food", 1, 1)],
      orders: [
        {
          id: "buy",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 1,
          maximumUnitPrice: 1,
        },
      ],
      credit: { buyer: 50 },
    };
    const run = (fast: boolean) => {
      const prepared = preparedMarket.prepareRustSettleProducerMarket(base)!;
      const credit: Record<string, number> = { buyer: 50 };
      const cut = (id: string, cash: number) => {
        if (credit[id] == null || !(cash < -1e-9)) return false;
        const next = Math.max(0, credit[id] + cash * (1 + 1e-9) - 1e-9);
        if (next > 0) credit[id] = next;
        else delete credit[id];
        return true;
      };
      let planningPasses = 0;
      let creditPasses = 0;
      for (; planningPasses < 100; planningPasses++) {
        const balances = prepared.settlePlanningPass();
        const changed = cut("buyer", balances.accountCash(1));
        if (!changed) break;
        prepared.setAccountCredit(1, credit.buyer ?? 0);
        if (fast)
          closePlanningCredit(
            {
              creditAccounts: [{ id: "buyer", index: 1 }],
              settlePlanningCreditPass: () => prepared.settlePlanningCreditPass(),
              setAccountCredit: (index, value) => prepared.setAccountCredit(index, value),
            },
            credit,
            cut,
            () => {
              creditPasses++;
            }
          );
      }
      const result = prepared.settleFullPass();
      prepared.dispose();
      return { result, planningPasses, creditPasses, credit };
    };
    const baseline = run(false);
    const fast = run(true);
    expect(baseline.planningPasses).toBeGreaterThan(40);
    expect(fast.planningPasses).toBeLessThan(10);
    expect(fast.creditPasses).toBeGreaterThan(0);
    expect(fast.creditPasses).toBeLessThanOrEqual(5);
    expect(fast.credit).toEqual(baseline.credit);
    expect(fast.result).toStrictEqual(baseline.result);
  });
  it("returns compact fallback units and costs while receipt fills stay omitted", () => {
    const base: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 20 },
      ],
      offers: [{ ...offer("wide-food", "food", 5, 2), book: "wide:world", deliverableUnits: 4 }],
      orders: [
        {
          id: "buyer-order",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 3,
          maximumUnitPrice: 3,
          countryId: "US",
          fallbackOfferIds: ["wide-food"],
        },
      ],
    };
    const prepared = preparedMarket.prepareRustSettleProducerMarket(base)!;
    const compact = prepared.settleFullPass({
      omitReceiptFills: true,
      trackCountryBooks: false,
      skipPrices: true,
    });
    expect(compact.tradeReceipt.fills).toEqual([]);
    expect(compact.prices).toEqual([]);
    const full = runRustSettleProducerMarket(base)!;
    expect(prepared.wideSeededFills()).toEqual(wideEconomySeededFills(full.tradeReceipt.fills));
    const fullPrepared = prepared.settleFullPass({ omitReceiptFills: false });
    expect(prepared.wideSeededFills()).toEqual(
      wideEconomySeededFills(fullPrepared.tradeReceipt.fills)
    );
    const fullPass = vi.spyOn(prepared, "settleFullPass");
    const preview = prepared.settleCompactPreviewPass();
    expect(fullPass).not.toHaveBeenCalled();
    const compactRows = {
      accounts: fullPrepared.accounts,
      offers: fullPrepared.offers.map(({ id, offeredUnits, deliveredUnits }) => ({
        id,
        offeredUnits,
        deliveredUnits,
      })),
      orders: fullPrepared.orders.map(({ id, cost, deliveredUnits }) => ({
        id,
        cost,
        deliveredUnits,
      })),
    };
    expect(preview).toStrictEqual({
      ...compactRows,
      seededFills: new Map([["buyer-order", { units: 3, cost: 6 }]]),
    });
    expect(prepared.settleCompactPreviewPass(false)).toStrictEqual(compactRows);
    prepared.settleStorePass(true);
    expect(prepared.readLastCompactPreviewPass()).toStrictEqual(preview);
    prepared.settleStorePass();
    expect(prepared.readLastCompactPreviewPass()).toStrictEqual(compactRows);
    prepared.dispose();
  });
  it.each([true, false])("keeps residual slots across activation with preview %s", (preview) => {
    const buyer: PurchaseOrder = {
      id: "buyer",
      accountId: "buyer",
      commodity: "food",
      book: "world",
      units: 2,
      maximumUnitPrice: 3,
      countryId: "US",
    };
    const residual: PurchaseOrder = {
      id: "residual",
      accountId: "wide",
      commodity: "food",
      book: "world",
      units: 0,
      maximumUnitPrice: 3,
      countryId: "US",
      afterMarket: true,
    };
    const base: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 10 },
        { id: "wide", cash: 10 },
      ],
      offers: [offer("food", "food", 5, 2)],
      orders: [residual, buyer],
      trackCountryBooks: true,
    };
    const prepared = preparedMarket.prepareRustSettleProducerMarket(base, ["buyer"], ["residual"])!;
    expect(prepared.patchBuyerOrdersIfCompatible([buyer])).toBe(true);
    if (preview)
      expect(prepared.settleCompactPreviewPass(false).orders.map((row) => row.id)).toEqual([
        "buyer",
      ]);
    const first = prepared.settleFullPass();
    expect(first).toStrictEqual(runRustSettleProducerMarket({ ...base, orders: [buyer] }));
    const slots = prepared.orderLookupsFor(first)!;
    expect(slots.orderResults.get(buyer.id, 0)).toBe(first.orders[0]);
    expect(slots.buyerById.get(buyer.id, 0)).toBe(first.tradeReceipt.orders[0]);
    expect(slots.buyerById.get("residual", 0)).toBeUndefined();
    expect(slots.bySlot[0]).toBeUndefined();
    expect(slots.bySlot[1]).toBe(first.orders[0]);
    expect(slots.buyersBySlot[1]).toBe(first.tradeReceipt.orders[0]);
    expect(slots.buyerById.get("residual")).toBeUndefined();
    expect(slots.orderResults.get("residual")).toBeUndefined();
    const active = { ...residual, units: 1 };
    expect(prepared.patchResidualOrdersOnly([active])).toBe(true);
    const second = prepared.settleFullPass();
    expect(second).toStrictEqual(runRustSettleProducerMarket({ ...base, orders: [active, buyer] }));
    expect(prepared.orderLookupsFor(first)).toBeUndefined();
    const next = prepared.orderLookupsFor(second)!;
    expect(next.bySlot[0]).toBe(second.orders[1]);
    expect(next.buyersBySlot[0]).toBe(second.tradeReceipt.orders[0]);
    expect(next.buyersBySlot[1]).toBe(second.tradeReceipt.orders[1]);
    // The result and the receipt now run in opposite directions.
    expect(next.orderResults.get("residual", 0)).toBe(second.orders[1]);
    expect(next.buyerById.get("residual", 1)).toBe(second.tradeReceipt.orders[0]);
    // A stale position must still resolve by ID.
    expect(next.orderResults.get(buyer.id, 0)).toBe(second.orders[0]);
    expect(next.buyerById.get(buyer.id, 1)).toBe(second.tradeReceipt.orders[1]);
    expect(next.buyerById.get("residual")).toEqual(active);
    expect(next.orderResults.get("residual")).toBe(second.orders[1]);
    expect(next.orderResults.get("unknown")).toBeUndefined();
    expect(slots.buyerById.get("residual")).toBeUndefined();
    expect(prepared.patchResidualOrdersOnly([{ ...active, id: "unknown" }])).toBe(false);
    prepared.dispose();
  });
  it("matches stateless binary results bit for bit through patched passes", () => {
    const input: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 10 },
      ],
      offers: [offer("food", "food", 4, 2)],
      orders: [
        {
          id: "buy",
          accountId: "buyer",
          commodity: "food",
          book: "world",
          units: 2.5,
          maximumUnitPrice: 3,
          maximumSpend: 7,
          wholeUnits: true,
          quantityGroup: { id: "quantity", maximumUnits: 3 },
          spendGroup: { id: "spending", maximumSpend: 7 },
        },
      ],
    };
    const Kernel = rustPreparedMarketKernel(input)!;
    const stateless = rustMarketBinaryKernel(input)!;
    const packed = packRustMarket(input, true);
    const market = new Kernel(packed.u32s, packed.f64s);
    const wholeSlot = marketOrderFlagsSlot(packed, 0);
    const originalFlags = packed.u32s[wholeSlot];
    const values = (bytes: Uint8Array, indexes: number[]) => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const out = new Float64Array(indexes.map((index) => view.getFloat64(64 + index * 8, true)));
      return Buffer.from(out.buffer);
    };
    const bits = (out: Float64Array) => Buffer.from(out.buffer, out.byteOffset, out.byteLength);
    try {
      expect(market.settle_full(0)).toEqual(stateless(packed.u32s, packed.f64s));
      const offers = Uint32Array.of(0);
      market.patch_offers(offers, Float64Array.of(3));
      packed.f64s[marketOfferUnitsSlot(packed, 0)] = 3;
      const orders = Uint32Array.of(0);
      market.patch_orders(orders, Float64Array.of(1.75), Float64Array.of(5));
      packed.f64s[marketOrderUnitsSlot(packed, 0)] = 1.75;
      packed.f64s[marketOrderUnitsSlot(packed, 0) + 2] = 5;
      market.patch_qty_groups(orders, Float64Array.of(2));
      packed.f64s[packed.quantityGroupF64Start] = 2;
      market.patch_spend_groups(orders, Float64Array.of(5));
      packed.f64s[packed.quantityGroupF64Start + 1] = 5;
      market.patch_cash(Float64Array.of(0, 5));
      packed.f64s[1] = 5;
      market.patch_credit(Uint32Array.of(1), Float64Array.of(2));
      packed.f64s[3] = 2;
      market.patch_spillover(new Float64Array(packed.spilloverOrderIndices.length));

      const compact = HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES;
      packed.u32s[0] = compact;
      packed.u32s[wholeSlot] = originalFlags & ~OF_WHOLE_UNITS;
      market.set_flags(compact, false);
      let plain = stateless(packed.u32s, packed.f64s);
      expect(new DataView(plain.buffer, plain.byteOffset).getUint32(12, true)).toBe(0);
      expect(new DataView(plain.buffer, plain.byteOffset).getUint32(16, true)).toBe(0);
      expect(new DataView(plain.buffer, plain.byteOffset).getUint32(20, true)).toBe(0);
      expect(bits(market.settle_planning())).toEqual(values(plain, [0, 1, 7, 8]));

      packed.u32s[wholeSlot] = originalFlags;
      market.set_flags(compact, true);
      plain = stateless(packed.u32s, packed.f64s);
      expect(bits(market.settle_credit())).toEqual(values(plain, [0, 1]));
      expect(bits(market.settle_store(false))).toEqual(values(plain, [0, 1, 8]));

      packed.u32s[0] = 0;
      expect(market.settle_full(0)).toEqual(stateless(packed.u32s, packed.f64s));
      expect(market.settle_full(0)).toEqual(stateless(packed.u32s, packed.f64s));
    } finally {
      market.free();
    }
  });
  it("reuses changed budget and credit slots across dense and sparse passes", () => {
    const orders = ["a", "b", "c"].map((id) => ({
      id,
      accountId: id,
      commodity: "food",
      book: "world",
      units: 10,
      maximumUnitPrice: 1,
      spendGroup: { id, maximumSpend: 10 },
    }));
    const base = {
      turn: 8,
      accounts: ["supplier", "a", "b", "c"].map((id) => ({ id, cash: 0 })),
      offers: [offer("food", "food", 40, 1)],
      orders,
    };
    const market = preparedMarket.prepareRustSettleProducerMarket(base, ["a", "b", "c"])!;
    try {
      const credit: Record<string, number> = {};
      const current = orders.slice();
      for (const changes of [[2, 0, 1, 2], [1], [1, 0], []]) {
        for (const index of changes) {
          const order = current[index];
          const maximumSpend = order.spendGroup.maximumSpend - 2;
          const revised = { ...order, spendGroup: { id: order.id, maximumSpend } };
          current[index] = revised;
          expect(market.patchDirtyBuyerOrdersIfCompatible([revised])).toBe(true);
          credit[order.id] = (credit[order.id] ?? 2) + 2;
          market.setAccountCredit(index + 1, credit[order.id]);
        }
        expect(market.settleFullPass()).toStrictEqual(
          runRustSettleProducerMarket({ ...base, orders: current, credit })
        );
      }
    } finally {
      market.dispose();
    }
  });

  it("patches rebuilt buyer budgets and falls back when identities change", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const orders: PurchaseOrder[] = [
      {
        id: "household",
        accountId: "buyer",
        commodity: "food",
        book: "world",
        units: 4,
        maximumUnitPrice: 3,
        maximumSpend: 12,
        spendGroup: { id: "basket", maximumSpend: 12 },
        storeRouted: true,
      },
    ];
    const base: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 20 },
      ],
      offers: [offer("food", "food", 8, 3)],
      orders,
    };
    const prepared = preparedMarket.prepareRustSettleProducerMarket(base, ["household"])!;
    const rebuilt = [
      {
        ...orders[0],
        units: 3,
        maximumSpend: 6,
        spendGroup: { id: "basket", maximumSpend: 6 },
      },
    ];
    expect(prepared.patchBuyerOrdersIfCompatible(rebuilt)).toBe(true);
    const provisional = prepared.settleStorePass();
    expect(provisional.cost(0)).toBe(6);
    expect(provisional.accountCash(1)).toBe(14);
    expect(prepared.settleFullPass()).toStrictEqual(
      runRustSettleProducerMarket({ ...base, orders: rebuilt })
    );
    expect(prepared.patchBuyerOrdersIfCompatible([{ ...rebuilt[0], id: "different" }])).toBe(false);
    expect(
      prepared.patchBuyerOrdersIfCompatible([
        { ...rebuilt[0], spendGroup: { id: "other", maximumSpend: 6 } },
      ])
    ).toBe(false);
    expect(prepared.patchBuyerOrdersIfCompatible([{ ...rebuilt[0], maximumUnitPrice: 4 }])).toBe(
      false
    );
    expect(prepared.settleFullPass()).toStrictEqual(
      runRustSettleProducerMarket({ ...base, orders: rebuilt })
    );
    expect(prepared.patchBuyerOrdersIfCompatible([])).toBe(true);
    const omitted = prepared.settleFullPass();
    expect(omitted.orders[0].deliveredUnits).toBe(0);
    expect(omitted.tradeReceipt.orders[0].maximumSpend).toBe(0);
    prepared.dispose();
    prepared.dispose();
    expect(() => prepared.settleStorePass()).toThrow("Prepared market has been disposed");
  });

  it("keeps the last plan and shared quantity changes across prepared passes", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const input = (units: number, limit: number): RustMarketInput => ({
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 100 },
      ],
      offers: [offer("food", "food", units, 2)],
      orders: ["a", "b"].map((id) => ({
        id,
        accountId: "buyer",
        commodity: "food",
        book: "world",
        units: 10,
        maximumUnitPrice: 3,
        quantityGroup: { id: "quantity", maximumUnits: limit },
      })),
    });
    const market = preparedMarket.prepareRustSettleProducerMarket(input(8, 8))!;
    const dirtyPlans = new Map<number, number>();
    const plannedById = new Map([
      ["seller", 8],
      ["other", 0],
    ]);
    const bound = preparedMarket.bindPreparedProductionMarket(market, {
      cash: new Map([
        ["supplier", 0],
        ["buyer", 100],
      ]),
      credit: {},
      dirtyCreditIds: new Set(),
      dirtyPlans,
      excludedBuyers: new Set(),
      plannedById,
      plans: [
        { id: "other", accountId: "supplier" },
        { id: "seller", accountId: "supplier" },
      ],
      planInputs: [[], []],
      staticOfferCount: 0,
      outputOffers: [{ planId: "seller", stock: 0, unitsPerOutput: 1 }],
    });
    try {
      for (const [units, limit] of [
        [5, 3],
        [2, 4],
        [8, 8],
      ]) {
        dirtyPlans.set(1, 1);
        dirtyPlans.set(1, units);
        plannedById.set("seller", units);
        market.setOrderUnits(0, 10, 1);
        market.setOrderUnits(1, 10, limit);
        bound.settlePlanningPass();
        expect(dirtyPlans.size).toBe(0);
        expect(bound.settleFullPass({})).toStrictEqual(
          runRustSettleProducerMarket(input(units, limit))
        );
      }
    } finally {
      bound.dispose();
    }
  });

  it("patches quantities, ceilings, cash, credit, whole purchases and spillover", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const orders: PurchaseOrder[] = [
      {
        id: "buyer-order",
        accountId: "buyer",
        commodity: "food",
        book: "world",
        units: 2.5,
        maximumUnitPrice: 4,
        wholeUnits: true,
        countryId: "CA",
      },
      {
        id: "excluded-order",
        accountId: "excluded",
        commodity: "food",
        book: "world",
        units: 2,
        maximumUnitPrice: 4,
        countryId: "CA",
      },
    ];
    const limited = { ...offer("food", "food", 6, 4), deliverableUnits: 3.5 };
    const base: RustMarketInput = {
      turn: 8,
      accounts: [
        { id: "supplier", cash: 0 },
        { id: "buyer", cash: 0 },
        { id: "excluded", cash: 100 },
      ],
      offers: [limited],
      orders,
      credit: { buyer: 10 },
      trackCountryBooks: true,
      trackInternalDeliveries: true,
      spilloverUnitsByOrder: new Map([["buyer-order", 1]]),
    };
    const prepared = preparedMarket.prepareRustSettleProducerMarket(base)!;
    expect(prepared).not.toBeNull();
    // Repeated changes in one pass must send the last value. The next
    // pass must still patch this slot and retain the original receipt.
    prepared.setOrderUnits(1, 1);
    prepared.setOrderUnits(1, 0);
    const planning = prepared.settlePlanningPass();
    expect(planning.deliveredUnits(0)).toBe(2.5);
    expect([...planning.deliveredBySlot()]).toEqual([2.5, 0]);
    expect(planning.deliveredUnits(1)).toBe(0);
    expect(planning.cost(0)).toBe(10);
    expect(planning.accountCash(1)).toBe(-10);
    prepared.setOfferUnits(0, 5);
    prepared.setOrderUnits(0, 3.5);
    prepared.setOrderUnits(1, 2);
    prepared.setAccountCash(1, 20);
    prepared.setAccountCredit(1, 0);
    expect(prepared.setSpilloverUnits(0, 2)).toBe(true);
    expect(prepared.setSpilloverUnits(base.orders.length, 1)).toBe(false);
    const finalInput = {
      ...base,
      offers: [{ ...limited, units: 5 }],
      orders: [{ ...orders[0], units: 3.5 }, orders[1]],
      accounts: base.accounts.map((a) => (a.id === "buyer" ? { ...a, cash: 20 } : a)),
      credit: {},
      spilloverUnitsByOrder: new Map([["buyer-order", 2]]),
    };
    const full = prepared.settleFullPass();
    expect(full).toStrictEqual(runRustSettleProducerMarket(finalInput));
    expect(prepared.settleCreditPass().accountCash(1)).toBe(
      full.accounts.find((account) => account.id === "buyer")!.cash
    );
    expect(full.offers[0].offeredUnits).toBe(3.5);
    expect(full.orders[0].deliveredUnits).toBe(3);
    expect(full.countryBooks?.some((row) => row.spilloverRequested === 2)).toBe(true);
    expect(
      prepared.settleFullPass({ omitReceiptFills: true, trackCountryBooks: false })
    ).toStrictEqual(
      runRustSettleProducerMarket({
        ...finalInput,
        omitReceiptFills: true,
        trackCountryBooks: false,
      })
    );
    prepared.setOrderUnits(0, 1);
    expect(prepared.settlePlanningPass().deliveredUnits(0)).toBe(1);
    expect(full.tradeReceipt.orders[0].units).toBe(3.5);
  });

  it("keeps the original limits of sibling reservations after sorting and replanning", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const input = producerEconomy();
    const contract = input.inputReservations![0];
    input.inputReservations = [
      { ...contract, id: "z", units: 0.125 },
      { ...contract, id: "a", units: 3 },
    ];
    const planning = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settlePlanningPass");
    const prepared = advanceProducerEconomy(input);
    expect(planning.mock.calls.length).toBeGreaterThan(1);
    const orders = prepared.tradeReceipt.orders.filter((order) => order.supplierOfferId === "ore");
    expect(orders).toHaveLength(2);
    for (const order of orders) {
      const limit =
        order.id === JSON.stringify([order.quantityGroup!.id, "reservation", "z"]) ? 0.125 : 3;
      expect(order.units).toBe(Math.min(order.quantityGroup!.maximumUnits, limit));
    }
    vi.spyOn(preparedMarket, "canPrepareRustSettleProducerMarket").mockReturnValue(false);
    expect(advanceProducerEconomy(input)).toStrictEqual(prepared);
  });

  it("preserves complete production results through credit cuts, stores and spillover", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const input = producerEconomy();
    const run = () => {
      const timings: StageTimings = {};
      const checkBudget = vi.fn();
      const result = advanceProducerEconomy(
        input,
        { elapsedMs: () => 0, maximumElapsedMs: 30_000, checkBudget },
        timings
      );
      return { result, timings, checks: checkBudget.mock.calls.length };
    };
    const planning = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settlePlanningPass");
    const full = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleFullPass");
    const compactRead = vi.spyOn(
      preparedMarket.PreparedRustMarket.prototype,
      "readLastCompactPreviewPass"
    );
    const settleCredit = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleCreditPass");
    const credit = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "setAccountCredit");
    const fast = run();
    expect(fast.result.planning).toBeDefined();
    expect(planning).toHaveBeenCalledTimes(fast.result.planning!.passes);
    expect(fast.result.planning!.passes).toBeGreaterThan(1);
    expect(settleCredit).toHaveBeenCalledWith(false);
    expect(compactRead).toHaveBeenCalledTimes(2);
    expect(full).toHaveBeenCalledTimes(1);
    const creditLines = credit.mock.calls.map(([, line]) => line);
    expect(creditLines[0]).toBeGreaterThan(0);
    expect(creditLines.every((line) => line >= 0)).toBe(true);
    const withoutPreparation = vi
      .spyOn(preparedMarket, "canPrepareRustSettleProducerMarket")
      .mockReturnValue(false);
    const baseline = run();
    withoutPreparation.mockRestore();
    expect(fast.result).toStrictEqual(baseline.result);
    expect(fast.checks).toBeGreaterThanOrEqual(baseline.checks);
    expect(Object.keys(fast.timings)).toEqual(Object.keys(baseline.timings));
    for (const [key, value] of Object.entries(fast.timings)) {
      if (key === "planningTrialRuns" || key === "planningPassChangedSites") {
        expect(value).toEqual(baseline.timings[key]);
      } else if (key === "finalClearingTrialRuns") {
        expect(value).toBeLessThanOrEqual(baseline.timings[key] as number);
      } else if (key.endsWith("Runs")) {
        expect(value).toBeGreaterThanOrEqual(baseline.timings[key] as number);
      }
    }
    const { tradeReceipt, storeSales, spillover } = fast.result;
    expect(tradeReceipt.orders.some((o) => o.storeRouted && o.wholeUnits)).toBe(true);
    expect(tradeReceipt.orders.some((o) => o.accountId === "excluded")).toBe(false);
    expect(tradeReceipt.orders.some((o) => o.quantityGroup && o.supplierOfferId)).toBe(true);
    expect(storeSales?.stores[0].goodsBoughtWholesale).toBeGreaterThan(0);
    expect(spillover?.extraRequested).toBeGreaterThan(0);
    expect(fast.timings.residualTrialRuns).toBeGreaterThan(0);
  });

  it("builds one complete receipt when residual demand has no matching supply", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const input = producerEconomy();
    input.residualOrders = [{ ...input.residualOrders![0], commodity: "missing-commodity" }];
    const full = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleFullPass");
    const settleCredit = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleCreditPass");
    const compactRead = vi.spyOn(
      preparedMarket.PreparedRustMarket.prototype,
      "readLastCompactPreviewPass"
    );
    const fast = advanceProducerEconomy(input);
    expect(settleCredit.mock.calls.filter(([seeded]) => seeded !== undefined)).toEqual([
      [false],
      [true],
    ]);
    expect(compactRead).toHaveBeenCalledTimes(3);
    expect(full).toHaveBeenCalledTimes(1);
    const withoutPreparation = vi
      .spyOn(preparedMarket, "canPrepareRustSettleProducerMarket")
      .mockReturnValue(false);
    const baselineInput = producerEconomy();
    baselineInput.residualOrders = [
      { ...baselineInput.residualOrders![0], commodity: "missing-commodity" },
    ];
    const baseline = advanceProducerEconomy(baselineInput);
    withoutPreparation.mockRestore();
    expect(fast).toStrictEqual(baseline);
  });

  it("publishes immediately when planning closed credit and no run refunds were needed", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const base = producerEconomy();
    const input = {
      ...base,
      producers: base.producers.slice(0, 1),
      accounts: base.accounts.map((account) =>
        account.id === "buyers" ? { ...account, cash: 100 } : account
      ),
      households: [],
      residualOrders: [],
    };
    const creditPass = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleCreditPass");
    const full = vi.spyOn(preparedMarket.PreparedRustMarket.prototype, "settleFullPass");
    const binding = vi.spyOn(preparedMarket, "bindPreparedProductionMarket");
    const fast = advanceProducerEconomy(input);
    expect(fast.producers[0].billedRunShare).toBeUndefined();
    expect(binding.mock.calls[0][1].credit.mill).toBeGreaterThan(0);
    expect(creditPass).not.toHaveBeenCalled();
    expect(full).toHaveBeenCalledTimes(1);
    vi.spyOn(preparedMarket, "canPrepareRustSettleProducerMarket").mockReturnValue(false);
    expect(fast).toStrictEqual(advanceProducerEconomy(input));
  });

  it("keeps the existing budget check at final clearing and skips unsupported modes", () => {
    const input = producerEconomy();
    const base = { turn: input.turn, accounts: input.accounts, offers: [], orders: [] };
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "shadow");
    expect(preparedMarket.prepareRustSettleProducerMarket(base)).toBeNull();
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "off");
    expect(preparedMarket.prepareRustSettleProducerMarket(base)).toBeNull();
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    expect(
      preparedMarket.prepareRustSettleProducerMarket({
        ...base,
        electricityNetwork: { mode: "enforced", version: "test", year: 2000, links: [], notes: [] },
      })
    ).toBeNull();
    let planningEnded = false;
    expect(() =>
      advanceProducerEconomy(
        { ...input, maximumPlanningPasses: 1 },
        {
          elapsedMs: () => {
            planningEnded = true;
            return 0;
          },
          maximumElapsedMs: 30_000,
          checkBudget: () => {
            if (planningEnded) throw new Error("deadline");
          },
        }
      )
    ).toThrow("deadline");
  });

  it("syncs cleared credit lines to zero in prepared Rust market when fallback clears credit", () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const credit: Record<string, number> = { buyer: 20 };
    const dirtyCreditIds = new Set<string>();
    const prepared = preparedMarket.prepareRustSettleProducerMarket(
      {
        turn: 8,
        accounts: [
          { id: "supplier", cash: 0 },
          { id: "buyer", cash: 0 },
        ],
        offers: [offer("food", "food", 5, 4)],
        orders: [
          {
            id: "buy-food",
            accountId: "buyer",
            commodity: "food",
            book: "world",
            units: 5,
            maximumUnitPrice: 4,
          },
        ],
        credit,
      },
      ["buy-food"]
    )!;
    try {
      const cash = new Map([
        ["supplier", 0],
        ["buyer", 0],
      ]);
      const setCash = vi.spyOn(prepared, "setAccountCash");
      const bound = preparedMarket.bindPreparedProductionMarket(prepared, {
        cash,
        credit,
        dirtyCreditIds,
        dirtyPlans: new Map<number, number>(),
        excludedBuyers: new Set<string>(),
        plannedById: new Map<string, number>(),
        plans: [],
        planInputs: [],
        staticOfferCount: 1,
        outputOffers: [],
      });
      const result = bound.settleFullPass({ omitReceiptFills: true });
      expect(result.accounts.find((a) => a.id === "buyer")?.cash).toBeLessThan(0);

      setCash.mockClear();
      bound.settlePlanningCreditPass();
      bound.settlePlanningCreditPass();
      expect(setCash).not.toHaveBeenCalled();
      cash.set("buyer", 3);
      bound.invalidateOpeningCash();
      const afterBilling = bound.settlePlanningCreditPass();
      expect(afterBilling.accountCash(prepared.accountIndex("buyer")!)).toBe(-17);
      expect(setCash.mock.calls).toEqual([
        [0, 0],
        [1, 3],
      ]);
      cash.set("buyer", 0);
      bound.invalidateOpeningCash();

      let attempts = 0;
      const cutCredit = () => {
        attempts += 1;
        return attempts <= 3;
      };
      const settled = settleWithinProducerCredit(
        () => bound.settleFullPass({ omitReceiptFills: true }),
        () => {
          const balances = bound.settleCreditPass();
          return bound.creditAccounts.map(({ id, index }) => ({
            id,
            cash: balances.accountCash(index),
          }));
        },
        credit,
        cutCredit,
        { onClearCredit: (id) => dirtyCreditIds.add(id) }
      );
      expect(credit).toEqual({});
      expect(settled.accounts.find((a) => a.id === "buyer")?.cash).toBeGreaterThanOrEqual(0);
    } finally {
      prepared.dispose();
    }
  });
});

function producerEconomy(): ProducerEconomyInput {
  const mill: ProductionPlan = {
    id: "mill",
    accountId: "mill",
    capacityUnits: 10,
    activeFraction: 1,
    outputMultiplier: 1,
    labourCost: 20,
    otherOperatingCost: 10,
    idleOperatingCost: 4,
    expectedUnitRevenue: 8,
    labourRecipientAccountId: "services",
    operatingRecipientAccountId: "services",
    inputs: [{ commodity: "ore", unitsPerOutput: 1, book: "world", maximumUnitPrice: 1 }],
    outputs: [
      {
        commodity: "steel",
        unitsPerOutput: 1,
        book: "world",
        policy: { kind: "manual", unitPrice: 8 },
        referenceUnitPrice: 8,
        storable: false,
      },
    ],
    inputStock: [],
    outputStock: [],
  };
  const consumer = (id: string, accountId: string): PurchaseOrder => ({
    id,
    accountId,
    commodity: "steel",
    book: "world",
    units: 10,
    maximumUnitPrice: 8,
  });
  return {
    turn: 8,
    maximumPlanningPasses: 16,
    accounts: [
      { id: "mill", cash: 4 },
      { id: "services", cash: 0 },
      { id: "supplier", cash: 0 },
      { id: "buyers", cash: 4 },
      { id: "households", cash: 100 },
      { id: "store", cash: 10 },
      { id: "excluded", cash: 100 },
      { id: "residual", cash: 100 },
    ],
    producers: [
      mill,
      {
        ...mill,
        id: "store",
        accountId: "store",
        stateId: "test-state",
        capacityUnits: 1000,
        labourCost: 1,
        otherOperatingCost: 0,
        expectedUnitRevenue: 0,
        inputs: [],
        outputs: [],
        store: { resaleValuePerRunUnit: 1 },
      },
    ],
    externalOffers: [
      offer("ore", "ore", 100, 1),
      offer("food", "food", 1000, 2),
      offer("scarce", "chemicals", 1, 4),
    ],
    externalOrders: [consumer("buyer-order", "buyers"), consumer("excluded-order", "excluded")],
    inputReservations: [
      {
        id: "contract",
        producerId: "mill",
        commodity: "ore",
        supplierOfferId: "ore",
        units: 2,
        unitPrice: 1,
      },
    ],
    eligibleOffersByOrder: { '["mill","input","ore"]': ["ore"] },
    excludedBuyerAccounts: ["excluded"],
    blockedAccountPairs: [["excluded", ["supplier"]]],
    countryOfProducer: () => "US",
    trackCountryBooks: true,
    ownSitesFirst: true,
    demandCurve: { priceSensitivity: 1, preferenceByAccount: { supplier: 1.1 } },
    storeMarkup: 0.15,
    spilloverShare: 0.7,
    households: [
      {
        accountId: "households",
        stateId: "test-state",
        countryId: "US",
        spendFraction: 1,
        wholeUnits: true,
        products: [
          { commodity: "chemicals", book: "world", maximumUnitPrice: 5, weight: 1 },
          { commodity: "food", book: "world", maximumUnitPrice: 3, weight: 1 },
        ],
      },
    ],
    residualOrders: [{ ...consumer("residual-order", "residual"), countryId: "US" }],
  };
}

it.skipIf(process.env.AHD_PREPARED_MARKET_BENCH !== "1")(
  "benchmarks binary preparation and planning decode",
  () => {
    vi.stubEnv("AHD_RUST_PRODUCER_MARKET", "on");
    const offerCount = 1024;
    const orderCount = 16_384;
    const dynamicOrderCount = 1024;
    const accounts = Array.from({ length: 256 }, (_, i) => ({ id: `account-${i}`, cash: 1e5 }));
    const offers = Array.from({ length: offerCount }, (_, i) => ({
      ...offer(`offer-${i}`, `good-${i % 32}`, 10, 4),
      accountId: accounts[i % 128].id,
    }));
    const eligibility = Array.from({ length: 512 }, (_, i) =>
      Array.from({ length: 512 }, (_, j) => offers[(i + j) % offerCount].id)
    );
    const orders = Array.from({ length: orderCount }, (_, i) => ({
      id: `order-${i.toString().padStart(5, "0")}`,
      accountId: accounts[128 + (i % 128)].id,
      commodity: `good-${i % 32}`,
      book: "world",
      units: i < dynamicOrderCount ? 1 : 0,
      maximumUnitPrice: 4,
      eligibleOfferIds: eligibility[i % eligibility.length],
    }));
    const base = { turn: 8, accounts, offers, orders, omitReceiptFills: true };
    const passes = 8;
    const baseline = () => {
      let delivered = 0;
      for (let pass = 0; pass < passes; pass++) {
        const market = runRustSettleProducerMarket({
          ...base,
          offers: offers.map((o) => ({ ...o, units: 10 - pass })),
          orders: orders.map((o, i) => (i < dynamicOrderCount ? { ...o, units: pass + 1 } : o)),
        })!;
        for (let i = 0; i < dynamicOrderCount; i++) delivered += market.orders[i].deliveredUnits;
      }
      return delivered;
    };
    const prepared = () => {
      let delivered = 0;
      const market = preparedMarket.prepareRustSettleProducerMarket(base)!;
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 0; i < offerCount; i++) market.setOfferUnits(i, 10 - pass);
        for (let i = 0; i < dynamicOrderCount; i++) market.setOrderUnits(i, pass + 1);
        const result = market.settlePlanningPass();
        for (let i = 0; i < dynamicOrderCount; i++) delivered += result.deliveredUnits(i);
      }
      return delivered;
    };
    expect(prepared()).toBe(baseline());
    const time = (run: () => number) => {
      const start = performance.now();
      run();
      return performance.now() - start;
    };
    const baselineMs: number[] = [];
    const preparedMs: number[] = [];
    for (let i = 0; i < 5; i++) {
      if (i % 2 === 0) baselineMs.push(time(baseline));
      preparedMs.push(time(prepared));
      if (i % 2 === 1) baselineMs.push(time(baseline));
    }
    const median = (ms: number[]) => ms.sort((a, b) => a - b)[Math.floor(ms.length / 2)];
    const original = median(baselineMs);
    const fast = median(preparedMs);
    console.info(
      `Prepared market, ${passes} passes: ${original.toFixed(1)} ms baseline, ${fast.toFixed(1)} ms prepared, ${(original / fast).toFixed(2)}x speedup`
    );
  },
  60_000
);
