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
  directChoiceWeight,
  goodwillAfter,
  smoothTowards,
  storeChoiceWeight,
  tripAppeal,
  type ShelfChannel,
  type ShelfOffer,
  type ShelfSale,
} from "./choice";
import { conglomerateScopeEffect, type ConglomerateScopeOverrides } from "./conglomerateScope";
import { computeRetailShrinkageRate } from "@/lib/politicalEconomy/rules/retailPolicyBridge";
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

export interface RetailPolicyInputs {
  /** Fallback national sales/VAT decimal rate when a state id has no entry in salesTaxRateByState. */
  defaultSalesTaxRate?: number;
  /** Combined national + regional sales/VAT tax rate per state (decimal, e.g. 0.08 = 8%). */
  salesTaxRateByState?: Readonly<Record<string, number>>;
  /** Per-good excise tax decimal rate (e.g. 0.05 = 5%). */
  exciseRateByGood?: Readonly<Partial<Record<StoreGood, number>>>;
  /** Regional order.safety score (0..100) driving additive retail shrinkage/theft loss. */
  safetyScoreByState?: Readonly<Record<string, number>>;
  /** Competition-law parameterized conglomerate scope surcharge policy. */
  scopePolicy?: ConglomerateScopeOverrides;
}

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
  /** Optional political-economy policy wedges (taxes, safety shrinkage, antitrust scope). */
  policy?: RetailPolicyInputs;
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
  /** Throughput per store per good (total for planning, net of legacy for this turn's shelf cap). */
  const sellable = new Map<string, GoodMap<number>>();
  const stockBound = new Map<string, GoodMap<boolean>>();
  /** Non-promotional regular price and baseline appeal for empty-shelf restock recovery. */
  const regularPriceByStore = new Map<string, GoodMap<number>>();
  const baselineTripById = new Map<string, number>();

  for (const store of stores) {
    const rules = strategyRules(store.strategyId);
    const chain = chainScaleEffect(statesByOwner.get(store.ownerId)?.size ?? 1);
    const totalThroughput =
      Math.max(0, store.capacityUnits) *
      rules.throughputPerUnit *
      storeInputAvailability(rules, input.inputAvailability);
    // Reserve a single input-adjusted physical throughput limit across legacy + stocked channels.
    const legacyReserved = Math.min(
      totalThroughput,
      Math.max(0, input.transition?.legacyUnitsByStore?.[store.id] ?? 0)
    );
    const shelfThroughput = Math.max(0, totalThroughput - legacyReserved);
    const shares = throughputShares(store);
    const priceOf: GoodMap<number> = {};
    const regularPriceOf: GoodMap<number> = {};
    const sellableHeadlineOverWholesale: GoodMap<number> = {};
    const regularOverWholesale: GoodMap<number> = {};
    const sellableRate: GoodMap<number> = {};
    const boundByStock: GoodMap<boolean> = {};
    const sellableGoods: StoreGood[] = [];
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
      const regularPrice = shelfPrice({
        line: store.shelves[good],
        wholesale,
        pricing: { ...store.pricing, lossLeader: undefined },
        good,
        targetCoverTurns: targetCoverForGood(store, good),
        expectedSales: store.expectedSales[good] ?? 0,
      }).price;
      priceOf[good] = price;
      regularPriceOf[good] = regularPrice;
      regularOverWholesale[good] = regularPrice / wholesale;
      prices.push({
        storeId: store.id,
        good,
        price,
        headline,
        markup: averageMarkup(store.pricing, good),
      });
      const held = store.shelves[good]?.units ?? 0;
      const shelfRate = shelfThroughput * (shares[good] ?? 0);
      const planningRate = totalThroughput * (shares[good] ?? 0);
      sellableRate[good] = planningRate;
      boundByStock[good] = held < shelfRate;
      const avail = Math.min(held, shelfRate);
      available[good][store.id] = avail;
      if (avail > 1e-9) {
        sellableGoods.push(good);
        sellableHeadlineOverWholesale[good] = headline / wholesale;
      }
    }
    sellable.set(store.id, sellableRate);
    stockBound.set(store.id, boundByStock);
    regularPriceByStore.set(store.id, regularPriceOf);
    // Promotional traffic only counts goods actually sellable this turn (empty promos attract zero traffic).
    const tripNow =
      sellableGoods.length > 0
        ? tripAppeal({
            stocked: sellableGoods,
            priceOverWholesale: sellableHeadlineOverWholesale,
            priceElasticity: params.tripPriceElasticity,
          })
        : 0;
    const baselineTrip = tripAppeal({
      stocked: store.range,
      priceOverWholesale: regularOverWholesale,
      priceElasticity: params.tripPriceElasticity,
    });
    tripNowById.set(store.id, tripNow);
    baselineTripById.set(store.id, baselineTrip);
    const assortment = assortmentProfile(store.range.length);
    for (const stateId of reachableStates(store, rules, input.stateIds)) {
      const memory = store.memory[stateId];
      const perceived =
        sellableGoods.length === 0 ? 0 : params.loyalty && memory ? memory.tripAppeal : tripNow;
      const tripFactor = perceived > 0 ? perceived ** params.tripWeight : 0;
      const outside = stateId !== store.homeStateId;
      for (const good of store.range) {
        if (!((available[good][store.id] ?? 0) > 1e-9)) continue;
        const goodwill = params.loyalty ? (memory?.goodwill[good] ?? 1) : 1;
        const service =
          rules.service[good] *
          assortment.serviceMultiplier *
          chain.brandServiceMultiplier *
          (outside ? rules.outsideStateService : 1) *
          (store.serviceBonus ?? 1);
        const salesTax =
          input.policy?.salesTaxRateByState?.[stateId] ?? input.policy?.defaultSalesTaxRate ?? 0;
        const exciseTax = input.policy?.exciseRateByGood?.[good] ?? 0;
        const taxRate = Math.max(0, salesTax + exciseTax);
        offers.push({
          storeId: store.id,
          stateId,
          good,
          price: priceOf[good] ?? 0,
          appeal: service * goodwill * tripFactor,
          priceElasticity: params.choiceElasticity * assortment.elasticityMultiplier,
          ...(taxRate > 0 ? { taxRate } : {}),
        });
      }
    }
  }

  const sales: ShelfSale[] = [];
  const channels: RetailChannelRow[] = [];
  const unmetWantedByStoreStateGood = new Map<string, number>();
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

    // Measure non-promotional unmet demand for out-of-stock carried goods so empty stores can recover.
    const directW = directChoiceWeight(friction, params.choiceElasticity);
    const activeWeightByState = new Map<string, number>();
    for (const o of offers) {
      if (o.good !== good) continue;
      const w = storeChoiceWeight(
        o.appeal,
        o.price,
        input.wholesale[good],
        o.priceElasticity ?? params.choiceElasticity
      );
      if (w > 0) activeWeightByState.set(o.stateId, (activeWeightByState.get(o.stateId) ?? 0) + w);
    }
    for (const stateId of input.stateIds) {
      const budget = Math.max(0, budgets[stateId] ?? 0);
      if (!(budget > 0)) continue;
      const recoveryCandidates: { storeId: string; weight: number; price: number }[] = [];
      for (const store of stores) {
        if (!store.range.includes(good)) continue;
        if ((available[good][store.id] ?? 0) > 1e-9) continue;
        const rules = strategyRules(store.strategyId);
        if (rules.reach !== "country" && store.homeStateId !== stateId) continue;
        const regPrice = regularPriceByStore.get(store.id)?.[good] ?? 0;
        const baseTrip = baselineTripById.get(store.id) ?? 0;
        if (!(regPrice > 0) || !(baseTrip > 0)) continue;
        const chain = chainScaleEffect(statesByOwner.get(store.ownerId)?.size ?? 1);
        const assortment = assortmentProfile(store.range.length);
        const memory = store.memory[stateId];
        const goodwill = params.loyalty ? (memory?.goodwill[good] ?? 1) : 1;
        const outside = stateId !== store.homeStateId;
        const service =
          rules.service[good] *
          assortment.serviceMultiplier *
          chain.brandServiceMultiplier *
          (outside ? rules.outsideStateService : 1) *
          (store.serviceBonus ?? 1);
        const appeal = service * goodwill * baseTrip ** params.tripWeight;
        const w = storeChoiceWeight(
          appeal,
          regPrice,
          input.wholesale[good],
          params.choiceElasticity * assortment.elasticityMultiplier
        );
        if (w > 0) recoveryCandidates.push({ storeId: store.id, weight: w, price: regPrice });
      }
      if (recoveryCandidates.length === 0) continue;
      const denom =
        directW +
        (activeWeightByState.get(stateId) ?? 0) +
        recoveryCandidates.reduce((n, c) => n + c.weight, 0);
      if (!(denom > 0)) continue;
      for (const cand of recoveryCandidates) {
        const wanted = (budget * (cand.weight / denom)) / cand.price;
        if (wanted > 0) {
          unmetWantedByStoreStateGood.set(`${cand.storeId}|${stateId}|${good}`, wanted);
        }
      }
    }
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
    // Spoil every held shelf line (including discontinued goods still occupying space),
    // adding regional public-safety theft/shrinkage when safety telemetry is provided.
    const shrinkageRate = computeRetailShrinkageRate(
      input.policy?.safetyScoreByState?.[store.homeStateId]
    );
    for (const good of STORE_GOODS) {
      if (!((shelves[good]?.units ?? 0) > 0)) continue;
      const spoiled = spoil(
        shelves[good],
        RETAIL_SPOILAGE_PER_TURN[good] * rules.spoilageMultiplier * assortment.spoilageMultiplier +
          shrinkageRate
      );
      shelves[good] = spoiled.line;
      unitsSpoiled[good] = spoiled.spoiledUnits;
      writeOff += spoiled.writeOff;
    }

    const memory: Record<string, StateMemory> = {};
    const tripNow = tripNowById.get(store.id) ?? 0;
    const baselineTrip = baselineTripById.get(store.id) ?? 0;
    // When every shelf is empty, goodwill records the outage and trip appeal relaxes toward regular (non-promo) baseline.
    const memoryTargetTrip = tripNow > 0 ? tripNow : baselineTrip;
    for (const stateId of reachableStates(store, rules, input.stateIds)) {
      const previous = store.memory[stateId];
      const goodwill: GoodMap<number> = {};
      for (const good of store.range) {
        const row = own.find((s) => s.stateId === stateId && s.good === good);
        const unmet = unmetWantedByStoreStateGood.get(`${store.id}|${stateId}|${good}`) ?? 0;
        if (unmet > 0) {
          wantedByGood[good] = (wantedByGood[good] ?? 0) + unmet;
        }
        const totalWantedHere = (row?.wantedUnits ?? 0) + unmet;
        // Only empty shelves cost trust; a full store turning shoppers away at the till does not.
        const fill =
          totalWantedHere > 0 && stockBound.get(store.id)?.[good]
            ? (row?.units ?? 0) / totalWantedHere
            : 1;
        goodwill[good] = params.loyalty ? goodwillAfter(previous?.goodwill[good] ?? 1, fill) : 1;
      }
      memory[stateId] = {
        tripAppeal:
          params.loyalty && previous
            ? smoothTowards(previous.tripAppeal, memoryTargetTrip)
            : memoryTargetTrip,
        goodwill,
      };
    }

    const expectedSales: GoodMap<number> = {};
    const referenceWholesale: GoodMap<number> = {};
    const lastOrder: GoodMap<number> = {};
    const shares = throughputShares(store);
    const shelfSpaceTotal =
      Math.max(0, store.capacityUnits) * rules.throughputPerUnit * rules.shelfTurns;
    const discontinuedUnits = STORE_GOODS.reduce(
      (n, g) => (store.range.includes(g) ? n : n + (shelves[g]?.units ?? 0)),
      0
    );
    const availableShelfSpace = Math.max(0, shelfSpaceTotal - discontinuedUnits);
    const storeOrders: RestockOrder[] = [];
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
        shelfSpace: availableShelfSpace * (shares[good] ?? 0),
        wholesale,
        reference: referenceWholesale[good] ?? wholesale,
        opportunistic: store.opportunisticBuying === true,
      });
      if (units > 0) {
        storeOrders.push({
          storeId: store.id,
          ownerId: store.ownerId,
          good,
          units,
          bidCeiling: bidCeiling(referenceWholesale[good] ?? wholesale, params.friction[good]),
        });
      }
    }
    // Enforce total physical shelf storage across all held lines (carried + discontinued + downsizing).
    const totalHeld = STORE_GOODS.reduce((n, g) => n + (shelves[g]?.units ?? 0), 0);
    const totalHeadroom = Math.max(0, shelfSpaceTotal - totalHeld);
    const rawOrderSum = storeOrders.reduce((n, o) => n + o.units, 0);
    const spaceScale =
      rawOrderSum > totalHeadroom && rawOrderSum > 0 ? totalHeadroom / rawOrderSum : 1;
    for (const order of storeOrders) {
      const units = order.units * spaceScale;
      lastOrder[order.good] = units;
      if (units > 0) orders.push({ ...order, units });
    }
    for (const good of store.range) {
      if (lastOrder[good] == null) lastOrder[good] = 0;
    }

    const legacyMarkup = input.transition?.legacyMarkupByStore?.[store.id] ?? 0;
    const legacyUnits = input.transition?.legacyUnitsByStore?.[store.id] ?? 0;
    const legacyUsedCap = input.transition?.legacyUsedCapacityByStore?.[store.id] ?? 0;
    const shelfUsedCap = rules.throughputPerUnit > 0 ? soldTotal / rules.throughputPerUnit : 0;
    const scope = conglomerateScopeEffect(
      store.ownerDistinctSectorTypes ?? 2,
      input.policy?.scopePolicy
    );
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

export interface SettledLegacySettlement {
  markupByStore: Readonly<Record<string, number>>;
  unitsByStore: Readonly<Record<string, number>>;
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>;
  idleFixedCostShare?: number;
  scopePolicy?: ConglomerateScopeOverrides;
}

/** Puts the market's deliveries on the shelves and closes each store's ledger and delivered freight. */
export function receiveRestock(
  turn: Pick<RetailTurnResult, "stores" | "ledgers"> &
    Partial<Pick<RetailTurnResult, "sales" | "freightDemand">>,
  fills: readonly RestockFill[],
  /** Actual legacy settlement after wholesale clearing (markup-only map or full unit+cost resettling). */
  settledLegacy?: Readonly<Record<string, number>> | SettledLegacySettlement
): { stores: StockedStore[]; ledgers: StoreTurnLedger[]; freightDemand: StoreFreightDemand[] } {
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
  const statesByOwner = new Map<string, Set<string>>();
  for (const store of stores) {
    const set = statesByOwner.get(store.ownerId) ?? new Set<string>();
    set.add(store.homeStateId);
    statesByOwner.set(store.ownerId, set);
  }
  const soldOutsideByStore = new Map<string, number>();
  for (const s of turn.sales ?? []) {
    const st = storeById.get(s.storeId);
    if (st && s.stateId !== st.homeStateId) {
      soldOutsideByStore.set(s.storeId, (soldOutsideByStore.get(s.storeId) ?? 0) + s.units);
    }
  }
  const isFullLegacy =
    settledLegacy != null &&
    "markupByStore" in settledLegacy &&
    "unitsByStore" in settledLegacy &&
    "inputPrices" in settledLegacy;

  const freightDemand: StoreFreightDemand[] = [];
  const ledgers = turn.ledgers.map((ledger) => {
    const own = byStore.get(ledger.storeId) ?? [];
    const unitsBought: GoodMap<number> = {};
    let purchases = 0;
    for (const f of own) {
      if (!(f.units > 0)) continue;
      unitsBought[f.good] = (unitsBought[f.good] ?? 0) + f.units;
      purchases += f.units * f.unitCost;
    }
    const store = storeById.get(ledger.storeId);
    const closing = totals(store?.shelves ?? {});

    if (isFullLegacy && store) {
      const legacy = settledLegacy as SettledLegacySettlement;
      const legacyMarkupEarned = legacy.markupByStore[ledger.storeId] ?? 0;
      const actualLegacyUnits = Math.max(0, legacy.unitsByStore[ledger.storeId] ?? 0);
      const soldTotal = STORE_GOODS.reduce((n, g) => n + (ledger.unitsSold[g] ?? 0), 0);
      const soldOutside = soldOutsideByStore.get(ledger.storeId) ?? 0;
      const rules = strategyRules(store.strategyId);
      const chain = chainScaleEffect(statesByOwner.get(store.ownerId)?.size ?? 1);
      const assortment = assortmentProfile(store.range.length);
      const scope = conglomerateScopeEffect(
        store.ownerDistinctSectorTypes ?? 2,
        legacy.scopePolicy
      );
      const deliveredUnits = soldTotal + actualLegacyUnits;
      const usedCap = rules.throughputPerUnit > 0 ? deliveredUnits / rules.throughputPerUnit : 0;
      const running = storeRunningCosts({
        rules,
        capacityUnits: store.capacityUnits,
        unitsSold: deliveredUnits,
        unitsSoldOutsideHome: soldOutside,
        inputPrices: legacy.inputPrices,
        idleFixedCostShare: legacy.idleFixedCostShare,
        usedCapacityUnits: usedCap,
        complexityCostPerUnit: assortment.complexityCostPerUnit,
        fixedCostMultiplier: chain.fixedCostMultiplier,
        scopeCostMultiplier: scope.runningCostMultiplier,
      });
      const freight = storeFreightUnits({
        rules,
        unitsSold: deliveredUnits,
        unitsSoldOutsideHome: soldOutside,
      });
      freightDemand.push({
        storeId: store.id,
        homeStateId: store.homeStateId,
        strategyId: store.strategyId,
        ...freight,
      });
      return {
        ...ledger,
        legacyMarkupEarned,
        fixedRunningCost: running.fixed,
        variableRunningCost: running.variable,
        outsideFreightCost: running.outsideFreight,
        complexityCost: running.complexity,
        scopeAdjustment: running.scopeAdjustment,
        freightUnitsLocal: freight.localUnits,
        freightUnitsInterstate: freight.interstateUnits,
        profit:
          ledger.salesRevenue +
          legacyMarkupEarned -
          ledger.costOfGoodsSold -
          ledger.spoilageWriteOff -
          running.total,
        purchases,
        unitsBought,
        closingStockValue: closing.value,
        closingUnits: closing.units,
      };
    }

    const existingFreight = turn.freightDemand?.find((f) => f.storeId === ledger.storeId);
    if (existingFreight) {
      freightDemand.push(existingFreight);
    } else if (store) {
      freightDemand.push({
        storeId: store.id,
        homeStateId: store.homeStateId,
        strategyId: store.strategyId,
        localUnits: ledger.freightUnitsLocal,
        interstateUnits: ledger.freightUnitsInterstate,
        totalUnits: ledger.freightUnitsLocal + ledger.freightUnitsInterstate,
      });
    }

    const legacyMarkupEarned =
      settledLegacy != null
        ? ((settledLegacy as Readonly<Record<string, number>>)[ledger.storeId] ?? 0)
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
  return { stores, ledgers, freightDemand };
}
