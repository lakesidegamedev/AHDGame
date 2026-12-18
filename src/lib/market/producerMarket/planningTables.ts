import { recipeCostShares } from "./makeDoRules";
import { dampProducerPlanningStep, tightenProducerPlanningOscillation } from "./rules/planningStep";
import { producerPlanningSiteChange, type ProducerPlanningSiteChange } from "./planningRules";
import type { ProducerInputReservation, ProductionPlan } from "./productionPlan";
import type { ProducerOffer, PurchaseOrder } from "./rules";
import { storeCoverage, storeRoutedShare } from "@/lib/stores/rules/storeRules";
import { laneKeyOf } from "./laneKey";
import type { StoreCoverageRow } from "./storeSalesRules";
import type { ProducerEconomyInput } from "./productionTypes";

export function buildOutputOfferTemplates(
  plans: readonly ProductionPlan[],
  offers: readonly ProducerOffer[],
  externalOfferCount: number
): Array<{ planId: string; unitsPerOutput: number; stock: number; posted: ProducerOffer }> {
  const templates: Array<{
    planId: string;
    unitsPerOutput: number;
    stock: number;
    posted: ProducerOffer;
  }> = [];
  for (const p of plans) {
    const stockByLane = new Map<string, Map<string, number>>();
    for (const item of p.outputStock) {
      let books = stockByLane.get(item.commodity);
      if (!books) stockByLane.set(item.commodity, (books = new Map()));
      books.set(item.book, (books.get(item.book) ?? 0) + item.units);
    }
    for (const output of p.outputs) {
      const stock = stockByLane.get(output.commodity)?.get(output.book) ?? 0;
      templates.push({
        planId: p.id,
        unitsPerOutput: output.unitsPerOutput,
        stock,
        posted: offers[externalOfferCount + templates.length],
      });
    }
  }
  return templates;
}

function compareTrialKeys(
  priorityDifference: number,
  supplierDifference: number,
  left: string,
  right: string
): number {
  return priorityDifference || supplierDifference || (left < right ? -1 : left > right ? 1 : 0);
}

export function compareTrialOrders(a: PurchaseOrder, b: PurchaseOrder): number {
  return compareTrialKeys(
    (b.priority ?? 0) - (a.priority ?? 0),
    Number(!!b.supplierOfferId) - Number(!!a.supplierOfferId),
    a.id,
    b.id
  );
}

/** Read the three sort keys once per input. The sorted positions still
 * refer to the original recipe and reservation slots throughout planning. */
export function sortedInputOrderIndices(inputs: readonly PurchaseOrder[]): number[] {
  const length = inputs.length;
  if (length <= 1) return length === 0 ? [] : [0];
  const indices: number[] = new Array(length);
  const ids: string[] = new Array(length);
  const priority = new Float64Array(length);
  const supplier = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const order = inputs[i];
    indices[i] = i;
    ids[i] = order.id;
    priority[i] = order.priority ?? 0;
    supplier[i] = order.supplierOfferId ? 1 : 0;
  }
  return indices.sort((a, b) =>
    compareTrialKeys(priority[b] - priority[a], supplier[b] - supplier[a], ids[a], ids[b])
  );
}

/** Sort trial orders using pre-extracted keys to avoid repeated property reads in O(N log N). */
export function sortTrialOrders(orders: readonly PurchaseOrder[]): PurchaseOrder[] {
  const length = orders.length;
  if (length <= 1) return orders.slice();
  const indices = new Array<number>(length);
  const ids = new Array<string>(length);
  const priority = new Float64Array(length);
  const supplier = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const order = orders[i];
    indices[i] = i;
    ids[i] = order.id;
    priority[i] = order.priority ?? 0;
    supplier[i] = order.supplierOfferId ? 1 : 0;
  }
  indices.sort((a, b) =>
    compareTrialKeys(priority[b] - priority[a], supplier[b] - supplier[a], ids[a], ids[b])
  );
  const sorted = new Array<PurchaseOrder>(length);
  for (let i = 0; i < length; i++) sorted[i] = orders[indices[i]];
  return sorted;
}

export function mergeTrialOrders(
  buyers: readonly PurchaseOrder[],
  inputs: readonly PurchaseOrder[],
  compare: (a: PurchaseOrder, b: PurchaseOrder) => number,
  routing?: {
    sortedIndices: readonly number[];
    prepared: readonly PurchaseOrder[];
    filtered?: ReadonlyMap<string, PurchaseOrder>;
    excludedBuyers?: ReadonlySet<string>;
    positions?: Int32Array;
  }
): PurchaseOrder[] {
  const combined: PurchaseOrder[] = new Array(buyers.length + inputs.length);
  let bi = 0;
  let write = 0;
  // Plant inputs stay in recipe order. Read the sorted slots directly so
  // routing and the buyer merge need only one pass and one output array.
  for (let ii = 0; ii < inputs.length; ii++) {
    const index = routing ? routing.sortedIndices[ii] : ii;
    const order = inputs[index];
    if (routing) {
      if (routing.excludedBuyers?.has(order.accountId)) continue;
      const meta = routing.filtered ? routing.filtered.get(order.id) : routing.prepared[index];
      // Unchanged input groups already use the routed seed objects.
      if (meta && meta !== order) {
        if (meta.eligibleOfferIds !== order.eligibleOfferIds)
          order.eligibleOfferIds = meta.eligibleOfferIds;
        if (meta.fallbackOfferIds !== undefined) order.fallbackOfferIds = meta.fallbackOfferIds;
        if (meta.homeCountryFirst) order.homeCountryFirst = true;
      }
    }
    while (bi < buyers.length && compare(buyers[bi], order) <= 0) combined[write++] = buyers[bi++];
    if (routing?.positions) routing.positions[index] = write;
    combined[write++] = order;
  }
  while (bi < buyers.length) combined[write++] = buyers[bi++];
  if (write < combined.length) combined.length = write;
  return combined;
}

export function planningBuyers(orders: PurchaseOrder[]): PurchaseOrder[] {
  return orders.some((order) => order.wholeUnits)
    ? orders.map((order) => (order.wholeUnits ? { ...order, wholeUnits: undefined } : order))
    : orders;
}

export function indexSpilloverDemand(
  orders: readonly PurchaseOrder[],
  householdIds: ReadonlySet<string>,
  laneKey: (commodity: string, book: string) => string
) {
  const maxHouseholdBid = new Map<string, number>();
  const householdOrderIds = new Set<string>();
  for (const order of orders) {
    if (!householdIds.has(order.accountId)) continue;
    householdOrderIds.add(order.id);
    if (order.demandStep && order.demandStep > 0) continue;
    const lane = laneKey(order.commodity, order.book);
    maxHouseholdBid.set(lane, Math.max(maxHouseholdBid.get(lane) ?? 0, order.maximumUnitPrice));
  }
  return { maxHouseholdBid, householdOrderIds };
}

export function storeResaleRunUnits(input: {
  plans: readonly ProductionPlan[];
  storeSites: readonly { storeId: string; stateId: string; capacityValue: number }[];
  storeCapacityByState: ReadonlyMap<string, number>;
  orders: readonly PurchaseOrder[];
  costOf?: (id: string) => number | undefined;
}): Map<string, number> {
  const out = new Map<string, number>();
  if (!input.costOf || input.storeSites.length === 0) return out;
  const routedByState = new Map<string, number>();
  for (const order of input.orders)
    if (order.storeRouted && order.stateId)
      routedByState.set(
        order.stateId,
        (routedByState.get(order.stateId) ?? 0) + Math.max(0, input.costOf(order.id) ?? 0)
      );
  const storeSiteById = new Map(input.storeSites.map((site) => [site.storeId, site]));
  for (const p of input.plans) {
    const site = storeSiteById.get(p.id);
    const stateCapacity = site ? (input.storeCapacityByState.get(site.stateId) ?? 0) : 0;
    if (!site || !p.store || !(p.store.resaleValuePerRunUnit > 0) || !(stateCapacity > 0)) continue;
    const resold = ((routedByState.get(site.stateId) ?? 0) * site.capacityValue) / stateCapacity;
    out.set(p.id, resold / p.store.resaleValuePerRunUnit);
  }
  return out;
}

export interface PlanningInputRow {
  unitsPerOutput: number;
  maximumUnitPrice: number;
  stock: number;
  orderIds: string[];
  /** The public order is first. Reservation i belongs to orderIds[i + 1], even after sorting the market. */
  reserved?: { reservation: ProducerInputReservation; baseReservedOrder: PurchaseOrder }[];
  orderIndexData: Int32Array;
  orderIndexOffset: number;
  orderIndexLength: number;
  minor: boolean;
  inputShare: number;
}

export function buildPlanningTables(input: {
  plans: readonly ProductionPlan[];
  plannedById: Map<string, number>;
  physicalMaximum: ReadonlyMap<string, number>;
  buildOrderIdsForInput: (id: string, commodity: string) => string[];
  /** Transfer the fresh templates from this same ordered set of plans. */
  planningRows?: {
    plans: readonly ProductionPlan[];
    rows: PlanningInputRow[][];
    orderCount: number;
  };
  inputOrderRows?: readonly {
    planId: string;
    commodity: string;
    stock: number;
    orderIds: string[];
  }[];
  consumerOrders: readonly PurchaseOrder[];
  storeSites: readonly { storeId: string; stateId: string; capacityValue: number }[];
  storeCapacityByState: ReadonlyMap<string, number>;
}) {
  const { plans, plannedById, physicalMaximum, buildOrderIdsForInput } = input;
  const planned = new Float64Array(plans.length);
  const origPlan = new Float64Array(plans.length);
  const refUnitVal = new Float64Array(plans.length);
  // Templates arrive in plan and recipe order. Only index partial or
  // reordered input supplied by other callers.
  const rows = input.inputOrderRows;
  let nextRow = 0;
  let byRecipe: Map<string, NonNullable<typeof rows>[number]> | undefined;
  const cachedInput = (planId: string, commodity: string) => {
    if (!rows) return undefined;
    const row = rows[nextRow++];
    if (row?.planId === planId && row.commodity === commodity) return row;
    byRecipe ??= new Map(rows.map((r) => [`${r.planId.length}:${r.planId}${r.commodity}`, r]));
    return byRecipe.get(`${planId.length}:${planId}${commodity}`);
  };
  const prepared = input.planningRows?.plans === plans ? input.planningRows : undefined;
  let totalOrderIndices = prepared?.orderCount ?? 0;
  const empty = new Int32Array(0);
  const planPlanningInputs = plans.map((p, pi) => {
    let stockByCommodity: Map<string, number> | undefined;
    refUnitVal[pi] = p.outputs.reduce(
      (sum, output) => sum + output.unitsPerOutput * output.referenceUnitPrice,
      0
    );
    const start = plannedById.get(p.id)!;
    origPlan[pi] = start > 0 ? start : physicalMaximum.get(p.id)!;
    planned[pi] = origPlan[pi];
    if (!(start > 0)) plannedById.set(p.id, planned[pi]);
    if (prepared) return prepared.rows[pi];
    const costs = recipeCostShares(p.inputs, (recipe) => recipe.maximumUnitPrice);
    return p.inputs.map((recipe, index): PlanningInputRow => {
      const cached = cachedInput(p.id, recipe.commodity);
      if (!cached && !stockByCommodity) {
        stockByCommodity = new Map();
        for (const item of p.inputStock)
          stockByCommodity.set(
            item.commodity,
            (stockByCommodity.get(item.commodity) ?? 0) + item.units
          );
      }
      const orderIds = cached?.orderIds ?? buildOrderIdsForInput(p.id, recipe.commodity);
      const orderIndexOffset = totalOrderIndices;
      totalOrderIndices += orderIds.length;
      return {
        unitsPerOutput: recipe.unitsPerOutput,
        maximumUnitPrice: recipe.maximumUnitPrice,
        stock: cached?.stock ?? stockByCommodity?.get(recipe.commodity) ?? 0,
        orderIds,
        orderIndexData: empty,
        orderIndexOffset,
        orderIndexLength: orderIds.length,
        minor: costs.minor[index],
        inputShare: costs.shares[index],
      };
    });
  });
  // Closing and patching need every recipe in its original position. Only
  // positive requirements participate in make-do and its cost weights.
  const orderIndexData = new Int32Array(totalOrderIndices).fill(-1);
  const planningInputs = planPlanningInputs.map((rows) => {
    let allUsed = true;
    for (const row of rows) {
      row.orderIndexData = orderIndexData;
      if (!(row.unitsPerOutput > 0)) allUsed = false;
    }
    return allUsed ? rows : rows.filter((row) => row.unitsPerOutput > 0);
  });
  const stateIndex = new Map<string, number>();
  const stateOf = (id: string) => {
    let index = stateIndex.get(id);
    if (index === undefined) {
      index = stateIndex.size;
      stateIndex.set(id, index);
    }
    return index;
  };
  const routedOrderIds: string[] = [];
  const routedStateList: number[] = [];
  for (let i = 0; i < input.consumerOrders.length; i++) {
    const order = input.consumerOrders[i];
    if (order.storeRouted && order.stateId) {
      routedOrderIds.push(order.id);
      routedStateList.push(stateOf(order.stateId));
    }
  }
  const routedStateIndices = Int32Array.from(routedStateList);
  const routedOrderIndices = new Int32Array(routedOrderIds.length).fill(-1);
  const storeStateIndices = new Int32Array(plans.length).fill(-1);
  const storeCapacityValue = new Float64Array(plans.length);
  const stateCapacityValue = new Float64Array(plans.length);
  const resaleValuePerRunUnit = new Float64Array(plans.length);
  const storeSiteById = new Map<string, (typeof input.storeSites)[number]>();
  for (let i = 0; i < input.storeSites.length; i++) {
    const site = input.storeSites[i];
    storeSiteById.set(site.storeId, site);
  }
  for (let pi = 0; pi < plans.length; pi++) {
    const p = plans[pi];
    const site = storeSiteById.get(p.id);
    const stateCapacity = site ? (input.storeCapacityByState.get(site.stateId) ?? 0) : 0;
    if (!site || !p.store || !(p.store.resaleValuePerRunUnit > 0) || !(stateCapacity > 0)) continue;
    storeStateIndices[pi] = stateOf(site.stateId);
    storeCapacityValue[pi] = site.capacityValue;
    stateCapacityValue[pi] = stateCapacity;
    resaleValuePerRunUnit[pi] = p.store.resaleValuePerRunUnit;
  }
  const resolveOrderIndices = (
    orderIndex: (id: string) => number | undefined,
    merged?: readonly Pick<PurchaseOrder, "id">[]
  ) => {
    for (let pi = 0; pi < planPlanningInputs.length; pi++) {
      const rows = planPlanningInputs[pi];
      for (let ri = 0; ri < rows.length; ri++) {
        const row = rows[ri];
        const ids = row.orderIds;
        const baseOffset = row.orderIndexOffset;
        for (let i = 0; i < ids.length; i++) {
          const slot = baseOffset + i;
          const id = ids[i];
          if (merged && merged[orderIndexData[slot]]?.id === id) continue;
          orderIndexData[slot] = orderIndex(id) ?? -1;
        }
      }
    }
    for (let i = 0; i < routedOrderIds.length; i++)
      routedOrderIndices[i] = orderIndex(routedOrderIds[i]) ?? -1;
  };
  return {
    planned,
    origPlan,
    refUnitVal,
    orderIndexData,
    planPlanningInputs,
    planningInputs,
    routedOrderIds,
    routedOrderIndices,
    routedStateIndices,
    stateCount: stateIndex.size,
    storeStateIndices,
    storeCapacityValue,
    stateCapacityValue,
    resaleValuePerRunUnit,
    resolveOrderIndices,
  };
}

export function updatePlanningPlan(
  tables: ReturnType<typeof buildPlanningTables>,
  pi: number,
  planId: string,
  target: number,
  previousDeltas: Float64Array,
  reversalCount: Uint8Array,
  oscillationBound: Float64Array,
  siteChanges: ProducerPlanningSiteChange[]
): number {
  const previous = tables.planned[pi];
  const previousDelta = previousDeltas[pi];
  const oscillation = tightenProducerPlanningOscillation(
    target - previous,
    previousDelta,
    reversalCount[pi],
    oscillationBound[pi]
  );
  if (oscillation) {
    reversalCount[pi] = oscillation.reversalCount;
    oscillationBound[pi] = oscillation.oscillationBound;
  }
  const damped = dampProducerPlanningStep(
    previous,
    target,
    previousDelta,
    reversalCount[pi],
    oscillationBound[pi]
  );
  const next = damped < tables.origPlan[pi] * 1e-9 ? 0 : damped;
  const siteChange = producerPlanningSiteChange(planId, previous, next, tables.refUnitVal[pi]);
  if (siteChange) siteChanges.push(siteChange);
  const planned = Math.max(0, Math.min(tables.origPlan[pi], next));
  previousDeltas[pi] = planned - previous;
  tables.planned[pi] = planned;
  return planned;
}

export function createPlanningSiteCache(tables: ReturnType<typeof buildPlanningTables>) {
  const orderIndexData = tables.orderIndexData;
  const planningInputs = tables.planningInputs;
  const deliveries = new Float64Array(orderIndexData.length).fill(NaN);
  const previousPlans = new Float64Array(tables.planned.length);
  const previousResale = new Float64Array(tables.planned.length);
  const stable = new Uint8Array(tables.planned.length);
  return {
    unchanged(
      pi: number,
      plan: number,
      resale: number | undefined,
      deliveredOf: (id: string, index: number) => number | undefined,
      delivered?: Readonly<Float64Array>
    ) {
      const nextResale = resale ?? NaN;
      let same =
        stable[pi] !== 0 &&
        Object.is(previousPlans[pi], plan) &&
        Object.is(previousResale[pi], nextResale);
      previousPlans[pi] = plan;
      previousResale[pi] = nextResale;
      const inputs = planningInputs[pi];
      if (delivered) {
        for (let ri = 0; ri < inputs.length; ri++) {
          const row = inputs[ri];
          const start = row.orderIndexOffset;
          const end = start + row.orderIndexLength;
          for (let offset = start; offset < end; offset++) {
            const value = delivered[orderIndexData[offset]] ?? NaN;
            if (!Object.is(deliveries[offset], value)) same = false;
            deliveries[offset] = value;
          }
        }
      } else {
        for (let ri = 0; ri < inputs.length; ri++) {
          const row = inputs[ri];
          const start = row.orderIndexOffset;
          const len = row.orderIndexLength;
          for (let i = 0; i < len; i++) {
            const offset = start + i;
            const value = deliveredOf(row.orderIds[i], orderIndexData[offset]) ?? NaN;
            if (!Object.is(deliveries[offset], value)) same = false;
            deliveries[offset] = value;
          }
        }
      }
      stable[pi] = same ? 1 : 0;
      return same;
    },
    markStable(pi: number) {
      stable[pi] = 1;
    },
  };
}

export function planningMakeDoOutput(
  plan: number,
  previous: number,
  inputs: readonly PlanningInputRow[],
  deliveredOf: (id: string, index: number) => number | undefined,
  delivered?: Readonly<Float64Array>
): number {
  if (!(plan > 0)) return 0;
  if (inputs.length === 0) return plan;
  let cut = 0;
  for (let ri = 0; ri < inputs.length; ri++) {
    const row = inputs[ri];
    if (row.minor) continue;
    let have = row.stock;
    const len = row.orderIndexLength;
    const baseOffset = row.orderIndexOffset;
    const orderIndexData = row.orderIndexData;
    if (delivered) {
      for (let oi = 0; oi < len; oi++) {
        have += delivered[orderIndexData[baseOffset + oi]] ?? 0;
      }
    } else {
      for (let oi = 0; oi < len; oi++) {
        const index = orderIndexData[baseOffset + oi];
        have += deliveredOf(row.orderIds[oi], index) ?? 0;
      }
    }
    const need = previous * row.unitsPerOutput;
    const fill = need > 0 ? Math.min(1, have / need) : previous > 0 ? 1 : 0;
    const boundedFill = Number.isFinite(fill) ? Math.max(0, Math.min(1, fill)) : 0;
    cut += row.inputShare * (1 - boundedFill);
  }
  return plan * Math.max(0, 1 - Math.min(1, cut));
}

export function planningStoreResale(
  tables: ReturnType<typeof buildPlanningTables>,
  costOf: ((id: string, index: number) => number | undefined) | undefined,
  costs: Float64Array,
  costAt?: (index: number) => number
): void {
  costs.fill(0);
  if (costAt) {
    const { routedOrderIndices, routedStateIndices } = tables;
    for (let i = 0; i < routedOrderIndices.length; i++) {
      const index = routedOrderIndices[i];
      if (index >= 0) costs[routedStateIndices[i]] += Math.max(0, costAt(index));
    }
    return;
  }
  if (costOf)
    for (let i = 0; i < tables.routedOrderIds.length; i++)
      costs[tables.routedStateIndices[i]] += Math.max(
        0,
        costOf(tables.routedOrderIds[i], tables.routedOrderIndices[i]) ?? 0
      );
}

export function buildStoreCoverageLookups(
  storeMarkup: number | undefined,
  plans: readonly ProductionPlan[],
  households: readonly NonNullable<ProducerEconomyInput["households"]>[number][],
  clearingPriceByLane: ProducerEconomyInput["clearingPriceByLane"],
  householdBudgetCash: (household: { accountId: string; spendFraction: number }) => number
) {
  const storeRunUnitsByState = new Map<string, number>();
  const storeCapacityByState = new Map<string, number>();
  const storeSites: {
    storeId: string;
    accountId: string;
    stateId: string;
    capacityValue: number;
  }[] = [];
  const storeCoverageByState: Record<string, StoreCoverageRow> = {};
  if (storeMarkup == null) return { storeSites, storeCoverageByState, storeCapacityByState };
  for (const p of plans) {
    if (!p.store || !p.stateId) continue;
    const capacityValue =
      p.capacityUnits * p.activeFraction * p.outputMultiplier * p.store.resaleValuePerRunUnit;
    if (!(capacityValue > 0)) continue;
    storeSites.push({ storeId: p.id, accountId: p.accountId, stateId: p.stateId, capacityValue });
    storeRunUnitsByState.set(
      p.stateId,
      (storeRunUnitsByState.get(p.stateId) ?? 0) +
        p.capacityUnits * p.activeFraction * p.outputMultiplier
    );
    storeCapacityByState.set(p.stateId, (storeCapacityByState.get(p.stateId) ?? 0) + capacityValue);
  }
  const routedDemand = new Map<string, number>();
  for (let hi = 0; hi < households.length; hi++) {
    const household = households[hi];
    if (!household.stateId) continue;
    let total = 0;
    let routedWeight = 0;
    const products = household.products;
    for (let pi = 0; pi < products.length; pi++) {
      const pr = products[pi];
      const w = Math.max(0, pr.weight);
      total += w;
      if (!(w > 0)) continue;
      const share = storeRoutedShare(pr.commodity);
      if (share === 0) continue;
      const clearing = clearingPriceByLane?.[laneKeyOf(pr.commodity, pr.book)];
      const spent =
        clearing != null && clearing > 0 && pr.maximumUnitPrice > 0
          ? Math.min(1, clearing / pr.maximumUnitPrice)
          : 1;
      routedWeight += w * share * spent;
    }
    if (!(total > 0)) continue;
    routedDemand.set(
      household.stateId,
      (routedDemand.get(household.stateId) ?? 0) +
        householdBudgetCash(household) * household.spendFraction * (routedWeight / total)
    );
  }
  for (const [stateId, routedDemandValue] of routedDemand) {
    const capacityValue = storeCapacityByState.get(stateId) ?? 0;
    storeCoverageByState[stateId] = {
      capacityValue,
      runUnits: storeRunUnitsByState.get(stateId) ?? 0,
      routedDemandValue,
      coverage: storeCoverage(capacityValue, routedDemandValue),
    };
  }
  return { storeSites, storeCoverageByState, storeCapacityByState };
}
