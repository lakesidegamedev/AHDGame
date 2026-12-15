import { MINOR_INPUT_COST_SHARE } from "./makeDoRules";
import { dampProducerPlanningStep, tightenProducerPlanningOscillation } from "./rules/planningStep";
import { producerPlanningSiteChange, type ProducerPlanningSiteChange } from "./planningRules";
import type { ProductionPlan } from "./productionPlan";
import type { ProducerOffer, PurchaseOrder } from "./rules";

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
  for (const p of plans)
    for (const output of p.outputs) {
      let stock = 0;
      for (const item of p.outputStock)
        if (item.commodity === output.commodity && item.book === output.book) stock += item.units;
      templates.push({
        planId: p.id,
        unitsPerOutput: output.unitsPerOutput,
        stock,
        posted: offers[externalOfferCount + templates.length],
      });
    }
  return templates;
}

export function mergeTrialOrders(
  buyers: readonly PurchaseOrder[],
  inputs: readonly PurchaseOrder[],
  compare: (a: PurchaseOrder, b: PurchaseOrder) => number
): PurchaseOrder[] {
  const combined: PurchaseOrder[] = new Array(buyers.length + inputs.length);
  let bi = 0;
  let ii = 0;
  let write = 0;
  while (bi < buyers.length && ii < inputs.length)
    combined[write++] = compare(buyers[bi], inputs[ii]) <= 0 ? buyers[bi++] : inputs[ii++];
  while (bi < buyers.length) combined[write++] = buyers[bi++];
  while (ii < inputs.length) combined[write++] = inputs[ii++];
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
  const inputIdsByProducer = new Map<string, Map<string, string[]>>();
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
  const planPlanningInputs = plans.map((p, pi) => {
    const byCommodity = new Map<string, string[]>();
    let stockByCommodity: Map<string, number> | undefined;
    inputIdsByProducer.set(p.id, byCommodity);
    refUnitVal[pi] = p.outputs.reduce(
      (sum, output) => sum + output.unitsPerOutput * output.referenceUnitPrice,
      0
    );
    const start = plannedById.get(p.id)!;
    origPlan[pi] = start > 0 ? start : physicalMaximum.get(p.id)!;
    planned[pi] = start > 0 ? start : physicalMaximum.get(p.id)!;
    if (!(start > 0)) plannedById.set(p.id, planned[pi]);
    return p.inputs.map((recipe) => {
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
      byCommodity.set(recipe.commodity, orderIds);
      return {
        ...recipe,
        stock: cached?.stock ?? stockByCommodity?.get(recipe.commodity) ?? 0,
        orderIds,
      };
    });
  });
  let totalOrderIndices = 0;
  for (const rows of planPlanningInputs)
    for (const row of rows) if (row.unitsPerOutput > 0) totalOrderIndices += row.orderIds.length;
  const orderIndexData = new Int32Array(totalOrderIndices).fill(-1);
  let nextOrderIndex = 0;
  const planningInputs: PlanningInputRow[][] = planPlanningInputs.map((rows) => {
    const used: typeof rows = [];
    const weights: number[] = [];
    let total = 0;
    for (const row of rows) {
      if (!(row.unitsPerOutput > 0)) continue;
      used.push(row);
      const weight = Math.max(0, row.unitsPerOutput * Math.max(0, row.maximumUnitPrice));
      weights.push(weight);
      total += weight;
    }
    return used.map((row, k) => ({
      unitsPerOutput: row.unitsPerOutput,
      maximumUnitPrice: row.maximumUnitPrice,
      stock: row.stock,
      orderIds: row.orderIds,
      orderIndexData,
      orderIndexOffset: (nextOrderIndex += row.orderIds.length) - row.orderIds.length,
      orderIndexLength: row.orderIds.length,
      minor: total > 0 && Number.isFinite(total) && weights[k] / total <= MINOR_INPUT_COST_SHARE,
      inputShare: total > 0 ? weights[k] / total : 1 / used.length,
    }));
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
  const routed = input.consumerOrders.filter((order) => order.storeRouted && order.stateId);
  const routedOrderIds = routed.map((order) => order.id);
  const routedStateIndices = Int32Array.from(routed, (order) => stateOf(order.stateId!));
  const routedOrderIndices = new Int32Array(routed.length).fill(-1);
  const storeStateIndices = new Int32Array(plans.length).fill(-1);
  const storeCapacityValue = new Float64Array(plans.length);
  const stateCapacityValue = new Float64Array(plans.length);
  const resaleValuePerRunUnit = new Float64Array(plans.length);
  const storeSiteById = new Map(input.storeSites.map((site) => [site.storeId, site]));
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
  let resolved = false;
  const resolveOrderIndices = (orderIndex: (id: string) => number | undefined) => {
    if (resolved) return;
    for (const rows of planningInputs)
      for (const row of rows)
        for (let i = 0; i < row.orderIds.length; i++)
          row.orderIndexData[row.orderIndexOffset + i] = orderIndex(row.orderIds[i]) ?? -1;
    for (let i = 0; i < routedOrderIds.length; i++)
      routedOrderIndices[i] = orderIndex(routedOrderIds[i]) ?? -1;
    resolved = true;
  };
  const orderIdsForInput = (id: string, commodity: string) =>
    inputIdsByProducer.get(id)!.get(commodity)!;
  return {
    planned,
    origPlan,
    refUnitVal,
    planPlanningInputs,
    planningInputs,
    orderIdsForInput,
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
  const deliveries = new Float64Array(
    tables.planningInputs.reduce(
      (count, rows) => count + rows.reduce((sum, row) => sum + row.orderIndexLength, 0),
      0
    )
  ).fill(NaN);
  const previousPlans = new Float64Array(tables.planned.length);
  const previousResale = new Float64Array(tables.planned.length);
  const stable = new Uint8Array(tables.planned.length);
  return {
    unchanged(
      pi: number,
      plan: number,
      resale: number | undefined,
      deliveredOf: (id: string, index: number) => number | undefined
    ) {
      let same = stable[pi] !== 0 && Object.is(previousPlans[pi], plan);
      if (!Object.is(previousResale[pi], resale ?? NaN)) same = false;
      previousPlans[pi] = plan;
      previousResale[pi] = resale ?? NaN;
      for (const row of tables.planningInputs[pi])
        for (let i = 0; i < row.orderIndexLength; i++) {
          const offset = row.orderIndexOffset + i;
          const value = deliveredOf(row.orderIds[i], row.orderIndexData[offset]) ?? NaN;
          if (!Object.is(deliveries[offset], value)) same = false;
          deliveries[offset] = value;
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
  deliveredOf: (id: string, index: number) => number | undefined
): number {
  if (!(plan > 0)) return 0;
  if (inputs.length === 0) return plan;
  let cut = 0;
  for (let ri = 0; ri < inputs.length; ri++) {
    const row = inputs[ri];
    if (row.minor) continue;
    let have = row.stock;
    for (let oi = 0; oi < row.orderIds.length; oi++)
      have += deliveredOf(row.orderIds[oi], row.orderIndexData[row.orderIndexOffset + oi]) ?? 0;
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
  costs: Float64Array
): void {
  costs.fill(0);
  if (costOf)
    for (let i = 0; i < tables.routedOrderIds.length; i++)
      costs[tables.routedStateIndices[i]] += Math.max(
        0,
        costOf(tables.routedOrderIds[i], tables.routedOrderIndices[i]) ?? 0
      );
}
