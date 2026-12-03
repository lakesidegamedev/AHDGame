import { sortFundedCountryBookRows } from "./fundedBookRules";
import { createRequire } from "node:module";
import path from "node:path";
import {
  nativeProducerMarketEnabled,
  rustProducerMarketMode,
  type RustProducerMarketMode,
} from "@/lib/config/rustProducerMarket";
import type { ProducerMarketResult, SettleProducerMarketStageContext } from "./rules";

export { rustProducerMarketMode, type RustProducerMarketMode };

interface ProducerMarketModule {
  feasible_production_json(inputJson: string): string;
  settle_producer_market_json(inputJson: string): string;
}

let cachedModule: ProducerMarketModule | null | undefined;

function loadProducerMarketModule(): ProducerMarketModule | null {
  if (cachedModule !== undefined) return cachedModule;
  const req = createRequire(import.meta.url);
  if (nativeProducerMarketEnabled()) {
    const addon = path.resolve(
      process.cwd(),
      `rust/producer-market-native/producer_market_native.${process.platform}-${process.arch}.node`
    );
    cachedModule = req(addon) as ProducerMarketModule;
    return cachedModule;
  }
  try {
    const pkgPath = path.resolve(
      process.cwd(),
      "rust/producer-market-wasm/pkg/producer_market_wasm.js"
    );
    cachedModule = req(pkgPath) as ProducerMarketModule;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

export function runRustFeasibleProduction(input: {
  activities: ReadonlyArray<{ id: string; value: number }>;
  constraints: ReadonlyArray<{ available: number; coefficients: readonly number[] }>;
  maximumPivots?: number;
}): { values: number[]; nonConverged: boolean } | null {
  const mod = loadProducerMarketModule();
  if (!mod) return null;
  const json = mod.feasible_production_json(JSON.stringify(input));
  return JSON.parse(json) as { values: number[]; nonConverged: boolean };
}

export function runRustSettleProducerMarket(
  input: SettleProducerMarketStageContext["input"]
): ProducerMarketResult | null {
  input.checkBudget?.();
  const mod = loadProducerMarketModule();
  if (!mod) return null;

  // Deduplicate shared eligibleOfferIds arrays by reference so JSON stays compact
  // and Rust builds each HashSet once instead of once per order.
  const eligibleSetTable: (readonly string[])[] = [];
  const eligibleSetIndex = new Map<readonly string[], number>();
  const orders = input.orders.map((o) => {
    if (!o.eligibleOfferIds) return o;
    let idx = eligibleSetIndex.get(o.eligibleOfferIds);
    if (idx === undefined) {
      idx = eligibleSetTable.length;
      eligibleSetTable.push(o.eligibleOfferIds);
      eligibleSetIndex.set(o.eligibleOfferIds, idx);
    }
    return { ...o, eligibleOfferIds: undefined, eligibleSetIndex: idx };
  });

  // Serialize Maps/Sets to JSON-friendly shapes expected by Rust serde
  const payload = {
    ...input,
    orders,
    eligibleOfferSets: eligibleSetTable.length > 0 ? eligibleSetTable : undefined,
    checkBudget: undefined,
    blockedAccountPairs: input.blockedAccountPairs
      ? [...input.blockedAccountPairs.entries()].map(([k, v]) => [k, [...v]])
      : undefined,
    spilloverUnitsByOrder: input.spilloverUnitsByOrder
      ? Object.fromEntries(input.spilloverUnitsByOrder.entries())
      : undefined,
    accountKinds:
      "accountKinds" in input && input.accountKinds instanceof Map
        ? Object.fromEntries(input.accountKinds.entries())
        : undefined,
    carriedStockByBook:
      "carriedStockByBook" in input && input.carriedStockByBook instanceof Map
        ? Object.fromEntries(input.carriedStockByBook.entries())
        : undefined,
  };

  const json = mod.settle_producer_market_json(JSON.stringify(payload));
  const raw = JSON.parse(json) as ProducerMarketResult & {
    tradeReceipt: Omit<ProducerMarketResult["tradeReceipt"], "offers" | "orders"> & {
      supplierOfferSets?: string[][];
      fills: Array<
        ProducerMarketResult["tradeReceipt"]["fills"][number] & { supplierSetIndex?: number }
      >;
    };
  };
  if (nativeProducerMarketEnabled() && raw.countryBooks) {
    raw.countryBooks = sortFundedCountryBookRows(raw.countryBooks);
  }
  const supSets = raw.tradeReceipt.supplierOfferSets;
  if (supSets) {
    for (const fill of raw.tradeReceipt.fills) {
      if (fill.supplierSetIndex !== undefined) {
        fill.supplierOfferIds = supSets[fill.supplierSetIndex];
        delete fill.supplierSetIndex;
      }
    }
    delete raw.tradeReceipt.supplierOfferSets;
  }
  const { turn, fills, tradeCount, ...restReceipt } = raw.tradeReceipt as Omit<
    ProducerMarketResult["tradeReceipt"],
    "offers" | "orders"
  >;
  return {
    ...raw,
    tradeReceipt: {
      turn,
      offers: input.offers,
      orders: input.orders,
      fills,
      tradeCount,
      ...restReceipt,
    },
  };
}

function approxEqual(a: number, b: number, relTol = 1e-9, absTol = 1e-9): boolean {
  if (a === b) return true;
  const diff = Math.abs(a - b);
  return diff <= Math.max(absTol, relTol * Math.max(Math.abs(a), Math.abs(b)));
}

export function diffProducerMarketResults(
  ts: ProducerMarketResult,
  rust: ProducerMarketResult
): string[] {
  const diffs: string[] = [];
  if (ts.accounts.length !== rust.accounts.length) {
    diffs.push(`accounts.length ts=${ts.accounts.length} rust=${rust.accounts.length}`);
  } else {
    for (let i = 0; i < ts.accounts.length; i++) {
      const a = ts.accounts[i];
      const b = rust.accounts[i];
      if (a.id !== b.id || !approxEqual(a.cash, b.cash)) {
        diffs.push(`account[${i}] ts=${a.id}:${a.cash} rust=${b.id}:${b.cash}`);
        if (diffs.length >= 10) return diffs;
      }
    }
  }
  if (ts.orders.length !== rust.orders.length) {
    diffs.push(`orders.length ts=${ts.orders.length} rust=${rust.orders.length}`);
  } else {
    for (let i = 0; i < ts.orders.length; i++) {
      const a = ts.orders[i];
      const b = rust.orders[i];
      if (
        a.id !== b.id ||
        !approxEqual(a.deliveredUnits, b.deliveredUnits) ||
        !approxEqual(a.cost, b.cost)
      ) {
        diffs.push(
          `order[${i}] ${a.id} ts=(${a.deliveredUnits},${a.cost}) rust=(${b.deliveredUnits},${b.cost})`
        );
        if (diffs.length >= 10) return diffs;
      }
    }
  }
  return diffs;
}
