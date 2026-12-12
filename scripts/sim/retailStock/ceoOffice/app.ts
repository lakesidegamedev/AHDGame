/**
 * Automatic-first Retail CEO Office prototype with direct CEO-to-CEO supply
 * contract requests. Runs the portable stock-holding retail rules live on
 * every control change.
 */
import { assortmentProfile } from "@/lib/stores/rules/stock/assortment";
import { directPrice } from "@/lib/stores/rules/stock/choice";
import { conglomerateScopeEffect } from "@/lib/stores/rules/stock/conglomerateScope";
import {
  clearWholesaleWithSuppliers,
  evaluateNppContractOffer,
  type ContractVolumeMode,
  type NppContractDecision,
  type SupplierTurnOutcome,
  type SupplyContract,
  type WholesaleSupplier,
} from "@/lib/stores/rules/stock/contracts";
import {
  averageMarkup,
  FEATURED_SHARE_DEFAULT,
  headlineMarkup,
  headlineProminence,
  recommendedRetailPricing,
  type PricingMode,
} from "@/lib/stores/rules/stock/pricing";
import {
  PERISHABLE_AUTO_COVER_CAP,
  RETAIL_SPOILAGE_PER_TURN,
  RETAIL_STOCK_STRATEGIES,
  strategyInputs,
  strategyRules,
  targetCoverForGood,
  variableCostPerUnit,
} from "@/lib/stores/rules/stock/strategies";
import { receiveRestock, runShelfTurn } from "@/lib/stores/rules/stock/turn";
import {
  DEFAULT_RETAIL_PARAMS,
  STORE_GOODS,
  type GoodMap,
  type PricingBasis,
  type RetailStrategyId,
  type StockedStore,
  type StoreGood,
  type StorePricing,
} from "@/lib/stores/rules/stock/types";

const TURNS_PER_DAY = 24;

const GOOD_LABEL: Record<StoreGood, string> = {
  food: "Food",
  consumer_goods: "Consumer goods",
  electronics: "Electronics",
};

const ALL_SECTOR_TYPES = [
  { id: "retail", label: "Retail" },
  { id: "logistics", label: "Logistics" },
  { id: "manufacturing", label: "Manufacturing" },
  { id: "agriculture", label: "Agriculture" },
  { id: "extraction", label: "Extraction" },
  { id: "energy", label: "Energy" },
  { id: "chemicals", label: "Chemicals" },
  { id: "construction", label: "Construction" },
  { id: "real_estate", label: "Real Estate" },
  { id: "technology", label: "Technology" },
  { id: "financial", label: "Financial" },
  { id: "healthcare", label: "Healthcare" },
] as const;

type MarketRegime = "normal" | "food_drought" | "goods_glut" | "freight_crunch";
type OfficeTab = "store" | "contracts";
type PresetId = "walmart" | "wholefoods" | "omnicorp";
type ContractRole = "buyer" | "seller";
type VolumePreset = "share_100" | "share_50" | "match_need" | "custom_units";
type CounterpartyKind = "npp" | "player";

interface SupplierProfile {
  id: string;
  name: string;
  good: StoreGood;
  kind: CounterpartyKind;
  note: string;
}

const SUPPLIER_DIRECTORY: readonly SupplierProfile[] = [
  {
    id: "apex_goods",
    name: "Apex Consumer Goods",
    good: "consumer_goods",
    kind: "npp",
    note: "NPP factory (responds immediately)",
  },
  {
    id: "rival_goods",
    name: "Rival Goods Co.",
    good: "consumer_goods",
    kind: "npp",
    note: "NPP factory (responds immediately)",
  },
  {
    id: "valley_farms",
    name: "Valley Farms",
    good: "food",
    kind: "player",
    note: "Player CEO (sent to their inbox)",
  },
  {
    id: "heartland_ag",
    name: "Heartland Agriculture",
    good: "food",
    kind: "npp",
    note: "NPP producer (responds immediately)",
  },
  {
    id: "silicon_fab",
    name: "Silicon Works",
    good: "electronics",
    kind: "npp",
    note: "NPP factory (responds immediately)",
  },
];

interface RetailBuyerProfile {
  storeId: string;
  name: string;
  kind: CounterpartyKind;
  note: string;
}

const RETAIL_BUYERS: readonly RetailBuyerProfile[] = [
  {
    storeId: "kroger",
    name: "Kroger (CA retail)",
    kind: "npp",
    note: "NPP retailer (instant reply)",
  },
  {
    storeId: "shopnet",
    name: "ShopNet (National e-com)",
    kind: "npp",
    note: "NPP retailer (instant reply)",
  },
  {
    storeId: "player",
    name: "Your Retail Store",
    kind: "player",
    note: "Player CEO (sent to inbox)",
  },
];

interface ActiveContract extends SupplyContract {
  buyerStoreId: string;
  supplierName: string;
  buyerName: string;
}

interface PendingOffer {
  id: string;
  direction: "incoming" | "outgoing";
  supplierId: string;
  supplierName: string;
  buyerStoreId: string;
  buyerName: string;
  good: StoreGood;
  volumeMode: ContractVolumeMode;
  volumeValue: number;
  priceOffset: number;
  counterpartyKind: CounterpartyKind;
  summary: string;
}

interface OfficeState {
  preset: PresetId;
  corpName: string;
  siteLabel: string;
  tab: OfficeTab;
  strategyId: RetailStrategyId;
  capacityUnits: number;
  range: StoreGood[];
  pricingMode: PricingMode;
  basis: PricingBasis;
  blanketMarkup: number;
  overrides: GoodMap<number | undefined>;
  lossLeaderGood: StoreGood | "";
  lossLeaderMarkup: number;
  lossLeaderShare: number;
  autoInventory: boolean;
  targetCoverTurns: number;
  opportunisticBuying: boolean;
  advancedOpen: boolean;
  regime: MarketRegime;
  ownedSectors: string[];
  primarySector: string;
  secondarySector: string | null;
  activeContracts: ActiveContract[];
  pendingOffers: PendingOffer[];
  contractRole: ContractRole;
  composerCounterpartyId: string;
  composerVolumePreset: VolumePreset;
  composerCustomUnits: number;
  composerPriceOffset: number;
  apexWholesaleToggle: boolean;
  rivalWholesaleToggle: boolean;
  toast: { tone: "success" | "error" | "info"; text: string; counterOffset?: number } | null;
}

let nextOfferSeq = 1;

function makePreset(id: PresetId): OfficeState {
  const valleyIncoming: PendingOffer = {
    id: "o-valley-in",
    direction: "incoming",
    supplierId: "valley_farms",
    supplierName: "Valley Farms",
    buyerStoreId: "player",
    buyerName: id === "wholefoods" ? "Whole Foods" : id === "omnicorp" ? "OmniCorp" : "Walmart",
    good: "food",
    volumeMode: "fixed_units",
    volumeValue: 320,
    priceOffset: 0.02,
    counterpartyKind: "player",
    summary: "Priority food supply ahead of the open pool.",
  };

  if (id === "wholefoods") {
    return {
      preset: id,
      corpName: "Whole Foods",
      siteLabel: "California Retail",
      tab: "store",
      strategyId: "brick_mortar",
      capacityUnits: 480,
      range: ["food"],
      pricingMode: "auto",
      basis: "average_cost",
      blanketMarkup: 0.31,
      overrides: {},
      lossLeaderGood: "",
      lossLeaderMarkup: -0.22,
      lossLeaderShare: FEATURED_SHARE_DEFAULT,
      autoInventory: true,
      targetCoverTurns: 2,
      opportunisticBuying: false,
      advancedOpen: false,
      regime: "normal",
      ownedSectors: ["retail"],
      primarySector: "retail",
      secondarySector: null,
      activeContracts: [],
      pendingOffers: [valleyIncoming],
      contractRole: "buyer",
      composerCounterpartyId: "heartland_ag",
      composerVolumePreset: "match_need",
      composerCustomUnits: 320,
      composerPriceOffset: 0.03,
      apexWholesaleToggle: true,
      rivalWholesaleToggle: true,
      toast: null,
    };
  }
  if (id === "omnicorp") {
    return {
      preset: id,
      corpName: "OmniCorp",
      siteLabel: "California E-Commerce Hub",
      tab: "store",
      strategyId: "ecommerce_fulfillment",
      capacityUnits: 420,
      range: ["consumer_goods", "electronics"],
      pricingMode: "auto",
      basis: "replacement_cost",
      blanketMarkup: 0.34,
      overrides: {},
      lossLeaderGood: "",
      lossLeaderMarkup: -0.22,
      lossLeaderShare: FEATURED_SHARE_DEFAULT,
      autoInventory: true,
      targetCoverTurns: 10,
      opportunisticBuying: true,
      advancedOpen: false,
      regime: "normal",
      ownedSectors: [
        "retail",
        "logistics",
        "manufacturing",
        "agriculture",
        "extraction",
        "energy",
        "chemicals",
        "technology",
        "real_estate",
        "financial",
      ],
      primarySector: "retail",
      secondarySector: "logistics",
      activeContracts: [],
      pendingOffers: [],
      contractRole: "buyer",
      composerCounterpartyId: "silicon_fab",
      composerVolumePreset: "match_need",
      composerCustomUnits: 250,
      composerPriceOffset: 0.03,
      apexWholesaleToggle: true,
      rivalWholesaleToggle: true,
      toast: null,
    };
  }
  return {
    preset: "walmart",
    corpName: "Walmart",
    siteLabel: "California Retail",
    tab: "store",
    strategyId: "standard",
    capacityUnits: 1200,
    range: ["food", "consumer_goods", "electronics"],
    pricingMode: "auto",
    basis: "average_cost",
    blanketMarkup: 0.22,
    overrides: {},
    lossLeaderGood: "food",
    lossLeaderMarkup: -0.22,
    lossLeaderShare: FEATURED_SHARE_DEFAULT,
    autoInventory: true,
    targetCoverTurns: 3,
    opportunisticBuying: false,
    advancedOpen: false,
    regime: "goods_glut",
    ownedSectors: ["retail", "logistics"],
    primarySector: "retail",
    secondarySector: "logistics",
    activeContracts: [],
    pendingOffers: [valleyIncoming],
    contractRole: "buyer",
    composerCounterpartyId: "apex_goods",
    composerVolumePreset: "share_100",
    composerCustomUnits: 350,
    composerPriceOffset: -0.05,
    apexWholesaleToggle: true,
    rivalWholesaleToggle: true,
    toast: null,
  };
}

let ui: OfficeState = makePreset("walmart");
let lastEval: EvalResult | null = null;

const $ = <T extends HTMLElement>(id: string) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};
const esc = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
const fmt = (n: number, d = 0) =>
  Number.isFinite(n)
    ? n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d })
    : "-";
const money = (n: number, d = 0) => `${n < 0 ? "-" : ""}$${fmt(Math.abs(n), d)}`;
const signedMoney = (n: number, d = 0) => `${n > 0 ? "+" : ""}${money(n, d)}`;
const pct = (n: number, d = 0) => `${fmt(n * 100, d)}%`;
const signedPct = (n: number, d = 0) => `${n > 0 ? "+" : ""}${pct(n, d)}`;

interface EvalResult {
  player: StockedStore;
  resolvedPricing: StorePricing;
  ledger: ReturnType<typeof runShelfTurn>["ledgers"][number];
  allLedgers: ReturnType<typeof runShelfTurn>["ledgers"];
  ordersByStore: Record<string, GoodMap<number>>;
  rivals: {
    id: string;
    name: string;
    focusStyle: string;
    shareHome: number;
    soldUnits: number;
    profitDaily: number;
    profitPerUnit: number;
  }[];
  playerShareHome: number;
  playerPrices: GoodMap<number>;
  playerHeadlines: GoodMap<number>;
  wholesale: Record<StoreGood, number>;
  freightPrice: number;
  suppliers: SupplierTurnOutcome[];
  contractSavingsById: Record<string, number>;
  contractUnitsById: Record<string, number>;
  spinOffDailyProfit: number;
  homeChannelRows: { label: string; spendDaily: number; share: number }[];
}

function seed(
  id: string,
  ownerId: string,
  homeStateId: string,
  strategyId: RetailStrategyId,
  capacityUnits: number,
  range: StoreGood[],
  pricing: StorePricing,
  targetCoverTurns: number | undefined,
  ownerDistinctSectorTypes: number,
  opportunisticBuying = false
): StockedStore {
  const rules = strategyRules(strategyId);
  const perGood = (capacityUnits * rules.throughputPerUnit * 0.55) / Math.max(1, range.length);
  const shelves: StockedStore["shelves"] = {};
  const expectedSales: GoodMap<number> = {};
  const referenceWholesale: GoodMap<number> = {};
  const lastOrder: GoodMap<number> = {};
  for (const g of range) {
    const cover = targetCoverForGood({ strategyId, targetCoverTurns }, g);
    shelves[g] = { units: perGood * cover, averageCost: 1 };
    expectedSales[g] = perGood;
    referenceWholesale[g] = 1;
    lastOrder[g] = perGood;
  }
  return {
    id,
    ownerId,
    homeStateId,
    strategyId,
    capacityUnits,
    range,
    pricing,
    targetCoverTurns,
    opportunisticBuying,
    ownerDistinctSectorTypes,
    shelves,
    expectedSales,
    referenceWholesale,
    lastOrder,
    memory: {},
  };
}

function effectiveCover(state: OfficeState): number {
  const rules = strategyRules(state.strategyId);
  return state.autoInventory
    ? rules.defaultCoverTurns
    : Math.min(state.targetCoverTurns, rules.shelfTurns);
}

function effectiveOpportunistic(state: OfficeState): boolean {
  const rules = strategyRules(state.strategyId);
  return state.autoInventory ? rules.reach === "country" : state.opportunisticBuying;
}

function evaluateOffice(
  state: OfficeState,
  opts?: { overrideDistinctSectors?: number; extraContracts?: readonly SupplyContract[] }
): EvalResult {
  const distinctSectors = opts?.overrideDistinctSectors ?? state.ownedSectors.length;
  const rules = strategyRules(state.strategyId);
  const range: StoreGood[] = state.range.length ? state.range : ["food"];
  const assort = assortmentProfile(range.length);
  const scope = conglomerateScopeEffect(distinctSectors);
  const cover = effectiveCover(state);
  const targetCoverArg = state.autoInventory ? undefined : cover;
  const oppBuy = effectiveOpportunistic(state);

  const cleanOverrides: GoodMap<number> = {};
  for (const g of STORE_GOODS) {
    const v = state.overrides[g];
    if (typeof v === "number" && Number.isFinite(v)) cleanOverrides[g] = v;
  }
  const manualPricing: StorePricing = {
    basis: state.basis,
    blanketMarkup: state.blanketMarkup,
    overrides: cleanOverrides,
    lossLeader: state.lossLeaderGood
      ? {
          good: state.lossLeaderGood,
          markup: state.lossLeaderMarkup,
          featuredShare: state.lossLeaderShare,
        }
      : undefined,
  };

  const stateIds = ["ca", "tx", "nv"];
  const budgets = {
    ca: { food: 1200, consumer_goods: 950, electronics: 450 },
    tx: { food: 650, consumer_goods: 500, electronics: 220 },
    nv: { food: 300, consumer_goods: 240, electronics: 110 },
  };
  const wholesale: Record<StoreGood, number> = {
    food: state.regime === "food_drought" ? 1.55 : 1,
    consumer_goods: state.regime === "goods_glut" ? 0.8 : 1,
    electronics: 1,
  };
  const freightPrice = state.regime === "freight_crunch" ? 1.65 : 1;
  const inputPrices = {
    real_estate_services: 1,
    energy: 1,
    freight: freightPrice,
    advertising: 1,
    plastics: 1,
    software: 1,
    network_services: 1,
    electronics: 1,
    financial_services: 1,
    construction_services: 1,
    vehicles: 1,
  };
  const inputAvailability =
    state.regime === "freight_crunch" ? { freight: 0.72, network_services: 0.65 } : {};

  let stores: StockedStore[] = [
    seed(
      "player",
      "owner-player",
      "ca",
      state.strategyId,
      state.capacityUnits,
      range,
      manualPricing,
      targetCoverArg,
      distinctSectors,
      oppBuy
    ),
    seed(
      "kroger",
      "owner-kroger",
      "ca",
      "brick_mortar",
      850,
      ["food", "consumer_goods"],
      { basis: "replacement_cost", blanketMarkup: 0.27 },
      2,
      1
    ),
    seed(
      "wholefoods_rival",
      "owner-wf-r",
      "ca",
      "brick_mortar",
      380,
      ["food"],
      { basis: "average_cost", blanketMarkup: 0.35 },
      2,
      1
    ),
    seed(
      "shopnet",
      "owner-shopnet",
      "tx",
      "ecommerce",
      620,
      ["consumer_goods", "electronics"],
      { basis: "replacement_cost", blanketMarkup: 0.36 },
      6,
      2
    ),
  ];

  const hasCaptiveFactory =
    opts?.overrideDistinctSectors == null &&
    state.ownedSectors.includes("manufacturing") &&
    state.preset === "omnicorp";

  const contracts: SupplyContract[] = [...state.activeContracts, ...(opts?.extraContracts ?? [])];

  let lastTurn!: ReturnType<typeof runShelfTurn>;
  let lastClosed!: ReturnType<typeof receiveRestock>;
  let lastSuppliers: SupplierTurnOutcome[] = [];
  let contractSavingsById: Record<string, number> = {};
  let contractUnitsById: Record<string, number> = {};
  let shareByGood: GoodMap<number> = { food: 0.3, consumer_goods: 0.3, electronics: 0.3 };
  let resolvedPricing: StorePricing = manualPricing;

  for (let t = 0; t < 16; t++) {
    const turnW: Record<StoreGood, number> =
      t < 6 ? { food: 1, consumer_goods: 1, electronics: 1 } : wholesale;
    const turnInPrices = t < 6 ? { ...inputPrices, freight: 1 } : inputPrices;
    const turnAvail = t < 6 ? {} : inputAvailability;

    if (state.pricingMode !== "manual") {
      const varUnit =
        variableCostPerUnit(rules, turnInPrices) +
        assort.complexityCostPerUnit +
        (rules.reach === "country" ? 0.5 * rules.outsideStateFreight * turnInPrices.freight : 0);
      const variableCostRatioByGood: GoodMap<number> = {};
      for (const g of range) {
        const goodCover = targetCoverForGood(
          { strategyId: state.strategyId, targetCoverTurns: targetCoverArg },
          g
        );
        const spoilCarry =
          RETAIL_SPOILAGE_PER_TURN[g] *
          rules.spoilageMultiplier *
          assort.spoilageMultiplier *
          goodCover;
        variableCostRatioByGood[g] =
          (varUnit * scope.runningCostMultiplier) / turnW[g] + spoilCarry;
      }
      const next = recommendedRetailPricing({
        mode: state.pricingMode,
        range,
        reach: rules.reach,
        shareByGood,
        elasticity: DEFAULT_RETAIL_PARAMS.choiceElasticity * assort.elasticityMultiplier,
        friction: DEFAULT_RETAIL_PARAMS.friction,
        variableCostRatioByGood,
      });
      if (t > 0 && resolvedPricing.overrides && next.overrides) {
        const smoothed: GoodMap<number> = {};
        for (const g of range) {
          const prev = resolvedPricing.overrides[g] ?? resolvedPricing.blanketMarkup;
          const target = next.overrides[g] ?? next.blanketMarkup;
          smoothed[g] = Math.round((0.55 * prev + 0.45 * target) * 200) / 200;
        }
        const avg =
          range.reduce((n, g) => n + (smoothed[g] ?? next.blanketMarkup), 0) / range.length;
        resolvedPricing = {
          ...next,
          blanketMarkup: Math.round(avg * 200) / 200,
          overrides: smoothed,
        };
      } else {
        resolvedPricing = next;
      }
      stores = stores.map((s) => (s.id === "player" ? { ...s, pricing: resolvedPricing } : s));
    } else {
      resolvedPricing = manualPricing;
    }

    lastTurn = runShelfTurn({
      stores,
      stateIds,
      budgets,
      wholesale: turnW,
      inputPrices: turnInPrices,
      inputAvailability: turnAvail,
      params: DEFAULT_RETAIL_PARAMS,
    });

    const nextShares: GoodMap<number> = {};
    for (const g of range) {
      const totalCa = budgets.ca[g] ?? 1;
      const gotCa = lastTurn.sales
        .filter((s) => s.storeId === "player" && s.stateId === "ca" && s.good === g)
        .reduce((n, s) => n + s.revenue, 0);
      nextShares[g] = Math.min(0.9, Math.max(0.05, gotCa / totalCa));
    }
    shareByGood = nextShares;

    const foodScale = t >= 6 && state.regime === "food_drought" ? 0.55 : 1.15;
    const cgOutput = state.regime === "goods_glut" ? 1200 : 720;
    const suppliers: WholesaleSupplier[] = [
      {
        id: "apex_goods",
        name: "Apex Consumer Goods",
        ownerId: hasCaptiveFactory ? "owner-player" : undefined,
        good: "consumer_goods",
        outputUnits: cgOutput,
        askPrice: turnW.consumer_goods,
        unitCost: turnW.consumer_goods * 0.62,
        sellToRetailPool: state.apexWholesaleToggle,
      },
      {
        id: "rival_goods",
        name: "Rival Goods Co.",
        good: "consumer_goods",
        outputUnits: cgOutput,
        askPrice: turnW.consumer_goods,
        unitCost: turnW.consumer_goods * 0.62,
        sellToRetailPool: state.rivalWholesaleToggle,
      },
      {
        id: "valley_farms",
        name: "Valley Farms",
        good: "food",
        outputUnits: 1200 * foodScale,
        askPrice: turnW.food,
        unitCost: turnW.food * 0.65,
        sellToRetailPool: true,
      },
      {
        id: "heartland_ag",
        name: "Heartland Agriculture",
        good: "food",
        outputUnits: 1200 * foodScale,
        askPrice: turnW.food,
        unitCost: turnW.food * 0.65,
        sellToRetailPool: true,
      },
      {
        id: "silicon_fab",
        name: "Silicon Works",
        good: "electronics",
        outputUnits: 1000,
        askPrice: turnW.electronics,
        unitCost: turnW.electronics * 0.6,
        sellToRetailPool: true,
      },
    ];

    const fills: { storeId: string; good: StoreGood; units: number; unitCost: number }[] = [];
    const supOut: SupplierTurnOutcome[] = [];
    const savingsMap: Record<string, number> = {};
    const unitsMap: Record<string, number> = {};
    for (const good of STORE_GOODS) {
      const directSpendWanted: Record<string, number> = {};
      for (const c of lastTurn.channels)
        if (c.good === good) directSpendWanted[`${c.stateId}|${good}`] = c.directSpendWanted;
      const cleared = clearWholesaleWithSuppliers({
        good,
        marketPrice: turnW[good],
        suppliers,
        contracts,
        directSpendWanted,
        orders: lastTurn.orders,
      });
      fills.push(...cleared.fills);
      supOut.push(...cleared.suppliers);
      for (const f of cleared.fills) {
        if (f.channel === "contract" && f.contractId) {
          savingsMap[f.contractId] =
            (savingsMap[f.contractId] ?? 0) + f.units * (turnW[good] - f.unitCost);
          unitsMap[f.contractId] = (unitsMap[f.contractId] ?? 0) + f.units;
        }
      }
    }
    lastClosed = receiveRestock(lastTurn, fills);
    stores = lastClosed.stores;
    lastSuppliers = supOut;
    contractSavingsById = savingsMap;
    contractUnitsById = unitsMap;
  }

  const player = lastClosed.stores.find((s) => s.id === "player")!;
  const ledger = lastClosed.ledgers.find((l) => l.storeId === "player")!;
  const ordersByStore: Record<string, GoodMap<number>> = {};
  for (const o of lastTurn.orders) {
    ordersByStore[o.storeId] ??= {};
    ordersByStore[o.storeId][o.good] = o.units;
  }

  const caTotalBudget = range.reduce((n, g) => n + (budgets.ca[g] ?? 0), 0);
  const caPlayerSpend = lastTurn.sales
    .filter((s) => s.storeId === "player" && s.stateId === "ca")
    .reduce((n, s) => n + s.revenue, 0);

  const playerPrices: GoodMap<number> = {};
  const playerHeadlines: GoodMap<number> = {};
  for (const p of lastTurn.prices)
    if (p.storeId === "player") {
      playerPrices[p.good] = p.price;
      playerHeadlines[p.good] = p.headline;
    }

  const names: Record<string, string> = {
    player: state.corpName,
    kroger: "Kroger (local 2-good)",
    wholefoods_rival: "GreenLeaf (food specialist)",
    shopnet: "ShopNet (national e-com)",
  };
  const caAllBudget = STORE_GOODS.reduce((n, g) => n + (budgets.ca[g] ?? 0), 0);
  const rivals = lastClosed.stores.map((s) => {
    const l = lastClosed.ledgers.find((x) => x.storeId === s.id)!;
    const sold = Object.values(l.unitsSold).reduce((a, b) => a + (b ?? 0), 0);
    const caRev = lastTurn.sales
      .filter((x) => x.storeId === s.id && x.stateId === "ca")
      .reduce((n, x) => n + x.revenue, 0);
    return {
      id: s.id,
      name: names[s.id] ?? s.id,
      focusStyle: assortmentProfile(s.range.length).focusStyle,
      shareHome: caAllBudget > 0 ? caRev / caAllBudget : 0,
      soldUnits: sold,
      profitDaily: l.profit * TURNS_PER_DAY,
      profitPerUnit: sold > 0 ? l.profit / sold : 0,
    };
  });

  const caStoreSpend = lastTurn.channels
    .filter((c) => c.stateId === "ca")
    .reduce((n, c) => n + c.storeSpend, 0);
  const caDirect = lastTurn.channels
    .filter((c) => c.stateId === "ca")
    .reduce((n, c) => n + c.directSpendWanted, 0);
  const caFriction = lastTurn.channels
    .filter((c) => c.stateId === "ca")
    .reduce((n, c) => n + c.frictionKept, 0);
  const homeChannelRows = [
    {
      label: "Bought through stores (CA)",
      spendDaily: caStoreSpend * TURNS_PER_DAY,
      share: caStoreSpend / caAllBudget,
    },
    {
      label: "Bought direct from producers",
      spendDaily: caDirect * TURNS_PER_DAY,
      share: caDirect / caAllBudget,
    },
    {
      label: "Kept in wallets (direct friction)",
      spendDaily: caFriction * TURNS_PER_DAY,
      share: caFriction / caAllBudget,
    },
  ];

  let spinOffDailyProfit = ledger.profit * TURNS_PER_DAY;
  if (
    opts?.overrideDistinctSectors == null &&
    opts?.extraContracts == null &&
    distinctSectors > 2
  ) {
    spinOffDailyProfit =
      evaluateOffice(state, { overrideDistinctSectors: 2 }).ledger.profit * TURNS_PER_DAY;
  }

  return {
    player,
    resolvedPricing,
    ledger,
    allLedgers: lastClosed.ledgers,
    ordersByStore,
    rivals,
    playerShareHome: caTotalBudget > 0 ? caPlayerSpend / caTotalBudget : 0,
    playerPrices,
    playerHeadlines,
    wholesale,
    freightPrice,
    suppliers: lastSuppliers,
    contractSavingsById,
    contractUnitsById,
    spinOffDailyProfit,
    homeChannelRows,
  };
}

interface ProposalDraft {
  contract: ActiveContract;
  counterpartyKind: CounterpartyKind;
  counterpartyName: string;
  counterpartyRole: "supplier" | "buyer";
  yourDeltaDaily: number;
  counterpartyDeltaDaily: number;
  supplierStBefore: number;
  supplierStAfter: number;
  nppDecision: NppContractDecision;
  unitsPerTurn: number;
}

function buildComposerProposal(ev: EvalResult): ProposalDraft {
  const isBuyer = ui.contractRole === "buyer";
  let supplierId: string;
  let supplierName: string;
  let buyerStoreId: string;
  let buyerName: string;
  let good: StoreGood;
  let counterpartyKind: CounterpartyKind;
  let counterpartyName: string;
  let counterpartyRole: "supplier" | "buyer";

  if (isBuyer) {
    const sup =
      SUPPLIER_DIRECTORY.find((s) => s.id === ui.composerCounterpartyId) ?? SUPPLIER_DIRECTORY[0];
    supplierId = sup.id;
    supplierName = sup.name;
    buyerStoreId = "player";
    buyerName = ui.corpName;
    good = sup.good;
    counterpartyKind = sup.kind;
    counterpartyName = sup.name;
    counterpartyRole = "supplier";
  } else {
    const buyer =
      RETAIL_BUYERS.find((b) => b.storeId === ui.composerCounterpartyId) ?? RETAIL_BUYERS[0];
    supplierId = "rival_goods";
    supplierName = "Rival Goods Co.";
    buyerStoreId = buyer.storeId;
    buyerName = buyer.storeId === "player" ? ui.corpName : buyer.name;
    good = "consumer_goods";
    counterpartyKind = buyer.kind;
    counterpartyName = buyerName;
    counterpartyRole = "buyer";
  }

  const storeNeed = Math.max(50, Math.round(ev.ordersByStore[buyerStoreId]?.[good] ?? 260));
  let volumeMode: ContractVolumeMode = "output_share";
  let volumeValue = 1;
  if (ui.composerVolumePreset === "share_50") {
    volumeMode = "output_share";
    volumeValue = 0.5;
  } else if (ui.composerVolumePreset === "match_need") {
    volumeMode = "fixed_units";
    volumeValue = storeNeed;
  } else if (ui.composerVolumePreset === "custom_units") {
    volumeMode = "fixed_units";
    volumeValue = Math.max(20, ui.composerCustomUnits);
  }

  const draftContract: ActiveContract = {
    id: "z-preview",
    supplierId,
    supplierName,
    buyerStoreId,
    buyerName,
    good,
    volumeMode,
    volumeValue,
    priceOffset: ui.composerPriceOffset,
  };

  // Replace any existing active contract on the same pair so preview measures net impact cleanly.
  const withoutPair = ui.activeContracts.filter(
    (c) => !(c.supplierId === supplierId && c.buyerStoreId === buyerStoreId && c.good === good)
  );
  const previewState: OfficeState = { ...ui, activeContracts: withoutPair };
  const after = evaluateOffice(previewState, { extraContracts: [draftContract] });

  const supBefore = ev.suppliers.find((s) => s.supplierId === supplierId);
  const supAfter = after.suppliers.find((s) => s.supplierId === supplierId);
  const buyerBefore = ev.allLedgers.find((l) => l.storeId === buyerStoreId);
  const buyerAfter = after.allLedgers.find((l) => l.storeId === buyerStoreId);

  const supplierDelta = ((supAfter?.profit ?? 0) - (supBefore?.profit ?? 0)) * TURNS_PER_DAY;
  const buyerDelta = ((buyerAfter?.profit ?? 0) - (buyerBefore?.profit ?? 0)) * TURNS_PER_DAY;

  const buyerOrderBefore = ev.ordersByStore[buyerStoreId]?.[good] ?? 0;
  const buyerOrderAfter = after.ordersByStore[buyerStoreId]?.[good] ?? 0;
  const buyerFillBefore =
    buyerOrderBefore > 0
      ? Math.min(1, (buyerBefore?.unitsBought[good] ?? 0) / buyerOrderBefore)
      : 1;
  const buyerFillAfter =
    buyerOrderAfter > 0 ? Math.min(1, (buyerAfter?.unitsBought[good] ?? 0) / buyerOrderAfter) : 1;

  const nppDecision = evaluateNppContractOffer({
    role: counterpartyRole,
    beforeProfit:
      counterpartyRole === "supplier" ? (supBefore?.profit ?? 0) : (buyerBefore?.profit ?? 0),
    afterProfit:
      counterpartyRole === "supplier" ? (supAfter?.profit ?? 0) : (buyerAfter?.profit ?? 0),
    ...(counterpartyRole === "supplier"
      ? {
          beforeSellThrough: supBefore?.sellThrough ?? 1,
          afterSellThrough: supAfter?.sellThrough ?? 1,
        }
      : {
          beforeFillRate: buyerFillBefore,
          afterFillRate: buyerFillAfter,
        }),
    priceOffset: ui.composerPriceOffset,
  });

  return {
    contract: draftContract,
    counterpartyKind,
    counterpartyName,
    counterpartyRole,
    yourDeltaDaily: isBuyer ? buyerDelta : supplierDelta,
    counterpartyDeltaDaily: isBuyer ? supplierDelta : buyerDelta,
    supplierStBefore: supBefore?.sellThrough ?? 1,
    supplierStAfter: supAfter?.sellThrough ?? 1,
    nppDecision,
    unitsPerTurn: after.contractUnitsById["z-preview"] ?? 0,
  };
}

function render(): void {
  const ev = evaluateOffice(ui);
  lastEval = ev;
  const rules = strategyRules(ui.strategyId);
  const assort = assortmentProfile(ui.range.length);
  const scope = conglomerateScopeEffect(ui.ownedSectors.length);
  const l = ev.ledger;
  const soldDaily = Object.values(l.unitsSold).reduce((a, b) => a + (b ?? 0), 0) * TURNS_PER_DAY;
  const freightLocalDaily = l.freightUnitsLocal * TURNS_PER_DAY;
  const freightInterDaily = l.freightUnitsInterstate * TURNS_PER_DAY;
  const freightTotalDaily = freightLocalDaily + freightInterDaily;
  const avgCover =
    ui.range.reduce((n, g) => {
      const held = ev.player.shelves[g]?.units ?? 0;
      const exp = ev.player.expectedSales[g] ?? 1;
      return n + held / Math.max(1e-6, exp);
    }, 0) / Math.max(1, ui.range.length);
  const avgTrust =
    ui.range.reduce((n, g) => n + (ev.player.memory.ca?.goodwill[g] ?? 1), 0) /
    Math.max(1, ui.range.length);

  $("corp-title").textContent = `${ui.corpName} / ${ui.siteLabel}`;
  const archTone =
    assort.focusStyle === "specialist"
      ? "border-[var(--success)] text-[var(--success)]"
      : assort.focusStyle === "focused"
        ? "border-[var(--primary)] text-[var(--primary)]"
        : "border-[var(--warning)] text-[var(--warning)]";
  const scopeTone =
    scope.runningCostDelta < 0
      ? "border-[var(--success)] text-[var(--success)]"
      : scope.runningCostDelta === 0
        ? "border-[var(--border)] text-[var(--muted-foreground)]"
        : "border-[var(--error)] text-[var(--error)]";
  const modeLabel =
    ui.pricingMode === "auto"
      ? "Pricing: Auto (Optimal)"
      : ui.pricingMode === "volume_leader"
        ? "Pricing: Volume & Loss Leader"
        : "Pricing: Manual";

  $("header-badges").innerHTML = `
    <span class="px-2 py-0.5 rounded-full text-xs border ${archTone}">${esc(assort.focusStyle)} (${ui.range.length}/3 goods)</span>
    <span class="px-2 py-0.5 rounded-full text-xs border border-[var(--border)]">${esc(rules.name)} (${rules.reach === "country" ? "National" : "State"})</span>
    <span class="px-2 py-0.5 rounded-full text-xs border border-[var(--border)]">${esc(modeLabel)}</span>
    <span class="px-2 py-0.5 rounded-full text-xs border ${scopeTone}">Scope: ${signedPct(scope.runningCostDelta)} (${ui.ownedSectors.length} ${ui.ownedSectors.length === 1 ? "sector" : "sectors"})</span>`;

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-preset]")) {
    const active = btn.dataset.preset === ui.preset;
    btn.className = `px-2.5 py-1 rounded-md text-xs border ${
      active
        ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent font-medium"
        : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
    }`;
  }
  ($("regime") as HTMLSelectElement).value = ui.regime;

  const profitDaily = l.profit * TURNS_PER_DAY;
  const profitTone = profitDaily >= 0 ? "var(--success, #22c55e)" : "var(--error, #ef4444)";
  const profitUnit = soldDaily > 0 ? profitDaily / soldDaily : 0;
  $("kpi-strip").innerHTML = `
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
      <div class="text-xs text-[var(--muted-foreground)]">Projected daily profit</div>
      <div class="text-xl font-semibold tabular-nums mt-0.5" style="color:${profitTone}">${money(profitDaily)}</div>
      <div class="text-xs text-[var(--muted-foreground)] tabular-nums">${money(profitUnit, 2)} / unit sold</div>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
      <div class="text-xs text-[var(--muted-foreground)]">CA share (carried goods)</div>
      <div class="text-xl font-semibold tabular-nums mt-0.5">${pct(ev.playerShareHome, 1)}</div>
      <div class="text-xs text-[var(--muted-foreground)] tabular-nums">${fmt(soldDaily)} units sold / day</div>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
      <div class="text-xs text-[var(--muted-foreground)]">Retail freight pull</div>
      <div class="text-xl font-semibold tabular-nums mt-0.5">${fmt(freightTotalDaily)} <span class="text-xs font-normal text-[var(--muted-foreground)]">u/day</span></div>
      <div class="text-xs text-[var(--muted-foreground)] tabular-nums">Local ${fmt(freightLocalDaily)} / Interstate ${fmt(freightInterDaily)}</div>
    </div>
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3">
      <div class="text-xs text-[var(--muted-foreground)]">Shelves &amp; restock</div>
      <div class="text-xl font-semibold tabular-nums mt-0.5">${fmt(avgCover, 1)}t <span class="text-xs font-normal text-[var(--muted-foreground)]">· ${pct(avgTrust)} trust</span></div>
      <div class="text-xs text-[var(--muted-foreground)] tabular-nums">${ui.autoInventory ? "Auto stock cover" : "Custom cover"} · ${money(l.closingStockValue)} held</div>
    </div>`;

  const badgeParts: string[] = [];
  if (ui.activeContracts.length) badgeParts.push(`${ui.activeContracts.length} active`);
  if (ui.pendingOffers.length) badgeParts.push(`${ui.pendingOffers.length} pending`);
  $("contracts-tab-badge").textContent = badgeParts.length ? `(${badgeParts.join(" · ")})` : "";

  for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-tab]")) {
    const active = btn.dataset.tab === ui.tab;
    btn.className = `px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
      active
        ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)]"
        : "text-[var(--muted-foreground)] hover:bg-[var(--card)]"
    }`;
  }

  const host = $("tab-body");
  host.innerHTML = ui.tab === "store" ? renderStoreSetup(ev) : renderSupplyContracts(ev);
}

function renderStoreSetup(ev: EvalResult): string {
  const rules = strategyRules(ui.strategyId);
  const assort = assortmentProfile(ui.range.length);
  const scope = conglomerateScopeEffect(ui.ownedSectors.length);
  const l = ev.ledger;
  const inputs = strategyInputs(rules);

  const formatCards = (Object.keys(RETAIL_STOCK_STRATEGIES) as RetailStrategyId[])
    .map((id) => {
      const r = RETAIL_STOCK_STRATEGIES[id];
      const active = id === ui.strategyId;
      const fr = (r.variableInputs.freight ?? 0) + r.outsideStateFreight;
      return `<button type="button" data-strategy="${id}" class="text-left rounded-lg border p-2.5 transition-colors ${
        active
          ? "border-[var(--primary,#4f46e5)] bg-[var(--background)] ring-1 ring-[var(--primary,#4f46e5)]"
          : "border-[var(--border)] bg-[var(--card)] hover:border-[var(--muted-foreground)]"
      }">
        <div class="flex items-center justify-between gap-1 font-medium text-xs">
          <span>${esc(r.name)}</span>
          <span class="px-1.5 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--muted-foreground)]">${r.reach === "country" ? "National" : "State"}</span>
        </div>
        <div class="text-xs text-[var(--muted-foreground)] mt-1">Freight ${(fr / 0.01).toFixed(0)}x B&amp;M · ${strategyInputs(r).length} inputs</div>
      </button>`;
    })
    .join("");

  const assortLine =
    assort.focusStyle === "specialist"
      ? `Specialist focus: +${pct(assort.serviceMultiplier - 1)} quality, strong markup power, -${pct(1 - assort.spoilageMultiplier)} spoilage, niche customer pool.`
      : assort.focusStyle === "focused"
        ? `Balanced focus: +${pct(assort.serviceMultiplier - 1)} quality and moderate markup power across ${ui.range.length} categories.`
        : `Generalist volume play: maximum one-stop traffic and loss-leader pull, tighter margins and ${fmt(assort.complexityCostPerUnit, 3)}/u handling cost.`;

  const canLossLeader = ui.range.length >= 2;
  const modeCards: { id: PricingMode; title: string; sub: string; disabled?: boolean }[] = [
    {
      id: "auto",
      title: "Auto (Optimal)",
      sub: "Best markup each turn for your format, focus, and rivals",
    },
    {
      id: "volume_leader",
      title: "Volume & Loss Leader",
      sub: canLossLeader
        ? "Auto featured -22% food promo to pull one-stop traffic"
        : "Needs 2+ goods to cross-sell",
      disabled: !canLossLeader,
    },
    {
      id: "manual",
      title: "Manual",
      sub: "Set custom markups, overrides, and promos yourself",
    },
  ];

  const pricingSummaryRows = ui.range
    .map((g) => {
      const avgMk = averageMarkup(ev.resolvedPricing, g);
      const headMk = headlineMarkup(ev.resolvedPricing, g);
      const shelf = ev.playerPrices[g] ?? 0;
      const direct = directPrice(ev.wholesale[g], DEFAULT_RETAIL_PARAMS.friction[g]);
      const warn = shelf > direct ? "text-[var(--error)]" : "text-[var(--success)]";
      return `<tr class="border-t border-[var(--card-border)]">
        <td class="py-1.5 pr-2 font-medium">${GOOD_LABEL[g]}</td>
        <td class="py-1.5 pr-2 text-right tabular-nums">${pct(avgMk, 1)}${headMk < avgMk - 0.005 ? ` <span class="text-[var(--warning)]">(${pct(headMk)} headline)</span>` : ""}</td>
        <td class="py-1.5 pr-2 text-right tabular-nums font-medium ${warn}">${fmt(shelf, 2)}</td>
        <td class="py-1.5 text-right tabular-nums text-[var(--muted-foreground)]">${fmt(direct, 2)}</td>
      </tr>`;
    })
    .join("");

  const directBreakEven =
    DEFAULT_RETAIL_PARAMS.friction.food / (1 - DEFAULT_RETAIL_PARAMS.friction.food);
  const prom = ui.lossLeaderGood ? headlineProminence(ui.lossLeaderShare) : 0;

  const manualControls =
    ui.pricingMode === "manual"
      ? `<div class="rounded-lg bg-[var(--background)] border border-[var(--border)] p-3 space-y-2.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-medium">Manual pricing controls</span>
            <div class="flex gap-1">
              <button type="button" data-basis="average_cost" class="px-2 py-0.5 rounded border ${ui.basis === "average_cost" ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent" : "border-[var(--border)]"}">Avg cost</button>
              <button type="button" data-basis="replacement_cost" class="px-2 py-0.5 rounded border ${ui.basis === "replacement_cost" ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent" : "border-[var(--border)]"}">Replacement</button>
            </div>
          </div>
          <label class="block">Blanket markup <span class="float-right font-semibold tabular-nums">${pct(ui.blanketMarkup)} (direct break-even: ${pct(directBreakEven)})</span>
            <input id="blanket-markup" type="range" min="0" max="0.45" step="0.01" value="${ui.blanketMarkup}" class="w-full mt-1" />
          </label>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            ${ui.range
              .map((g) => {
                const ov = ui.overrides[g];
                return `<label class="flex items-center justify-between rounded border border-[var(--card-border)] bg-[var(--card)] px-2 py-1">
                  <span>${GOOD_LABEL[g]}</span>
                  <span><input type="number" data-override="${g}" placeholder="${Math.round(ui.blanketMarkup * 100)}" value="${ov != null ? Math.round(ov * 100) : ""}" step="1" class="ctl w-14 text-right" />%</span>
                </label>`;
              })
              .join("")}
          </div>
          <div class="pt-1 border-t border-[var(--card-border)] space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span>Featured loss leader</span>
              <select id="ll-good" class="ctl">
                <option value="">None</option>
                ${ui.range.map((g) => `<option value="${g}" ${ui.lossLeaderGood === g ? "selected" : ""}>${GOOD_LABEL[g]}</option>`).join("")}
              </select>
            </div>
            ${
              ui.lossLeaderGood
                ? `<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label>Promo markup <span class="float-right tabular-nums">${pct(ui.lossLeaderMarkup)}</span>
                      <input id="ll-markup" type="range" min="-0.5" max="0.1" step="0.01" value="${ui.lossLeaderMarkup}" class="w-full" /></label>
                    <label>Featured share <span class="float-right tabular-nums">${pct(ui.lossLeaderShare)} (notice: ${pct(prom)})</span>
                      <input id="ll-share" type="range" min="0.005" max="0.25" step="0.005" value="${ui.lossLeaderShare}" class="w-full" /></label>
                  </div>`
                : ""
            }
          </div>
        </div>`
      : `<div class="text-xs text-[var(--muted-foreground)]">${
          ui.pricingMode === "auto"
            ? `Auto sets ${ev.resolvedPricing.basis === "replacement_cost" ? "replacement-cost" : "average-cost"} pricing and updates markups each turn for wholesale cost, freight, and competition.`
            : `Featured 8% ${GOOD_LABEL[ev.resolvedPricing.lossLeader?.good ?? "food"]} at -22% draws one-stop shoppers into higher-margin categories automatically.`
        }</div>`;

  // Reconciled P&L: every non-zero source is its own labelled row summing cleanly to profit.
  const rawPnlRows: [string, number][] = [
    ["Shelf sales revenue (daily)", l.salesRevenue * TURNS_PER_DAY],
    ["Cost of goods sold", -l.costOfGoodsSold * TURNS_PER_DAY],
    ["Shelf spoilage write-off", -l.spoilageWriteOff * TURNS_PER_DAY],
    ["Fixed running inputs (rent, power, tech)", -l.fixedRunningCost * TURNS_PER_DAY],
    ["Variable inputs (local freight, ads, packaging)", -l.variableRunningCost * TURNS_PER_DAY],
    ["Interstate linehaul freight", -l.outsideFreightCost * TURNS_PER_DAY],
    ["Multi-category complexity drag", -l.complexityCost * TURNS_PER_DAY],
    [
      scope.runningCostDelta < 0
        ? `Single-sector focus credit (${ui.ownedSectors.length} sector)`
        : `Conglomerate scope surcharge (${ui.ownedSectors.length} sectors)`,
      -l.scopeAdjustment * TURNS_PER_DAY,
    ],
  ];
  const pnlRows = rawPnlRows.filter(([, val]) => Math.abs(val) >= 0.05);

  const scopeDiff = ev.spinOffDailyProfit - l.profit * TURNS_PER_DAY;
  const scopeBanner =
    ui.ownedSectors.length > 2
      ? `<div class="rounded-lg border border-[var(--warning,#f59e0b)] bg-[var(--card)] p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div><span class="font-semibold">Conglomerate scope surcharge (+${pct(scope.runningCostDelta)}):</span> owning ${ui.ownedSectors.length} distinct sectors adds ${money(l.scopeAdjustment * TURNS_PER_DAY)}/day here. Spinning off off-focus divisions recovers <span class="font-semibold text-[var(--success)]">+${money(scopeDiff)}/day</span>.</div>
          <button type="button" id="open-scope-btn" class="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--background)] font-medium">Manage scope</button>
        </div>`
      : "";

  const shelfPills = ui.range
    .map((g) => {
      const line = ev.player.shelves[g];
      const exp = ev.player.expectedSales[g] ?? 1;
      const cover = line ? line.units / Math.max(1e-6, exp) : 0;
      const trust = ev.player.memory.ca?.goodwill[g] ?? 1;
      return `<div class="rounded bg-[var(--background)] border border-[var(--card-border)] px-2.5 py-1.5 text-xs">
        <div class="font-medium">${GOOD_LABEL[g]}</div>
        <div class="text-[var(--muted-foreground)] tabular-nums">${fmt(cover, 1)}t cover · ${pct(trust)} trust · ${fmt(ev.ledger.unitsSold[g] ?? 0)} u/t</div>
      </div>`;
    })
    .join("");

  return `<div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] gap-3">
    <div class="space-y-3 min-w-0">
      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <h2 class="font-semibold text-sm">1. Store format</h2>
          <span class="text-xs text-[var(--muted-foreground)]">Local = cheap; E-Commerce = national + heavy freight</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">${formatCards}</div>
      </section>

      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
        <div class="flex items-center justify-between gap-2">
          <h2 class="font-semibold text-sm">2. What you sell</h2>
          <span class="text-xs font-medium capitalize">${esc(assort.focusStyle)}</span>
        </div>
        <div class="flex flex-wrap gap-2">
          ${STORE_GOODS.map(
            (g) =>
              `<label class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer ${
                ui.range.includes(g)
                  ? "border-[var(--primary,#4f46e5)] bg-[var(--background)] font-medium"
                  : "border-[var(--border)] text-[var(--muted-foreground)]"
              }"><input type="checkbox" data-assort="${g}" ${ui.range.includes(g) ? "checked" : ""} />${GOOD_LABEL[g]}</label>`
          ).join("")}
        </div>
        <div class="text-xs text-[var(--muted-foreground)]">${esc(assortLine)}</div>
      </section>

      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <h2 class="font-semibold text-sm">3. Pricing strategy</h2>
          <span class="text-xs text-[var(--muted-foreground)]">Recommended: Auto (Optimal)</span>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          ${modeCards
            .map((m) => {
              const active = ui.pricingMode === m.id;
              return `<button type="button" data-pmode="${m.id}" ${m.disabled ? "disabled" : ""} class="text-left rounded-lg border p-2.5 transition-colors ${
                active
                  ? "border-[var(--primary,#4f46e5)] bg-[var(--background)] ring-1 ring-[var(--primary,#4f46e5)]"
                  : "border-[var(--border)] bg-[var(--card)]"
              } ${m.disabled ? "opacity-50 cursor-not-allowed" : "hover:border-[var(--muted-foreground)]"}">
                <div class="font-medium text-xs">${esc(m.title)}</div>
                <div class="text-xs text-[var(--muted-foreground)] mt-0.5">${esc(m.sub)}</div>
              </button>`;
            })
            .join("")}
        </div>
        ${manualControls}
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <thead class="text-[var(--muted-foreground)]"><tr>
              <th class="text-left font-normal py-1">Good</th>
              <th class="text-right font-normal">Active markup</th>
              <th class="text-right font-normal">Shelf price</th>
              <th class="text-right font-normal">Direct price</th>
            </tr></thead>
            <tbody>${pricingSummaryRows}</tbody>
          </table>
        </div>
      </section>

      <details id="advanced-drawer" class="rounded-lg border border-[var(--border)] bg-[var(--card)]" ${ui.advancedOpen ? "open" : ""}>
        <summary class="px-3 py-2.5 cursor-pointer flex items-center justify-between text-xs font-medium select-none">
          <span>Advanced: Capacity, Stock Cover &amp; Corporate Scope (${ui.autoInventory ? "Auto stock" : "Custom stock"} · ${ui.ownedSectors.length} ${ui.ownedSectors.length === 1 ? "sector" : "sectors"})</span>
          <span data-adv-label class="text-[var(--muted-foreground)]">${ui.advancedOpen ? "Hide" : "Expand"}</span>
        </summary>
        <div class="px-3 pb-3 pt-2 border-t border-[var(--card-border)] space-y-3 text-xs">
          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold">Stock &amp; capacity</span>
              <label class="inline-flex items-center gap-1.5 cursor-pointer"><input id="auto-inv" type="checkbox" ${ui.autoInventory ? "checked" : ""} />Auto cover &amp; restock</label>
            </div>
            <label class="block">Installed capacity <span class="float-right tabular-nums">${fmt(ui.capacityUnits)} shelf units (${fmt(ui.capacityUnits * rules.throughputPerUnit)} throughput)</span>
              <input id="cap-slider" type="range" min="150" max="2000" step="50" value="${ui.capacityUnits}" class="w-full mt-1" />
            </label>
            ${
              ui.autoInventory
                ? `<div class="text-[var(--muted-foreground)]">Auto cover targets ${
                    rules.defaultCoverTurns > PERISHABLE_AUTO_COVER_CAP && ui.range.includes("food")
                      ? `${PERISHABLE_AUTO_COVER_CAP}t for perishable Food and ${rules.defaultCoverTurns}t for non-perishables`
                      : `${rules.defaultCoverTurns} turns`
                  } for ${esc(rules.name)} (opportunistic buying: ${effectiveOpportunistic(ui) ? "ON" : "OFF"}). Required inputs: ${inputs.map((i) => i.replace(/_/g, " ")).join(", ")}.</div>`
                : `<div class="space-y-2">
                    <label class="block">Target stock cover <span class="float-right tabular-nums">${fmt(effectiveCover(ui), 1)} turns (max ${rules.shelfTurns}t)</span>
                      <input id="cover-slider" type="range" min="1" max="${rules.shelfTurns}" step="0.5" value="${effectiveCover(ui)}" class="w-full mt-1" />
                    </label>
                    <label class="flex items-center justify-between"><span>Opportunistic buying (fill shelves when wholesale dips)</span><input id="opp-buy" type="checkbox" ${ui.opportunisticBuying ? "checked" : ""} /></label>
                  </div>`
            }
          </div>

          <div id="scope-section" class="pt-2 border-t border-[var(--card-border)] space-y-2">
            <div class="flex items-center justify-between">
              <span class="font-semibold">Corporate scope (${ui.ownedSectors.length} distinct sectors)</span>
              <span class="tabular-nums font-medium" style="color:${scope.runningCostDelta <= 0 ? "var(--success,#22c55e)" : "var(--error,#ef4444)"}">${signedPct(scope.runningCostDelta)} running cost</span>
            </div>
            <div class="text-[var(--muted-foreground)]">1 sector: -12% focus credit. 2 sectors (Primary + Secondary): 0%. Each extra off-focus sector adds +4.5% (max +45%). Spin off divisions into subsidiaries and link them via Supply Contracts.</div>
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
              ${ALL_SECTOR_TYPES.map((sec) => {
                const checked = ui.ownedSectors.includes(sec.id);
                const locked = sec.id === ui.primarySector;
                return `<label class="flex items-center justify-between gap-1 rounded border px-2 py-1 cursor-pointer ${
                  checked
                    ? "border-[var(--primary,#4f46e5)] bg-[var(--background)]"
                    : "border-[var(--border)] text-[var(--muted-foreground)]"
                }"><span class="inline-flex items-center gap-1.5"><input type="checkbox" data-sector="${sec.id}" ${checked ? "checked" : ""} ${locked ? "disabled" : ""} />${sec.label}</span>${sec.id === ui.primarySector ? `<span class="text-[var(--muted-foreground)]">1st</span>` : sec.id === ui.secondarySector && checked ? `<span class="text-[var(--muted-foreground)]">2nd</span>` : ""}</label>`;
              }).join("")}
            </div>
          </div>
        </div>
      </details>
    </div>

    <div class="space-y-3 min-w-0">
      ${scopeBanner}
      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
        <div class="flex items-center justify-between">
          <h2 class="font-semibold text-sm">Projected daily P&amp;L (reconciled)</h2>
          <button type="button" data-tab="contracts" class="text-xs text-[var(--primary,#4f46e5)] hover:underline">Supply contracts (${ui.activeContracts.length})</button>
        </div>
        <table class="w-full text-xs">
          <tbody>
            ${pnlRows
              .map(
                ([label, val]) =>
                  `<tr class="border-t border-[var(--card-border)]"><td class="py-1.5 pr-2">${esc(label)}</td><td class="py-1.5 text-right tabular-nums ${val < 0 ? "text-[var(--muted-foreground)]" : ""}">${money(val)}</td></tr>`
              )
              .join("")}
            <tr class="border-t-2 border-[var(--border)] font-semibold text-sm">
              <td class="py-2 pr-2">Daily operating profit</td>
              <td class="py-2 text-right tabular-nums" style="color:${l.profit >= 0 ? "var(--success,#22c55e)" : "var(--error,#ef4444)"}">${money(l.profit * TURNS_PER_DAY)}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2.5">
        <h2 class="font-semibold text-sm">Shelf health &amp; California competitors</h2>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-1.5">${shelfPills}</div>
        <div class="overflow-x-auto">
          <table class="w-full text-xs">
            <thead class="text-[var(--muted-foreground)]"><tr>
              <th class="text-left font-normal py-1">Retailer</th>
              <th class="text-left font-normal">Type</th>
              <th class="text-right font-normal">CA share</th>
              <th class="text-right font-normal">Profit/u</th>
              <th class="text-right font-normal">Daily profit</th>
            </tr></thead>
            <tbody>
              ${ev.rivals
                .map(
                  (
                    r
                  ) => `<tr class="border-t border-[var(--card-border)] ${r.id === "player" ? "font-semibold" : ""}">
                    <td class="py-1.5 pr-2">${esc(r.name)}</td>
                    <td class="py-1.5 pr-2 text-[var(--muted-foreground)]">${esc(r.focusStyle)}</td>
                    <td class="py-1.5 pr-2 text-right tabular-nums">${pct(r.shareHome, 1)}</td>
                    <td class="py-1.5 pr-2 text-right tabular-nums">${fmt(r.profitPerUnit, 3)}</td>
                    <td class="py-1.5 text-right tabular-nums">${money(r.profitDaily)}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
        <div class="pt-1.5 border-t border-[var(--card-border)] space-y-1 text-xs">
          ${ev.homeChannelRows
            .map(
              (c) =>
                `<div class="flex justify-between text-[var(--muted-foreground)]"><span>${esc(c.label)}</span><span class="tabular-nums">${money(c.spendDaily)} (${pct(c.share)})</span></div>`
            )
            .join("")}
        </div>
      </section>
    </div>
  </div>`;
}

function renderSupplyContracts(ev: EvalResult): string {
  const isBuyer = ui.contractRole === "buyer";
  const proposal = buildComposerProposal(ev);
  const storeNeed = Math.max(
    50,
    Math.round(ev.ordersByStore[proposal.contract.buyerStoreId]?.[proposal.contract.good] ?? 260)
  );

  const toastHtml = ui.toast
    ? `<div class="rounded-lg border p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
        ui.toast.tone === "success"
          ? "border-[var(--success,#22c55e)] bg-[var(--card)]"
          : ui.toast.tone === "error"
            ? "border-[var(--error,#ef4444)] bg-[var(--card)]"
            : "border-[var(--primary,#4f46e5)] bg-[var(--card)]"
      }">
        <span>${esc(ui.toast.text)}</span>
        <div class="flex gap-1.5">
          ${
            ui.toast.counterOffset != null
              ? `<button type="button" data-apply-counter="${ui.toast.counterOffset}" class="px-2 py-0.5 rounded bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] font-medium">Try ${signedPct(ui.toast.counterOffset)}</button>`
              : ""
          }
          <button type="button" id="dismiss-toast" class="px-2 py-0.5 rounded border border-[var(--border)]">Dismiss</button>
        </div>
      </div>`
    : "";

  const counterpartyList = isBuyer
    ? SUPPLIER_DIRECTORY.map((sup) => {
        const st = ev.suppliers.find((s) => s.supplierId === sup.id);
        const active = ui.composerCounterpartyId === sup.id;
        const carried = ui.range.includes(sup.good);
        const sellPct = st ? pct(st.sellThrough) : "100%";
        const glutTag =
          st && st.sellThrough < 0.92 ? "text-[var(--warning)]" : "text-[var(--muted-foreground)]";
        return `<button type="button" data-cp="${sup.id}" class="text-left rounded-lg border p-2 transition-colors text-xs ${
          active
            ? "border-[var(--primary,#4f46e5)] bg-[var(--background)] ring-1 ring-[var(--primary,#4f46e5)]"
            : "border-[var(--border)] bg-[var(--card)] hover:border-[var(--muted-foreground)]"
        }">
          <div class="flex items-center justify-between gap-1 font-medium">
            <span>${esc(sup.name)}</span>
            <span class="px-1.5 py-0.5 rounded border border-[var(--border)]">${GOOD_LABEL[sup.good]}</span>
          </div>
          <div class="flex items-center justify-between gap-1 mt-1">
            <span class="${glutTag} tabular-nums">${sellPct} sold${st && st.sellThrough < 0.92 ? " (glut)" : ""}</span>
            <span class="text-[var(--muted-foreground)]">${sup.kind === "npp" ? "NPP" : "Player CEO"}${carried ? "" : " · not carried"}</span>
          </div>
        </button>`;
      }).join("")
    : RETAIL_BUYERS.map((b) => {
        const active = ui.composerCounterpartyId === b.storeId;
        const need = Math.round(ev.ordersByStore[b.storeId]?.consumer_goods ?? 0);
        const label = b.storeId === "player" ? ui.corpName : b.name;
        return `<button type="button" data-cp="${b.storeId}" class="text-left rounded-lg border p-2 transition-colors text-xs ${
          active
            ? "border-[var(--primary,#4f46e5)] bg-[var(--background)] ring-1 ring-[var(--primary,#4f46e5)]"
            : "border-[var(--border)] bg-[var(--card)] hover:border-[var(--muted-foreground)]"
        }">
          <div class="flex items-center justify-between gap-1 font-medium">
            <span>${esc(label)}</span>
            <span class="text-[var(--muted-foreground)]">${b.kind === "npp" ? "NPP" : "Player CEO"}</span>
          </div>
          <div class="text-[var(--muted-foreground)] mt-1 tabular-nums">Needs ~${fmt(need)} consumer goods / turn</div>
        </button>`;
      }).join("");

  const volPresets: { id: VolumePreset; label: string }[] = [
    { id: "share_100", label: "100% of output" },
    { id: "share_50", label: "50% of output" },
    { id: "match_need", label: `Match need (${fmt(storeNeed)} u/t)` },
    { id: "custom_units", label: "Custom units" },
  ];

  const pricePresets = [
    { offset: -0.1, label: "-10%" },
    { offset: -0.05, label: "-5% (Glut)" },
    { offset: 0, label: "Market (0%)" },
    { offset: 0.03, label: "+3% (Priority)" },
    { offset: 0.08, label: "+8%" },
  ];

  const forecastBadge =
    proposal.counterpartyKind === "player"
      ? `<span class="px-2 py-0.5 rounded-full text-xs border border-[var(--primary,#4f46e5)] text-[var(--primary,#4f46e5)]">Player CEO decision</span>`
      : proposal.nppDecision.accepted
        ? `<span class="px-2 py-0.5 rounded-full text-xs border border-[var(--success,#22c55e)] text-[var(--success,#22c55e)]">NPP likely to ACCEPT</span>`
        : `<span class="px-2 py-0.5 rounded-full text-xs border border-[var(--error,#ef4444)] text-[var(--error,#ef4444)]">NPP likely to DECLINE</span>`;

  const activeList = ui.activeContracts.length
    ? ui.activeContracts
        .map((c) => {
          const units = ev.contractUnitsById[c.id] ?? 0;
          const savDaily = (ev.contractSavingsById[c.id] ?? 0) * TURNS_PER_DAY;
          const volLabel =
            c.volumeMode === "output_share"
              ? `${pct(c.volumeValue)} of output`
              : `${fmt(c.volumeValue)} u/t`;
          return `<div class="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="space-y-0.5">
              <div class="font-semibold">${esc(c.supplierName)} -&gt; ${esc(c.buyerName)} <span class="font-normal text-[var(--muted-foreground)]">(${GOOD_LABEL[c.good]})</span></div>
              <div class="text-[var(--muted-foreground)] tabular-nums">${volLabel} at ${signedPct(c.priceOffset)} vs market · Flowing ${fmt(units)} u/t (${savDaily >= 0 ? `saves ${money(savDaily)}/day` : `priority premium ${money(-savDaily)}/day`})</div>
            </div>
            <button type="button" data-cancel-contract="${esc(c.id)}" class="px-2 py-1 rounded border border-[var(--border)] hover:border-[var(--error)] text-[var(--muted-foreground)] hover:text-[var(--error)]">Cancel</button>
          </div>`;
        })
        .join("")
    : `<div class="text-xs text-[var(--muted-foreground)] py-2">No active bilateral contracts yet. All stock currently clears through the open wholesale pool.</div>`;

  const pendingList = ui.pendingOffers.length
    ? ui.pendingOffers
        .map((o) => {
          const volLabel =
            o.volumeMode === "output_share"
              ? `${pct(o.volumeValue)} of output`
              : `${fmt(o.volumeValue)} u/t`;
          return `<div class="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-2 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span class="font-semibold">${o.direction === "incoming" ? "Incoming from" : "Sent to"} ${esc(o.direction === "incoming" ? o.supplierName : o.buyerStoreId === "player" ? o.supplierName : o.buyerName)}</span>
              <span class="px-1.5 py-0.5 rounded border border-[var(--border)]">${GOOD_LABEL[o.good]} · ${volLabel} · ${signedPct(o.priceOffset)}</span>
            </div>
            <div class="text-[var(--muted-foreground)]">${esc(o.summary)}</div>
            <div class="flex flex-wrap gap-1.5">
              ${
                o.direction === "incoming"
                  ? `<button type="button" data-accept-offer="${esc(o.id)}" class="px-2.5 py-1 rounded bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] font-medium">Accept</button>
                     <button type="button" data-decline-offer="${esc(o.id)}" class="px-2.5 py-1 rounded border border-[var(--border)]">Decline</button>`
                  : `<button type="button" data-accept-offer="${esc(o.id)}" class="px-2.5 py-1 rounded bg-[var(--success,#22c55e)] text-white font-medium">Simulate their Accept</button>
                     <button type="button" data-decline-offer="${esc(o.id)}" class="px-2.5 py-1 rounded border border-[var(--border)]">Withdraw</button>`
              }
            </div>
          </div>`;
        })
        .join("")
    : `<div class="text-xs text-[var(--muted-foreground)]">Inbox clear. Direct player-to-player requests appear here.</div>`;

  const cgSuppliers = ev.suppliers.filter((s) => s.good === "consumer_goods");
  const supplierNames: Record<string, string> = {
    apex_goods: "Apex Consumer Goods",
    rival_goods: "Rival Goods Co.",
  };

  return `<div class="space-y-3">
    <div class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
      <div class="text-[var(--muted-foreground)]">Direct CEO-to-CEO contract desk replaces the old global Supply Offer Board. Pick a company, preview profit for both sides, and send.</div>
      <div class="flex gap-1">
        <button type="button" data-crole="buyer" class="px-2.5 py-1 rounded-md border ${isBuyer ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent font-medium" : "border-[var(--border)] text-[var(--muted-foreground)]"}">As Retailer (Buy Stock)</button>
        <button type="button" data-crole="seller" class="px-2.5 py-1 rounded-md border ${!isBuyer ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent font-medium" : "border-[var(--border)] text-[var(--muted-foreground)]"}">As Producer (Sell Output)</button>
      </div>
    </div>

    ${toastHtml}

    <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] gap-3">
      <div class="space-y-3 min-w-0">
        ${
          !isBuyer
            ? `<section class="rounded-lg border border-[var(--primary,#4f46e5)] bg-[var(--card)] p-3 space-y-2 text-xs">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div class="font-semibold text-sm">Rival Goods Co. (Producer CEO): Retail Wholesale Pool</div>
                    <div class="text-[var(--muted-foreground)]">When ON, retail stores auto-buy your unsold output cheapest-to-highest. Turn OFF to compare DTC-only.</div>
                  </div>
                  <label class="inline-flex items-center gap-2 font-semibold cursor-pointer px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)]">
                    <input id="rival-pool-hero" type="checkbox" ${ui.rivalWholesaleToggle ? "checked" : ""} />
                    <span>Auto-sell to retail pool: ${ui.rivalWholesaleToggle ? "ON" : "OFF"}</span>
                  </label>
                </div>
              </section>`
            : ""
        }

        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <h2 class="font-semibold text-sm">${isBuyer ? "Request a supply contract directly" : "Pitch a supply contract to a retailer"}</h2>
            <span class="text-xs text-[var(--muted-foreground)]">Routed ahead of open pool</span>
          </div>

          <div class="space-y-1.5">
            <div class="text-xs font-medium text-[var(--muted-foreground)]">1. Choose ${isBuyer ? "supplier" : "retail buyer"}</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">${counterpartyList}</div>
          </div>

          <div class="space-y-1.5 text-xs">
            <div class="font-medium text-[var(--muted-foreground)]">2. Volume</div>
            <div class="flex flex-wrap gap-1.5">
              ${volPresets
                .map(
                  (v) =>
                    `<button type="button" data-vpreset="${v.id}" class="px-2.5 py-1 rounded-md border ${
                      ui.composerVolumePreset === v.id
                        ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent font-medium"
                        : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }">${esc(v.label)}</button>`
                )
                .join("")}
              ${
                ui.composerVolumePreset === "custom_units"
                  ? `<input id="custom-units" type="number" min="20" max="2000" step="20" value="${ui.composerCustomUnits}" class="ctl w-24 text-right" />`
                  : ""
              }
            </div>
          </div>

          <div class="space-y-1.5 text-xs">
            <div class="flex items-center justify-between">
              <span class="font-medium text-[var(--muted-foreground)]">3. Price vs market</span>
              <span class="font-semibold tabular-nums">${signedPct(ui.composerPriceOffset)}</span>
            </div>
            <div class="flex flex-wrap gap-1.5">
              ${pricePresets
                .map(
                  (p) =>
                    `<button type="button" data-ppreset="${p.offset}" class="px-2.5 py-1 rounded-md border ${
                      Math.abs(ui.composerPriceOffset - p.offset) < 0.001
                        ? "bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] border-transparent font-medium"
                        : "border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    }">${esc(p.label)}</button>`
                )
                .join("")}
            </div>
            <input id="composer-price" type="range" min="-0.2" max="0.2" step="0.01" value="${ui.composerPriceOffset}" class="w-full" />
          </div>

          <div class="rounded-lg border border-[var(--border)] bg-[var(--background)] p-2.5 space-y-2 text-xs">
            <div class="flex flex-wrap items-center justify-between gap-1">
              <span class="font-semibold">Live deal preview (${fmt(proposal.unitsPerTurn)} u/t)</span>
              ${forecastBadge}
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div class="rounded border border-[var(--card-border)] bg-[var(--card)] p-2">
                <div class="text-[var(--muted-foreground)]">${isBuyer ? `${esc(ui.corpName)} (You)` : "Rival Goods Co. (You)"}</div>
                <div class="font-semibold tabular-nums mt-0.5" style="color:${proposal.yourDeltaDaily >= 0 ? "var(--success,#22c55e)" : "var(--error,#ef4444)"}">${signedMoney(proposal.yourDeltaDaily)} / day</div>
              </div>
              <div class="rounded border border-[var(--card-border)] bg-[var(--card)] p-2">
                <div class="text-[var(--muted-foreground)]">${esc(proposal.counterpartyName)}</div>
                <div class="font-semibold tabular-nums mt-0.5" style="color:${proposal.counterpartyDeltaDaily >= 0 ? "var(--success,#22c55e)" : "var(--error,#ef4444)"}">${signedMoney(proposal.counterpartyDeltaDaily)} / day${proposal.counterpartyRole === "supplier" ? ` (${pct(proposal.supplierStBefore)} -&gt; ${pct(proposal.supplierStAfter)} sold)` : ""}</div>
              </div>
            </div>
            <div class="text-[var(--muted-foreground)]">${esc(
              proposal.unitsPerTurn <= 0.1
                ? "0 units would flow right now (buyer does not carry this good, or supplier output is already fully contracted)."
                : proposal.nppDecision.reason
            )}</div>
          </div>

          <button type="button" id="send-contract-btn" class="w-full py-2 px-3 rounded-lg bg-[var(--primary,#4f46e5)] text-[var(--primary-foreground,#fff)] font-medium text-xs hover:opacity-95">
            Send Contract Request to ${esc(proposal.counterpartyName)}
          </button>
        </section>
      </div>

      <div class="space-y-3 min-w-0">
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
          <div class="flex items-center justify-between">
            <h2 class="font-semibold text-sm">Active contracts (${ui.activeContracts.length})</h2>
            <span class="text-xs text-[var(--muted-foreground)]">Deliver before open pool</span>
          </div>
          <div class="space-y-2">${activeList}</div>
        </section>

        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
          <h2 class="font-semibold text-sm">CEO Inbox (${ui.pendingOffers.length} pending)</h2>
          <div class="space-y-2">${pendingList}</div>
        </section>

        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2.5 text-xs">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="font-semibold text-sm">Consumer goods factory impact</h2>
            <label class="inline-flex items-center gap-1.5 cursor-pointer text-[var(--muted-foreground)]">
              <input id="rival-pool" type="checkbox" ${ui.rivalWholesaleToggle ? "checked" : ""} />
              Rival Goods wholesale pool
            </label>
          </div>
          ${cgSuppliers
            .map((s) => {
              const out = Math.max(1, s.outputUnits);
              const capPct = (s.captiveUnits / out) * 100;
              const cPct = (s.contractedUnits / out) * 100;
              const pPct = (s.openPoolUnits / out) * 100;
              const dPct = (s.directHouseholdUnits / out) * 100;
              return `<div class="space-y-1">
                <div class="flex justify-between font-medium"><span>${esc(supplierNames[s.supplierId] ?? s.supplierId)}</span><span class="tabular-nums">${pct(s.sellThrough)} sold · ${money(s.profit * TURNS_PER_DAY)}/day</span></div>
                <div class="w-full h-2.5 rounded bg-[var(--background)] overflow-hidden flex border border-[var(--card-border)]">
                  <div style="width:${capPct.toFixed(1)}%;background:var(--chart-5,#a855f7)" title="Captive"></div>
                  <div style="width:${cPct.toFixed(1)}%;background:var(--primary,#4f46e5)" title="Contracted"></div>
                  <div style="width:${pPct.toFixed(1)}%;background:var(--success,#22c55e)" title="Open retail pool"></div>
                  <div style="width:${dPct.toFixed(1)}%;background:var(--muted-foreground,#888)" title="Direct households"></div>
                </div>
                <div class="text-[var(--muted-foreground)] tabular-nums">Contract ${fmt(s.contractedUnits)} · Pool ${fmt(s.openPoolUnits)} · Direct ${fmt(s.directHouseholdUnits)} · Unsold ${fmt(s.unsoldUnits)}</div>
              </div>`;
            })
            .join("")}
        </section>
      </div>
    </div>
  </div>`;
}

function submitContractProposal(): void {
  const ev = lastEval ?? evaluateOffice(ui);
  const proposal = buildComposerProposal(ev);
  const c = proposal.contract;

  if (proposal.unitsPerTurn <= 0.1) {
    ui.toast = {
      tone: "info",
      text: "0 units would flow on this contract right now. Pick a good the buyer carries with available supplier output.",
    };
    render();
    return;
  }

  if (proposal.counterpartyKind === "npp") {
    if (proposal.nppDecision.accepted) {
      ui.activeContracts = [
        ...ui.activeContracts.filter(
          (x) =>
            !(
              x.supplierId === c.supplierId &&
              x.buyerStoreId === c.buyerStoreId &&
              x.good === c.good
            )
        ),
        { ...c, id: `c-live-${nextOfferSeq++}` },
      ];
      ui.toast = {
        tone: "success",
        text: `Accepted by ${proposal.counterpartyName}: ${c.volumeMode === "output_share" ? pct(c.volumeValue) + " of output" : fmt(c.volumeValue) + " u/t"} at ${signedPct(c.priceOffset)}. Active immediately.`,
      };
    } else {
      ui.toast = {
        tone: "error",
        text: `Declined by ${proposal.counterpartyName}: ${proposal.nppDecision.reason}`,
        counterOffset: proposal.nppDecision.suggestedPriceOffset,
      };
    }
  } else {
    ui.pendingOffers = [
      {
        id: `o-out-${nextOfferSeq++}`,
        direction: "outgoing",
        supplierId: c.supplierId,
        supplierName: c.supplierName,
        buyerStoreId: c.buyerStoreId,
        buyerName: c.buyerName,
        good: c.good,
        volumeMode: c.volumeMode,
        volumeValue: c.volumeValue,
        priceOffset: c.priceOffset,
        counterpartyKind: "player",
        summary: `Awaiting ${proposal.counterpartyName} CEO review (${signedMoney(proposal.counterpartyDeltaDaily)}/day for them).`,
      },
      ...ui.pendingOffers,
    ];
    ui.toast = {
      tone: "info",
      text: `Request sent to ${proposal.counterpartyName} CEO inbox. Use "Simulate their Accept" to test approval.`,
    };
  }
  render();
}

function wireEvents(): void {
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const preset = target.closest<HTMLElement>("[data-preset]")?.dataset.preset as
      PresetId | undefined;
    if (preset) {
      const keepTab = ui.tab;
      ui = { ...makePreset(preset), tab: keepTab };
      render();
      return;
    }
    const tab = target.closest<HTMLElement>("[data-tab]")?.dataset.tab as OfficeTab | undefined;
    if (tab) {
      ui.tab = tab;
      render();
      return;
    }
    const strategy = target.closest<HTMLElement>("[data-strategy]")?.dataset.strategy as
      RetailStrategyId | undefined;
    if (strategy) {
      ui.strategyId = strategy;
      if (ui.autoInventory) ui.targetCoverTurns = strategyRules(strategy).defaultCoverTurns;
      render();
      return;
    }
    const pmode = target.closest<HTMLElement>("[data-pmode]")?.dataset.pmode as
      PricingMode | undefined;
    if (pmode) {
      if (pmode === "volume_leader" && ui.range.length < 2) return;
      if (pmode === "manual" && ui.pricingMode !== "manual" && lastEval) {
        ui.basis = lastEval.resolvedPricing.basis;
        ui.blanketMarkup = lastEval.resolvedPricing.blanketMarkup;
        ui.overrides = { ...(lastEval.resolvedPricing.overrides ?? {}) };
        ui.lossLeaderGood = lastEval.resolvedPricing.lossLeader?.good ?? "";
        ui.lossLeaderMarkup = lastEval.resolvedPricing.lossLeader?.markup ?? -0.22;
        ui.lossLeaderShare =
          lastEval.resolvedPricing.lossLeader?.featuredShare ?? FEATURED_SHARE_DEFAULT;
      }
      ui.pricingMode = pmode;
      render();
      return;
    }
    const basis = target.closest<HTMLElement>("[data-basis]")?.dataset.basis as
      PricingBasis | undefined;
    if (basis) {
      ui.basis = basis;
      render();
      return;
    }
    if (target.id === "open-scope-btn") {
      ui.advancedOpen = true;
      render();
      document
        .getElementById("scope-section")
        ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      return;
    }
    const crole = target.closest<HTMLElement>("[data-crole]")?.dataset.crole as
      ContractRole | undefined;
    if (crole) {
      ui.contractRole = crole;
      if (crole === "buyer") {
        const carriedSup = SUPPLIER_DIRECTORY.find((s) => ui.range.includes(s.good));
        ui.composerCounterpartyId = ui.range.includes("consumer_goods")
          ? "rival_goods"
          : (carriedSup?.id ?? "valley_farms");
      } else {
        ui.composerCounterpartyId = "kroger";
      }
      ui.toast = null;
      render();
      return;
    }
    const cp = target.closest<HTMLElement>("[data-cp]")?.dataset.cp;
    if (cp) {
      ui.composerCounterpartyId = cp;
      ui.toast = null;
      render();
      return;
    }
    const vpreset = target.closest<HTMLElement>("[data-vpreset]")?.dataset.vpreset as
      VolumePreset | undefined;
    if (vpreset) {
      ui.composerVolumePreset = vpreset;
      render();
      return;
    }
    const ppreset = target.closest<HTMLElement>("[data-ppreset]")?.dataset.ppreset;
    if (ppreset != null) {
      ui.composerPriceOffset = Number(ppreset);
      render();
      return;
    }
    if (target.id === "send-contract-btn") {
      submitContractProposal();
      return;
    }
    const cancelId = target.closest<HTMLElement>("[data-cancel-contract]")?.dataset.cancelContract;
    if (cancelId) {
      ui.activeContracts = ui.activeContracts.filter((c) => c.id !== cancelId);
      ui.toast = {
        tone: "info",
        text: "Contract cancelled. Volume returned to open wholesale pool.",
      };
      render();
      return;
    }
    const acceptId = target.closest<HTMLElement>("[data-accept-offer]")?.dataset.acceptOffer;
    if (acceptId) {
      const offer = ui.pendingOffers.find((o) => o.id === acceptId);
      if (offer) {
        ui.pendingOffers = ui.pendingOffers.filter((o) => o.id !== acceptId);
        ui.activeContracts = [
          ...ui.activeContracts.filter(
            (x) =>
              !(
                x.supplierId === offer.supplierId &&
                x.buyerStoreId === offer.buyerStoreId &&
                x.good === offer.good
              )
          ),
          {
            id: `c-acc-${nextOfferSeq++}`,
            supplierId: offer.supplierId,
            supplierName: offer.supplierName,
            buyerStoreId: offer.buyerStoreId,
            buyerName: offer.buyerName,
            good: offer.good,
            volumeMode: offer.volumeMode,
            volumeValue: offer.volumeValue,
            priceOffset: offer.priceOffset,
          },
        ];
        ui.toast = {
          tone: "success",
          text: `Contract signed: ${offer.supplierName} -> ${offer.buyerName} (${GOOD_LABEL[offer.good]} at ${signedPct(offer.priceOffset)}).`,
        };
        render();
      }
      return;
    }
    const declineId = target.closest<HTMLElement>("[data-decline-offer]")?.dataset.declineOffer;
    if (declineId) {
      ui.pendingOffers = ui.pendingOffers.filter((o) => o.id !== declineId);
      ui.toast = { tone: "info", text: "Offer removed from inbox." };
      render();
      return;
    }
    const counter = target.closest<HTMLElement>("[data-apply-counter]")?.dataset.applyCounter;
    if (counter != null) {
      ui.composerPriceOffset = Number(counter);
      ui.toast = null;
      render();
      return;
    }
    if (target.id === "dismiss-toast") {
      ui.toast = null;
      render();
    }
  });

  document.addEventListener(
    "toggle",
    (e) => {
      const el = e.target as HTMLDetailsElement;
      if (el.id === "advanced-drawer") {
        ui.advancedOpen = el.open;
        const lbl = el.querySelector("[data-adv-label]");
        if (lbl) lbl.textContent = el.open ? "Hide" : "Expand";
      }
    },
    true
  );

  document.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === "blanket-markup") {
      ui.blanketMarkup = Number(el.value);
      render();
    } else if (el.id === "ll-markup") {
      ui.lossLeaderMarkup = Number(el.value);
      render();
    } else if (el.id === "ll-share") {
      ui.lossLeaderShare = Number(el.value);
      render();
    } else if (el.id === "cap-slider") {
      ui.capacityUnits = Number(el.value);
      render();
    } else if (el.id === "cover-slider") {
      ui.targetCoverTurns = Number(el.value);
      render();
    } else if (el.id === "composer-price") {
      ui.composerPriceOffset = Number(el.value);
      render();
    } else if (el.id === "custom-units") {
      ui.composerCustomUnits = Math.max(20, Number(el.value) || 20);
      render();
    }
  });

  document.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement | HTMLSelectElement;
    if (el.id === "regime") {
      ui.regime = el.value as MarketRegime;
      render();
    } else if (el.id === "ll-good") {
      ui.lossLeaderGood = el.value as StoreGood | "";
      render();
    } else if (el.id === "auto-inv") {
      ui.autoInventory = (el as HTMLInputElement).checked;
      render();
    } else if (el.id === "opp-buy") {
      ui.opportunisticBuying = (el as HTMLInputElement).checked;
      render();
    } else if (el.id === "apex-pool") {
      ui.apexWholesaleToggle = (el as HTMLInputElement).checked;
      render();
    } else if (el.id === "rival-pool" || el.id === "rival-pool-hero") {
      ui.rivalWholesaleToggle = (el as HTMLInputElement).checked;
      render();
    } else if (el.dataset.assort) {
      const g = el.dataset.assort as StoreGood;
      const set = new Set(ui.range);
      if ((el as HTMLInputElement).checked) set.add(g);
      else if (set.size > 1) set.delete(g);
      ui.range = STORE_GOODS.filter((x) => set.has(x));
      if (ui.range.length < 2 && ui.pricingMode === "volume_leader") ui.pricingMode = "auto";
      if (ui.lossLeaderGood && !ui.range.includes(ui.lossLeaderGood)) ui.lossLeaderGood = "";
      render();
    } else if (el.dataset.override) {
      const g = el.dataset.override as StoreGood;
      ui.overrides[g] = el.value.trim() === "" ? undefined : Number(el.value) / 100;
      render();
    } else if (el.dataset.sector) {
      const sec = el.dataset.sector;
      const set = new Set(ui.ownedSectors);
      if ((el as HTMLInputElement).checked) set.add(sec);
      else if (sec !== ui.primarySector) set.delete(sec);
      ui.ownedSectors = [...set];
      render();
    }
  });
}

wireEvents();
render();
