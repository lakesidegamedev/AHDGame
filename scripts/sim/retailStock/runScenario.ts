/**
 * Runs a retail scenario turn by turn and records everything the viewer,
 * the CLI and the scenario tests read. Deterministic: same spec, same result.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { assortmentProfile } from "@/lib/stores/rules/stock/assortment";
import {
  channelRowReconciles,
  householdChannelLedger,
  type HouseholdChannelLedgerRow,
} from "@/lib/stores/rules/stock/channelLedger";
import { directPrice } from "@/lib/stores/rules/stock/choice";
import {
  clearWholesaleWithSuppliers,
  type SupplierTurnOutcome,
} from "@/lib/stores/rules/stock/contracts";
import {
  stepLogisticsMarket,
  summarizeRetailFreight,
  type LogisticsMarketState,
  type LogisticsMarketTurn,
  type RetailFreightSummary,
} from "@/lib/stores/rules/stock/logistics";
import { FEATURED_SHARE_DEFAULT, nppMarkup } from "@/lib/stores/rules/stock/pricing";
import {
  stockUnitsReconcile,
  stockValueReconciles,
  type StoreTurnLedger,
} from "@/lib/stores/rules/stock/stockLedger";
import {
  strategyRules,
  targetCoverForGood,
  variableCostPerUnit,
} from "@/lib/stores/rules/stock/strategies";
import {
  retailTransitionPhase,
  settleLegacyPassThroughSlice,
  splitBudgetsForTransition,
  transitionRestockFloors,
  type LegacyChannelSlice,
  type RetailTransitionPhase,
} from "@/lib/stores/rules/stock/transition";
import { receiveRestock, runShelfTurn } from "@/lib/stores/rules/stock/turn";
import {
  STORE_GOODS,
  type GoodMap,
  type RetailParams,
  type StockedStore,
  type StoreGood,
} from "@/lib/stores/rules/stock/types";
import {
  BASE_PARAMS,
  clearWholesale,
  INPUT_PRICES,
  normalUnits,
  type GoodValues,
  type ScenarioSpec,
  type StoreSpec,
} from "./world";

export interface StoreTurnRecord {
  storeId: string;
  ledger: StoreTurnLedger;
  /** Shelf price per carried good. */
  price: GoodMap<number>;
  /** Stock left after the turn's deliveries, in turns of expected sales. */
  coverTurns: GoodMap<number>;
  stockUnits: GoodMap<number>;
  unitsSold: GoodMap<number>;
  /** Home-state goodwill per good, 1 being full trust. */
  goodwill: GoodMap<number>;
  blanketMarkup: number;
  capacityUnits: number;
  restockOrdered: GoodMap<number>;
  restockFilled: GoodMap<number>;
}

export interface StateShareRow {
  stateId: string;
  good: StoreGood;
  budget: number;
  /** Money per stocked store, markup included. */
  byStore: Record<string, number>;
  /** Money spent through the retiring legacy pass-through slice during a phase-in. */
  legacyStore: number;
  direct: number;
  notBought: number;
}

export interface TurnRecord {
  turn: number;
  wholesale: GoodValues;
  directPrice: GoodValues;
  supplyFill: GoodValues;
  stores: StoreTurnRecord[];
  channels: HouseholdChannelLedgerRow[];
  shares: StateShareRow[];
  /** Units households received per state per good, stores plus legacy plus direct. */
  householdUnits: Record<string, GoodValues>;
  /** Average price households paid per unit received, per good, country-wide. */
  consumerPrice: GoodValues;
  /** Retail freight demand pulled from the logistics sector this turn. */
  freight: RetailFreightSummary;
  /** Present when the scenario runs a dynamic freight market. */
  logistics?: LogisticsMarketTurn;
  /** Present when the scenario runs a phased rollout from legacy retail. */
  transition?: RetailTransitionPhase;
  /** Present when the scenario models named producers and routed supply contracts. */
  suppliers?: SupplierTurnOutcome[];
  /** Total wholesale restock units ordered by all stores this turn. */
  totalRestockOrdered: number;
  reconciled: boolean;
  issues: string[];
}

export interface ScenarioResult {
  id: string;
  title: string;
  description: string;
  stateIds: string[];
  stateNames: Record<string, string>;
  stores: { id: string; name: string; strategyId: string; homeStateId: string }[];
  focus: ScenarioSpec["focus"];
  hasLogistics: boolean;
  hasTransition: boolean;
  hasSuppliers: boolean;
  supplierNames: Record<string, string>;
  records: TurnRecord[];
  summary: {
    cumulativeProfit: Record<string, number>;
    householdUnits: Record<string, GoodValues>;
    peakRetailFreight: number;
    peakFreightPrice: number;
    peakRestockOrder: number;
    reconciledTurns: number;
  };
}

function seedStore(spec: StoreSpec, wholesale: GoodValues, empty: boolean): StockedStore {
  const rules = strategyRules(spec.strategyId);
  const range = spec.range ?? [...STORE_GOODS];
  const perGood = (spec.capacityUnits * rules.throughputPerUnit * 0.6) / range.length;
  const shelves: StockedStore["shelves"] = {};
  const expectedSales: GoodMap<number> = {};
  const referenceWholesale: GoodMap<number> = {};
  const lastOrder: GoodMap<number> = {};
  for (const g of range) {
    const target = targetCoverForGood(
      { strategyId: spec.strategyId, targetCoverTurns: spec.targetCoverTurns },
      g
    );
    shelves[g] = { units: empty ? 0 : perGood * target, averageCost: empty ? 0 : wholesale[g] };
    expectedSales[g] = empty ? 0 : perGood;
    referenceWholesale[g] = wholesale[g];
    lastOrder[g] = empty ? 0 : perGood;
  }
  return {
    id: spec.id,
    ownerId: spec.ownerId,
    homeStateId: spec.homeStateId,
    strategyId: spec.strategyId,
    capacityUnits: spec.capacityUnits,
    range,
    pricing: { ...rules.defaultPricing, ...spec.pricing },
    targetCoverTurns: spec.targetCoverTurns,
    opportunisticBuying: spec.opportunisticBuying,
    serviceBonus: spec.serviceBonus,
    ownerDistinctSectorTypes: spec.ownerDistinctSectorTypes,
    shelves,
    expectedSales,
    referenceWholesale,
    lastOrder,
    memory: {},
  };
}

const goodValues = (fn: (g: StoreGood) => number): GoodValues => ({
  food: fn("food"),
  consumer_goods: fn("consumer_goods"),
  electronics: fn("electronics"),
});

export function runScenario(spec: ScenarioSpec): ScenarioResult {
  const params: RetailParams = {
    ...BASE_PARAMS,
    ...spec.params,
    friction: { ...BASE_PARAMS.friction, ...spec.params?.friction },
  };
  const startsInTransition = spec.transition != null;
  let stores = spec.stores.map((s) =>
    seedStore(s, spec.wholesale(0), startsInTransition || s.emptyStart === true)
  );
  const specById = new Map(spec.stores.map((s) => [s.id, s]));
  const records: TurnRecord[] = [];
  const cumulativeProfit: Record<string, number> = {};
  const totalUnits: Record<string, GoodValues> = {};
  for (const id of spec.stateIds) totalUnits[id] = goodValues(() => 0);
  let reconciledTurns = 0;
  let peakRetailFreight = 0;
  let peakFreightPrice = 1;
  let peakRestockOrder = 0;

  let logisticsState: LogisticsMarketState | undefined = spec.logistics
    ? { capacityUnits: spec.logistics.initialCapacity, price: spec.logistics.config.basePrice ?? 1 }
    : undefined;
  let priorFreightAvailability = 1;

  for (let turn = 0; turn < spec.turns; turn++) {
    const wholesale = spec.wholesale(turn);
    const budgets = spec.budgets(turn);
    const phase = spec.transition ? retailTransitionPhase(spec.transition, turn) : undefined;

    stores = stores.map((s) => {
      const own = specById.get(s.id);
      const leader = own?.lossLeader;
      const lossLeader =
        leader && turn >= leader.fromTurn
          ? {
              good: leader.good,
              markup: leader.markup,
              featuredShare: leader.featuredShare ?? FEATURED_SHARE_DEFAULT,
            }
          : undefined;
      return {
        ...s,
        pricing: { ...s.pricing, lossLeader },
        ownerDistinctSectorTypes: own?.ownerDistinctSectorTypes ?? s.ownerDistinctSectorTypes,
        capacityUnits:
          (own?.capacityUnits ?? s.capacityUnits) * (spec.capacityFactor?.(turn, s.id) ?? 1),
      };
    });

    const scriptAvailability = spec.inputAvailability(turn);
    const availability: Partial<Record<CommodityType, number>> = {
      ...scriptAvailability,
      ...(logisticsState != null
        ? {
            freight: Math.min(scriptAvailability.freight ?? 1, priorFreightAvailability),
          }
        : {}),
    };
    const inputPrices: Partial<Record<CommodityType, number>> = {
      ...INPUT_PRICES,
      ...(logisticsState != null ? { freight: logisticsState.price } : {}),
    };

    const { legacyBudgets, stockedBudgets } = phase
      ? splitBudgetsForTransition(budgets, phase.stockShare)
      : { legacyBudgets: {}, stockedBudgets: budgets };
    const legacySlice =
      phase && phase.legacyShare > 0
        ? settleLegacyPassThroughSlice({
            stores,
            stateIds: spec.stateIds,
            legacyBudgets,
            wholesale,
            legacyMarkup: phase.legacyMarkup,
          })
        : undefined;
    const restockFloorByStore =
      phase && phase.restockLeadShare > 0
        ? transitionRestockFloors({
            stores,
            stateIds: spec.stateIds,
            budgets,
            wholesale,
            restockLeadShare: phase.restockLeadShare,
          })
        : undefined;

    const shelfTurn = runShelfTurn({
      stores,
      stateIds: spec.stateIds,
      budgets: stockedBudgets,
      wholesale,
      inputPrices,
      inputAvailability: availability,
      params,
      ...(phase
        ? {
            transition: {
              idleFixedCostShare: phase.idleFixedCostShare,
              legacyMarkupByStore: legacySlice?.markupByStore,
              legacyUnitsByStore: legacySlice?.unitsByStore,
              legacyUsedCapacityByStore: legacySlice?.usedCapacityByStore,
              restockFloorByStore,
            },
          }
        : {}),
    });

    const freight = summarizeRetailFreight(shelfTurn.freightDemand);
    peakRetailFreight = Math.max(peakRetailFreight, freight.totalUnits);
    let logisticsTurn: LogisticsMarketTurn | undefined;
    if (spec.logistics && logisticsState) {
      logisticsTurn = stepLogisticsMarket({
        state: logisticsState,
        retailFreightUnits: freight.totalUnits,
        config: spec.logistics.config,
      });
      logisticsState = logisticsTurn.nextState;
      priorFreightAvailability = logisticsTurn.availability;
      peakFreightPrice = Math.max(peakFreightPrice, logisticsTurn.price);
    }

    const captive = new Map<string, number>();
    const normal = normalUnits(budgets);
    const supply = spec.supplyFactor(turn);
    const fills: { storeId: string; good: StoreGood; units: number; unitCost: number }[] = [];
    const directFill: Record<string, number> = {};
    const supplyFill = goodValues(() => 1);
    const supplierOutcomes: SupplierTurnOutcome[] = [];
    const turnSuppliers = spec.suppliers?.(turn);
    const turnContracts = spec.contracts?.(turn) ?? [];
    const legacyByKey = new Map<string, LegacyChannelSlice>();
    for (const l of legacySlice?.channels ?? []) legacyByKey.set(`${l.stateId}|${l.good}`, l);
    for (const good of STORE_GOODS) {
      captive.clear();
      for (const c of spec.captiveSupply?.(turn) ?? [])
        if (c.good === good) captive.set(c.ownerId, (captive.get(c.ownerId) ?? 0) + c.units);
      const directUnits: Record<string, number> = {};
      for (const c of shelfTurn.channels) {
        if (c.good !== good) continue;
        const key = `${c.stateId}|${good}`;
        const leg = legacyByKey.get(key);
        const legWanted = leg ? leg.storeWholesaleWanted + leg.directSpendWanted : 0;
        directUnits[key] = (c.directSpendWanted + legWanted) / wholesale[good];
      }
      const suppliersForGood = turnSuppliers?.filter((s) => s.good === good);
      if (suppliersForGood && suppliersForGood.length > 0) {
        const cleared = clearWholesaleWithSuppliers({
          good,
          marketPrice: wholesale[good],
          suppliers: suppliersForGood,
          contracts: turnContracts,
          directUnits,
          orders: shelfTurn.orders,
          blocked: (storeId) => spec.restockBlocked?.(turn, storeId) === true,
        });
        fills.push(...cleared.fills);
        Object.assign(directFill, cleared.directFill);
        supplyFill[good] = cleared.marketFill;
        supplierOutcomes.push(...cleared.suppliers);
      } else {
        const cleared = clearWholesale({
          good,
          price: wholesale[good],
          supplyUnits: normal[good] * supply[good],
          directUnits,
          orders: shelfTurn.orders,
          captive,
          blocked: (storeId) => spec.restockBlocked?.(turn, storeId) === true,
        });
        fills.push(...cleared.fills);
        Object.assign(directFill, cleared.directFill);
        supplyFill[good] = cleared.marketFill;
      }
    }

    let settledLegacyMarkupByStore: Record<string, number> | undefined;
    if (legacySlice) {
      settledLegacyMarkupByStore = {};
      for (const ch of legacySlice.channels) {
        const fill = directFill[`${ch.stateId}|${ch.good}`] ?? 1;
        for (const [storeId, m] of Object.entries(ch.markupByStore))
          settledLegacyMarkupByStore[storeId] =
            (settledLegacyMarkupByStore[storeId] ?? 0) + m * fill;
      }
    }
    const received = receiveRestock(shelfTurn, fills, settledLegacyMarkupByStore);

    const storeUnits: Record<string, number> = {};
    for (const s of shelfTurn.sales) {
      const key = `${s.stateId}|${s.good}`;
      storeUnits[key] = (storeUnits[key] ?? 0) + s.units;
    }
    const channels = householdChannelLedger({
      channels: shelfTurn.channels,
      storeUnits,
      directFill,
      wholesale,
      legacy: legacySlice?.channels,
    });

    const issues: string[] = [];
    for (const row of channels)
      if (!channelRowReconciles(row)) issues.push(`channel ${row.stateId}/${row.good} off`);
    for (const l of received.ledgers) {
      if (!stockValueReconciles(l)) issues.push(`stock value ${l.storeId} off`);
      if (!stockUnitsReconcile(l)) issues.push(`stock units ${l.storeId} off`);
    }
    if (issues.length === 0) reconciledTurns++;

    const householdUnits: Record<string, GoodValues> = {};
    let paid = goodValues(() => 0);
    let units = goodValues(() => 0);
    for (const id of spec.stateIds) householdUnits[id] = goodValues(() => 0);
    for (const row of channels) {
      const got = row.storeUnits + row.legacyStoreUnits + row.directUnits;
      householdUnits[row.stateId][row.good] += got;
      totalUnits[row.stateId][row.good] += got;
      paid = {
        ...paid,
        [row.good]: paid[row.good] + row.storeSpend + row.legacyStoreSpend + row.directSpend,
      };
      units = { ...units, [row.good]: units[row.good] + got };
    }

    const shares: StateShareRow[] = [];
    for (const c of channels) {
      const byStore: Record<string, number> = {};
      for (const s of shelfTurn.sales)
        if (s.stateId === c.stateId && s.good === c.good && s.revenue > 0)
          byStore[s.storeId] = (byStore[s.storeId] ?? 0) + s.revenue;
      shares.push({
        stateId: c.stateId,
        good: c.good,
        budget: c.budget,
        byStore,
        legacyStore: c.legacyStoreSpend,
        direct: c.directSpend,
        notBought: c.frictionKept + c.shortageKept,
      });
    }

    const fillsByStore = new Map<string, GoodMap<number>>();
    for (const f of fills) {
      const m = fillsByStore.get(f.storeId) ?? {};
      m[f.good] = (m[f.good] ?? 0) + f.units;
      fillsByStore.set(f.storeId, m);
    }
    const totalRestockOrdered = shelfTurn.orders.reduce((n, o) => n + o.units, 0);
    peakRestockOrder = Math.max(peakRestockOrder, totalRestockOrdered);

    const storeRecords: StoreTurnRecord[] = received.stores.map((store) => {
      const ledger = received.ledgers.find((l) => l.storeId === store.id);
      if (!ledger) throw new Error(`No ledger for ${store.id}`);
      cumulativeProfit[store.id] = (cumulativeProfit[store.id] ?? 0) + ledger.profit;
      const price: GoodMap<number> = {};
      for (const p of shelfTurn.prices) if (p.storeId === store.id) price[p.good] = p.price;
      const coverTurns: GoodMap<number> = {};
      const stockUnits: GoodMap<number> = {};
      const restockOrdered: GoodMap<number> = {};
      for (const g of store.range) {
        const held = store.shelves[g]?.units ?? 0;
        const expected = store.expectedSales[g] ?? 0;
        stockUnits[g] = held;
        coverTurns[g] = expected > 0 ? held / expected : 0;
      }
      for (const o of shelfTurn.orders)
        if (o.storeId === store.id) restockOrdered[o.good] = o.units;
      return {
        storeId: store.id,
        ledger,
        price,
        coverTurns,
        stockUnits,
        unitsSold: ledger.unitsSold,
        goodwill: { ...store.memory[store.homeStateId]?.goodwill },
        blanketMarkup: store.pricing.blanketMarkup,
        capacityUnits: store.capacityUnits,
        restockOrdered,
        restockFilled: fillsByStore.get(store.id) ?? {},
      };
    });

    records.push({
      turn,
      wholesale,
      directPrice: goodValues((g) => directPrice(wholesale[g], params.friction[g])),
      supplyFill,
      stores: storeRecords,
      channels,
      shares,
      householdUnits,
      consumerPrice: goodValues((g) => (units[g] > 0 ? paid[g] / units[g] : 0)),
      freight,
      ...(logisticsTurn ? { logistics: logisticsTurn } : {}),
      ...(phase ? { transition: phase } : {}),
      ...(supplierOutcomes.length > 0 ? { suppliers: supplierOutcomes } : {}),
      totalRestockOrdered,
      reconciled: issues.length === 0,
      issues,
    });

    stores = received.stores.map((store) => {
      if (!specById.get(store.id)?.nppPricing) return store;
      if (phase && phase.stockShare < 0.05) return store;
      const rules = strategyRules(store.strategyId);
      const reach = rules.reach === "country" ? spec.stateIds : [store.homeStateId];
      let served = 0;
      let routed = 0;
      for (const s of shelfTurn.sales) if (s.storeId === store.id) served += s.revenue;
      for (const id of reach) for (const g of store.range) routed += stockedBudgets[id]?.[g] ?? 0;
      const friction =
        store.range.reduce((n, g) => n + params.friction[g], 0) / Math.max(1, store.range.length);
      const meanWholesale =
        store.range.reduce((n, g) => n + wholesale[g], 0) / Math.max(1, store.range.length);
      const assortment = assortmentProfile(store.range.length);
      return {
        ...store,
        pricing: {
          ...store.pricing,
          blanketMarkup: nppMarkup({
            previous: store.pricing.blanketMarkup,
            share: routed > 0 ? served / routed : 0,
            elasticity: params.choiceElasticity * assortment.elasticityMultiplier,
            friction,
            variableCostRatio:
              (variableCostPerUnit(rules, inputPrices) + assortment.complexityCostPerUnit) /
              meanWholesale,
          }),
        },
      };
    });
  }

  const supplierNames: Record<string, string> = {};
  for (const s of spec.suppliers?.(0) ?? []) supplierNames[s.id] = s.name;
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    stateIds: spec.stateIds,
    stateNames: spec.stateNames,
    stores: spec.stores.map((s) => ({
      id: s.id,
      name: s.name,
      strategyId: s.strategyId,
      homeStateId: s.homeStateId,
    })),
    focus: spec.focus,
    hasLogistics: spec.logistics != null,
    hasTransition: spec.transition != null,
    hasSuppliers: Object.keys(supplierNames).length > 0,
    supplierNames,
    records,
    summary: {
      cumulativeProfit,
      householdUnits: totalUnits,
      peakRetailFreight,
      peakFreightPrice,
      peakRestockOrder,
      reconciledTurns,
    },
  };
}
