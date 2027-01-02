/** Feasible run segments and the input orders producers place before clearing. */
import type { ProducerEconomyInput } from "./productionTypes";
import { type PurchaseOrder, type ProducerOffer, quoteProducer } from "./rules";
import {
  compileLaneQuoteBooks,
  fillDemandExcept,
  quoteProducerOnLaneBook,
  quoteProducersOnLaneBooks,
  highestLaneBidExcept,
  type CompiledQuoteBook,
} from "./laneQuoteBook";
import { nativeLaneQuoter } from "./rustBridge";
import { recipeCostShares } from "./makeDoRules";
import type { PlanningInputRow } from "./planningTables";
import { ActivityCoefficients, feasibleProductionSparse } from "./productionFeasibilityRules";
import { laneKeyOf } from "./laneKey";
import {
  homeShopperPrice,
  SHORTAGE_ASK_DEFAULT_MAX_MULTIPLIER,
  shortageAsk,
} from "./shortageAskRules";
import { costPlusAsk } from "@/lib/market/costPlusPricing/rules";
import { stockCover, markdownFactor, markedDownAsk } from "./stockCoverRules";
import { type AskBracket, type AskBracketReading, bracketAsk } from "./autoAskRules";
import { COST_FLOOR_RELEASE_SELL_THROUGH, costPassthroughAskFloor } from "./profitabilityRules";
import { expectedInputUnitPrice } from "./salesAdvanceRules";
import { internalTransferUnitPrice } from "./internalTransferPricingRules";
import {
  type ProducerInputReservation,
  finite,
  type ProductionPlan,
  type CostPlusAskBasis,
  type QuoteVolumes,
  recentSoldOf,
  quoteVolumesExcept,
} from "./productionPlan";

const inputLookupKey = (producerId: string, commodity: string) =>
  `${producerId.length}:${producerId}${commodity}`;
// ASCII ids outside space, !, #..[ and ]..DEL need JSON escaping.
const quoteIdPart = (id: string) => {
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i);
    if (code < 0x20 || code === 0x22 || code === 0x5c || code > 0x7f) return JSON.stringify(id);
  }
  return `"${id}"`;
};
const inputIdPrefix = (producerId: string) => `[${quoteIdPart(producerId)},"input",`;
const inputIdSuffix = (commodity: string) => `${quoteIdPart(commodity)}]`;
export const inputOrderId = (producerId: string, commodity: string) =>
  inputIdPrefix(producerId) + inputIdSuffix(commodity);
export const inputReservationId = (orderId: string, reservationId: string) =>
  `[${JSON.stringify(orderId)},"reservation",${quoteIdPart(reservationId)}]`;
export const outputOfferId = (producerId: string, commodity: string) =>
  `[${quoteIdPart(producerId)},"output",${quoteIdPart(commodity)}]`;

function createSellerQuoteBooks() {
  let demandAfter = new Float64Array(0);
  const views = new WeakMap<CompiledQuoteBook, CompiledQuoteBook>();
  const noOwners: CompiledQuoteBook["demandOwners"] = new Map();
  return (book: CompiledQuoteBook | undefined, accountId: string) => {
    const ownDemand = book?.demandOwners.get(accountId);
    if (!book || !ownDemand?.size) return book;
    const count = book.demandPrices.length;
    if (demandAfter.length <= count) demandAfter = new Float64Array(count + 1);
    let view = views.get(book);
    if (!view) {
      view = { ...book, demandOwners: noOwners };
      views.set(book, view);
    }
    const highest = fillDemandExcept(book, ownDemand, demandAfter);
    view.demandAfter = demandAfter;
    view.maxPositiveDemandPrice = highest;
    return view;
  };
}

function openingInputOrder(
  p: ProductionPlan,
  recipe: ProductionPlan["inputs"][number],
  units: number,
  country: string | undefined,
  internalAccounting: boolean,
  orderId: string,
  eligibleOfferIds: readonly string[] | undefined,
  reservation?: ProducerInputReservation
): PurchaseOrder {
  // A spread in the middle of an order makes the remaining fields
  // dynamic. Keep both layouts fixed and retain the receipt key order.
  const requested = reservation ? Math.min(units, reservation.units) : units;
  const maximumUnitPrice = reservation ? reservation.unitPrice : recipe.maximumUnitPrice;
  const priority = reservation?.priority ?? 1;
  const order: PurchaseOrder = internalAccounting
    ? {
        id: orderId,
        internalAccountingSiteId: p.id,
        accountId: p.accountId,
        commodity: recipe.commodity,
        book: recipe.book,
        units: requested,
        maximumUnitPrice,
        priority,
        fairShare: true,
        eligibleOfferIds,
      }
    : {
        id: orderId,
        accountId: p.accountId,
        commodity: recipe.commodity,
        book: recipe.book,
        units: requested,
        maximumUnitPrice,
        priority,
        fairShare: true,
        eligibleOfferIds,
      };
  if (country) order.countryId = country;
  if (p.stateId) order.stateId = p.stateId;
  if (reservation) {
    if (reservation.useContractPrice !== false) order.contractUnitPrice = reservation.unitPrice;
    order.supplierOfferId = reservation.supplierOfferId;
  }
  return order;
}

/** Finds a physically feasible run mix and builds the input orders for it. */
export function buildProducerInputOrders({
  plans,
  openingInputs,
  plansById: validatedPlans,
  plannedById,
  input,
  countryOfProducer,
  orders,
  cash,
  inputCredit,
  offers,
}: {
  plans: ProductionPlan[];
  // The funding pass scales costs only. Recipes and opening stock stay fixed.
  plansById?: ReadonlyMap<string, ProductionPlan>;
  openingInputs?: ReadonlyMap<string, Map<string, number>>;
  plannedById: Map<string, number>;
  input: ProducerEconomyInput;
  countryOfProducer: ((producerId: string) => string | undefined) | undefined;
  orders: PurchaseOrder[];
  cash: Map<string, number>;
  inputCredit: Record<string, number>;
  offers: ProducerOffer[];
}) {
  // The same commodity and book recur in feasibility, order pricing and
  // both quote passes. Keep these keys local to one market opening.
  const lanes = new Map<string, Map<string, string>>();
  const laneFor = (commodity: string, book: string) => {
    let books = lanes.get(commodity);
    if (!books) lanes.set(commodity, (books = new Map()));
    let lane = books.get(book);
    if (lane === undefined) books.set(book, (lane = laneKeyOf(commodity, book)));
    return lane;
  };
  const quotedCommodities = new Map<string, string>();
  const quoteCommodity = (commodity: string) => {
    let q = quotedCommodities.get(commodity);
    if (q === undefined) quotedCommodities.set(commodity, (q = quoteIdPart(commodity)));
    return q;
  };
  // Empty stocks are common. Only populated indexes are written during construction.
  const emptyStock = new Map<string, number>();
  const indexedPlans = plans.map((plan) => {
    // A recorded balance of zero still belongs in the receipt. It cannot
    // change the sum for an input or a quoted output lane.
    let inputStockByCommodity = openingInputs?.get(plan.id) ?? emptyStock;
    if (!openingInputs) {
      for (const stock of plan.inputStock) {
        if (stock.units === 0) continue;
        if (inputStockByCommodity === emptyStock) inputStockByCommodity = new Map();
        inputStockByCommodity.set(
          stock.commodity,
          (inputStockByCommodity.get(stock.commodity) ?? 0) + stock.units
        );
      }
    }
    let outputStockByLane = emptyStock;
    for (const stock of plan.outputStock) {
      if (stock.units === 0) continue;
      if (outputStockByLane === emptyStock) outputStockByLane = new Map();
      const lane = laneFor(stock.commodity, stock.book);
      outputStockByLane.set(lane, (outputStockByLane.get(lane) ?? 0) + stock.units);
    }
    const costs = recipeCostShares(plan.inputs, (recipe) => recipe.maximumUnitPrice);
    let outputValue = 0;
    for (let i = 0; i < plan.outputs.length; i++) {
      const output = plan.outputs[i];
      outputValue += output.unitsPerOutput * output.referenceUnitPrice;
    }
    return {
      plan,
      quotedId: quoteIdPart(plan.id),
      inputStockByCommodity,
      outputStockByLane,
      firstInput: 0,
      planned: 0,
      costs,
      outputValue,
      fixed: plan.labourCost + plan.otherOperatingCost,
      country: countryOfProducer?.(plan.id),
    };
  });
  const reservations = new Map<string, Map<string, ProducerInputReservation[]>>();
  const plansById = input.inputReservations?.length
    ? (validatedPlans ?? new Map(plans.map((plan) => [plan.id, plan])))
    : undefined;
  const planInputCommodities = plansById ? new Map<string, Set<string>>() : undefined;
  const reservationIds = new Set<string>();
  const priorityReservedUnitsByPlanCommodity = new Map<string, Map<string, number>>();
  for (const reservation of input.inputReservations ?? []) {
    if (!reservation.id || reservationIds.has(reservation.id) || !reservation.supplierOfferId)
      throw new Error("Invalid input reservation identity");
    reservationIds.add(reservation.id);
    finite(reservation.units, "reserved units");
    finite(reservation.unitPrice, "reserved price");
    const plan = plansById?.get(reservation.producerId);
    let commodities = planInputCommodities?.get(reservation.producerId);
    if (plan && !commodities && planInputCommodities) {
      commodities = new Set(plan.inputs.map((recipe) => recipe.commodity));
      planInputCommodities.set(reservation.producerId, commodities);
    }
    if (!commodities?.has(reservation.commodity))
      throw new Error("Input reservation has no matching recipe");
    const { producerId, commodity } = reservation;
    let byCommodity = reservations.get(producerId);
    if (!byCommodity) reservations.set(producerId, (byCommodity = new Map()));
    let rows = byCommodity.get(commodity);
    if (!rows) byCommodity.set(commodity, (rows = []));
    rows.push(reservation);
    if ((reservation.priority ?? 1) > 1 && reservation.units > 0) {
      let priority = priorityReservedUnitsByPlanCommodity.get(producerId);
      if (!priority) priorityReservedUnitsByPlanCommodity.set(producerId, (priority = new Map()));
      priority.set(commodity, (priority.get(commodity) ?? 0) + reservation.units);
    }
  }
  // Minor inputs do not limit the plan (makeDoRules.ts): a plant short of one
  // runs anyway and pays a premium for the missing units at settlement.
  const minorByPlan = new Map<string, boolean[]>();
  for (const { plan, costs } of indexedPlans) minorByPlan.set(plan.id, costs.minor);
  // The wider economy's seller is a last resort on its lane, for buyers in its
  // own country only (withWideEconomyFallback). Plants there may plan on it;
  // every other plant is held to real supply by a second row without it.
  const wideCountries = new Map<string, Set<string>>();
  for (const offer of input.residualOffers ?? []) {
    if (input.electricityNetwork && offer.commodity === "energy") continue;
    if (!offer.countryId || !(offer.units > 0)) continue;
    const key = `${offer.commodity}\0${offer.book}`;
    const set = wideCountries.get(key) ?? new Set<string>();
    set.add(offer.countryId);
    wideCountries.set(key, set);
  }
  type Resource = { available: number; entries: ActivityCoefficients };
  type LaneResource = Resource & {
    countries?: Set<string>;
    realOnly?: Resource;
  };
  const resources = new Map<string, LaneResource>();
  const realOnly: Resource[] = [];
  const byCommodity = new Map<string, Map<string, LaneResource>>();
  const resource = (commodity: string, book: string) => {
    let books = byCommodity.get(commodity);
    if (!books) byCommodity.set(commodity, (books = new Map()));
    let row = books.get(book);
    if (!row) {
      const key = `${commodity}\0${book}`;
      row = resources.get(key);
      if (!row) {
        row = {
          available: 0,
          entries: new ActivityCoefficients(),
          countries: wideCountries.get(key),
        };
        resources.set(key, row);
      }
      books.set(book, row);
    }
    return row;
  };
  // Only constrain real supply when a seller or a buyer outside the
  // fallback country first needs the constraint. Preserve first-use order.
  const realOnlyRow = (row: LaneResource) => {
    if (!row.realOnly) {
      row.realOnly = { available: 0, entries: new ActivityCoefficients() };
      realOnly.push(row.realOnly);
    }
    return row.realOnly;
  };
  // Emit the solver rows in plant and segment order. Keep just the
  // producer index and quantity for applying each returned fraction.
  const activities: { id: string; value: number }[] = [];
  const segmentPlanIndices: number[] = [];
  const segmentUnits: number[] = [];
  for (let planIdx = 0; planIdx < indexedPlans.length; planIdx++) {
    const {
      plan: p,
      quotedId,
      inputStockByCommodity: owned,
      costs,
      outputValue,
      country,
    } = indexedPlans[planIdx];
    const maximum = plannedById.get(p.id)!;
    const idPrefix = `[${quotedId},`;
    let priorityCoveredFraction = 0;
    const priority = priorityReservedUnitsByPlanCommodity.get(p.id);
    if (priority && maximum > 0 && p.inputs.length > 0) {
      let minCovered = Infinity;
      let anyPriorityInput = false;
      for (const r of p.inputs) {
        const reserved = priority.get(r.commodity);
        if (!reserved) continue;
        anyPriorityInput = true;
        const required = maximum * r.unitsPerOutput;
        const frac =
          required > 0 ? Math.min(1, ((owned.get(r.commodity) ?? 0) + reserved) / required) : 0;
        if (frac < minCovered) minCovered = frac;
      }
      if (anyPriorityInput && Number.isFinite(minCovered) && minCovered > 0) {
        priorityCoveredFraction = minCovered;
      }
    }
    let point0 = -1;
    let points: number[] | undefined;
    const addBoundary = (fraction: number) => {
      if (!(fraction > 0 && fraction < 1)) return;
      if (point0 < 0) {
        point0 = fraction;
      } else if (fraction !== point0) {
        if (!points) points = [point0, fraction];
        else if (!points.includes(fraction)) points.push(fraction);
      }
    };
    if (owned.size > 0) {
      for (const r of p.inputs) {
        const required = maximum * r.unitsPerOutput;
        if (required > 0) addBoundary((owned.get(r.commodity) ?? 0) / required);
      }
    }
    addBoundary(priorityCoveredFraction);
    if (points) points.sort((a, b) => a - b);
    const minor = costs.minor;
    const length = points ? points.length : point0 > 0 ? 1 : 0;
    for (let index = 0; index <= length; index++) {
      const left = index === 0 ? 0 : points ? points[index - 1] : point0;
      const right = index === length ? 1 : points ? points[index] : point0;
      const from = left * maximum;
      const to = right * maximum;
      const units = (right - left) * maximum;
      const priorityBacked = priorityCoveredFraction > 0 && right <= priorityCoveredFraction + 1e-9;
      const j = activities.length;
      activities.push({
        id: `${idPrefix}${index}]`,
        value: units * outputValue * (priorityBacked ? 1 + 1e-4 : 1),
      });
      segmentPlanIndices.push(planIdx);
      segmentUnits.push(units);
      for (let k = 0; k < p.inputs.length; k++) {
        if (minor[k]) continue;
        const recipe = p.inputs[k];
        const row = resource(recipe.commodity, recipe.book);
        const stock = owned.get(recipe.commodity) ?? 0;
        const need =
          Math.max(0, to * recipe.unitsPerOutput - stock) -
          Math.max(0, from * recipe.unitsPerOutput - stock);
        row.entries.add(j, need);
        const own = row.countries;
        if (own && !(country && own.has(country))) realOnlyRow(row).entries.add(j, need);
      }
      for (const output of p.outputs) {
        const row = resource(output.commodity, output.book);
        const made = units * output.unitsPerOutput;
        row.entries.add(j, -made);
        if (row.countries) realOnlyRow(row).entries.add(j, -made);
      }
    }
  }
  const addAvailable = (commodity: string, book: string, units: number) => {
    const row = resource(commodity, book);
    row.available += units;
    if (row.countries) realOnlyRow(row).available += units;
  };
  for (const { plan, outputStockByLane } of indexedPlans) {
    for (const output of plan.outputs)
      addAvailable(
        output.commodity,
        output.book,
        outputStockByLane.get(laneFor(output.commodity, output.book)) ?? 0
      );
  }
  for (const offer of input.externalOffers ?? [])
    addAvailable(
      offer.commodity,
      offer.book,
      Math.min(offer.units, offer.deliverableUnits ?? offer.units)
    );
  for (const offer of input.residualOffers ?? []) {
    const key = `${offer.commodity}\0${offer.book}`;
    if (wideCountries.get(key)?.has(offer.countryId!))
      resource(offer.commodity, offer.book).available += offer.units;
  }
  const constraints = new Array<Resource>(resources.size + realOnly.length);
  let cIdx = 0;
  for (const r of resources.values()) constraints[cIdx++] = r;
  for (let i = 0; i < realOnly.length; i++) constraints[cIdx++] = realOnly[i];
  const feasible = feasibleProductionSparse({
    activities,
    constraints,
  });
  const planPlanned = new Float64Array(plans.length);
  for (let j = 0; j < activities.length; j++) {
    planPlanned[segmentPlanIndices[j]] += segmentUnits[j] * feasible[j];
  }
  for (let i = 0; i < plans.length; i++) {
    const planned = planPlanned[i];
    plannedById.set(plans[i].id, planned);
    indexedPlans[i].planned = planned;
  }
  const proposedById = new Map(plannedById);
  const internalAccountingAccounts = new Set<string>();
  for (const p of plans)
    if (p.internalTransferPricing && p.internalTransferPricing.mode !== "free")
      internalAccountingAccounts.add(p.accountId);
  // Everything about a plant's input orders except the units is fixed for the
  // turn; pre-build monomorphic base order objects once so every trial's
  // inputOrders() call avoids conditional spreads and repeated map lookups.
  const openingOrders = orders.length;
  let totalInputOrderCount = 0;
  const emptyIndices = new Int32Array(0);
  const planningRows: PlanningInputRow[][] = [];
  const inputOrderRows: (PlanningInputRow & {
    planId: string;
    commodity: string;
    lane: string;
    basePublicOrder: PurchaseOrder;
  })[] = [];
  // Keep the original addition order. Final buyers bid before plants, and
  // group maxima enter last in order of first appearance.
  const requestedSpend = new Map<string, number>();
  const groupedSpend = new Map<string, { accountId: string; maximumSpend: number }>();
  const recordGroup = (id: string, accountId: string, spend: number) => {
    const group = groupedSpend.get(id);
    if (group) {
      group.accountId = accountId;
      group.maximumSpend = Math.max(group.maximumSpend, spend);
    } else groupedSpend.set(id, { accountId, maximumSpend: Math.max(0, spend) });
  };
  for (const order of orders) {
    if (order.quantityGroup)
      recordGroup(
        order.quantityGroup.id,
        order.accountId,
        order.quantityGroup.maximumUnits * order.maximumUnitPrice
      );
    else
      requestedSpend.set(
        order.accountId,
        (requestedSpend.get(order.accountId) ?? 0) +
          Math.min(order.units * order.maximumUnitPrice, order.maximumSpend ?? Number.MAX_VALUE)
      );
  }
  const inputSuffixes = new Map<string, string>();
  for (const indexed of indexedPlans) {
    const recipes: PlanningInputRow[] = [];
    planningRows.push(recipes);
    const { plan: p, quotedId, inputStockByCommodity, country, planned } = indexed;
    indexed.firstInput = inputOrderRows.length;
    const internalAccounting = internalAccountingAccounts.has(p.accountId);
    const planReservations = reservations.get(p.id);
    const routes = input.inputRoutes?.get(p.id);
    const inputPrefix = `[${quotedId},"input",`;
    let plantSpend = requestedSpend.get(p.accountId) ?? 0;
    for (const recipe of p.inputs) {
      let suffix = inputSuffixes.get(recipe.commodity);
      if (suffix === undefined)
        inputSuffixes.set(recipe.commodity, (suffix = `${quoteCommodity(recipe.commodity)}]`));
      const id = inputPrefix + suffix;
      const agreements = planReservations?.get(recipe.commodity);
      // Slot zero belongs to the public order. Reserve one additional slot
      // per agreement, in receipt order.
      const ids = agreements ? new Array<string>(agreements.length + 1) : [id];
      if (agreements) ids[0] = id;
      const publicEligible = input.eligibleOffersByOrder?.[id] ?? routes?.get(recipe.commodity);
      const stock = inputStockByCommodity.get(recipe.commodity) ?? 0;
      const units = Math.max(0, planned * recipe.unitsPerOutput - stock);
      // Keep the opening bids as templates. Changed plans build new orders
      // from the original reservation limits, even when the opening bid was zero.
      const basePublicOrder = openingInputOrder(
        p,
        recipe,
        units,
        country,
        internalAccounting,
        id,
        publicEligible
      );
      orders.push(basePublicOrder);
      let reserved: PlanningInputRow["reserved"];
      if (!agreements) {
        plantSpend += Math.min(units * recipe.maximumUnitPrice, Number.MAX_VALUE);
      } else {
        const quantityGroup = { id, maximumUnits: units };
        basePublicOrder.quantityGroup = quantityGroup;
        let maximumSpend = units * recipe.maximumUnitPrice;
        reserved = new Array<NonNullable<PlanningInputRow["reserved"]>[number]>(agreements.length);
        for (let index = 0; index < agreements.length; index++) {
          const reservation = agreements[index];
          const reservedId = inputReservationId(id, reservation.id);
          ids[index + 1] = reservedId;
          const baseReservedOrder = openingInputOrder(
            p,
            recipe,
            units,
            country,
            internalAccounting,
            reservedId,
            input.eligibleOffersByOrder?.[reservedId] ?? publicEligible,
            reservation
          );
          baseReservedOrder.quantityGroup = quantityGroup;
          orders.push(baseReservedOrder);
          reserved[index] = { reservation, baseReservedOrder };
          maximumSpend = Math.max(maximumSpend, units * reservation.unitPrice);
        }
        recordGroup(id, p.accountId, maximumSpend);
      }
      // This row also tracks fills during planning. Keep reservation offsets
      // in the original order, before routing or sorting the public book.
      const row = {
        maximumUnitPrice: recipe.maximumUnitPrice,
        orderIndexData: emptyIndices,
        orderIndexOffset: totalInputOrderCount,
        orderIndexLength: ids.length,
        minor: indexed.costs.minor[recipes.length],
        inputShare: indexed.costs.shares[recipes.length],
        planId: p.id,
        commodity: recipe.commodity,
        unitsPerOutput: recipe.unitsPerOutput,
        orderIds: ids,
        stock,
        lane: laneFor(recipe.commodity, recipe.book),
        basePublicOrder,
        reserved,
      };
      totalInputOrderCount += ids.length;
      inputOrderRows.push(row);
      recipes.push(row);
    }
    requestedSpend.set(p.accountId, plantSpend);
  }
  // Planning consumes the rows in order. Only build a lookup if another
  // caller requests a recipe by name instead.
  let idsByRecipe: Map<string, string[]> | undefined;
  const orderIdsForInput = (producerId: string, commodity: string) => {
    idsByRecipe ??= new Map(
      inputOrderRows.map((row) => [inputLookupKey(row.planId, row.commodity), row.orderIds])
    );
    return (
      idsByRecipe.get(inputLookupKey(producerId, commodity)) ?? [
        inputOrderId(producerId, commodity),
      ]
    );
  };
  const inputOrders = (seed?: readonly PurchaseOrder[]): PurchaseOrder[] => {
    const out = new Array<PurchaseOrder>(totalInputOrderCount);
    let pos = 0;
    for (let i = 0; i < inputOrderRows.length; i++) {
      const t = inputOrderRows[i];
      const units = Math.max(0, plannedById.get(t.planId)! * t.unitsPerOutput - t.stock);
      // A zero feasible allocation may have been reset to the physical
      // maximum. Reuse a whole group only if its public shortfall still matches.
      if (seed && Object.is(seed[pos].units, units)) {
        const end = pos + t.orderIds.length;
        while (pos < end) {
          out[pos] = seed[pos];
          pos++;
        }
      } else if (!t.reserved) {
        out[pos++] = { ...t.basePublicOrder, units };
      } else {
        const quantityGroup = { id: t.basePublicOrder.id, maximumUnits: units };
        out[pos++] = { ...t.basePublicOrder, units, quantityGroup };
        for (let j = 0; j < t.reserved.length; j++) {
          const r = t.reserved[j];
          out[pos++] = {
            ...r.baseReservedOrder,
            units: Math.min(units, r.reservation.units),
            quantityGroup,
          };
        }
      }
    }
    return out;
  };
  const pendingQuotes: Array<{
    lane: string;
    offer: ProducerOffer;
    internalPricing?: ProductionPlan["internalTransferPricing"];
    quote: Parameters<typeof quoteProducer>[0];
    openingQuote?: ReturnType<typeof quoteProducer>;
    marketVariableUnitCost: number;
    markdown: { factor: number; reference: number };
    bracket?: { last: AskBracketReading | null };
    /** The raised ask of a seller whose own country went short, before any chosen discount. */
    homeShortageAsk?: number;
  }> = [];
  /** Ask bracket each automatic offer was posted under, by offer id. */
  const askBrackets = new Map<string, AskBracket>();
  /** Cost-plus basis of each cost-plus offer, by offer id. */
  const costPlusAsks = new Map<string, CostPlusAskBasis>();
  for (const group of groupedSpend.values())
    requestedSpend.set(
      group.accountId,
      (requestedSpend.get(group.accountId) ?? 0) + group.maximumSpend
    );
  // Aggregate identical limits once. Retaining one demand object per buyer
  // per seller makes an otherwise modest world use quadratic memory.
  const sellingLanes = new Map<string, Set<string>>();
  for (const plan of plans)
    for (const output of plan.outputs) {
      const lane = laneFor(output.commodity, output.book);
      let sold = sellingLanes.get(plan.accountId);
      if (!sold) sellingLanes.set(plan.accountId, (sold = new Set()));
      sold.add(lane);
    }
  const demandBooks: QuoteVolumes = new Map();
  // All of a buyer's bids use the same opening funds and requested spend.
  // Consecutive inputs for one plant can share the division and lookups.
  let previousBuyer: string | undefined;
  let fundedShare = 0;
  let buyerSales: Set<string> | undefined;
  const recordDemand = (order: PurchaseOrder, lane: string) => {
    let book = demandBooks.get(lane);
    if (!book) {
      book = { levels: new Map(), owners: new Map(), sortedPrices: [] };
      demandBooks.set(lane, book);
    }
    const price = order.maximumUnitPrice;
    if (previousBuyer !== order.accountId) {
      previousBuyer = order.accountId;
      buyerSales = sellingLanes.get(order.accountId);
      fundedShare = Math.min(
        1,
        ((cash.get(order.accountId) ?? 0) + (inputCredit[order.accountId] ?? 0)) /
          Math.max(Number.MIN_VALUE, requestedSpend.get(order.accountId) ?? 0)
      );
    }
    const units =
      Math.min(
        order.units,
        price > 0 ? (order.maximumSpend ?? Number.MAX_VALUE) / price : order.units
      ) * fundedShare;
    book.levels.set(price, (book.levels.get(price) ?? 0) + units);
    if (buyerSales?.has(lane)) {
      let owned = book.owners.get(order.accountId);
      if (!owned) book.owners.set(order.accountId, (owned = new Map<number, number>()));
      owned.set(price, (owned.get(price) ?? 0) + units);
    }
  };
  // Keep the original addition order. Every reservation has a supplier, so
  // only the public order of each appended recipe contributes to open demand.
  for (let i = 0; i < openingOrders; i++) {
    const order = orders[i];
    if (!order.supplierOfferId) recordDemand(order, laneFor(order.commodity, order.book));
  }
  for (let i = 0; i < inputOrderRows.length; i++) {
    const row = inputOrderRows[i];
    recordDemand(row.basePublicOrder, row.lane);
  }
  for (const book of demandBooks.values())
    book.sortedPrices = [...book.levels.keys()].sort((a, b) => a - b);
  // Precompute same-company supply/demand per lane once so vertically integrated
  // plants price their automatic cost floors off external cash input purchases
  // rather than phantom bid ceilings on $0 own-site transfers.
  const marketFirstAccounts = new Set(input.marketFirstAccounts ?? []);
  const enforcedElectricity = input.electricityNetwork?.mode === "enforced";
  type OwnLane = {
    supplied: number;
    demanded: number;
    offers?: { id: string; units: number }[];
  };
  const supplyByAccount = new Map<string, Map<string, OwnLane>>();
  const eligibleSetCache =
    input.eligibleOffersByOrder || input.inputRoutes
      ? new WeakMap<readonly string[], Set<string>>()
      : undefined;
  const recordOwnSupply = (accountId: string, lane: string, id: string, units: number) => {
    let account = supplyByAccount.get(accountId);
    if (!account) supplyByAccount.set(accountId, (account = new Map()));
    let totals = account.get(lane);
    if (!totals) account.set(lane, (totals = { supplied: 0, demanded: 0 }));
    totals.supplied += units;
    if (eligibleSetCache) (totals.offers ??= []).push({ id, units });
  };
  if (input.ownSitesFirst) {
    for (const offer of offers) {
      if (offer.sellOutsideFirst || marketFirstAccounts.has(offer.accountId)) continue;
      if (enforcedElectricity && offer.commodity === "energy") continue;
      if (!(offer.units > 0)) continue;
      recordOwnSupply(offer.accountId, laneFor(offer.commodity, offer.book), offer.id, offer.units);
    }
    for (const { plan: q, quotedId, outputStockByLane, planned: qPlanned } of indexedPlans) {
      if (q.sellOutsideFirst || marketFirstAccounts.has(q.accountId)) continue;
      for (const out of q.outputs) {
        if (enforcedElectricity && out.commodity === "energy") continue;
        const lane = laneFor(out.commodity, out.book);
        const offered = (outputStockByLane.get(lane) ?? 0) + qPlanned * out.unitsPerOutput;
        if (offered > 0) {
          recordOwnSupply(
            q.accountId,
            lane,
            eligibleSetCache ? `[${quotedId},"output",${quoteCommodity(out.commodity)}]` : "",
            offered
          );
        }
      }
    }
    // Finish indexing supply before counting demand. A later site can supply
    // an earlier one, but an account cannot cover inputs it never offers.
    for (const { plan: q, firstInput, planned: qPlanned } of indexedPlans) {
      const account = supplyByAccount.get(q.accountId);
      if (!account || !(qPlanned > 0)) continue;
      for (let i = 0; i < q.inputs.length; i++) {
        const row = inputOrderRows[firstInput + i];
        // Phase 0 skips quantity groups, including the public part of a reservation.
        if (row.reserved || !(row.basePublicOrder.units > 0)) continue;
        const totals = account.get(row.lane);
        if (totals) totals.demanded += row.basePublicOrder.units;
      }
    }
  }
  for (const {
    plan: p,
    quotedId,
    firstInput,
    outputStockByLane,
    planned,
    fixed,
    outputValue,
    country,
  } of indexedPlans) {
    const ownLanes = input.ownSitesFirst === true ? supplyByAccount.get(p.accountId) : undefined;
    // Keep full clearing-priced opportunity cost in variablePerOutput so breakEven,
    // below-market postureFloor and quote expectedProfit stay protected, while
    // scoping the pro-rata external-cash discount strictly to costFloorUnitCost
    // and costPassthroughAskFloor.
    let variablePerOutput = 0;
    let costFloorVariablePerOutput = 0;
    let marketVariablePerOutput = 0;
    for (let i = 0; i < p.inputs.length; i++) {
      const r = p.inputs[i];
      const row = inputOrderRows[firstInput + i];
      const inputLane = row.lane;
      const clearing = input.clearingPriceByLane?.[inputLane];
      const clearingPrice = expectedInputUnitPrice(r.maximumUnitPrice, clearing);
      const marketPrice =
        clearing != null && Number.isFinite(clearing) && clearing > 0
          ? Math.min(clearing, r.maximumUnitPrice)
          : r.maximumUnitPrice / 1.25;
      variablePerOutput += r.unitsPerOutput * clearingPrice;
      if (!(planned > 0)) continue;
      const required = planned * r.unitsPerOutput;
      if (!(required > 0)) continue;
      let remainingNeed = row.basePublicOrder.units;
      let reservedCost = 0;
      if (row.reserved && remainingNeed > 0) {
        for (const { reservation: res } of row.reserved) {
          const take = Math.min(remainingNeed, Math.max(0, res.units));
          if (!(take > 0)) continue;
          const resPrice =
            res.useContractPrice !== false ? res.unitPrice : Math.min(res.unitPrice, clearingPrice);
          reservedCost += take * resPrice;
          remainingNeed -= take;
        }
      }
      let externalNeed = remainingNeed;
      const totals = !row.reserved && externalNeed > 0 ? ownLanes?.get(inputLane) : undefined;
      if (totals && totals.demanded > 0) {
        const eligibleIds = row.basePublicOrder.eligibleOfferIds;
        let ownSupply = totals.supplied;
        if (eligibleIds && totals.offers && eligibleSetCache) {
          let eligibleSet = eligibleSetCache.get(eligibleIds);
          if (!eligibleSet) {
            eligibleSet = new Set(eligibleIds);
            eligibleSetCache.set(eligibleIds, eligibleSet);
          }
          ownSupply = 0;
          for (const entry of totals.offers) {
            if (eligibleSet.has(entry.id)) ownSupply += entry.units;
          }
        }
        if (ownSupply > 0) {
          externalNeed *= Math.max(0, 1 - Math.min(1, ownSupply / totals.demanded));
        }
      }
      costFloorVariablePerOutput += (reservedCost + externalNeed * clearingPrice) / planned;
      marketVariablePerOutput += (reservedCost + externalNeed * marketPrice) / planned;
    }
    for (const output of p.outputs) {
      const lane = laneFor(output.commodity, output.book);
      const stock = outputStockByLane.get(lane) ?? 0;
      const units = stock + planned * output.unitsPerOutput;
      const weight =
        outputValue > 0 ? (output.unitsPerOutput * output.referenceUnitPrice) / outputValue : 0;
      const recentSold = recentSoldOf(p, output.commodity, output.book);
      const lastClearingUnitPrice = input.clearingPriceByLane?.[lane];
      const priorBracket = p.askBracketByOutput?.[lane];
      const priorOffer = p.recentOfferedByOutput?.[lane] ?? priorBracket?.offeredUnits;
      const soldOut =
        recentSold != null &&
        recentSold > 0 &&
        stock <= recentSold * 0.01 &&
        (priorOffer == null || (priorOffer > 0 && recentSold >= priorOffer * (1 - 1e-9)));
      // A world-book seller posts on the world lane, but its buyers at home may
      // be far shorter than the world average; use the higher of the two
      // readings so domestic shortage can lift the ask (shortageAskRules).
      // A seller that sold out into a short lane anchors a step above the
      // clearing. Both quote passes read this anchor, so the competitor pass
      // cannot pull the ask back under it.
      const lanePressure = input.shortageAsk?.pressureByLane[lane];
      const homePressure =
        output.book === "world" && country
          ? input.shortageAsk?.countryPressureByCountryCommodity?.[`${country}|${output.commodity}`]
          : undefined;
      const homeIsShorter =
        typeof homePressure === "number" &&
        Number.isFinite(homePressure) &&
        (typeof lanePressure !== "number" ||
          !Number.isFinite(lanePressure) ||
          homePressure > lanePressure);
      const pressure = homeIsShorter ? homePressure : lanePressure;
      const clearingUnitPrice =
        lastClearingUnitPrice != null && input.shortageAsk && output.policy.kind === "automatic"
          ? shortageAsk({
              clearingUnitPrice: lastClearingUnitPrice,
              referenceUnitPrice: output.referenceUnitPrice,
              pressure,
              soldOut,
              ...(p.stateId &&
              input.shortageAsk.localOversuppliedByStateCommodity?.[
                `${p.stateId}|${output.commodity}`
              ]
                ? { localOversupplied: true }
                : {}),
              // An advertising sellout at an above-market ask can exhaust the buyers
              // able to pay that premium. Raise the next ask from the market price.
              ownAskUnitPrice:
                output.commodity === "advertising" && input.shortageAsk.advertisingFromClearing
                  ? undefined
                  : p.recentAskByOutput?.[lane],
              ...(output.policy.targetMarkup === 0 ? { holdOwnAskOnSellout: true } : {}),
              ...(input.shortageAsk.maxStep != null ? { maxStep: input.shortageAsk.maxStep } : {}),
              ...(input.shortageAsk.maxMultiplier != null
                ? { maxMultiplier: input.shortageAsk.maxMultiplier }
                : {}),
            })
          : lastClearingUnitPrice;
      // Automatic asks with an explicit non-zero posture follow the steady
      // posture anchor rather than last turn's clearing, so a discount or premium
      // cannot compound on itself. Pure Auto (targetMarkup === 0) follows last
      // turn's clearing directly unless a shortage step raised it.
      const postureAnchor = input.postureAnchorByLane?.[lane];
      const shortageRaised =
        clearingUnitPrice != null &&
        lastClearingUnitPrice != null &&
        clearingUnitPrice > lastClearingUnitPrice;
      const askBase =
        !shortageRaised &&
        output.policy.kind === "automatic" &&
        output.policy.targetMarkup !== 0 &&
        postureAnchor != null &&
        Number.isFinite(postureAnchor) &&
        postureAnchor > 0
          ? postureAnchor
          : clearingUnitPrice;
      // Cost-plus: last run's unit cost times (1 + markup), capped at the price
      // ceiling, posted as a fixed price; no cost history asks the market.
      // Retained stock of a good no longer made prices off its recorded cost.
      const costPlusUnitCost =
        p.costPlusUnitCostByOutput?.[lane] ??
        (output.unitsPerOutput === 0 ? output.retainedUnitCost : undefined);
      const costPlus =
        output.policy.kind === "costPlus"
          ? {
              markup: output.policy.markup,
              ...costPlusAsk({
                unitCost: costPlusUnitCost,
                markup: output.policy.markup,
                marketUnitPrice: askBase ?? output.referenceUnitPrice,
                ceilingUnitPrice:
                  output.referenceUnitPrice *
                  (input.shortageAsk?.maxMultiplier ?? SHORTAGE_ASK_DEFAULT_MAX_MULTIPLIER),
              }),
            }
          : null;
      const offerId = `[${quotedId},"output",${quoteCommodity(output.commodity)}]`;
      if (costPlus)
        costPlusAsks.set(offerId, {
          markup: costPlus.markup,
          ...(costPlus.basis === "cost" ? { unitCost: costPlusUnitCost } : {}),
          ...(costPlus.capped ? { capped: true as const } : {}),
        });
      const priorSoldForFloor = recentSold ?? priorBracket?.soldUnits;
      const priorOfferForFloor = priorOffer ?? priorBracket?.offeredUnits;
      const lowSellThroughLastTurn =
        priorSoldForFloor != null &&
        priorSoldForFloor > 0 &&
        priorOfferForFloor != null &&
        priorOfferForFloor > 0 &&
        priorSoldForFloor / priorOfferForFloor < COST_FLOOR_RELEASE_SELL_THROUGH;
      const quoteInput = {
        policy: costPlus ? ({ kind: "manual", unitPrice: costPlus.ask } as const) : output.policy,
        referenceUnitPrice: output.referenceUnitPrice,
        ...(askBase != null ? { clearingUnitPrice: askBase } : {}),
        ...(postureAnchor != null ? { postureAnchorUnitPrice: postureAnchor } : {}),
        ...(recentSold === 0 ? { soldNothingLastTurn: true } : {}),
        ...(lowSellThroughLastTurn ? { lowSellThroughLastTurn: true } : {}),
        variableUnitCost:
          output.unitsPerOutput > 0
            ? (variablePerOutput * weight) / output.unitsPerOutput
            : (output.retainedUnitCost ?? 0),
        costFloorUnitCost:
          output.unitsPerOutput > 0
            ? (costFloorVariablePerOutput * weight) / output.unitsPerOutput
            : (output.retainedUnitCost ?? 0),
        fixedCost: fixed * weight,
        offeredUnits: units,
        demand: [] as { units: number; maximumUnitPrice: number }[],
        competitors: [],
        demandSorted: true,
        competitorsSorted: true,
        priceOnly: true,
        ...(input.askBuyerTieBreak ? { buyerTieBreak: true } : {}),
        ...(input.askCompetitorsMatch ? { competitorsMatch: true } : {}),
      };
      const openingQuote =
        output.policy.kind === "automatic" ? undefined : quoteProducer(quoteInput);
      const openingUnitPrice =
        openingQuote?.unitPrice ?? finite(askBase ?? output.referenceUnitPrice, "manual price");
      const cover = recentSold != null ? stockCover(stock, recentSold) : 0;
      pendingQuotes.push({
        lane,
        ...(p.internalTransferPricing ? { internalPricing: p.internalTransferPricing } : {}),
        // Pure automatic asks carry their bracket memory; an explicit posture
        // discount or premium, like a fixed price, is the seller's own choice.
        ...(output.policy.kind === "automatic" && output.policy.targetMarkup === 0
          ? { bracket: { last: p.askBracketByOutput?.[lane] ?? null } }
          : {}),
        ...(homeIsShorter && shortageRaised && output.policy.kind === "automatic"
          ? { homeShortageAsk: clearingUnitPrice * (1 + Math.min(0, output.policy.targetMarkup)) }
          : {}),
        markdown: {
          // A cost-plus ask is the seller's own price: no stock markdown.
          factor: costPlus ? 1 : markdownFactor(cover, { coverTurns: input.stockCoverTurns ?? 0 }),
          reference: output.referenceUnitPrice,
        },
        offer: {
          id: offerId,
          accountId: p.accountId,
          commodity: output.commodity,
          book: output.book,
          units,
          unitPrice: openingUnitPrice,
          ...(country ? { countryId: country } : {}),
          ...(p.stateId ? { stateId: p.stateId } : {}),
          ...(p.sellOutsideFirst ? { sellOutsideFirst: true as const } : {}),
        },
        quote: quoteInput,
        openingQuote,
        marketVariableUnitCost:
          output.unitsPerOutput > 0
            ? (marketVariablePerOutput * weight) / output.unitsPerOutput
            : (output.retainedUnitCost ?? 0),
      });
    }
  }
  const supplyBooks = new Map<string, { levels: Map<number, number>; sortedPrices: number[] }>();
  const addSupply = (offer: ProducerOffer, lane = laneFor(offer.commodity, offer.book)) => {
    let book = supplyBooks.get(lane);
    if (!book) {
      book = { levels: new Map(), sortedPrices: [] };
      supplyBooks.set(lane, book);
    }
    book.levels.set(offer.unitPrice, (book.levels.get(offer.unitPrice) ?? 0) + offer.units);
  };
  for (const offer of offers) addSupply(offer);
  for (const pending of pendingQuotes) addSupply(pending.offer, pending.lane);
  for (const book of supplyBooks.values())
    book.sortedPrices = [...book.levels.keys()].sort((a, b) => a - b);
  const compiledQuoteBooks = compileLaneQuoteBooks(demandBooks, supplyBooks);
  const exactQuote = (pending: (typeof pendingQuotes)[number], lane: string) => {
    const supply = supplyBooks.get(lane)!;
    return () =>
      quoteProducer({
        ...pending.quote,
        demand: quoteVolumesExcept(
          demandBooks,
          pending.offer.commodity,
          pending.offer.book,
          pending.offer.accountId
        ).map((level) => ({ units: level.units, maximumUnitPrice: level.unitPrice })),
        competitors: supply.sortedPrices.map((unitPrice) => ({
          unitPrice,
          units: Math.max(
            0,
            supply.levels.get(unitPrice)! -
              (unitPrice === pending.offer.unitPrice ? pending.offer.units : 0)
          ),
        })),
      });
  };
  const nativeQuote = pendingQuotes.length > 1 ? nativeLaneQuoter() : undefined;
  let nativeQuotes: ReturnType<typeof quoteProducersOnLaneBooks> | undefined;
  if (nativeQuote) {
    const nativeRequests: Parameters<typeof quoteProducersOnLaneBooks>[0][number][] = [];
    for (let i = 0; i < pendingQuotes.length; i++) {
      const pending = pendingQuotes[i];
      if (pending.quote.policy.kind !== "automatic") continue;
      nativeRequests.push({
        input: pending.quote,
        book: compiledQuoteBooks.get(pending.lane),
        sellerAccountId: pending.offer.accountId,
        ownPrice: pending.offer.unitPrice,
        ownUnits: pending.offer.units,
        exact: exactQuote(pending, pending.lane),
      });
    }
    nativeQuotes = quoteProducersOnLaneBooks(nativeRequests, nativeQuote);
  }
  // The quote counts every rival in the world, so cheap supply that a country's shoppers
  // cannot buy pulls its sellers back to the world price and their goods leave the country.
  // While shoppers at home would still take it all, the raised ask stands.
  const shoppers = new Set((input.households ?? []).map((row) => row.accountId));
  const homeKey = (offer: { countryId?: string; commodity: string }) =>
    `${offer.countryId}|${offer.commodity}`;
  const homeBooks = new Map<string, { offered: number; orders: PurchaseOrder[] }>();
  for (const { homeShortageAsk, offer } of pendingQuotes)
    if (homeShortageAsk != null) homeBooks.set(homeKey(offer), { offered: 0, orders: [] });
  if (homeBooks.size > 0) {
    for (const { offer } of pendingQuotes) {
      const home = offer.book === "world" ? homeBooks.get(homeKey(offer)) : undefined;
      if (home) home.offered += offer.units;
    }
    for (const order of orders)
      if (order.book === "world" && shoppers.has(order.accountId))
        homeBooks.get(homeKey(order))?.orders.push(order);
  }
  const homePrices = new Map(
    [...homeBooks].map(([key, home]) => [key, homeShopperPrice(home.orders, home.offered)])
  );
  let nativeIndex = 0;
  const sellerQuoteBook = createSellerQuoteBooks();
  for (const pending of pendingQuotes) {
    const lane = pending.lane;
    const automatic = pending.quote.policy.kind === "automatic";
    const compiled = automatic ? compiledQuoteBooks.get(lane) : undefined;
    const book = nativeQuotes ? compiled : sellerQuoteBook(compiled, pending.offer.accountId);
    const quote = automatic
      ? (nativeQuotes?.[nativeIndex++] ??
        quoteProducerOnLaneBook(
          pending.quote,
          book,
          pending.offer.accountId,
          pending.offer.unitPrice,
          pending.offer.units,
          exactQuote(pending, lane)
        ))
      : pending.openingQuote!;
    const candidatePrice = markedDownAsk(
      quote.unitPrice,
      pending.markdown.reference,
      pending.markdown.factor
    );
    // An automatic ask whose market sits between two of the levels above
    // narrows toward it instead of flipping between them (autoAskRules).
    const bracketed = pending.bracket
      ? bracketAsk({
          candidate: candidatePrice,
          last: pending.bracket.last,
          referenceUnitPrice: pending.markdown.reference,
        })
      : null;
    if (bracketed?.bracket) askBrackets.set(pending.offer.id, bracketed.bracket);
    const rawPostedPrice = bracketed ? bracketed.ask : candidatePrice;
    // Under resilient profitability, automatic sellers pass through acute input
    // cost spikes to a modest margin floor (bounded by buyer bids and headroom)
    // so shortages compress margins rather than forcing prolonged below-cost sales.
    let postedPrice = rawPostedPrice;
    if (input.resilientProfitability && pending.quote.policy.kind === "automatic") {
      const highestBuyerBid = book ? highestLaneBidExcept(book, pending.offer.accountId) : 0;
      postedPrice = costPassthroughAskFloor({
        candidateAsk: rawPostedPrice,
        variableUnitCost: pending.marketVariableUnitCost,
        fixedCost: pending.quote.fixedCost,
        offeredUnits: pending.quote.offeredUnits,
        referenceUnitPrice: pending.quote.referenceUnitPrice,
        ...(highestBuyerBid > 0 ? { highestBuyerBid } : {}),
        soldNothingLastTurn: pending.quote.soldNothingLastTurn,
        lowSellThroughLastTurn: pending.quote.lowSellThroughLastTurn,
        maxMultiplier: input.shortageAsk?.maxMultiplier,
      });
    }
    const homePrice = homePrices.get(homeKey(pending.offer));
    if (pending.homeShortageAsk != null && homePrice != null)
      postedPrice = Math.max(postedPrice, Math.min(pending.homeShortageAsk, homePrice));
    const internalPrice = internalTransferUnitPrice({
      mode: pending.internalPricing?.mode,
      discount: pending.internalPricing?.discount,
      marketPrice: postedPrice,
      unitCost: quote.breakEvenUnitPrice ?? pending.quote.variableUnitCost,
    });
    pending.offer.unitPrice = postedPrice;
    if (internalPrice > 0) pending.offer.internalUnitPrice = internalPrice;
    offers.push(pending.offer);
  }
  return {
    inputOrders,
    orderIdsForInput,
    inputOrderRows,
    planningRows: { plans, rows: planningRows, orderCount: totalInputOrderCount },
    internalAccountingAccounts,
    minorByPlan,
    proposedById,
    askBrackets,
    costPlusAsks,
  };
}
