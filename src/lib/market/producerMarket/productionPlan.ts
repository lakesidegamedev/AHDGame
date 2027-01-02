/** Producer plan and operating result shapes, with the small helpers shared across the production steps. */
import type { AskBracket, AskBracketReading } from "./autoAskRules";
import type { InternalTransferPricing } from "./internalTransferPricingRules";
import type { ProducerQuotePolicy, PurchaseOrder } from "./rules";
import { laneKeyOf } from "./laneKey";
import type { InputReceipt } from "./rules/inputReceipt";
import type { OfferMissReason } from "./rules/unfilledReasons";
import type {
  OverproductionMaintenancePlan,
  OverproductionMaintenanceReading,
} from "./rules/overproductionMaintenance";

/** The lowest price an owner accepts for a good, as this ask read it. */
export interface PriceFloorBasis {
  /** Markup over the cost of making a unit. */
  markup: number;
  /** Last run's cost of a unit. Absent = no cost recorded yet, so the floor could not apply. */
  unitCost?: number;
  /** The market would have put the price lower. */
  held?: true;
}

export interface PurchasedStock {
  commodity: string;
  units: number;
  /** Remaining acquisition value, in the same currency as market accounts. */
  value: number;
}

export interface ProducedStock {
  commodity: string;
  units: number;
  book: string;
  /** Historical quote memo only. Production expenses were already recognized. */
  quoteUnitCost?: number;
}

export interface ProductionPlan {
  id: string;
  internalTransferPricing?: { mode: InternalTransferPricing; discount?: number };
  /**
   * Opt in to own-site deliveries booked at market value (captiveMarketValue).
   * Unset for a company on Free transfer pricing, which books no entries.
   */
  ownSiteMarketValue?: boolean;
  /** The sector's opt-in to sell to outside buyers before the company's own plants. */
  sellOutsideFirst?: boolean;
  /** The sector's opt-in to run full to build warehouse stock, bypassing automatic overstock caps. */
  runFullToStockpile?: boolean;
  accountId: string;
  /** State the plant site is in; freight buys its own state's offers first. */
  stateId?: string;
  capacityUnits: number;
  activeFraction: number;
  /** Prior staffing, disasters and other physical constraints, excluding demand. */
  outputMultiplier: number;
  inputs: readonly {
    commodity: string;
    unitsPerOutput: number;
    book: string;
    maximumUnitPrice: number;
    /** The market rule's own limit, when the owner set another. Weighs recipe costs and shortfalls. */
    ordinaryUnitPrice?: number;
  }[];
  outputs: readonly {
    commodity: string;
    unitsPerOutput: number;
    book: string;
    policy: ProducerQuotePolicy;
    referenceUnitPrice: number;
    storable: boolean;
    /** Recorded cost of stock this recipe no longer makes. */
    retainedUnitCost?: number;
    /** Turns of sales this seller holds unsold before cutting the price; absent = the market's `stockCoverTurns`. */
    holdTurns?: number;
    /** Lowest price the owner accepts, as a markup over last run's unit cost; absent = none. */
    floorMarkup?: number;
  }[];
  /**
   * Set for a store. A store makes nothing and has no outputs: households buy
   * goods through it at the producer's price and it keeps a markup. This is the
   * value of goods it can resell per unit of full run.
   */
  store?: { resaleValuePerRunUnit: number };
  /** Cash payment for the active workforce, independent of realized sales. */
  labourCost: number;
  /** Explicit site, cold-capacity and regulatory costs, independent of product prices. */
  otherOperatingCost: number;
  /**
   * The part of otherOperatingCost owed with no run at all (cold upkeep on
   * idle capacity). When present, the site bill follows the run actually made
   * down to this floor; absent, the site bill is not trued up.
   */
  idleOperatingCost?: number;
  /** Ongoing upkeep portion of otherOperatingCost, excluding regulatory charges. */
  reserveEligibleUpkeep?: number;
  overproductionMaintenance?: OverproductionMaintenancePlan;
  labourRecipientAccountId: string;
  operatingRecipientAccountId: string;
  inputStock: readonly PurchasedStock[];
  /** Already produced, unsold stock available beside current production. */
  outputStock: readonly ProducedStock[];
  /**
   * Units this plant sold last turn, for stock-cover markdown (stockCoverRules).
   * Absent means no markdown or write-down for this plant.
   */
  recentSoldUnits?: number;
  /** Units delivered per output last turn, keyed `${commodity}|${book}`; overrides the plant total. */
  recentSoldByOutput?: Readonly<Record<string, number>>;
  /** Prior offers for outputs whose shortage raise requires receipt-backed sellout. */
  recentOfferedByOutput?: Readonly<Record<string, number>>;
  /** Own ask per output last turn, keyed like recentSoldByOutput (producerShortageAskStage >= 2). */
  recentAskByOutput?: Readonly<Record<string, number>>;
  /**
   * Last turn's posted ask, its sales and its ask bracket per output, keyed like
   * recentSoldByOutput (autoAskRules bracketAsk). Absent = no bracket.
   */
  askBracketByOutput?: Readonly<Record<string, AskBracketReading>>;
  /** Last run's operating cost per unit made, for outputs with a price floor (runUnitCosts). */
  unitCostByOutput?: Readonly<Record<string, number>>;
  /** Run share the demand plan chose, before input and cash cuts; echoed on the receipt. */
  plannedRunShare?: number;
  /** Consecutive glut turns before this one (producerRunPlanStage); echoed on the receipt. */
  priorGlutTurns?: number;
  /**
   * Revenue one unit of physical output is expected to earn, from last turn's
   * realized prices and sell-through (salesAdvanceRules). Lets a run be
   * financed against its own sales; absent or 0 = no sales advance.
   */
  expectedUnitRevenue?: number;
  /**
   * Consecutive restart probes before this turn that did not pay for
   * themselves (restartProbeRules), read from last turn's receipt.
   */
  restartProbeFailures?: number;
}

/** Why a plant made less than its planned run this turn, recorded on its receipt. */
export type RunCutReason = "cash" | "inputs";

/** Cold upkeep inside a plan's site bill: owed with no run at all. Absent = the whole bill. */
export function idleUpkeep(p: ProductionPlan): number {
  return p.idleOperatingCost != null
    ? Math.min(p.otherOperatingCost, Math.max(0, p.idleOperatingCost))
    : p.otherOperatingCost;
}

/**
 * What each company needs in cash to run its plants at full physical output
 * this turn: fixed bills (cold upkeep on its sites, owed with no run), plus
 * wages, the running part of the site bill and the inputs its stock does not
 * cover, priced at the bid ceiling. The settlement scales a company's run by
 * the share of this its free cash covers; the state operating advance sizes
 * itself from the same total so the two cannot drift.
 */
export function producerRunBudget(
  plans: readonly ProductionPlan[],
  /** Price per input unit; absent = the bid ceiling. */
  inputUnitPrice?: (recipe: ProductionPlan["inputs"][number]) => number,
  /** Validated opening units by producer ID and commodity. Missing balances are zero. */
  openingInputs?: ReadonlyMap<string, ReadonlyMap<string, number>>
): {
  fixedBills: Map<string, number>;
  variableNeed: Map<string, number>;
} {
  const fixedBills = new Map<string, number>();
  const variableNeed = new Map<string, number>();
  for (const p of plans) {
    const full = p.capacityUnits * p.activeFraction * p.outputMultiplier;
    const idle = idleUpkeep(p);
    let spend = p.labourCost + (p.otherOperatingCost - idle);
    const owned = openingInputs?.get(p.id);
    for (const recipe of p.inputs) {
      let stock = owned?.get(recipe.commodity) ?? 0;
      if (!openingInputs) {
        for (const row of p.inputStock) if (row.commodity === recipe.commodity) stock += row.units;
      }
      spend +=
        Math.max(0, full * recipe.unitsPerOutput - stock) *
        (inputUnitPrice ? inputUnitPrice(recipe) : recipe.maximumUnitPrice);
    }
    fixedBills.set(p.accountId, (fixedBills.get(p.accountId) ?? 0) + idle);
    variableNeed.set(
      p.accountId,
      (variableNeed.get(p.accountId) ?? 0) + finite(spend, "run budget")
    );
  }
  return { fixedBills, variableNeed };
}

export interface ProducerInputReservation {
  id: string;
  producerId: string;
  commodity: string;
  supplierOfferId: string;
  units: number;
  unitPrice: number;
  /** Optional clearing priority (> 1 clears ahead of open-market priority 1). */
  priority?: number;
  /** When false, clears at the supplier's posted market ask (bounded by unitPrice) instead of a fixed contract price. */
  useContractPrice?: boolean;
}

export interface ProducerOperatingResult {
  id: string;
  /** Matching management-account entries between own sites; no treasury cash moves. */
  internalSupplyIncome?: number;
  internalSupplyCharge?: number;
  /** Own-site deliveries at the lane price, valuation only; they net to zero per company. */
  valuationCredit?: number;
  valuationCharge?: number;
  capacityUnits: number;
  activeUnits: number;
  /** Physical proposal before funded order matching constrains actual production. */
  plannedUnits: number;
  /** The plan's run share before input and cash cuts, read back by next turn's run rule. */
  plannedRunShare?: number;
  /** Consecutive glut turns before this turn, read back by the plan-recovery rule. */
  priorGlutTurns?: number;
  /** True when this turn's run was a restart probe financed against its own sales (restartProbeRules). */
  restartProbe?: boolean;
  /** Consecutive restart probes through this turn that did not pay for themselves; absent when 0. */
  restartProbeFailures?: number;
  /**
   * Share of the funded run that was actually made, when short inputs cut it:
   * wages and the running part of the site bill were billed on this share.
   * Absent when the plant made its whole funded run.
   */
  billedRunShare?: number;
  /** The scarcest major input when short inputs cut the run; set only with billedRunShare. */
  bindingInput?: string;
  /** Needed, arrived and missing units per major input, with the blocker when short. */
  inputReceipts?: InputReceipt[];
  /** Cold upkeep inside otherOperatingPaid plus arrears; not a cost of running. */
  idleOperatingCost?: number;
  /** Closing wear and this turn’s charge, which is included in operating cost. */
  overproductionMaintenance?: OverproductionMaintenanceReading;
  /**
   * Why the plant made less than it planned: the company's cash could not fund
   * the whole run, or short inputs cut it. Next turn's demand plan reads a cut
   * run as a stoppage, not as weak demand. Absent when the run was not cut.
   */
  runCutBy?: RunCutReason[];
  producedUnits: number;
  offeredUnits: number;
  soldUnits: number;
  deliveredUnits: number;
  /**
   * Set for a store. Goods and markup in the same money as the rest of the
   * result; `offeredUnits` and `soldUnits` count full-run capacity units the
   * store could resell and did resell, so throttles and streaks read it like any plant.
   */
  store?: {
    goodsBoughtWholesale: number;
    markupEarned: number;
    wholesaleByCommodity: Record<string, number>;
  };
  revenue: number;
  purchases: number;
  inputsConsumed: number;
  /**
   * Premium for minor-input units the plant ran without (makeDoRules.ts), paid
   * to the operating payee; any unpaid part is an operating payable. Absent when zero.
   */
  minorInputPremium?: number;
  /** Acquisition value lost from unused purchased inputs; not another cash charge. */
  inventoryWriteOff: number;
  labourPaid: number;
  otherOperatingPaid: number;
  /** Paid upkeep and maintenance, excluding the regulatory share of the site bill. */
  reserveEligibleUpkeepPaid?: number;
  labourArrears: number;
  otherOperatingArrears: number;
  operatingArrears: number;
  arrearsPaid: number;
  closingArrears: number;
  /** Purchases move cash into input stock; only consumption is an expense. */
  profit: number;
  /**
   * Inputs consumed by output that went to stock instead of a buyer this turn:
   * inventory at cost, not a loss. Reported beside profit, never moved as cash.
   * Output that could not be stored or was written down is lost, not stock, and
   * is left out.
   */
  unsoldProductionCost?: number;
  cashFlow: number;
  inputStock: PurchasedStock[];
  outputStock: ProducedStock[];
  /** Receipts on the same per-turn physical basis as purchases and inventory. */
  products: Array<{
    commodity: string;
    book: string;
    producedUnits: number;
    offeredUnits: number;
    soldUnits: number;
    internalDeliveredUnits: number;
    deliveredUnits: number;
    revenue: number;
    askingUnitPrice: number;
    /**
     * Value of own-site deliveries: what the company's short sites bid (stage
     * 2), otherwise the booked market value per unit (stage 3); absent otherwise.
     */
    captiveUnitValue?: number;
    /**
     * This plant's share of what the company's other sites asked for this good
     * this turn, filled from own supply or the market. Shared across the
     * company's plants of the good by active capacity. Absent when no own site
     * asked for it.
     */
    ownSiteDemandUnits?: number;
    realizedUnitPrice: number | null;
    /**
     * Only when some of this offer stayed unsold: buyers' unfilled units in the
     * same book, by why this ask did not reach them. Absent on older receipts.
     */
    unservedBy?: Partial<Record<OfferMissReason, number>>;
    /**
     * Units of this offer's outside sales by who bought them (see
     * fundedBuyerKind; `companies` for company accounts). Absent on older receipts.
     */
    soldTo?: Partial<Record<string, number>>;
    unsoldUnits: number;
    lostUnits: number;
    /** Ask bracket this ask was posted under (autoAskRules); absent = none. */
    askBracket?: AskBracket;
    /** The owner's price floor this ask was held to; absent = none set. */
    priceFloor?: PriceFloorBasis;
  }>;
}

export function finite(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}

export type QuoteVolumes = Map<
  string,
  {
    levels: Map<number, number>;
    owners: Map<string, Map<number, number>>;
    sortedPrices: number[];
  }
>;

export function indexQuoteVolumes(
  rows: readonly {
    commodity: string;
    book: string;
    ownerId: string;
    unitPrice: number;
    units: number;
  }[]
): QuoteVolumes {
  const books: QuoteVolumes = new Map();
  for (const row of rows) {
    const key = laneKeyOf(row.commodity, row.book);
    const book = books.get(key) ?? { levels: new Map(), owners: new Map(), sortedPrices: [] };
    book.levels.set(row.unitPrice, (book.levels.get(row.unitPrice) ?? 0) + row.units);
    const owned = book.owners.get(row.ownerId) ?? new Map<number, number>();
    owned.set(row.unitPrice, (owned.get(row.unitPrice) ?? 0) + row.units);
    book.owners.set(row.ownerId, owned);
    books.set(key, book);
  }
  for (const book of books.values())
    book.sortedPrices = [...book.levels.keys()].sort((a, b) => a - b);
  return books;
}

export function quoteVolumesExcept(
  books: QuoteVolumes,
  commodity: string,
  bookId: string,
  ownerId: string
) {
  const book = books.get(laneKeyOf(commodity, bookId));
  if (!book) return [];
  const owned = book.owners.get(ownerId);
  return book.sortedPrices.map((unitPrice) => ({
    unitPrice,
    units: Math.max(0, book.levels.get(unitPrice)! - (owned?.get(unitPrice) ?? 0)),
  }));
}

export function patchDirtyConsumerOrders<Household extends { accountId: string }>(
  orders: PurchaseOrder[],
  householdsById: ReadonlyMap<string, Household>,
  orderPositions: ReadonlyMap<string, readonly number[]>,
  dirtyHouseholds: ReadonlySet<string>,
  makeOrders: (household: Household) => PurchaseOrder[]
): PurchaseOrder[] | null {
  const updated: PurchaseOrder[] = [];
  for (const id of dirtyHouseholds) {
    const household = householdsById.get(id);
    const positions = orderPositions.get(id);
    if (!household || !positions) return null;
    const next = makeOrders(household);
    if (next.length !== positions.length) return null;
    for (let i = 0; i < next.length; i++) if (orders[positions[i]].id !== next[i].id) return null;
    for (let i = 0; i < next.length; i++) {
      orders[positions[i]] = next[i];
      updated.push(next[i]);
    }
  }
  return updated;
}

export function indexHouseholdOrderPositions(
  orders: readonly PurchaseOrder[],
  householdIds: ReadonlySet<string>
): Map<string, number[]> {
  const positionsById = new Map<string, number[]>();
  for (let i = 0; i < orders.length; i++) {
    const id = orders[i].accountId;
    if (!householdIds.has(id)) continue;
    const positions = positionsById.get(id) ?? [];
    positions.push(i);
    positionsById.set(id, positions);
  }
  return positionsById;
}

/**
 * Joint production and delivery: shrink proposed production until every
 * recipe is backed by funded, delivered inputs. Each trial uses the same
 * opening cash and stock; no preview transfers money. Only a company on a
 * sales advance spends past its cash, and only what its own sales repay.
 */
/** Units an output sold last turn: its own row when the receipt has product rows, else the plant total. */
export function recentSoldOf(
  p: ProductionPlan,
  commodity: string,
  book: string
): number | undefined {
  if (p.recentSoldUnits == null) return undefined;
  return p.recentSoldByOutput
    ? (p.recentSoldByOutput[`${commodity}|${book}`] ?? 0)
    : p.recentSoldUnits;
}
