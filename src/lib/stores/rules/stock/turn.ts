/**
 * One retail turn for one country, before the wholesale market clears:
 * price the shelves, let households choose, sell from stock, spoil, update
 * what households remember, and place restock orders. Deliveries from the
 * market land with `receiveRestock` and are on the shelf next turn.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { assortmentProfile } from "./assortment";
import { chainScaleEffect } from "./chainScale";
import {
  allocateShelfSales,
  goodwillAfter,
  smoothTowards,
  tripAppeal,
  type ShelfChannel,
  type ShelfOffer,
  type ShelfSale,
} from "./choice";
import { conglomerateScopeEffect } from "./conglomerateScope";
import { averageMarkup, shelfPrice } from "./pricing";
import {
  bidCeiling,
  REFERENCE_SMOOTHING,
  restockOrder,
  SALES_SMOOTHING,
  smooth,
} from "./replenishment";
import { receive, spoil, stockValue, take, type StoreTurnLedger } from "./stockLedger";
import {
  RETAIL_SPOILAGE_PER_TURN,
  storeFreightUnits,
  storeInputAvailability,
  storeRunningCosts,
  strategyRules,
  targetCoverForGood,
  type RetailStrategyRules,
} from "./strategies";
import {
  STORE_GOODS,
  type GoodMap,
  type RetailParams,
  type RetailStrategyId,
  type StateBudgets,
  type StateMemory,
  type StockedStore,
  type StoreGood,
} from "./types";

export interface RetailTurnInput {
  stores: readonly StockedStore[];
  /** Every state of the country; country-wide formats offer in all of them. */
  stateIds: readonly string[];
  /** Store-routed household budget per state per good (stocked-shelf slice during a phase-in). */
  budgets: StateBudgets;
  wholesale: Readonly<Record<StoreGood, number>>;
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>;
  inputAvailability: Readonly<Partial<Record<CommodityType, number>>>;
  params: RetailParams;
  /**
   * Optional phase-in adjustments: idle fixed cost share in [0, 1], legacy
   * pass-through markup and utilization per store, and a restock floor so
   * shelves build ahead of incoming demand without a day-one spike.
   */
  transition?: {
    idleFixedCostShare: number;
    legacyMarkupByStore?: Readonly<Record<string, number>>;
    legacyUnitsByStore?: Readonly<Record<string, number>>;
    legacyUsedCapacityByStore?: Readonly<Record<string, number>>;
    /** Minimum expected sales per store per good while shelves ramp up from empty. */
    restockFloorByStore?: Readonly<Record<string, GoodMap<number>>>;
  };
}

export interface StoreFreightDemand {
  storeId: string;
  homeStateId: string;
  strategyId: RetailStrategyId;
  localUnits: number;
  interstateUnits: number;
  totalUnits: number;
}

export interface ShelfPriceRow {
  storeId: string;
  good: StoreGood;
  /** Average price paid, featured items included. */
  price: number;
  /** The price shoppers notice; below `price` when the good is the loss leader. */
  headline: number;
  markup: number;
}

export interface RestockOrder {
  storeId: string;
  ownerId: string;
  good: StoreGood;
  units: number;
  /** Most the store pays per unit. */
  bidCeiling: number;
}

export interface RetailChannelRow extends ShelfChannel {
  /** Direct budget households spend if the market fills them. */
  directSpendWanted: number;
  /** Budget households keep because they cannot buy it without a store. */
  frictionKept: number;
}

export interface RetailTurnResult {
  stores: StockedStore[];
  prices: ShelfPriceRow[];
  sales: ShelfSale[];
  channels: RetailChannelRow[];
  orders: RestockOrder[];
  /** Physical freight units each store pulls from the logistics sector. */
  freightDemand: StoreFreightDemand[];
  /** Purchases are zero until `receiveRestock` adds the market's fills. */
  ledgers: StoreTurnLedger[];
}

export function reachableStates(
  store: StockedStore,
  rules: RetailStrategyRules,
  stateIds: readonly string[]
): string[] {
  return rules.reach === "country" ? [...stateIds].sort() : [store.homeStateId];
}

/** Throughput set aside per good, in proportion to what households want of each. */
function throughputShares(store: StockedStore): GoodMap<number> {
  const out: GoodMap<number> = {};
  const total = store.range.reduce((n, g) => n + Math.max(0, store.expectedSales[g] ?? 0), 0);
  for (const g of store.range)
    out[g] = total > 0 ? Math.max(0, store.expectedSales[g] ?? 0) / total : 1 / store.range.length;
  return out;
}

const totals = (lines: GoodMap<{ units: number; averageCost: number }>) => {
  let value = 0;
  const units: GoodMap<number> = {};
  for (const g of STORE_GOODS) {
    const line = lines[g];
    if (!line) continue;
    value += stockValue(line);
    units[g] = line.units;
  }
  return { value, units };
};

export function runShelfTurn(input: RetailTurnInput): RetailTurnResult {
  const { params } = input;
  const stores = [...input.stores].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const statesByOwner = new Map<string, Set<string>>();
  for (const store of stores) {
    const set = statesByOwner.get(store.ownerId) ?? new Set<string>();
    set.add(store.homeStateId);
    statesByOwner.set(store.ownerId, set);
  }
  const prices: ShelfPriceRow[] = [];
  const offers: ShelfOffer[] = [];
  const available: Record<StoreGood, Record<string, number>> = {
    food: {},
    consumer_goods: {},
    electronics: {},
  };
  const tripNowById = new Map<string, number>();
  /** Throughput per store per good, and whether stock rather than throughput is the limit. */
  const sellable = new Map<string, GoodMap<number>>();
  const stockBound = new Map<string, GoodMap<boolean>>();

  for (const store of stores) {
    const rules = strategyRules(store.strategyId);
    const chain = chainScaleEffect(statesByOwner.get(store.ownerId)?.size ?? 1);
    const throughput =
      Math.max(0, store.capacityUnits) *
      rules.throughputPerUnit *
      storeInputAvailability(rules, input.inputAvailability);
    const shares = throughputShares(store);
    const priceOf: GoodMap<number> = {};
    const priceOverWholesale: GoodMap<number> = {};
    const sellableRate: GoodMap<number> = {};
    const boundByStock: GoodMap<boolean> = {};
    for (const good of store.range) {
      const wholesale = input.wholesale[good];
      const { price, headline } = shelfPrice({
        line: store.shelves[good],
        wholesale,
        pricing: store.pricing,
        good,
        targetCoverTurns: targetCoverForGood(store, good),
        expectedSales: store.expectedSales[good] ?? 0,
      });
      priceOf[good] = price;
      priceOverWholesale[good] = headline / wholesale;
      prices.push({
        storeId: store.id,
        good,
        price,
        headline,
        markup: averageMarkup(store.pricing, good),
      });
      const held = store.shelves[good]?.units ?? 0;
      const rate = throughput * (shares[good] ?? 0);
      sellableRate[good] = rate;
      boundByStock[good] = held < rate;
      available[good][store.id] = Math.min(held, rate);
    }
    sellable.set(store.id, sellableRate);
    stockBound.set(store.id, boundByStock);
    const tripNow = tripAppeal({
      stocked: store.range,
      priceOverWholesale,
      priceElasticity: params.tripPriceElasticity,
    });
    tripNowById.set(store.id, tripNow);
    const assortment = assortmentProfile(store.range.length);
    for (const stateId of reachableStates(store, rules, input.stateIds)) {
      const memory = store.memory[stateId];
      const perceived = params.loyalty && memory ? memory.tripAppeal : tripNow;
      const tripFactor = perceived > 0 ? perceived ** params.tripWeight : 0;
      const outside = stateId !== store.homeStateId;
      for (const good of store.range) {
        const goodwill = params.loyalty ? (memory?.goodwill[good] ?? 1) : 1;
        const service =
          rules.service[good] *
          assortment.serviceMultiplier *
          chain.brandServiceMultiplier *
          (outside ? rules.outsideStateService : 1) *
          (store.serviceBonus ?? 1);
        offers.push({
          storeId: store.id,
          stateId,
          good,
          price: priceOf[good] ?? 0,
          appeal: service * goodwill * tripFactor,
          priceElasticity: params.choiceElasticity * assortment.elasticityMultiplier,
        });
      }
    }
  }

  const sales: ShelfSale[] = [];
  const channels: RetailChannelRow[] = [];
  for (const good of STORE_GOODS) {
    const budgets: Record<string, number> = {};
    for (const stateId of input.stateIds) budgets[stateId] = input.budgets[stateId]?.[good] ?? 0;
    const friction = params.friction[good];
    const result = allocateShelfSales({
      good,
      budgets,
      wholesale: input.wholesale[good],
      friction,
      elasticity: params.choiceElasticity,
      offers,
      available: available[good],
    });
    sales.push(...result.sales);
    for (const c of result.channels)
      channels.push({
        ...c,
        directSpendWanted: c.directBudget * (1 - friction),
        frictionKept: c.directBudget * friction,
      });
  }

  const salesByStore = new Map<string, ShelfSale[]>();
  for (const s of sales) {
    const list = salesByStore.get(s.storeId) ?? [];
    list.push(s);
    salesByStore.set(s.storeId, list);
  }

  const nextStores: StockedStore[] = [];
  const orders: RestockOrder[] = [];
  const freightDemand: StoreFreightDemand[] = [];
  const ledgers: StoreTurnLedger[] = [];
  for (const store of stores) {
    const rules = strategyRules(store.strategyId);
    const chain = chainScaleEffect(statesByOwner.get(store.ownerId)?.size ?? 1);
    const opening = totals(store.shelves);
    const own = salesByStore.get(store.id) ?? [];
    const shelves: GoodMap<{ units: number; averageCost: number }> = { ...store.shelves };
    const unitsSold: GoodMap<number> = {};
    const unitsSpoiled: GoodMap<number> = {};
    const wantedByGood: GoodMap<number> = {};
    let revenue = 0;
    let costOfGoods = 0;
    let soldTotal = 0;
    let soldOutside = 0;
    for (const s of own) {
      const taken = take(shelves[s.good], s.units);
      shelves[s.good] = taken.line;
      unitsSold[s.good] = (unitsSold[s.good] ?? 0) + taken.units;
      wantedByGood[s.good] = (wantedByGood[s.good] ?? 0) + s.wantedUnits;
      revenue += s.revenue;
      costOfGoods += taken.costOfGoods;
      soldTotal += taken.units;
      if (s.stateId !== store.homeStateId) soldOutside += taken.units;
    }
    const assortment = assortmentProfile(store.range.length);
    let writeOff = 0;
    for (const good of store.range) {
      const spoiled = spoil(
        shelves[good],
        RETAIL_SPOILAGE_PER_TURN[good] * rules.spoilageMultiplier * assortment.spoilageMultiplier
      );
      shelves[good] = spoiled.line;
      unitsSpoiled[good] = spoiled.spoiledUnits;
      writeOff += spoiled.writeOff;
    }

    const memory: Record<string, StateMemory> = {};
    const tripNow = tripNowById.get(store.id) ?? 0;
    for (const stateId of reachableStates(store, rules, input.stateIds)) {
      const previous = store.memory[stateId];
      const goodwill: GoodMap<number> = {};
      for (const good of store.range) {
        const row = own.find((s) => s.stateId === stateId && s.good === good);
        // Only empty shelves cost trust; a full store turning shoppers away at the till does not.
        const fill =
          row && row.wantedUnits > 0 && stockBound.get(store.id)?.[good]
            ? row.units / row.wantedUnits
            : 1;
        goodwill[good] = params.loyalty ? goodwillAfter(previous?.goodwill[good] ?? 1, fill) : 1;
      }
      memory[stateId] = {
        tripAppeal:
          params.loyalty && previous ? smoothTowards(previous.tripAppeal, tripNow) : tripNow,
        goodwill,
      };
    }

    const expectedSales: GoodMap<number> = {};
    const referenceWholesale: GoodMap<number> = {};
    const lastOrder: GoodMap<number> = {};
    const shares = throughputShares(store);
    const shelfSpaceTotal =
      Math.max(0, store.capacityUnits) * rules.throughputPerUnit * rules.shelfTurns;
    for (const good of store.range) {
      const wholesale = input.wholesale[good];
      expectedSales[good] = smooth(
        store.expectedSales[good],
        wantedByGood[good] ?? 0,
        SALES_SMOOTHING
      );
      referenceWholesale[good] = smooth(
        store.referenceWholesale[good],
        wholesale,
        REFERENCE_SMOOTHING
      );
      const restockFloor = input.transition?.restockFloorByStore?.[store.id]?.[good] ?? 0;
      const plannedSales = Math.max(expectedSales[good] ?? 0, restockFloor);
      const units = restockOrder({
        expectedSales: Math.min(plannedSales, sellable.get(store.id)?.[good] ?? 0),
        targetCoverTurns: targetCoverForGood(store, good),
        onHand: shelves[good]?.units ?? 0,
        lastOrder: store.lastOrder[good] ?? 0,
        shelfSpace: shelfSpaceTotal * (shares[good] ?? 0),
        wholesale,
        reference: referenceWholesale[good] ?? wholesale,
        opportunistic: store.opportunisticBuying === true,
      });
      lastOrder[good] = units;
      if (units > 0)
        orders.push({
          storeId: store.id,
          ownerId: store.ownerId,
          good,
          units,
          bidCeiling: bidCeiling(referenceWholesale[good] ?? wholesale, params.friction[good]),
        });
    }

    const legacyMarkup = input.transition?.legacyMarkupByStore?.[store.id] ?? 0;
    const legacyUnits = input.transition?.legacyUnitsByStore?.[store.id] ?? 0;
    const legacyUsedCap = input.transition?.legacyUsedCapacityByStore?.[store.id] ?? 0;
    const shelfUsedCap = rules.throughputPerUnit > 0 ? soldTotal / rules.throughputPerUnit : 0;
    const scope = conglomerateScopeEffect(store.ownerDistinctSectorTypes ?? 2);
    const running = storeRunningCosts({
      rules,
      capacityUnits: store.capacityUnits,
      unitsSold: soldTotal + legacyUnits,
      unitsSoldOutsideHome: soldOutside,
      inputPrices: input.inputPrices,
      idleFixedCostShare: input.transition?.idleFixedCostShare,
      usedCapacityUnits: shelfUsedCap + legacyUsedCap,
      complexityCostPerUnit: assortment.complexityCostPerUnit,
      fixedCostMultiplier: chain.fixedCostMultiplier,
      scopeCostMultiplier: scope.runningCostMultiplier,
    });
    const freight = storeFreightUnits({
      rules,
      unitsSold: soldTotal + legacyUnits,
      unitsSoldOutsideHome: soldOutside,
    });
    freightDemand.push({
      storeId: store.id,
      homeStateId: store.homeStateId,
      strategyId: store.strategyId,
      ...freight,
    });
    const closing = totals(shelves);
    ledgers.push({
      storeId: store.id,
      salesRevenue: revenue,
      legacyMarkupEarned: legacyMarkup,
      costOfGoodsSold: costOfGoods,
      spoilageWriteOff: writeOff,
      fixedRunningCost: running.fixed,
      variableRunningCost: running.variable,
      outsideFreightCost: running.outsideFreight,
      complexityCost: running.complexity,
      scopeAdjustment: running.scopeAdjustment,
      freightUnitsLocal: freight.localUnits,
      freightUnitsInterstate: freight.interstateUnits,
      profit: revenue + legacyMarkup - costOfGoods - writeOff - running.total,
      openingStockValue: opening.value,
      purchases: 0,
      closingStockValue: closing.value,
      unitsSold,
      unitsSpoiled,
      unitsBought: {},
      openingUnits: opening.units,
      closingUnits: closing.units,
    });
    nextStores.push({
      ...store,
      shelves,
      expectedSales,
      referenceWholesale,
      lastOrder,
      memory,
    });
  }

  return { stores: nextStores, prices, sales, channels, orders, freightDemand, ledgers };
}

export interface RestockFill {
  storeId: string;
  good: StoreGood;
  units: number;
  unitCost: number;
}

/** Puts the market's deliveries on the shelves and closes each store's ledger. */
export function receiveRestock(
  turn: Pick<RetailTurnResult, "stores" | "ledgers">,
  fills: readonly RestockFill[],
  /** Actual legacy pass-through markup settled after wholesale clearing, when a phase-in is active. */
  settledLegacyMarkupByStore?: Readonly<Record<string, number>>
): { stores: StockedStore[]; ledgers: StoreTurnLedger[] } {
  const byStore = new Map<string, RestockFill[]>();
  for (const f of fills) {
    const list = byStore.get(f.storeId) ?? [];
    list.push(f);
    byStore.set(f.storeId, list);
  }
  const stores = turn.stores.map((store) => {
    const own = byStore.get(store.id);
    if (!own) return store;
    const shelves = { ...store.shelves };
    for (const f of own) shelves[f.good] = receive(shelves[f.good], f.units, f.unitCost);
    return { ...store, shelves };
  });
  const storeById = new Map(stores.map((s) => [s.id, s]));
  const ledgers = turn.ledgers.map((ledger) => {
    const own = byStore.get(ledger.storeId) ?? [];
    const unitsBought: GoodMap<number> = {};
    let purchases = 0;
    for (const f of own) {
      if (!(f.units > 0)) continue;
      unitsBought[f.good] = (unitsBought[f.good] ?? 0) + f.units;
      purchases += f.units * f.unitCost;
    }
    const closing = totals(storeById.get(ledger.storeId)?.shelves ?? {});
    const legacyMarkupEarned =
      settledLegacyMarkupByStore != null
        ? (settledLegacyMarkupByStore[ledger.storeId] ?? 0)
        : ledger.legacyMarkupEarned;
    const legacyDelta = legacyMarkupEarned - ledger.legacyMarkupEarned;
    return {
      ...ledger,
      legacyMarkupEarned,
      profit: ledger.profit + legacyDelta,
      purchases,
      unitsBought,
      closingStockValue: closing.value,
      closingUnits: closing.units,
    };
  });
  return { stores, ledgers };
}
