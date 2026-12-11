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
  storeInputAvailability,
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
  /** Restock units cut before wholesale clearing because the owner hit its financing cap. */
  missedRestockUnits: GoodMap<number>;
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
  /** Separate channel fill rates for direct household/legacy orders vs retail restock orders. */
  directSupplyFill: GoodValues;
  retailSupplyFill: GoodValues;
  stores: StoreTurnRecord[];
  channels: HouseholdChannelLedgerRow[];
  shares: StateShareRow[];
  /** Units households received per state per good, stores plus legacy plus direct. */
  householdUnits: Record<string, GoodValues>;
  /** Average price households paid per unit received, per good, country-wide. */
  consumerPrice: GoodValues;
  /** Delivered retail freight demand settled against actual filled sales. */
  freight: RetailFreightSummary;
  /** Pre-clearing requested freight before unfilled legacy orders are trimmed. */
  requestedFreight: RetailFreightSummary;
  /** End-of-turn owner cash balances (tracking operating cash flow less purchases). */
  cashByOwner: Record<string, number>;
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
    /** Whether restock orders were constrained by owner cash + credit limits. */
    financingConstrained: boolean;
    /** Maximum negative cash drawdown observed per owner (0 when cash never dipped negative). */
    peakCashShortfallByOwner: Record<string, number>;
    /** Cumulative restock units skipped per store due to financing limits. */
    totalMissedRestockByStore: Record<string, number>;
    reconciledTurns: number;
  };
}

function seedStore(
  spec: StoreSpec,
  wholesale: GoodValues,
  empty: boolean,
  startingCapacityFactor = 1
): StockedStore {
  const rules = strategyRules(spec.strategyId);
  const range = spec.range ?? [...STORE_GOODS];
  const effectiveCapacity = Math.max(0, spec.capacityUnits * startingCapacityFactor);
  const storageLimit = effectiveCapacity * rules.throughputPerUnit * rules.shelfTurns;
  const perGood = (effectiveCapacity * rules.throughputPerUnit * 0.6) / range.length;
  const shelves: StockedStore["shelves"] = {};
  const expectedSales: GoodMap<number> = {};
  const referenceWholesale: GoodMap<number> = {};
  const lastOrder: GoodMap<number> = {};
  const rawUnits: GoodMap<number> = {};
  let rawTotal = 0;
  for (const g of range) {
    const target = targetCoverForGood(
      { strategyId: spec.strategyId, targetCoverTurns: spec.targetCoverTurns },
      g
    );
    const u = empty ? 0 : perGood * target;
    rawUnits[g] = u;
    rawTotal += u;
  }
  const storageScale = rawTotal > storageLimit && rawTotal > 0 ? storageLimit / rawTotal : 1;
  for (const g of range) {
    const u = (rawUnits[g] ?? 0) * storageScale;
    shelves[g] = { units: u, averageCost: empty ? 0 : wholesale[g] };
    expectedSales[g] = empty ? 0 : perGood * storageScale;
    referenceWholesale[g] = wholesale[g];
    lastOrder[g] = empty ? 0 : perGood * storageScale;
  }
  return {
    id: spec.id,
    ownerId: spec.ownerId,
    homeStateId: spec.homeStateId,
    strategyId: spec.strategyId,
    capacityUnits: effectiveCapacity,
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
    seedStore(
      s,
      spec.wholesale(0),
      startsInTransition || s.emptyStart === true,
      spec.capacityFactor?.(0, s.id) ?? 1
    )
  );
  const specById = new Map(spec.stores.map((s) => [s.id, s]));
  const records: TurnRecord[] = [];
  const cumulativeProfit: Record<string, number> = {};
  const totalUnits: Record<string, GoodValues> = {};
  for (const id of spec.stateIds) totalUnits[id] = goodValues(() => 0);
  const financingConstrained = spec.financing != null;
  const cashByOwner: Record<string, number> = {};
  const peakCashShortfallByOwner: Record<string, number> = {};
  const totalMissedRestockByStore: Record<string, number> = {};
  for (const s of spec.stores) {
    if (!(s.ownerId in cashByOwner)) {
      cashByOwner[s.ownerId] = spec.financing?.openingCashByOwner?.[s.ownerId] ?? 0;
      peakCashShortfallByOwner[s.ownerId] = Math.max(0, -cashByOwner[s.ownerId]);
    }
    totalMissedRestockByStore[s.id] = 0;
  }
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
            inputAvailability: availability,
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

    const requestedFreight = summarizeRetailFreight(shelfTurn.freightDemand);

    // Optional owner financing gate: reserve available cash + credit across each owner's restock orders.
    const missedRestockByStore = new Map<string, GoodMap<number>>();
    let effectiveOrders = shelfTurn.orders;
    if (financingConstrained) {
      const prePurchaseOpCashByOwner = new Map<string, number>();
      for (const l of shelfTurn.ledgers) {
        const ownerId = specById.get(l.storeId)?.ownerId;
        if (!ownerId) continue;
        const runningCost =
          l.fixedRunningCost +
          l.variableRunningCost +
          l.outsideFreightCost +
          l.complexityCost +
          l.scopeAdjustment;
        const opCash = l.salesRevenue - runningCost;
        prePurchaseOpCashByOwner.set(
          ownerId,
          (prePurchaseOpCashByOwner.get(ownerId) ?? 0) + opCash
        );
      }
      const orderCostByOwner = new Map<string, number>();
      for (const o of shelfTurn.orders) {
        const unitCostEst = Math.max(wholesale[o.good], o.bidCeiling);
        orderCostByOwner.set(
          o.ownerId,
          (orderCostByOwner.get(o.ownerId) ?? 0) + o.units * unitCostEst
        );
      }
      const scaleByOwner = new Map<string, number>();
      for (const [ownerId, wantCost] of orderCostByOwner) {
        const credit = Math.max(0, spec.financing?.creditLimitByOwner?.[ownerId] ?? 0);
        const availCash =
          (cashByOwner[ownerId] ?? 0) + (prePurchaseOpCashByOwner.get(ownerId) ?? 0) + credit;
        const budgetForOrders = Math.max(0, availCash);
        scaleByOwner.set(
          ownerId,
          wantCost > budgetForOrders && wantCost > 0 ? budgetForOrders / wantCost : 1
        );
      }
      effectiveOrders = [];
      for (const o of shelfTurn.orders) {
        const sc = scaleByOwner.get(o.ownerId) ?? 1;
        const fundedUnits = o.units * sc;
        const missed = o.units - fundedUnits;
        if (missed > 1e-9) {
          const m = missedRestockByStore.get(o.storeId) ?? {};
          m[o.good] = (m[o.good] ?? 0) + missed;
          missedRestockByStore.set(o.storeId, m);
          totalMissedRestockByStore[o.storeId] =
            (totalMissedRestockByStore[o.storeId] ?? 0) + missed;
        }
        if (fundedUnits > 1e-9) effectiveOrders.push({ ...o, units: fundedUnits });
      }
    }

    const captive = new Map<string, number>();
    const normal = normalUnits(budgets);
    const supply = spec.supplyFactor(turn);
    const fills: { storeId: string; good: StoreGood; units: number; unitCost: number }[] = [];
    const directFill: Record<string, number> = {};
    const directCashSpent: Record<string, number> = {};
    const directUnitsBought: Record<string, number> = {};
    const supplyFill = goodValues(() => 1);
    const directSupplyFill = goodValues(() => 1);
    const retailSupplyFill = goodValues(() => 1);
    const supplierOutcomes: SupplierTurnOutcome[] = [];
    const turnSuppliers = spec.suppliers?.(turn);
    const turnContracts = spec.contracts?.(turn) ?? [];
    const legacyByKey = new Map<string, LegacyChannelSlice>();
    for (const l of legacySlice?.channels ?? []) legacyByKey.set(`${l.stateId}|${l.good}`, l);
    let hasNamedSuppliersThisTurn = false;
    for (const good of STORE_GOODS) {
      captive.clear();
      for (const c of spec.captiveSupply?.(turn) ?? [])
        if (c.good === good) captive.set(c.ownerId, (captive.get(c.ownerId) ?? 0) + c.units);
      const directSpendWanted: Record<string, number> = {};
      const directUnits: Record<string, number> = {};
      for (const c of shelfTurn.channels) {
        if (c.good !== good) continue;
        const key = `${c.stateId}|${good}`;
        const leg = legacyByKey.get(key);
        const legWanted = leg ? leg.storeWholesaleWanted + leg.directSpendWanted : 0;
        const cashWanted = c.directSpendWanted + legWanted;
        directSpendWanted[key] = cashWanted;
        directUnits[key] = cashWanted / wholesale[good];
      }
      const suppliersForGood = turnSuppliers?.filter((s) => s.good === good);
      if (suppliersForGood && suppliersForGood.length > 0) {
        hasNamedSuppliersThisTurn = true;
        const cleared = clearWholesaleWithSuppliers({
          good,
          marketPrice: wholesale[good],
          suppliers: suppliersForGood,
          contracts: turnContracts,
          directSpendWanted,
          orders: effectiveOrders,
          blocked: (storeId) => spec.restockBlocked?.(turn, storeId) === true,
          openPoolPriority: spec.openPoolPriority,
        });
        fills.push(...cleared.fills);
        Object.assign(directFill, cleared.directFill);
        Object.assign(directCashSpent, cleared.directCashSpent);
        Object.assign(directUnitsBought, cleared.directUnitsBought);
        supplyFill[good] = cleared.marketFill;
        directSupplyFill[good] = cleared.directFillRate;
        retailSupplyFill[good] = cleared.retailFillRate;
        supplierOutcomes.push(...cleared.suppliers);
      } else {
        const cleared = clearWholesale({
          good,
          price: wholesale[good],
          supplyUnits: normal[good] * supply[good],
          directUnits,
          orders: effectiveOrders,
          captive,
          blocked: (storeId) => spec.restockBlocked?.(turn, storeId) === true,
          openPoolPriority: spec.openPoolPriority,
        });
        fills.push(...cleared.fills);
        Object.assign(directFill, cleared.directFill);
        supplyFill[good] = cleared.marketFill;
        directSupplyFill[good] = cleared.directFillRate;
        retailSupplyFill[good] = cleared.retailFillRate;
      }
    }

    let settledLegacy:
      | {
          markupByStore: Record<string, number>;
          unitsByStore: Record<string, number>;
          inputPrices: Partial<Record<CommodityType, number>>;
          idleFixedCostShare: number;
        }
      | undefined;
    if (legacySlice && phase) {
      const markupByStore: Record<string, number> = {};
      const unitsByStore: Record<string, number> = {};
      for (const ch of legacySlice.channels) {
        const fill = directFill[`${ch.stateId}|${ch.good}`] ?? 1;
        for (const [storeId, m] of Object.entries(ch.markupByStore))
          markupByStore[storeId] = (markupByStore[storeId] ?? 0) + m * fill;
        for (const [storeId, u] of Object.entries(ch.unitsByStore))
          unitsByStore[storeId] = (unitsByStore[storeId] ?? 0) + u * fill;
      }
      settledLegacy = {
        markupByStore,
        unitsByStore,
        inputPrices,
        idleFixedCostShare: phase.idleFixedCostShare,
      };
    }
    const received = receiveRestock(shelfTurn, fills, settledLegacy);

    // Delivered freight settles against actual filled units (shelf sales + filled legacy units).
    const freight = summarizeRetailFreight(received.freightDemand);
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

    // Update owner cash balances strictly by actual operating cash flow minus wholesale purchases.
    for (const l of received.ledgers) {
      const ownerId = specById.get(l.storeId)?.ownerId;
      if (!ownerId) continue;
      const runningTotal =
        l.fixedRunningCost +
        l.variableRunningCost +
        l.outsideFreightCost +
        l.complexityCost +
        l.scopeAdjustment;
      const cashDelta = l.salesRevenue + l.legacyMarkupEarned - runningTotal - l.purchases;
      cashByOwner[ownerId] = (cashByOwner[ownerId] ?? 0) + cashDelta;
      peakCashShortfallByOwner[ownerId] = Math.max(
        peakCashShortfallByOwner[ownerId] ?? 0,
        -cashByOwner[ownerId]
      );
    }

    const storeUnits: Record<string, number> = {};
    for (const s of shelfTurn.sales) {
      const key = `${s.stateId}|${s.good}`;
      storeUnits[key] = (storeUnits[key] ?? 0) + s.units;
    }
    const channels = householdChannelLedger({
      channels: shelfTurn.channels,
      storeUnits,
      directFill,
      ...(hasNamedSuppliersThisTurn ? { directCashSpent, directUnitsBought } : {}),
      wholesale,
      legacy: legacySlice?.channels,
    });

    const issues: string[] = [];
    for (const row of channels)
      if (!channelRowReconciles(row)) issues.push(`channel ${row.stateId}/${row.good} off`);
    for (const l of received.ledgers) {
      if (!stockValueReconciles(l)) issues.push(`stock value ${l.storeId} off`);
      if (!stockUnitsReconcile(l)) issues.push(`stock units ${l.storeId} off`);
      const st = received.stores.find((x) => x.id === l.storeId);
      if (st) {
        const rules = strategyRules(st.strategyId);
        const maxThroughput =
          Math.max(0, st.capacityUnits) *
          rules.throughputPerUnit *
          storeInputAvailability(rules, availability);
        const shelfSold = STORE_GOODS.reduce((n, g) => n + (l.unitsSold[g] ?? 0), 0);
        const legSold = settledLegacy?.unitsByStore[l.storeId] ?? 0;
        if (shelfSold + legSold > maxThroughput + 1e-4 * Math.max(1, maxThroughput)) {
          issues.push(
            `throughput cap exceeded ${l.storeId}: ${(shelfSold + legSold).toFixed(2)} > ${maxThroughput.toFixed(2)}`
          );
        }
        if (turn === 0) {
          const storageCap =
            Math.max(0, st.capacityUnits) * rules.throughputPerUnit * rules.shelfTurns;
          const openUnits = STORE_GOODS.reduce((n, g) => n + (l.openingUnits[g] ?? 0), 0);
          if (openUnits > storageCap + 1e-4 * Math.max(1, storageCap)) {
            issues.push(
              `initial storage cap exceeded ${l.storeId}: ${openUnits.toFixed(2)} > ${storageCap.toFixed(2)}`
            );
          }
        }
      }
    }
    if (supplierOutcomes.length > 0) {
      const goodsWithSuppliers = new Set(supplierOutcomes.map((s) => s.good));
      for (const good of goodsWithSuppliers) {
        const supRev = supplierOutcomes
          .filter((s) => s.good === good)
          .reduce((n, s) => n + s.revenue, 0);
        const supUnits = supplierOutcomes
          .filter((s) => s.good === good)
          .reduce((n, s) => n + s.soldUnits, 0);
        const retailBuyCash = fills
          .filter((f) => f.good === good)
          .reduce((n, f) => n + f.units * f.unitCost, 0);
        const retailBuyUnits = fills
          .filter((f) => f.good === good)
          .reduce((n, f) => n + f.units, 0);
        let directBuyCash = 0;
        let directBuyUnits = 0;
        for (const ch of channels) {
          if (ch.good !== good) continue;
          const leg = legacyByKey.get(`${ch.stateId}|${good}`);
          const legMarkupPaid =
            leg && leg.storeWholesaleWanted + leg.storeMarkupWanted > 0
              ? ch.legacyStoreSpend *
                (leg.storeMarkupWanted / (leg.storeWholesaleWanted + leg.storeMarkupWanted))
              : 0;
          directBuyCash += ch.directSpend + (ch.legacyStoreSpend - legMarkupPaid);
          directBuyUnits += ch.directUnits + ch.legacyStoreUnits;
        }
        const buyerCash = retailBuyCash + directBuyCash;
        const buyerUnits = retailBuyUnits + directBuyUnits;
        if (Math.abs(supRev - buyerCash) > 1e-4 * Math.max(1, supRev, buyerCash)) {
          issues.push(
            `counterparty cash ${good} off: supplier ${supRev.toFixed(4)} vs buyer ${buyerCash.toFixed(4)}`
          );
        }
        if (Math.abs(supUnits - buyerUnits) > 1e-4 * Math.max(1, supUnits, buyerUnits)) {
          issues.push(
            `counterparty units ${good} off: supplier ${supUnits.toFixed(4)} vs buyer ${buyerUnits.toFixed(4)}`
          );
        }
      }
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
    const totalRestockOrdered = effectiveOrders.reduce((n, o) => n + o.units, 0);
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
      for (const o of effectiveOrders) if (o.storeId === store.id) restockOrdered[o.good] = o.units;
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
        missedRestockUnits: missedRestockByStore.get(store.id) ?? {},
      };
    });

    records.push({
      turn,
      wholesale,
      directPrice: goodValues((g) => directPrice(wholesale[g], params.friction[g])),
      supplyFill,
      directSupplyFill,
      retailSupplyFill,
      stores: storeRecords,
      channels,
      shares,
      householdUnits,
      consumerPrice: goodValues((g) => (units[g] > 0 ? paid[g] / units[g] : 0)),
      freight,
      requestedFreight,
      cashByOwner: { ...cashByOwner },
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
      financingConstrained,
      peakCashShortfallByOwner,
      totalMissedRestockByStore,
      reconciledTurns,
    },
  };
}
