/**
 * Routed bilateral supply contracts and producer channel clearing.
 *
 * Wholesale output clears in three ordered tiers:
 *   1. Own-site captive deliveries (same corporation, market price).
 *   2. Bilateral supply contracts (routed directly before the open pool,
 *      supporting exact units or a % of the supplier's output at an agreed
 *      discount or premium off market).
 *   3. Shared open wholesale pool (cheapest ask to highest ask for retail
 *      restock orders from suppliers with wholesale enabled, plus direct
 *      household orders).
 */
import type { RestockOrder } from "./turn";
import type { StoreGood } from "./types";

export type ContractVolumeMode = "fixed_units" | "output_share";

export interface SupplyContract {
  id: string;
  supplierId: string;
  /** Single store receiving contracted stock, or omit and set buyerOwnerId for a corporate-wide chain contract. */
  buyerStoreId?: string;
  /** Corporate-wide chain contract feeding all of this owner's stores ordering the good pro rata by need. */
  buyerOwnerId?: string;
  good: StoreGood;
  volumeMode: ContractVolumeMode;
  /** Units/turn when `fixed_units`, or share in (0, 1] of supplier output when `output_share`. */
  volumeValue: number;
  /** Signed fraction off market price: -0.05 is a 5% discount, +0.05 is a 5% premium. */
  priceOffset: number;
}

export interface WholesaleSupplier {
  id: string;
  name: string;
  /** Corporation id if vertically integrated with a store owner. */
  ownerId?: string;
  good: StoreGood;
  outputUnits: number;
  /** Open-pool ask price (market price when matching the pool baseline). */
  askPrice: number;
  /** Production cost per unit (for producer P&L and margin reporting). */
  unitCost: number;
  /** True = auto-sell output into the shared retail wholesale pool; false = DTC + captive only. */
  sellToRetailPool: boolean;
}

export interface ContractedFill {
  storeId: string;
  supplierId: string;
  good: StoreGood;
  units: number;
  unitCost: number;
  channel: "captive" | "contract" | "open_pool";
  contractId?: string;
}

export interface SupplierTurnOutcome {
  supplierId: string;
  good: StoreGood;
  outputUnits: number;
  captiveUnits: number;
  contractedUnits: number;
  openPoolUnits: number;
  directHouseholdUnits: number;
  soldUnits: number;
  unsoldUnits: number;
  sellThrough: number;
  revenue: number;
  productionCost: number;
  profit: number;
}

export interface WholesaleClearingResult {
  fills: ContractedFill[];
  directFill: Record<string, number>;
  marketFill: number;
  suppliers: SupplierTurnOutcome[];
}

const MAX_OFFSET = 0.25;
const clampOffset = (n: number) =>
  Number.isFinite(n) ? Math.min(MAX_OFFSET, Math.max(-MAX_OFFSET, n)) : 0;

export function contractVolumeCap(contract: SupplyContract, supplierOutput: number): number {
  const out = Math.max(0, supplierOutput);
  if (contract.volumeMode === "output_share") {
    const share = Math.min(1, Math.max(0, contract.volumeValue));
    return out * share;
  }
  return Math.max(0, contract.volumeValue);
}

/**
 * Clears one good's wholesale market across named suppliers, bilateral
 * contracts, retail restock orders, and direct household orders.
 */
export function clearWholesaleWithSuppliers(input: {
  good: StoreGood;
  marketPrice: number;
  suppliers: readonly WholesaleSupplier[];
  contracts: readonly SupplyContract[];
  directUnits: Readonly<Record<string, number>>;
  orders: readonly RestockOrder[];
  blocked?: (storeId: string) => boolean;
}): WholesaleClearingResult {
  const blocked = input.blocked ?? (() => false);
  const suppliers = input.suppliers
    .filter((s) => s.good === input.good)
    .sort((a, b) => a.askPrice - b.askPrice || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const remainingSupply = new Map<string, number>(
    suppliers.map((s) => [s.id, Math.max(0, s.outputUnits)])
  );
  const outcomes = new Map<string, SupplierTurnOutcome>(
    suppliers.map((s) => [
      s.id,
      {
        supplierId: s.id,
        good: s.good,
        outputUnits: Math.max(0, s.outputUnits),
        captiveUnits: 0,
        contractedUnits: 0,
        openPoolUnits: 0,
        directHouseholdUnits: 0,
        soldUnits: 0,
        unsoldUnits: 0,
        sellThrough: 0,
        revenue: 0,
        productionCost: Math.max(0, s.outputUnits) * Math.max(0, s.unitCost),
        profit: 0,
      },
    ])
  );

  const orders = input.orders
    .filter((o) => o.good === input.good && o.units > 0 && !blocked(o.storeId))
    .sort((a, b) => (a.storeId < b.storeId ? -1 : a.storeId > b.storeId ? 1 : 0));
  const remainingOrder = new Map<string, number>(orders.map((o) => [o.storeId, o.units]));
  const orderByStore = new Map<string, RestockOrder>(orders.map((o) => [o.storeId, o]));
  const fills: ContractedFill[] = [];

  // Tier 1: Own-site captive deliveries at market price.
  for (const order of orders) {
    let need = remainingOrder.get(order.storeId) ?? 0;
    if (!(need > 0)) continue;
    for (const s of suppliers) {
      if (!s.ownerId || s.ownerId !== order.ownerId) continue;
      const avail = remainingSupply.get(s.id) ?? 0;
      const take = Math.min(need, avail);
      if (!(take > 0)) continue;
      remainingSupply.set(s.id, avail - take);
      need -= take;
      remainingOrder.set(order.storeId, need);
      fills.push({
        storeId: order.storeId,
        supplierId: s.id,
        good: input.good,
        units: take,
        unitCost: input.marketPrice,
        channel: "captive",
      });
      const o = outcomes.get(s.id)!;
      o.captiveUnits += take;
      o.revenue += take * input.marketPrice;
      if (!(need > 0)) break;
    }
  }

  // Tier 2: Routed bilateral supply contracts before the open pool (cheapest price first).
  const contracts = input.contracts
    .filter((c) => c.good === input.good)
    .sort((a, b) => a.priceOffset - b.priceOffset || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const c of contracts) {
    const supplier = suppliers.find((s) => s.id === c.supplierId);
    if (!supplier) continue;
    const price = input.marketPrice * (1 + clampOffset(c.priceOffset));
    const avail = remainingSupply.get(supplier.id) ?? 0;
    const cap = contractVolumeCap(c, supplier.outputUnits);
    if (!(avail > 0) || !(cap > 0)) continue;

    const targetOrders = c.buyerStoreId
      ? (() => {
          const ord = orderByStore.get(c.buyerStoreId);
          return ord && price <= ord.bidCeiling && (remainingOrder.get(ord.storeId) ?? 0) > 0
            ? [ord]
            : [];
        })()
      : c.buyerOwnerId
        ? orders.filter(
            (o) =>
              o.ownerId === c.buyerOwnerId &&
              price <= o.bidCeiling &&
              (remainingOrder.get(o.storeId) ?? 0) > 0
          )
        : [];
    const totalNeed = targetOrders.reduce((n, o) => n + (remainingOrder.get(o.storeId) ?? 0), 0);
    const takeTotal = Math.min(avail, totalNeed, cap);
    if (!(takeTotal > 0)) continue;

    remainingSupply.set(supplier.id, avail - takeTotal);
    const o = outcomes.get(supplier.id)!;
    o.contractedUnits += takeTotal;
    o.revenue += takeTotal * price;

    for (const ord of targetOrders) {
      const need = remainingOrder.get(ord.storeId) ?? 0;
      const take = takeTotal * (need / totalNeed);
      if (!(take > 0)) continue;
      remainingOrder.set(ord.storeId, need - take);
      fills.push({
        storeId: ord.storeId,
        supplierId: supplier.id,
        good: input.good,
        units: take,
        unitCost: price,
        channel: "contract",
        contractId: c.id,
      });
    }
  }

  // Tier 3: Open pool (cheapest ask to highest ask, pro rata within equal ask prices).
  const directLeft = new Map<string, number>(
    Object.entries(input.directUnits).map(([k, u]) => [k, Math.max(0, u)])
  );
  const directFilled = new Map<string, number>();
  const askLevels = [...new Set(suppliers.map((s) => s.askPrice))].sort((a, b) => a - b);

  for (const ask of askLevels) {
    const allAtAsk = suppliers.filter(
      (s) => s.askPrice === ask && (remainingSupply.get(s.id) ?? 0) > 0
    );
    if (allAtAsk.length === 0) continue;

    // 1. Direct household orders split pro rata across ALL suppliers at this ask (DTC-only gets no priority).
    const allAvail = allAtAsk.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    const directNeed = [...directLeft.values()].reduce((n, u) => n + u, 0);
    if (allAvail > 0 && directNeed > 0) {
      const directSold = Math.min(allAvail, directNeed);
      const buyRatio = directSold / directNeed;
      const sellRatio = directSold / allAvail;
      for (const [k, u] of directLeft) {
        const got = u * buyRatio;
        directLeft.set(k, u - got);
        directFilled.set(k, (directFilled.get(k) ?? 0) + got);
      }
      for (const s of allAtAsk) {
        const u = (remainingSupply.get(s.id) ?? 0) * sellRatio;
        remainingSupply.set(s.id, (remainingSupply.get(s.id) ?? 0) - u);
        const o = outcomes.get(s.id)!;
        o.directHouseholdUnits += u;
        o.revenue += u * ask;
      }
    }

    // 2. Remaining retail restock orders clear ONLY against wholesale-enabled suppliers at this ask.
    const poolAtAsk = allAtAsk.filter(
      (s) => s.sellToRetailPool && (remainingSupply.get(s.id) ?? 0) > 0
    );
    const poolAvail = poolAtAsk.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    if (!(poolAvail > 0)) continue;
    const eligibleOrders = orders.filter(
      (o) => (remainingOrder.get(o.storeId) ?? 0) > 0 && o.bidCeiling >= ask
    );
    const retailNeed = eligibleOrders.reduce((n, o) => n + (remainingOrder.get(o.storeId) ?? 0), 0);
    if (!(retailNeed > 0)) continue;

    const retailSold = Math.min(poolAvail, retailNeed);
    const buyRatio = retailSold / retailNeed;
    const sellRatio = retailSold / poolAvail;

    for (const order of eligibleOrders) {
      const need = remainingOrder.get(order.storeId) ?? 0;
      const got = need * buyRatio;
      remainingOrder.set(order.storeId, need - got);
      for (const s of poolAtAsk) {
        const share = (remainingSupply.get(s.id) ?? 0) / poolAvail;
        if (!(got * share > 0)) continue;
        fills.push({
          storeId: order.storeId,
          supplierId: s.id,
          good: input.good,
          units: got * share,
          unitCost: ask,
          channel: "open_pool",
        });
      }
    }
    for (const s of poolAtAsk) {
      const u = (remainingSupply.get(s.id) ?? 0) * sellRatio;
      remainingSupply.set(s.id, (remainingSupply.get(s.id) ?? 0) - u);
      const o = outcomes.get(s.id)!;
      o.openPoolUnits += u;
      o.revenue += u * ask;
    }
  }

  const directFill: Record<string, number> = {};
  let directWantedSum = 0;
  let directFilledSum = 0;
  for (const [k, wanted] of Object.entries(input.directUnits)) {
    const w = Math.max(0, wanted);
    const got = directFilled.get(k) ?? 0;
    directFill[k] = w > 0 ? Math.min(1, got / w) : 1;
    directWantedSum += w;
    directFilledSum += got;
  }
  const retailWantedSum = orders.reduce((n, o) => n + o.units, 0);
  const retailFilledSum = fills.reduce((n, f) => n + f.units, 0);
  const totalWanted = directWantedSum + retailWantedSum;
  const marketFill =
    totalWanted > 0 ? Math.min(1, (directFilledSum + retailFilledSum) / totalWanted) : 1;

  const supplierList = suppliers.map((s) => {
    const o = outcomes.get(s.id)!;
    o.soldUnits = o.captiveUnits + o.contractedUnits + o.openPoolUnits + o.directHouseholdUnits;
    o.unsoldUnits = Math.max(0, o.outputUnits - o.soldUnits);
    o.sellThrough = o.outputUnits > 0 ? Math.min(1, o.soldUnits / o.outputUnits) : 1;
    o.profit = o.revenue - o.productionCost;
    return o;
  });

  return { fills, directFill, marketFill, suppliers: supplierList };
}

export interface NppContractDecision {
  accepted: boolean;
  profitDelta: number;
  sellThroughBefore: number;
  sellThroughAfter: number;
  reason: string;
  suggestedPriceOffset?: number;
}

/**
 * Evaluates a direct CEO-to-CEO supply contract proposal for an NPP counterparty
 * using the live before/after clearing profit and sell-through.
 */
export function evaluateNppContractOffer(input: {
  role: "supplier" | "buyer";
  beforeProfit: number;
  afterProfit: number;
  beforeSellThrough?: number;
  afterSellThrough?: number;
  priceOffset: number;
}): NppContractDecision {
  const profitDelta = input.afterProfit - input.beforeProfit;
  const sellThroughBefore = input.beforeSellThrough ?? 1;
  const sellThroughAfter = input.afterSellThrough ?? 1;
  const accepted =
    profitDelta > 1e-4 || (profitDelta >= -1e-4 && sellThroughAfter > sellThroughBefore + 0.02);

  if (accepted) {
    const reason =
      input.role === "supplier"
        ? "Raises factory profit and guarantees contracted sell-through."
        : "Improves retail profit and secures direct wholesale supply.";
    return { accepted: true, profitDelta, sellThroughBefore, sellThroughAfter, reason };
  }

  if (input.role === "supplier") {
    const nearFull = sellThroughBefore >= 0.98 && input.priceOffset <= 0;
    const suggested = Math.min(
      0.15,
      Math.round(
        (nearFull ? Math.max(0.03, input.priceOffset + 0.08) : input.priceOffset + 0.05) * 100
      ) / 100
    );
    return {
      accepted: false,
      profitDelta,
      sellThroughBefore,
      sellThroughAfter,
      reason: nearFull
        ? "Already selling near 100% at market price; needs a priority premium."
        : "Discount lowers daily profit compared to the open wholesale pool.",
      suggestedPriceOffset: suggested,
    };
  }

  const suggested = Math.max(-0.15, Math.round((input.priceOffset - 0.05) * 100) / 100);
  return {
    accepted: false,
    profitDelta,
    sellThroughBefore,
    sellThroughAfter,
    reason: "Contract price cuts retail margin compared to buying from the open pool.",
    suggestedPriceOffset: suggested,
  };
}
