import type { SiteStatement } from "@/lib/corporations/rules/siteStatement";
/**
 * Plant capacity, freight and profit payloads for the sector detail page.
 * `SectorPlantsSection` keeps the physical cost chain and production summary together.
 */
import type { PolicyStackRow } from "@/lib/corporations/plantsPnlBasis";
import type { RetoolHint } from "@/lib/corporations/retoolHint";

/**
 * One named reason capacity did not run this turn. Shares sum, with
 * `other`, to exactly the idle share of capacity - the run meter on the sector
 * page draws straight from these and must reconcile on screen.
 */
export interface PlantIdleCause {
  /** Stable key the UI maps to a label, colour and tooltip. */
  cause:
    | "inputs"
    | "demand"
    | "ramping"
    | "losing"
    | "held"
    | "cash"
    | "strike"
    | "disaster"
    | "policy"
    | "staffing"
    | "deposits"
    | "mothballed"
    | "other";
  /** Capacity units that did not run for this reason, units/day. */
  units: number;
  /** Configured branch share, before idle and mothball caps. Only for bank. */
  capacityShare?: number;
  /**
   * Named cause label: the input that cut a held or input stop, or the binding
   * deposit resource for deposits. Absent means cash held a held stop.
   */
  heldInput?: string;
}

/** One outstanding capacity build order, already turned into countdown form. */
export interface PlantBuildOrderView {
  /** Index into the persisted `buildQueue` - the cancel command's `orderIndex`. */
  orderIndex: number;
  unitsOrdered: number;
  /** Units delivered into capacity so far (ramps up for a smooth order). */
  unitsDelivered: number;
  /** Plant quantum stamped when the order was placed; falls back to the sector's current size. */
  plantUnits?: number;
  /** True when this order ramps in per turn rather than landing all at once. */
  smooth: boolean;
  /**
   * Capacity units added on every turn of the ramp; 0 when the order lands all
   * at once or in whole-plant steps that skip turns (`steadyUnitsPerTurn`).
   */
  unitsPerTurn: number;
  /** Next turn this order adds capacity; null once it has landed (`nextArrivalTurn`). */
  nextArrivalTurn: number | null;
  costPaidAnchor: number;
  startTurn: number;
  onlineTurn: number;
  /** Turns still to run before the capacity fully lands. 0 = lands next turn. */
  turnsRemaining: number;
  /** True when the shortage speed-up shortened this order's remaining window. */
  accelerated: boolean;
  /**
   * Completion turn this order carried before the speed-up. Null when the
   * order was never brought forward.
   */
  acceleratedFromTurn: number | null;
  /** Fraction of capacity DELIVERED so far, 0-1. */
  progress: number;
  /** Set on material-gated Phase 2 build orders. */
  capexMode?: "material_v1";
  escrowAnchor?: number;
  initialEscrowAnchor?: number;
  spentOnMaterialsAnchor?: number;
  awaitingFunding?: boolean;
  bottleneckCommodity?: string | null;
  bomTotal?: Partial<Record<string, number>>;
  bomDelivered?: Partial<Record<string, number>>;
}

/**
 * Everything the plants-mode sector page needs that the pre-plants payload had
 * no home for. Present only under `marketSystemMode >= "plants"`; `null`
 * otherwise, which is what keeps every non-plants world rendering the old page
 * byte-for-byte.
 *
 * MONEY UNITS: every `*Anchor` field is ₳ (economic anchor) on the DAILY basis
 * `sector.revenue` uses - NOT the corp-currency basis the `financials` block
 * ships in. The two are deliberately different: the plants block is a physical
 * statement about one plant in one host economy, so it stays in the currency
 * the commodity ledger prices in.
 *
 * UNIT UNITS: every `*Units` field is output units per financial day, the same
 * basis as `capitalStock` / `producedUnits`.
 */
export interface SectorPlantsSection {
  /** Why the plan sits where it does and what next turn brings (sectorRunReport). Funded worlds only. */
  runReport?: import("./sectorRunReport").RunReport | null;
  /** Persisted whole facilities owned by this sector. */
  plantCount: number;
  retirement?: import("@/lib/corporations/rules/plantRetirement").PlantRetirementQuote | null;
  /** The strategy the sector runs; with the lane it decides plant size. */
  strategyId?: string | null;
  /** Installed capacity, units/day. Null before the sector's first plants turn. */
  capacityUnits: number | null;
  /** Units the plants actually made this turn. Null until a plants turn has run. */
  producedUnits: number | null;
  /** Units that found a buyer. Null until a plants turn has run. */
  soldUnits: number | null;
  /** Daily-equivalent sales quantities from one settled turn, including offers from stock. */
  settledOffer?: {
    turn: number;
    offered: number;
    sold: number;
    ownSites: number;
    unsold: number;
  };

  /** A store's settled turn: goods bought, sold to households, markup, running costs. */
  storeLedger?: import("@/lib/stores/rules/storeLedgerView").StoreLedgerView;
  /** Reconciled stock-holding retail shelf P&L when Retail V2 is active. */
  stockStoreLedger?: import("@/lib/stores/rules/stock/liveAdapter").StockStoreLedgerView;
  /** World switch for Retail V2 (stock-holding stores and site playbooks). */
  retailV2Enabled?: boolean;
  /** Units handed free to the company's own sites (funded market). Not sales, not unsold. */
  ownSiteUnits: number | null;
  /** producedUnits − soldUnits − ownSiteUnits, floored at 0. */
  unsoldUnits: number | null;
  /** capacityUnits − producedUnits, floored at 0. */
  idleUnits: number | null;
  /** soldUnits / producedUnits, 0-1. Null when nothing was produced. */
  fillRate: number | null;
  /** Named reasons behind `idleUnits`. Sums to `idleUnits`. */
  idleCauses: PlantIdleCause[];
  /** State-scoped output labels: these sell only in this state. */
  localMarketOutputs: string[];
  mothballed: boolean;
  /**
   * Present while autopilot is on and the owner's manual restart holds off
   * automatic mothballing: the first turn autopilot may mothball it again.
   */
  autopilotHoldUntilTurn?: number;
  /** Outstanding build orders, oldest first. */
  buildQueue: PlantBuildOrderView[];
  /** ₳ paid for capacity that is not productive yet. */
  constructionInProgressAnchor: number;
  /** Capacity lost per turn with no investment, as a fraction (0.001 = 0.1%/turn). */
  depreciationPerTurn: number;
  /** Turns a new build in this sector takes to come online. */
  buildTurns: number;
  workers: number;
  /** Headcount this capacity would employ if every role could be filled. */
  workersDesired: number;
  /** Actual workers divided by desired workers, after the hiring ramp. */
  labourStaffingFactor: number;
  /** NPC unionization pressure, 0-100. */
  unionizationPct: number;
  /** Workers needed per unit/day of capacity at this era. */
  laborIntensity: number;
  /** Launch-safety governor state - the "market support" pill. */
  governor: {
    /** True while the ramp is still running (the governor is still holding). */
    active: boolean;
    startTurn: number | null;
    rampTurns: number;
    /** Turns until the governor is fully faded out. 0 when done. */
    turnsRemaining: number;
    /** Max fractional deviation the governor still allows. */
    cap: number;
  };
  /**
   * Weighted expansion appetite across the output mix, including latent demand.
   * It can remain positive while one output has no unmet demand. It is not an
   * all-output sell-through limit. Use measuredDemandGapUnits for automatic
   * sizing.
   *
   * 0 while `roomHeldByOwnIdle`: this sector's own idle capacity reaches the
   * market before any new build would.
   */
  demandGapUnits: number;
  /** Conservative construction-capacity room after idle capacity and queues; excludes latent demand. */
  measuredDemandGapUnits?: number | null;
  /** Cash-backed orders in each output's actual market. National rows include the region. */
  buildDemand?: import("@/lib/corporations/rules/fundedBuildDemand").BuildDemandRow[];
  buildDemandTurn?: number;
  strategyBuildRoom?: Record<string, number | null>;
  /**
   * True when this sector's own demand throttle bound last turn. Its idle
   * capacity is what buyers' room fills first (output can climb by the probe
   * margin each turn while sales keep up), so the room to BUILD reads 0 rather
   * than quoting the market gap beside a plant that is itself held back
   */
  roomHeldByOwnIdle?: boolean;
  /**
   * Present while the plant is selling under its demand-limited run. Once
   * `turns` passes `graceTurns`, active capacity the market will not buy
   * retires a little each turn. Parked capacity is exempt. Absent for a plant
   * with a funded sale record: the streak is counted on the legacy fill.
   */
  idleRetirement?: {
    /** Consecutive turns the plant has been demand-limited into a glut. */
    turns: number;
    /** Turns allowed before any capacity retires. */
    graceTurns: number;
    /** Capacity units retired at the end of the last turn. */
    retiredUnits: number;
  };
  /**
   * Set when the demand throttle holds this plant down because the valuable
   * part of its output is oversupplied and another strategy for the same
   * sector would sell into a shortage here (ticket 1370 follow-up). Advisory.
   */
  retoolHint: RetoolHint | null;
  currentTurn: number;
  /**
   * Everything the build dialog needs to price an order CLIENT-SIDE. Build cost
   * is exactly linear in units, so shipping the per-unit breakdown once lets the
   * stepper update instantly instead of round-tripping the preview endpoint on
   * every keystroke - and it is the same `computeBuildCost` the command charges.
   */
  activeCapacityPercent?: number;
  operatingLimit?: {
    billId?: string;
    /** Full sanctions between the owner's country and the host, rather than a law or licence. */
    sanctions?: boolean;
    percent: number;
    expiresTurn: number;
  };
  capacityRecovery?: { coldUpkeepFraction: number; coldUpkeepDailyAnchor: number };
  /** Names the missing input when no investment forecast could be built. */
  investmentWithheld?: import("@/lib/corporations/investment/rules").InvestmentWithheldReason;
  investment?: {
    overheadDailyAnchor: number;
    /** One turn of company running costs; null when liabilities or current costs are unknown. */
    operatingReserveAnchor?: number | null;
    /** Loans, bonds or arrears outstanding, so automatic sizing is withheld. */
    indebted?: boolean;
    taxRatePercent: number;
    freightNetCostDailyAnchor?: number;
    inventoryRevenueDailyAnchor?: number;
    bondReference?: import("@/lib/corporations/investment/rules").InvestmentBondReference | null;
  };
  buildQuote: {
    financing?: import("@/lib/banking/rules/constructionRequest").ConstructionFinanceView;
    /** Base ₳ per unit at this era, before the multipliers below. */
    unitPriceAnchor: number;
    expansionMultiplier?: number;
    buildPriceScaleMultiplier?: number;
    /** Price share charged for the first facility in a new market (1 = no discount). */
    foundingMultiplier?: number;
    dominanceMultiplier: number;
    /** The part of {@link dominanceMultiplier} that comes from market share alone. */
    localDominanceMultiplier?: number;
    /**
     * Commodity-level toll inputs: what the firm could make of each commodity
     * this sector produces against world demand. The dialog re-prices order
     * sizes from these with the shared ramp.
     */
    commodityToll?: {
      models: import("@/lib/corporations/rules/commodityDominanceRamp").CommodityTollModel[];
      ratioNow: number;
    };
    rateMultiplier: number;
    acumenMultiplier: number;
    techMultiplier: number;
    hostPriceMultiplier: number;
    /** Blended live BOM multiplier (1 when the 24-turn live BOM ramp is off). */
    liveBomMultiplier?: number;
    /** Active 24-turn live BOM ramp share in `[0, 1]`. */
    liveBomShare?: number;
    /** Full host-market live-to-base BOM price index for this sector. */
    liveBomPriceIndex?: number;
    /** Phase 2 material-gated capex active for new cash builds. */
    materialCapexEnabled?: boolean;
    /** Contingency escrow buffer rate applied above live BOM cost when material-gated capex is on. */
    escrowBufferRate?: number;
    /** Total material escrow (live BOM + contingency buffer) per unit when material-gated capex is on. */
    escrowPerUnitAnchor?: number;
    /** Refundable contingency buffer per unit when material-gated capex is on. */
    escrowBufferPerUnitAnchor?: number;
    /** Calendar/financed construction cost per unit (excludes material escrow buffer and follows the live BOM ramp). */
    financedPerUnitAnchor?: number;
    /** Physical capital-goods cost per unit (excludes dominance and financing surcharges). */
    materialPerUnitAnchor?: number;
    /** Undelivered capacity units currently queued on this sector (feeds sublinear site pacing). */
    queuedUndeliveredUnits?: number;
    /** Per-facility itemized BOM preview rows; row spend sums to 1 facility's material budget. */
    bomLines?: import("@/lib/corporations/rules/capexBom").CapexBomLine[];
    /** unitPriceAnchor × every multiplier - the ₳ of CONSTRUCTION per unit. */
    perUnitAnchor: number;
    /**
     * C9: cross-currency transaction fee rate the server also charges on top of
     * the construction cost (`corpToSectorCountrySpread`, SECTOR_FX_SPREAD),
     * 0 when the corp and the host country share a currency.
     *
     * It is strictly proportional to the construction cost, so the client can
     * quote it exactly rather than guessing - which is the point. Quoting
     * `perUnitAnchor × units` alone under-quoted every foreign build and let the
     * dialog offer an order the server then refused for insufficient capital.
     */
    fxSpreadRate: number;
    /** perUnitAnchor × (1 + fxSpreadRate) - the ₳ per unit actually charged. */
    perUnitChargedAnchor: number;
    /** Corp's spendable capital, normalized to ₳ so the dialog can gate on it. */
    corpCapitalAnchor: number;
    /** Running bills and expected sales of one turn, from the last settled receipts (build warning). */
    runningBillsAnchor?: number;
    runRevenueAnchor?: number;
    /** Largest whole order the corp can afford, fee included. */
    maxAffordableUnits: number;
  };
  /**
   * The modifiers behind `pnl.policyAnchor`, already in money and summing to it
   * exactly. Empty when there is no stack to explain, or on the fallback path
   * where the credit cannot be separated from the residual.
   */
  policyStack: PolicyStackRow[];
  /**
   * The physical profit and loss, ₳/day. Reconciles by construction:
   * `profit = revenue - inputs - labour - upkeep - compliance + policy
   * - otherOperating - growthAndBuild - freightCost`, with freight earnings
   * included in revenue. The physical lines come from `plantsPnl`; freight
   * settles separately. Absent that row it falls back to inverting
   * the margin, where `otherOperating` is the solved residual that makes the
   * same identity hold.
   */
  pnl: {
    /** Site accounts in anchor currency per financial day. */
    statement?: SiteStatement;
    revenueAnchor: number;
    inputsAnchor: number;
    labourAnchor: number;
    upkeepAnchor: number;
    complianceAnchor: number;
    /**
     * The policy/tech modifier stack as money: tariffs, subsidies, state
     * metrics, regional conditions, tech bonuses, strategy transition, the SOE
     * and nationalization terms. POSITIVE is a credit that lowers cost.
     *
     * Under plants this is the ONLY channel by which any of those modifiers
     * reaches profit, so showing it is the difference between a player seeing
     * their subsidy and a player seeing an unexplained residual. 0 on the
     * fallback path, where the credit is still buried in `otherOperatingAnchor`
     * and cannot be separated.
     */
    policyAnchor: number;
    /** The same stack in percentage points of revenue, after the soft cap. */
    policyPp: number;
    otherOperatingAnchor: number;
    /**
     * `otherOperatingAnchor` split into named parts: overheads (signed, a
     * negative value is a credit), stock carrying cost, disaster and crisis
     * losses, and what none of them explain. They sum to `otherOperatingAnchor`.
     * Absent on the fallback path.
     */
    otherBreakdown?: {
      overheadAnchor: number;
      inventoryCarryAnchor: number;
      eventsAnchor: number;
      remainderAnchor: number;
      /** Funded turns: the site running bill net of idle upkeep. */
      siteRunningAnchor?: number;
      /** Funded turns: premium paid for minor inputs the plant ran without. */
      minorInputPremiumAnchor?: number;
      /** Funded turns: bought inputs that went unused and were written off. */
      inventoryWriteOffAnchor?: number;
      /** Funded turns: management overhead on the revenue sold. */
      managementOverheadAnchor?: number;
      dominanceCostAnchor?: number;
      /** False when the turn was recorded before management overhead was stored. */
      managementOverheadRecorded?: boolean;
    };
    internalSupplyDiscountAnchor?: number;
    internalSupplyIncomeAnchor?: number;
    /**
     * Funded turn: what the plant sold, before revenue effects, ₳ per day.
     * `revenueAnchor` is sales plus the effects below, so the lines add up.
     */
    salesRevenueAnchor?: number;
    /** Funded turn: each fit, policy, event or dominance effect that applied, in money. */
    revenueEffects?: { key: string; label: string; anchor: number }[];
    /** Funded turn: government subsidy paid beside profit, not sales revenue, ₳ per day. */
    subsidyReceivedAnchor?: number;
    /** Funded turn: share of the monopoly charge paid to this smaller rival, ₳ per day. */
    rivalPayoutAnchor?: number;
    internalSupplyChargeAnchor?: number;
    /** Funded turn: intra-group rebate returned by this seller sector, ₳ per day. */
    groupSupplyRebatePaidAnchor?: number;
    /** Funded turn: intra-group rebate refunded to this buyer sector, ₳ per day. */
    groupSupplyRebateReceivedAnchor?: number;
    /**
     * Free internal transfers: what this site sent to the company's own sites
     * last turn at its own asking price, ₳ per day. A memo, not booked; only
     * the net margin counts it. Absent when priced or none.
     */
    ownSiteMemoAnchor?: number;
    freightCostAnchor?: number;
    freightIncomeAnchor?: number;
    growthAndBuildAnchor: number;
    profitAnchor: number;
    /** Part of `otherOperatingAnchor` attributable to active crises. */
    financialEventsAnchor: number;
    /** revenue / soldUnits - what a unit actually fetched. */
    avgSalePriceAnchor: number | null;
    /** profit / producedUnits - the per-unit margin the dialog pays back on. */
    profitPerUnitAnchor: number | null;
  };
  /**
   * The three-number headline: what the sector page leads with so a player
   * never reads "43% margin" and "no money coming in" on the same screen.
   * Everything here is computed from the same telemetry the pnl block reads,
   * so the headline can never disagree with the money chain below it.
   */
  truth: {
    /**
     * Share of output that found a buyer, 0-1: soldUnits / producedUnits, as
     * `fillRate`, falling back to the engine's `soldFraction` only when the
     * unit counts are missing. Null before the first plants turn.
     */
    soldFraction: number | null;
    /**
     * Per-output breakdown behind the blended headline. A multi-output sector
     * can clear one commodity fully and another barely; the blend alone reads
     * as though the short commodity is the one not selling. Empty when
     * clearing has not written the per-commodity split.
     */
    soldByCommodity: { commodity: string; fraction: number }[];
    /**
     * Share of offered output (0..1) that no freight network could place last
     * turn. The other half of the shortfall `soldFraction` reports: on screen
     * the two look identical and they mean opposite things, because a demand
     * shortfall says cut output while a delivery shortfall says buy freight or
     * build somewhere else. 0 when the engine wrote nothing. Null for a plant
     * with a funded sale record: the legacy pass measures it against a fill the
     * plant was not paid on.
     */
    deliveryLimitedFraction: number | null;
    deliveryLimitedFreightClass: "bulk" | "special" | "grid" | null;
    /**
     * Which record the sales figures come from: the funded settlement the plant
     * was paid on, or the legacy market estimate where there is none.
     */
    salesBasis?: "settlement" | "estimate";
    /**
     * Consecutive turns the legacy market estimate put the plant under half its
     * output (see strandedPlant.ts). Null for a plant with a funded sale record,
     * which is judged on the settlement instead.
     */
    lowFillTurns: number | null;
    /** The not-selling warning the sector page shows, or null (see rules/strandedWarning.ts). */
    strandedWarning?: import("@/lib/corporations/rules/strandedWarning").StrandedWarning | null;
    /** The CEO's opt-in to sell to outside buyers before the company's own plants. */
    sellOutsideFirst?: boolean;
    /**
     * Inventory of unsold storable output (design-realization-legs §6): the
     * toggle state plus the pile. Null-ish zeros before the first inventory
     * turn.
     */
    inventory: {
      stockpileUnsold: boolean;
      runFullToStockpile?: boolean;
      hasStorableOutput?: boolean;
      heldUnits: number;
      heldValueAnchor: number;
      byCommodity: { commodity: string; units: number }[];
      drainedUnits: number;
      spoiledUnits: number;
    };
    /**
     * Realized revenue per unit PRODUCED (not per unit sold): what a unit
     * coming off the line actually brought in, unsold units included at zero.
     * Null when nothing was produced.
     */
    receivedPerUnitAnchor: number | null;
    /**
     * Operating cost per unit produced: inputs, wages, upkeep on idle
     * capacity, compliance and other opex (the full `maintenanceNet + labour`
     * bill), spread over every unit made. Null when nothing was produced.
     */
    costPerUnitAnchor: number | null;
    /**
     * Net margin: realized profit over realized revenue, in percent, with the
     * whole bill (unsold output included) netted out of profit. This is the
     * full-cost counterpart to the stored `effectiveProfitMargin`, which
     * excludes upkeep, compliance, inventory carry, growth and freight.
     * Floored at -999.9 for a sector that sold nothing but paid
     * its bill; null when there was neither revenue nor cost.
     */
    fillAdjustedMarginPct: number | null;
    /**
     * Break-even against construction in progress: how the money already sunk
     * into unbuilt capacity relates to what the sector clears per turn.
     * `turns` is set only for status "turns".
     */
    breakEven: {
      status: "profitable_now" | "turns" | "not_at_current_fills";
      turns: number | null;
    };
  };
}
