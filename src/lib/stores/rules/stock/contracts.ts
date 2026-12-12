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

export type OpenPoolPriority = "pro_rata" | "direct_first" | "retail_first";

export interface WholesaleClearingResult {
  fills: ContractedFill[];
  /** Share of each direct key's cash budget spent (in [0, 1]). */
  directFill: Record<string, number>;
  /** Actual cash spent by each direct key across all ask levels. */
  directCashSpent: Record<string, number>;
  /** Actual physical units received by each direct key across all ask levels. */
  directUnitsBought: Record<string, number>;
  /** Aggregate cash-weighted fill rate for direct household/legacy orders. */
  directFillRate: number;
  /** Aggregate unit-weighted fill rate for retail restock orders. */
  retailFillRate: number;
  /** Combined fill rate across direct + retail demand. */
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
 *
 * Direct orders carry remaining cash across ask levels so buyer debits,
 * supplier revenue receipts, and physical quantities reconcile strictly
 * whether supplier asks sit above, equal to, or below `marketPrice`.
 */
export function clearWholesaleWithSuppliers(input: {
  good: StoreGood;
  marketPrice: number;
  suppliers: readonly WholesaleSupplier[];
  contracts: readonly SupplyContract[];
  /** Direct household + legacy wholesale units wanted at `marketPrice` (used when `directSpendWanted` is omitted). */
  directUnits?: Readonly<Record<string, number>>;
  /** Exact cash budgets wanted by direct buyers per `stateId|good`; preferred over `directUnits`. */
  directSpendWanted?: Readonly<Record<string, number>>;
  orders: readonly RestockOrder[];
  blocked?: (storeId: string) => boolean;
  /** How direct and retail orders share open-pool supply at the same ask (default: "pro_rata"). */
  openPoolPriority?: OpenPoolPriority;
}): WholesaleClearingResult {
  const blocked = input.blocked ?? (() => false);
  const priority: OpenPoolPriority = input.openPoolPriority ?? "pro_rata";
  const refPrice = Math.max(1e-9, input.marketPrice);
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

  // Tier 3: Open pool (cheapest ask to highest ask, carrying remaining cash across ask levels).
  const directCashWantedMap = new Map<string, number>();
  if (input.directSpendWanted) {
    for (const [k, cash] of Object.entries(input.directSpendWanted)) {
      directCashWantedMap.set(k, Math.max(0, cash));
    }
  } else {
    for (const [k, u] of Object.entries(input.directUnits ?? {})) {
      directCashWantedMap.set(k, Math.max(0, u) * refPrice);
    }
  }
  const directCashLeft = new Map<string, number>(directCashWantedMap);
  const directCashSpentMap = new Map<string, number>();
  const directUnitsBoughtMap = new Map<string, number>();
  const askLevels = [...new Set(suppliers.map((s) => s.askPrice))]
    .filter((a) => a > 0)
    .sort((a, b) => a - b);

  const allocateDirectToPool = (
    targetSuppliers: readonly WholesaleSupplier[],
    unitsToFill: number,
    ask: number
  ) => {
    const avail = targetSuppliers.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    const totalDirectUnitsNeed = [...directCashLeft.values()].reduce((n, c) => n + c / ask, 0);
    const sold = Math.min(avail, totalDirectUnitsNeed, Math.max(0, unitsToFill));
    if (!(sold > 0)) return;
    const buyRatio = sold / totalDirectUnitsNeed;
    const sellRatio = sold / avail;
    for (const [k, cashLeft] of directCashLeft) {
      if (!(cashLeft > 0)) continue;
      const gotUnits = (cashLeft / ask) * buyRatio;
      const spent = gotUnits * ask;
      directCashLeft.set(k, Math.max(0, cashLeft - spent));
      directCashSpentMap.set(k, (directCashSpentMap.get(k) ?? 0) + spent);
      directUnitsBoughtMap.set(k, (directUnitsBoughtMap.get(k) ?? 0) + gotUnits);
    }
    for (const s of targetSuppliers) {
      const rem = remainingSupply.get(s.id) ?? 0;
      const u = rem * sellRatio;
      if (!(u > 0)) continue;
      remainingSupply.set(s.id, Math.max(0, rem - u));
      const o = outcomes.get(s.id)!;
      o.directHouseholdUnits += u;
      o.revenue += u * ask;
    }
  };

  const allocateRetailToPool = (
    poolSuppliers: readonly WholesaleSupplier[],
    eligibleOrders: readonly RestockOrder[],
    unitsToFill: number,
    ask: number
  ) => {
    const poolAvail = poolSuppliers.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    const retailNeed = eligibleOrders.reduce((n, o) => n + (remainingOrder.get(o.storeId) ?? 0), 0);
    const sold = Math.min(poolAvail, retailNeed, Math.max(0, unitsToFill));
    if (!(sold > 0)) return;
    const buyRatio = sold / retailNeed;
    const sellRatio = sold / poolAvail;
    for (const order of eligibleOrders) {
      const need = remainingOrder.get(order.storeId) ?? 0;
      const got = need * buyRatio;
      if (!(got > 0)) continue;
      remainingOrder.set(order.storeId, Math.max(0, need - got));
      for (const s of poolSuppliers) {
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
    for (const s of poolSuppliers) {
      const rem = remainingSupply.get(s.id) ?? 0;
      const u = rem * sellRatio;
      if (!(u > 0)) continue;
      remainingSupply.set(s.id, Math.max(0, rem - u));
      const o = outcomes.get(s.id)!;
      o.openPoolUnits += u;
      o.revenue += u * ask;
    }
  };

  for (const ask of askLevels) {
    const allAtAsk = suppliers.filter(
      (s) => s.askPrice === ask && (remainingSupply.get(s.id) ?? 0) > 0
    );
    if (allAtAsk.length === 0) continue;

    const dtcOnlyAtAsk = allAtAsk.filter((s) => !s.sellToRetailPool);
    const poolAtAsk = allAtAsk.filter((s) => s.sellToRetailPool);
    const dtcAvail = dtcOnlyAtAsk.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    const poolAvail = poolAtAsk.reduce((n, s) => n + (remainingSupply.get(s.id) ?? 0), 0);
    const allAvail = dtcAvail + poolAvail;
    const eligibleOrders = orders.filter(
      (o) => (remainingOrder.get(o.storeId) ?? 0) > 0 && o.bidCeiling >= ask
    );
    const directNeedUnits = [...directCashLeft.values()].reduce((n, c) => n + c / ask, 0);
    const retailNeedUnits = eligibleOrders.reduce(
      (n, o) => n + (remainingOrder.get(o.storeId) ?? 0),
      0
    );

    if (priority === "direct_first") {
      allocateDirectToPool(allAtAsk, directNeedUnits, ask);
      allocateRetailToPool(poolAtAsk, eligibleOrders, retailNeedUnits, ask);
    } else if (priority === "retail_first") {
      allocateRetailToPool(poolAtAsk, eligibleOrders, retailNeedUnits, ask);
      allocateDirectToPool(allAtAsk, directNeedUnits, ask);
    } else {
      // Pro rata: in a glut, DTC-only suppliers get no priority over wholesale pool suppliers.
      // In a shortage, unused DTC-only supply fills direct buyers first and the shared pool splits pro rata.
      if (directNeedUnits + retailNeedUnits <= allAvail && retailNeedUnits <= poolAvail) {
        const directOnPoolNatural = allAvail > 0 ? directNeedUnits * (poolAvail / allAvail) : 0;
        const overflowToDtc = Math.max(0, directOnPoolNatural + retailNeedUnits - poolAvail);
        if (overflowToDtc <= 1e-12) {
          allocateDirectToPool(allAtAsk, directNeedUnits, ask);
          allocateRetailToPool(poolAtAsk, eligibleOrders, retailNeedUnits, ask);
        } else {
          const directOnDtc = Math.min(
            dtcAvail,
            directNeedUnits - directOnPoolNatural + overflowToDtc
          );
          const directOnPool = Math.max(0, directNeedUnits - directOnDtc);
          allocateDirectToPool(dtcOnlyAtAsk, directOnDtc, ask);
          allocateDirectToPool(poolAtAsk, directOnPool, ask);
          allocateRetailToPool(poolAtAsk, eligibleOrders, retailNeedUnits, ask);
        }
      } else {
        const directOnDtc = Math.min(dtcAvail, directNeedUnits);
        allocateDirectToPool(dtcOnlyAtAsk, directOnDtc, ask);
        const remDirectUnits = Math.max(0, directNeedUnits - directOnDtc);
        const sharedDemand = remDirectUnits + retailNeedUnits;
        if (poolAvail > 0 && sharedDemand > 0) {
          const sharedFill = Math.min(1, poolAvail / sharedDemand);
          const directTake = remDirectUnits * sharedFill;
          const retailTake = retailNeedUnits * sharedFill;
          allocateDirectToPool(poolAtAsk, directTake, ask);
          allocateRetailToPool(poolAtAsk, eligibleOrders, retailTake, ask);
        }
      }
    }
  }

  const directFill: Record<string, number> = {};
  const directCashSpent: Record<string, number> = {};
  const directUnitsBought: Record<string, number> = {};
  let directCashWantedSum = 0;
  let directCashSpentSum = 0;
  for (const [k, wantedCash] of directCashWantedMap) {
    const spent = directCashSpentMap.get(k) ?? 0;
    const boughtUnits = directUnitsBoughtMap.get(k) ?? 0;
    directCashSpent[k] = spent;
    directUnitsBought[k] = boughtUnits;
    directFill[k] = wantedCash > 0 ? Math.min(1, spent / wantedCash) : 1;
    directCashWantedSum += wantedCash;
    directCashSpentSum += spent;
  }
  const retailWantedSum = orders.reduce((n, o) => n + o.units, 0);
  const retailFilledSum = fills.reduce((n, f) => n + f.units, 0);
  const directFillRate =
    directCashWantedSum > 0 ? Math.min(1, directCashSpentSum / directCashWantedSum) : 1;
  const retailFillRate = retailWantedSum > 0 ? Math.min(1, retailFilledSum / retailWantedSum) : 1;
  const directWantedRefUnits = directCashWantedSum / refPrice;
  const directFilledRefUnits = directCashSpentSum / refPrice;
  const totalWanted = directWantedRefUnits + retailWantedSum;
  const marketFill =
    totalWanted > 0 ? Math.min(1, (directFilledRefUnits + retailFilledSum) / totalWanted) : 1;

  const supplierList = suppliers.map((s) => {
    const o = outcomes.get(s.id)!;
    o.soldUnits = o.captiveUnits + o.contractedUnits + o.openPoolUnits + o.directHouseholdUnits;
    o.unsoldUnits = Math.max(0, o.outputUnits - o.soldUnits);
    o.sellThrough = o.outputUnits > 0 ? Math.min(1, o.soldUnits / o.outputUnits) : 1;
    o.profit = o.revenue - o.productionCost;
    return o;
  });

  return {
    fills,
    directFill,
    directCashSpent,
    directUnitsBought,
    directFillRate,
    retailFillRate,
    marketFill,
    suppliers: supplierList,
  };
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
 * using the live before/after clearing profit and the counterparty's own volume
 * or supply-reliability metric (sell-through for suppliers, restock fill rate
 * for buyers). Acceptance reasons strictly match the measured benefit.
 */
export function evaluateNppContractOffer(input: {
  role: "supplier" | "buyer";
  beforeProfit: number;
  afterProfit: number;
  /** Supplier sell-through in [0, 1]; only evaluated when `role === "supplier"`. */
  beforeSellThrough?: number;
  afterSellThrough?: number;
  /** Buyer restock fill rate in [0, 1]; only evaluated when `role === "buyer"`. */
  beforeFillRate?: number;
  afterFillRate?: number;
  priceOffset: number;
}): NppContractDecision {
  const profitDelta = input.afterProfit - input.beforeProfit;
  const sellThroughBefore = input.beforeSellThrough ?? 1;
  const sellThroughAfter = input.afterSellThrough ?? 1;
  const fillBefore = input.beforeFillRate ?? 1;
  const fillAfter = input.afterFillRate ?? 1;
  const profitImproved = profitDelta > 1e-4;

  if (input.role === "supplier") {
    const sellThroughImproved = sellThroughAfter > sellThroughBefore + 0.02;
    const accepted = profitImproved || (profitDelta >= -1e-4 && sellThroughImproved);
    if (accepted) {
      const reason =
        profitImproved && sellThroughImproved
          ? "Raises factory profit and increases contracted sell-through."
          : profitImproved
            ? "Raises factory profit above the open wholesale pool."
            : "Stabilizes factory utilization by increasing contracted sell-through.";
      return { accepted: true, profitDelta, sellThroughBefore, sellThroughAfter, reason };
    }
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

  const reliabilityImproved = fillAfter > fillBefore + 0.02;
  const accepted = profitImproved || (profitDelta >= -1e-4 && reliabilityImproved);
  if (accepted) {
    const reason =
      profitImproved && reliabilityImproved
        ? "Improves retail profit and cuts restock shortages."
        : profitImproved
          ? "Improves retail profit through lower wholesale cost."
          : "Secures wholesale reliability by cutting restock shortages.";
    return {
      accepted: true,
      profitDelta,
      sellThroughBefore: fillBefore,
      sellThroughAfter: fillAfter,
      reason,
    };
  }

  const suggested = Math.max(-0.15, Math.round((input.priceOffset - 0.05) * 100) / 100);
  return {
    accepted: false,
    profitDelta,
    sellThroughBefore: fillBefore,
    sellThroughAfter: fillAfter,
    reason:
      profitDelta < -1e-4
        ? "Contract price cuts retail margin compared to buying from the open pool."
        : "No retail profit gain or supply-shortage improvement over the open wholesale pool.",
    suggestedPriceOffset: suggested,
  };
}
