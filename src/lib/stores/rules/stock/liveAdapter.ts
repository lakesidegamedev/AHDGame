/**
 * Portable adapter bridging live game sectors, bilateral supply agreements,
 * and the Retail V2 switch into the stock-holding retail turn rules.
 * Plain data in, plain data out: no database, clock, rng, env, or network.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import { assortmentProfile } from "./assortment";
import {
  channelRowReconciles,
  householdChannelLedger,
  type HouseholdChannelLedgerRow,
} from "./channelLedger";
import { storeScopeMultiplier, type ConglomerateScopeOverrides } from "./conglomerateScope";
import {
  computeRetailAffordabilityTelemetry,
  type RetailAffordabilityStateSummary,
} from "@/lib/politicalEconomy/rules/retailPolicyBridge";
import {
  clearWholesaleWithSuppliers,
  type SupplierTurnOutcome,
  type SupplyContract,
  type WholesaleSupplier,
} from "./contracts";
import { summarizeRetailFreight, type RetailFreightSummary } from "./logistics";
import { recommendedRetailPricing } from "./pricing";
import {
  resolveRetailSectorConfig,
  type RetailSectorConfig,
  type RetailSectorStockState,
} from "./sectorConfig";
import { stockUnitsReconcile, stockValueReconciles, type StoreTurnLedger } from "./stockLedger";
import {
  RETAIL_SPOILAGE_PER_TURN,
  strategyRules,
  targetCoverForGood,
  variableCostPerUnit,
} from "./strategies";
import {
  retailTransitionPhase,
  settleLegacyPassThroughSlice,
  splitBudgetsForTransition,
  transitionRestockFloors,
  type RetailTransitionPhase,
} from "./transition";
import { receiveRestock, runShelfTurn, type RetailPolicyInputs } from "./turn";
import {
  DEFAULT_RETAIL_PARAMS,
  STORE_GOODS,
  type GoodMap,
  type RetailParams,
  type StateBudgets,
  type StockedStore,
  type StoreGood,
  type StorePricing,
} from "./types";

export interface LiveRetailSectorInput {
  sectorId: string;
  corporationId: string;
  stateId: string;
  strategyId?: string | null;
  capacityUnits: number;
  retailConfig?: RetailSectorConfig | null;
  retailStockState?: RetailSectorStockState | null;
  ownerDistinctSectorTypes?: number;
  serviceBonus?: number;
}

export interface LiveRetailSwitchConfig {
  retailV2Enabled?: boolean;
  legacyMarkup?: number;
  politicalEconomyV2Enabled?: boolean;
}

export interface StockStoreLedgerDisplayRow {
  key:
    | "revenue"
    | "legacy_markup"
    | "cogs"
    | "spoilage"
    | "fixed_inputs"
    | "variable_inputs"
    | "interstate_freight"
    | "complexity"
    | "scope";
  label: string;
  /** Signed daily-rate value in the sector's currency (positive = income, negative = cost). */
  value: number;
}

export interface StockStoreLedgerView {
  turn: number;
  rows: StockStoreLedgerDisplayRow[];
  /** Exact sum of `rows`, matching daily operating profit. */
  operatingProfit: number;
  freightUnitsLocalDaily: number;
  freightUnitsInterstateDaily: number;
  /** Turn amounts, already converted to the display currency. Omitted on older responses. */
  stockPurchases?: number;
  shelfCashBeforeCosts?: number;
  closingStockValue: number;
  unitsSoldDaily: number;
}

/** Resolves Retail V2 activation for one turn from the gameConfig switch (immediate on/off). */
export function resolveRetailV2Phase(
  config: LiveRetailSwitchConfig | null | undefined,
  turn: number
): RetailTransitionPhase | null {
  if (config?.retailV2Enabled !== true) return null;
  return retailTransitionPhase(null, turn);
}

/** Converts a live retail sector document into a StockedStore ready for `runShelfTurn`. */
export function buildStockedStoreFromSector(input: {
  sector: LiveRetailSectorInput;
  worldEpoch: string;
  wholesale: Readonly<Record<StoreGood, number>>;
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>;
  params?: RetailParams;
  scopePolicy?: ConglomerateScopeOverrides;
}): { store: StockedStore; resolvedPricing: StorePricing } {
  const { sector, wholesale, inputPrices } = input;
  const params = input.params ?? DEFAULT_RETAIL_PARAMS;
  const cfg = resolveRetailSectorConfig(sector.strategyId, sector.retailConfig);
  const rules = strategyRules(cfg.strategyId);
  const assort = assortmentProfile(cfg.range.length);
  const scopeCostMultiplier = storeScopeMultiplier(
    sector.ownerDistinctSectorTypes,
    input.scopePolicy
  );
  const prevState =
    sector.retailStockState?.worldEpoch === input.worldEpoch ? sector.retailStockState : null;

  let resolvedPricing: StorePricing;
  if (cfg.pricingMode === "manual") {
    resolvedPricing = {
      basis: cfg.basis,
      blanketMarkup: cfg.blanketMarkup,
      overrides: cfg.overrides,
      lossLeader: cfg.lossLeader,
    };
  } else {
    const varUnit =
      variableCostPerUnit(rules, inputPrices) +
      assort.complexityCostPerUnit +
      (rules.reach === "country"
        ? 0.5 * rules.outsideStateFreight * (inputPrices.freight ?? 1)
        : 0);
    const variableCostRatioByGood: GoodMap<number> = {};
    const shareByGood: GoodMap<number> = {};
    for (const g of cfg.range) {
      const cover = targetCoverForGood(
        {
          strategyId: cfg.strategyId,
          targetCoverTurns: cfg.targetCoverTurns,
          targetCoverByGood: cfg.targetCoverByGood,
        },
        g
      );
      const spoilCarry =
        RETAIL_SPOILAGE_PER_TURN[g] * rules.spoilageMultiplier * assort.spoilageMultiplier * cover;
      variableCostRatioByGood[g] =
        (varUnit * scopeCostMultiplier) / Math.max(1e-6, wholesale[g]) + spoilCarry;
      shareByGood[g] = 0.28;
    }
    resolvedPricing = recommendedRetailPricing({
      mode: cfg.pricingMode,
      range: cfg.range,
      reach: rules.reach,
      shareByGood,
      elasticity: params.choiceElasticity * assort.elasticityMultiplier,
      friction: params.friction,
      variableCostRatioByGood,
    });
  }

  // Goods removed from the range still occupy space and age at their original cost.
  const shelves: StockedStore["shelves"] = { ...prevState?.shelves };
  const expectedSales: GoodMap<number> = {};
  const referenceWholesale: GoodMap<number> = {};
  const lastOrder: GoodMap<number> = {};
  for (const g of cfg.range) {
    shelves[g] ??= { units: 0, averageCost: wholesale[g] };
    expectedSales[g] = prevState?.expectedSales[g] ?? 0;
    referenceWholesale[g] = prevState?.referenceWholesale[g] ?? wholesale[g];
    lastOrder[g] = prevState?.lastOrder[g] ?? 0;
  }

  return {
    resolvedPricing,
    store: {
      id: sector.sectorId,
      ownerId: sector.corporationId,
      homeStateId: sector.stateId,
      strategyId: cfg.strategyId,
      capacityUnits: Math.max(0, sector.capacityUnits),
      range: cfg.range,
      pricing: resolvedPricing,
      targetCoverTurns: cfg.targetCoverTurns,
      targetCoverByGood: cfg.targetCoverByGood,
      opportunisticBuying: cfg.opportunisticBuying,
      serviceBonus: sector.serviceBonus,
      ownerDistinctSectorTypes: sector.ownerDistinctSectorTypes,
      shelves,
      expectedSales,
      referenceWholesale,
      lastOrder,
      memory: prevState?.memory ?? {},
    },
  };
}

export interface LiveStockRetailTurnResult {
  phase: RetailTransitionPhase;
  stockStateBySectorId: Record<string, RetailSectorStockState>;
  ledgerBySectorId: Record<string, StoreTurnLedger>;
  freightSummary: RetailFreightSummary;
  /** Physical retail freight units demanded per state (local + interstate origin). */
  freightUnitsByState: Record<string, { localUnits: number; interstateUnits: number }>;
  channels: HouseholdChannelLedgerRow[];
  suppliers: SupplierTurnOutcome[];
  affordabilityByState: Record<string, RetailAffordabilityStateSummary>;
  reconciled: boolean;
}

/** Runs one complete stock-holding retail turn for a country (with optional 48-96t phase-in). */
export function applyStockRetailTurn(input: {
  worldEpoch: string;
  turn: number;
  stateIds: readonly string[];
  sectors: readonly LiveRetailSectorInput[];
  budgets: StateBudgets;
  wholesale: Readonly<Record<StoreGood, number>>;
  inputPrices: Readonly<Partial<Record<CommodityType, number>>>;
  inputAvailability: Readonly<Partial<Record<CommodityType, number>>>;
  suppliers: readonly WholesaleSupplier[];
  contracts: readonly SupplyContract[];
  config?: LiveRetailSwitchConfig | null;
  params?: RetailParams;
  policy?: RetailPolicyInputs;
}): LiveStockRetailTurnResult {
  const params = input.params ?? DEFAULT_RETAIL_PARAMS;
  const phase =
    resolveRetailV2Phase(input.config, input.turn) ?? retailTransitionPhase(null, input.turn);

  const built = input.sectors.map((sector) =>
    buildStockedStoreFromSector({
      sector,
      worldEpoch: input.worldEpoch,
      wholesale: input.wholesale,
      inputPrices: input.inputPrices,
      params,
      scopePolicy: input.policy?.scopePolicy,
    })
  );
  const stores = built.map((b) => b.store);
  const pricingById = new Map(built.map((b) => [b.store.id, b.resolvedPricing]));

  const { legacyBudgets, stockedBudgets } = splitBudgetsForTransition(
    input.budgets,
    phase.stockShare
  );
  const legacySlice =
    phase.legacyShare > 0
      ? settleLegacyPassThroughSlice({
          stores,
          stateIds: input.stateIds,
          legacyBudgets,
          wholesale: input.wholesale,
          legacyMarkup: phase.legacyMarkup,
          inputAvailability: input.inputAvailability,
        })
      : null;
  const restockFloors =
    phase.active && phase.restockLeadShare > 0
      ? transitionRestockFloors({
          stores,
          stateIds: input.stateIds,
          budgets: input.budgets,
          wholesale: input.wholesale,
          restockLeadShare: phase.restockLeadShare,
        })
      : undefined;

  const shelfTurn = runShelfTurn({
    stores,
    stateIds: input.stateIds,
    budgets: stockedBudgets,
    wholesale: input.wholesale,
    inputPrices: input.inputPrices,
    inputAvailability: input.inputAvailability,
    params,
    policy: input.policy,
    transition:
      phase.active || phase.legacyShare > 0
        ? {
            idleFixedCostShare: phase.idleFixedCostShare,
            legacyMarkupByStore: legacySlice?.markupByStore,
            legacyUnitsByStore: legacySlice?.unitsByStore,
            legacyUsedCapacityByStore: legacySlice?.usedCapacityByStore,
            restockFloorByStore: restockFloors,
          }
        : undefined,
  });

  const fills: { storeId: string; good: StoreGood; units: number; unitCost: number }[] = [];
  const directFill: Record<string, number> = {};
  const directCashSpent: Record<string, number> = {};
  const directUnitsBought: Record<string, number> = {};
  const supplierOutcomes: SupplierTurnOutcome[] = [];

  for (const good of STORE_GOODS) {
    const price = Math.max(1e-9, input.wholesale[good]);
    const directSpendWanted: Record<string, number> = {};
    for (const c of shelfTurn.channels) {
      if (c.good !== good) continue;
      directSpendWanted[`${c.stateId}|${good}`] = c.directSpendWanted;
    }
    if (legacySlice) {
      for (const lc of legacySlice.channels) {
        if (lc.good !== good) continue;
        const key = `${lc.stateId}|${good}`;
        directSpendWanted[key] =
          (directSpendWanted[key] ?? 0) + lc.storeWholesaleWanted + lc.directSpendWanted;
      }
    }
    const cleared = clearWholesaleWithSuppliers({
      good,
      marketPrice: price,
      suppliers: input.suppliers,
      contracts: input.contracts,
      directSpendWanted,
      orders: shelfTurn.orders,
    });
    for (const f of cleared.fills)
      fills.push({ storeId: f.storeId, good: f.good, units: f.units, unitCost: f.unitCost });
    for (const [k, v] of Object.entries(cleared.directFill)) directFill[k] = v;
    for (const [k, v] of Object.entries(cleared.directCashSpent)) directCashSpent[k] = v;
    for (const [k, v] of Object.entries(cleared.directUnitsBought)) directUnitsBought[k] = v;
    supplierOutcomes.push(...cleared.suppliers);
  }

  const settledLegacy = legacySlice
    ? (() => {
        const markupByStore: Record<string, number> = {};
        const unitsByStore: Record<string, number> = {};
        for (const lc of legacySlice.channels) {
          const key = `${lc.stateId}|${lc.good}`;
          const fill = directFill[key] ?? 1;
          for (const [id, m] of Object.entries(lc.markupByStore)) {
            markupByStore[id] = (markupByStore[id] ?? 0) + m * fill;
          }
          for (const [id, u] of Object.entries(lc.unitsByStore)) {
            unitsByStore[id] = (unitsByStore[id] ?? 0) + u * fill;
          }
        }
        return {
          markupByStore,
          unitsByStore,
          inputPrices: input.inputPrices,
          idleFixedCostShare: phase.idleFixedCostShare,
          scopePolicy: input.policy?.scopePolicy,
        };
      })()
    : undefined;

  const closed = receiveRestock(shelfTurn, fills, settledLegacy);
  const storeUnitsByKey: Record<string, number> = {};
  for (const s of shelfTurn.sales) {
    const k = `${s.stateId}|${s.good}`;
    storeUnitsByKey[k] = (storeUnitsByKey[k] ?? 0) + s.units;
  }
  const channels = householdChannelLedger({
    channels: shelfTurn.channels,
    storeUnits: storeUnitsByKey,
    directFill,
    directCashSpent,
    directUnitsBought,
    wholesale: input.wholesale,
    legacy: legacySlice?.channels,
  });

  const freightSummary = summarizeRetailFreight(closed.freightDemand);
  const freightUnitsByState: Record<string, { localUnits: number; interstateUnits: number }> = {};
  for (const f of closed.freightDemand) {
    const cur = freightUnitsByState[f.homeStateId] ?? { localUnits: 0, interstateUnits: 0 };
    cur.localUnits += f.localUnits;
    cur.interstateUnits += f.interstateUnits;
    freightUnitsByState[f.homeStateId] = cur;
  }

  const stockStateBySectorId: Record<string, RetailSectorStockState> = {};
  const ledgerBySectorId: Record<string, StoreTurnLedger> = {};
  let reconciled = channels.every((c) => channelRowReconciles(c));

  const ledgers = new Map(closed.ledgers.map((ledger) => [ledger.storeId, ledger]));
  for (const store of closed.stores) {
    const ledger = ledgers.get(store.id)!;
    if (!stockValueReconciles(ledger) || !stockUnitsReconcile(ledger)) reconciled = false;
    ledgerBySectorId[store.id] = ledger;
    stockStateBySectorId[store.id] = {
      worldEpoch: input.worldEpoch,
      turn: input.turn,
      shelves: store.shelves,
      expectedSales: store.expectedSales,
      referenceWholesale: store.referenceWholesale,
      lastOrder: store.lastOrder,
      memory: store.memory,
      lastLedger: ledger,
      lastResolvedPricing: pricingById.get(store.id),
    };
  }

  const affordabilityByState = computeRetailAffordabilityTelemetry({
    sales: shelfTurn.sales,
    prices: shelfTurn.prices,
    channels,
    wholesaleByGood: input.wholesale,
  });

  return {
    phase,
    stockStateBySectorId,
    ledgerBySectorId,
    freightSummary,
    freightUnitsByState,
    channels,
    suppliers: supplierOutcomes,
    affordabilityByState,
    reconciled,
  };
}

/**
 * Builds the reconciled display ledger for one stock-holding store turn.
 * Every source is its own labelled row and the visible rows sum to operatingProfit.
 */
export function buildStockStoreLedgerView(input: {
  turn: number;
  turnsPerDay: number;
  localPerAnchor?: number;
  ledger: StoreTurnLedger;
}): StockStoreLedgerView {
  const rate =
    input.localPerAnchor != null &&
    Number.isFinite(input.localPerAnchor) &&
    input.localPerAnchor > 0
      ? input.localPerAnchor
      : 1;
  const daily = (n: number) => n * input.turnsPerDay * rate;
  const l = input.ledger;

  const candidateRows: StockStoreLedgerDisplayRow[] = [
    { key: "revenue", label: "Shelf sales revenue", value: daily(l.salesRevenue) },
    {
      key: "legacy_markup",
      label: "Transition pass-through markup",
      value: daily(l.legacyMarkupEarned),
    },
    { key: "cogs", label: "Cost of goods sold", value: -daily(l.costOfGoodsSold) },
    { key: "spoilage", label: "Shelf spoilage write-off", value: -daily(l.spoilageWriteOff) },
    { key: "fixed_inputs", label: "Fixed running inputs", value: -daily(l.fixedRunningCost) },
    {
      key: "variable_inputs",
      label: "Variable inputs (local freight, ads, packaging)",
      value: -daily(l.variableRunningCost),
    },
    {
      key: "interstate_freight",
      label: "Interstate linehaul freight",
      value: -daily(l.outsideFreightCost),
    },
    { key: "complexity", label: "Multi-category complexity drag", value: -daily(l.complexityCost) },
    {
      key: "scope",
      label: l.scopeAdjustment < 0 ? "Single-sector focus credit" : "Conglomerate scope surcharge",
      value: -daily(l.scopeAdjustment),
    },
  ];
  const rows = candidateRows.filter((r) => r.key === "revenue" || Math.abs(r.value) > 1e-9);
  const operatingProfit = rows.reduce((sum, r) => sum + r.value, 0);
  const unitsSoldDaily =
    Object.values(l.unitsSold).reduce((sum, u) => sum + (u ?? 0), 0) * input.turnsPerDay;

  return {
    turn: input.turn,
    rows,
    operatingProfit,
    freightUnitsLocalDaily: l.freightUnitsLocal * input.turnsPerDay,
    freightUnitsInterstateDaily: l.freightUnitsInterstate * input.turnsPerDay,
    stockPurchases: l.purchases * rate,
    shelfCashBeforeCosts: (l.salesRevenue - l.purchases) * rate,
    closingStockValue: l.closingStockValue * rate,
    unitsSoldDaily,
  };
}
