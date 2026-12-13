/**
 * Named scenarios for the stock-holding retail rules. Each one scripts a
 * shock against the same small country so strategies can be compared.
 */
import { RETAIL_TRANSITION_DEFAULT_TURNS } from "@/lib/stores/rules/stock/transition";
import { baseScenario, BASE_STORES, flat, type ScenarioSpec, type StoreSpec } from "./world";

const SHOCK_START = 12;

const ramp = (turn: number, from: number, to: number, start: number, end: number) =>
  turn <= start ? from : turn >= end ? to : from + ((to - from) * (turn - start)) / (end - start);

/** Food wholesale: 1.00, then 1.30, then 1.60 for a stretch, easing back to 1.00. */
export function droughtFoodPrice(turn: number): number {
  if (turn < SHOCK_START) return 1;
  if (turn === SHOCK_START) return 1.3;
  if (turn <= SHOCK_START + 12) return 1.6;
  return ramp(turn, 1.6, 1, SHOCK_START + 12, SHOCK_START + 28);
}

/** Electronics wholesale: climbs to 1.70 over three turns, holds, then eases back. */
export function embargoElectronicsPrice(turn: number): number {
  if (turn < SHOCK_START + 16) return ramp(turn, 1, 1.7, SHOCK_START - 1, SHOCK_START + 3);
  return ramp(turn, 1.7, 1, SHOCK_START + 16, SHOCK_START + 30);
}

const withStores = (patch: (s: StoreSpec) => StoreSpec | null): StoreSpec[] =>
  BASE_STORES.map(patch).filter((s): s is StoreSpec => s != null);

export const SCENARIOS: Record<string, () => ScenarioSpec> = {
  baseline: () =>
    baseScenario({
      id: "baseline",
      title: "Baseline",
      description:
        "Stable prices and supply. Local shops win their home states on price; ShopNet mostly serves Dustvale, which has no shops of its own.",
    }),

  food_shortage: () =>
    baseScenario({
      id: "food_shortage",
      title: "Food shortage (drought)",
      description:
        "From turn 12 food wholesale jumps to 1.30, then 1.60, and supply falls to 45% for 14 turns. Shops price at average cost, so the shock reaches the shelf over a few turns instead of overnight.",
      wholesale: (t) => ({ ...flat(1), food: droughtFoodPrice(t) }),
      supplyFactor: (t) => ({
        ...flat(1.2),
        food: t >= SHOCK_START && t < SHOCK_START + 14 ? 0.45 : 1.2,
      }),
    }),

  electronics_shortage: () =>
    baseScenario({
      id: "electronics_shortage",
      title: "Electronics shortage (chip embargo)",
      description:
        "From turn 12 an embargo cuts electronics supply to 55% and wholesale climbs to 1.70. ShopNet holds six turns of stock bought cheap and prices at replacement cost; MegaMart holds three at average cost.",
      wholesale: (t) => ({ ...flat(1), electronics: embargoElectronicsPrice(t) }),
      supplyFactor: (t) => ({
        ...flat(1.2),
        electronics: t >= SHOCK_START && t < SHOCK_START + 16 ? 0.55 : 1.2,
      }),
      focus: { good: "electronics", stateId: "riverland", storeId: "shopnet" },
    }),

  consumer_glut: () =>
    baseScenario({
      id: "consumer_glut",
      title: "Consumer goods glut",
      description:
        "From turn 12 factories overproduce: consumer goods wholesale falls from 1.00 to 0.60 over three turns and stays there. Deep-stock formats are caught holding expensive stock.",
      wholesale: (t) => ({
        ...flat(1),
        consumer_goods: ramp(t, 1, 0.6, SHOCK_START - 1, SHOCK_START + 2),
      }),
      supplyFactor: (t) => ({ ...flat(1.2), consumer_goods: t >= SHOCK_START ? 2 : 1.2 }),
      focus: { good: "consumer_goods", stateId: "riverland" },
      stores: [
        ...BASE_STORES,
        {
          id: "quickship",
          name: "QuickShip",
          ownerId: "owner-quickship",
          homeStateId: "hillshire",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 300,
          range: ["consumer_goods", "electronics"],
        },
      ],
    }),

  local_shock: () =>
    baseScenario({
      id: "local_shock",
      title: "Local shock in Hillshire",
      description:
        "From turn 12 to 36, war damage closes 60% of Hill Shops. Local shoppers lose their shop; ShopNet serves the state's consumer goods and electronics from its national stock, but nobody replaces the lost food shop.",
      capacityFactor: (t, id) =>
        id === "hillshops" && t >= SHOCK_START && t < SHOCK_START + 24 ? 0.4 : 1,
      focus: { good: "consumer_goods", stateId: "hillshire" },
    }),

  ecommerce_crunch: () =>
    baseScenario({
      id: "ecommerce_crunch",
      title: "Supply-chain crunch",
      description:
        "From turn 12 to 28, network services fall to 40% and freight to 75% of need. E-commerce depends on both; local shops only lose a little freight.",
      inputAvailability: (t) =>
        t >= SHOCK_START && t < SHOCK_START + 16 ? { network_services: 0.4, freight: 0.75 } : {},
      focus: { good: "consumer_goods", stateId: "dustvale" },
    }),

  loss_leader: () =>
    baseScenario({
      id: "loss_leader",
      title: "Loss leader on food",
      description:
        "MegaMart (with spare capacity) pairs higher markups on consumer goods (30%) and electronics (34%) with a featured food loss leader (8% of food at 25% below cost from turn 12). The cheap headline draws shoppers and lifts overall profit.",
      stores: withStores((s) =>
        s.id === "grocer"
          ? { ...s, capacityUnits: 1500, pricing: { blanketMarkup: 0.22 } }
          : s.id === "megamart"
            ? {
                ...s,
                capacityUnits: 1500,
                pricing: {
                  blanketMarkup: 0.2,
                  overrides: { consumer_goods: 0.3, electronics: 0.34 },
                },
                lossLeader: {
                  good: "food",
                  markup: -0.25,
                  fromTurn: SHOCK_START,
                  featuredShare: 0.08,
                },
              }
            : s
      ),
      focus: { good: "consumer_goods", stateId: "riverland", storeId: "megamart" },
    }),

  loyalty: () =>
    baseScenario({
      id: "loyalty",
      title: "Stock-out and loyalty",
      description:
        "MegaMart (with room to grow) has its deliveries fail for turns 12 to 16 and its shelves run dry. When stock returns, shoppers drift back over a few turns instead of all at once.",
      restockBlocked: (t, id) => id === "megamart" && t >= SHOCK_START && t < SHOCK_START + 5,
      stores: withStores((s) => (s.id === "megamart" ? { ...s, capacityUnits: 1200 } : s)),
      focus: { good: "food", stateId: "riverland", storeId: "megamart" },
    }),

  vertical_integration: () =>
    baseScenario({
      id: "vertical_integration",
      title: "Producer-owned stores in a severe drought",
      description:
        "An acute drought cuts food supply to 30% for 14 turns, emptying unintegrated shelves. MegaMart belongs to AgriCo, which farms 450 units of food a turn and fills its own shelves first at market price.",
      wholesale: (t) => ({ ...flat(1), food: droughtFoodPrice(t) }),
      supplyFactor: (t) => ({
        ...flat(1.2),
        food: t >= SHOCK_START && t < SHOCK_START + 14 ? 0.3 : 1.2,
      }),
      captiveSupply: () => [{ ownerId: "owner-megamart", good: "food", units: 450 }],
      focus: { good: "food", stateId: "riverland", storeId: "megamart" },
    }),

  cornering: () =>
    baseScenario({
      id: "cornering",
      title: "Cornering attempt",
      description:
        "Hoarder Inc builds a huge fulfillment network carrying only food, buys opportunistically and holds deep stock, hoping to cash in on the drought at replacement-cost prices.",
      wholesale: (t) => ({
        ...flat(1),
        food: t < 8 ? 0.9 : droughtFoodPrice(t + 4),
      }),
      supplyFactor: (t) => ({
        ...flat(1.2),
        food: t >= SHOCK_START && t < SHOCK_START + 14 ? 0.45 : 1.2,
      }),
      stores: [
        ...BASE_STORES,
        {
          id: "hoarder",
          name: "Hoarder Inc",
          ownerId: "owner-hoarder",
          homeStateId: "riverland",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 1500,
          range: ["food"],
          targetCoverTurns: 14,
          opportunisticBuying: true,
          pricing: { basis: "replacement_cost", blanketMarkup: 0.4 },
        },
      ],
      focus: { good: "food", stateId: "riverland", storeId: "hoarder" },
    }),

  npp_pricing: () =>
    baseScenario({
      id: "npp_pricing",
      title: "NPP pricing",
      description:
        "Every store lets the NPP set its markup from its share. Competitive Riverland settles low; ShopNet, alone with Dustvale, prices up toward what buying direct would cost.",
      stores: withStores((s) => ({ ...s, nppPricing: true })),
    }),

  ecommerce_logistics_boom: () =>
    baseScenario({
      id: "ecommerce_logistics_boom",
      title: "E-Commerce boom & Logistics surge",
      description:
        "Before turn 12, retail is mostly brick-and-mortar and logistics is calm. At turn 12 an e-commerce wave hits: ShopNet expands and PrimeBox scales up its national fulfillment network. Retail freight demand triples, pushing national logistics well past capacity, spiking freight prices and squeezing e-commerce margins until logistics builds out.",
      turns: 72,
      capacityFactor: (t, id) => {
        if (id === "primebox")
          return t < SHOCK_START ? 0.08 : ramp(t, 0.08, 1, SHOCK_START - 1, SHOCK_START + 5);
        if (id === "shopnet")
          return t < SHOCK_START ? 0.25 : ramp(t, 0.25, 1, SHOCK_START - 1, SHOCK_START + 5);
        return 1;
      },
      logistics: {
        initialCapacity: 205,
        config: {
          nonRetailDemandUnits: 140,
          basePrice: 1,
          priceExponent: 2.0,
          priceSmoothing: 0.25,
          maxCapacityGrowthPerTurn: 0.022,
          expansionPriceThreshold: 1.05,
        },
      },
      stores: [
        ...withStores((s) =>
          s.id === "megamart" || s.id === "hillshops" ? { ...s, nppPricing: true } : s
        ),
        {
          id: "primebox",
          name: "PrimeBox",
          ownerId: "owner-primebox",
          homeStateId: "riverland",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 480,
          range: ["consumer_goods", "electronics"],
          pricing: { basis: "replacement_cost", blanketMarkup: 0.32 },
          targetCoverTurns: 7,
          serviceBonus: 2.2,
        },
      ],
      focus: { good: "consumer_goods", stateId: "riverland", storeId: "primebox" },
    }),

  phase_in: () =>
    baseScenario({
      id: "phase_in",
      title: "72-turn phase-in (unconstrained financing)",
      description:
        "Unconstrained financing scenario: starts on legacy 40% pass-through retail with empty shelves and two overbuilt incumbents. Over 72 turns (starting turn 4), stocked shelves ramp in and idle fixed costs ramp in after a 25% grace window (peak working-capital draw is tracked per owner). Titan adapts by mothballing and cutting markup; DinoMart refuses to adapt and bleeds fixed costs.",
      turns: 96,
      transition: {
        startTurn: 4,
        durationTurns: RETAIL_TRANSITION_DEFAULT_TURNS,
        legacyMarkup: 0.4,
      },
      capacityFactor: (t, id) => (id === "titan" ? ramp(t, 1, 0.3, 12, 52) : 1),
      stores: [
        {
          id: "titan",
          name: "Titan Retail (adapts)",
          ownerId: "owner-titan",
          homeStateId: "riverland",
          strategyId: "standard",
          capacityUnits: 3200,
          pricing: { basis: "average_cost", blanketMarkup: 0.4 },
          nppPricing: true,
        },
        {
          id: "grocer",
          name: "Corner Grocer (lean)",
          ownerId: "owner-grocer",
          homeStateId: "riverland",
          strategyId: "brick_mortar",
          capacityUnits: 650,
          range: ["food", "consumer_goods"],
        },
        {
          id: "dinomart",
          name: "DinoMart (stubborn)",
          ownerId: "owner-dino",
          homeStateId: "hillshire",
          strategyId: "standard",
          capacityUnits: 4200,
          pricing: { basis: "average_cost", blanketMarkup: 0.4 },
        },
        {
          id: "hilllean",
          name: "Hill Market (lean)",
          ownerId: "owner-hilllean",
          homeStateId: "hillshire",
          strategyId: "brick_mortar",
          capacityUnits: 500,
          range: ["food", "consumer_goods"],
        },
        {
          id: "shopnet",
          name: "ShopNet (E-Com)",
          ownerId: "owner-shopnet",
          homeStateId: "riverland",
          strategyId: "ecommerce",
          capacityUnits: 420,
          range: ["consumer_goods", "electronics"],
        },
      ],
      focus: { good: "food", stateId: "riverland", storeId: "titan" },
    }),

  specialist_vs_generalist: () =>
    baseScenario({
      id: "specialist_vs_generalist",
      title: "Specialist vs Generalist (Whole Foods vs Walmart)",
      description:
        "All stores use NPP pricing. Whole Foods (food only) and Best Buy (electronics only) earn a specialty focus bonus, lower spoilage, and shoppers willing to accept higher markups on a smaller base. Walmart carries everything with a food loss leader and wins on sheer volume at thinner margins; Kroger sits in the middle.",
      stores: [
        {
          id: "walmart",
          name: "Walmart (generalist)",
          ownerId: "owner-walmart",
          homeStateId: "riverland",
          strategyId: "standard",
          capacityUnits: 1300,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.19 },
          lossLeader: { good: "food", markup: -0.22, fromTurn: 0, featuredShare: 0.08 },
        },
        {
          id: "kroger",
          name: "Kroger (2 goods)",
          ownerId: "owner-kroger",
          homeStateId: "riverland",
          strategyId: "brick_mortar",
          capacityUnits: 650,
          range: ["food", "consumer_goods"],
          pricing: { basis: "average_cost", blanketMarkup: 0.22 },
          nppPricing: true,
        },
        {
          id: "wholefoods",
          name: "Whole Foods (food only)",
          ownerId: "owner-wf",
          homeStateId: "riverland",
          strategyId: "brick_mortar",
          capacityUnits: 450,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.28 },
          nppPricing: true,
        },
        {
          id: "bestbuy",
          name: "Best Buy (elec. only)",
          ownerId: "owner-bb",
          homeStateId: "riverland",
          strategyId: "brick_mortar",
          capacityUnits: 260,
          range: ["electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.26 },
          nppPricing: true,
        },
      ],
      focus: { good: "food", stateId: "riverland", storeId: "wholefoods" },
    }),

  conglomerate_vs_specialist: () =>
    baseScenario({
      id: "conglomerate_vs_specialist",
      title: "Conglomerate vs Focused Subsidiaries",
      description:
        "OmniCorp operates 10 distinct sector types inside one corp: it self-supplies via captive factories, but eats a +36% scope surcharge on every store's running costs (viable at scale, but thinner margins). PureGrocer (1 sector) earns a -12% specialist credit. SubRetail (2 sectors) spins off its factory into a focused subsidiary and buys via a -5% supply contract with zero scope surcharge.",
      suppliers: () => [
        {
          id: "omni_factory",
          name: "OmniCorp Captive Plant",
          ownerId: "owner-omni",
          good: "consumer_goods",
          outputUnits: 500,
          askPrice: 1,
          unitCost: 0.72,
          sellToRetailPool: true,
        },
        {
          id: "sub_factory",
          name: "SubFactory (focused sub)",
          ownerId: "owner-subfactory",
          good: "consumer_goods",
          outputUnits: 450,
          askPrice: 1,
          unitCost: 0.72,
          sellToRetailPool: true,
        },
        {
          id: "open_factory",
          name: "Open Market Plant",
          good: "consumer_goods",
          outputUnits: 1200,
          askPrice: 1,
          unitCost: 0.72,
          sellToRetailPool: true,
        },
      ],
      contracts: () => [
        {
          id: "sub-contract",
          supplierId: "sub_factory",
          buyerStoreId: "subretail",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.05,
        },
      ],
      stores: [
        {
          id: "omnicorp",
          name: "OmniCorp (10 sectors)",
          ownerId: "owner-omni",
          homeStateId: "riverland",
          strategyId: "standard",
          capacityUnits: 650,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.22 },
          ownerDistinctSectorTypes: 10,
        },
        {
          id: "subretail",
          name: "SubRetail (2 sec + sub)",
          ownerId: "owner-subretail",
          homeStateId: "riverland",
          strategyId: "standard",
          capacityUnits: 650,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.22 },
          ownerDistinctSectorTypes: 2,
        },
        {
          id: "puregrocer",
          name: "PureGrocer (1 sector)",
          ownerId: "owner-pure",
          homeStateId: "riverland",
          strategyId: "brick_mortar",
          capacityUnits: 550,
          range: ["food", "consumer_goods"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
      ],
      focus: { good: "consumer_goods", stateId: "riverland", storeId: "omnicorp" },
    }),

  supply_contracts_glut: () =>
    baseScenario({
      id: "supply_contracts_glut",
      title: "Supply contracts in a glut",
      description:
        "Two consumer-goods factories overproduce (900 units/turn each vs ~1,250 demand), leaving both around 70% sell-through. At turn 12, Apex Goods signs a routed supply contract with MegaMart: 100% of its output at 5% below market. Apex jumps to near-90% sell-through, MegaMart lowers prices and widens its margin, and uncontracted Rival Goods gets squeezed down to ~55%.",
      suppliers: () => [
        {
          id: "apex_goods",
          name: "Apex Goods (signs -5%)",
          good: "consumer_goods",
          outputUnits: 900,
          askPrice: 1,
          unitCost: 0.62,
          sellToRetailPool: true,
        },
        {
          id: "rival_goods",
          name: "Rival Goods (open pool)",
          good: "consumer_goods",
          outputUnits: 900,
          askPrice: 1,
          unitCost: 0.62,
          sellToRetailPool: true,
        },
      ],
      contracts: (t) =>
        t >= SHOCK_START
          ? [
              {
                id: "apex-megamart",
                supplierId: "apex_goods",
                buyerStoreId: "megamart",
                good: "consumer_goods",
                volumeMode: "output_share",
                volumeValue: 1,
                priceOffset: -0.05,
              },
            ]
          : [],
      stores: withStores((s) => (s.id === "megamart" ? { ...s, capacityUnits: 1200 } : s)),
      focus: { good: "consumer_goods", stateId: "riverland", storeId: "megamart" },
    }),

  wyoming_boutique_vs_ecom: () =>
    baseScenario({
      id: "wyoming_boutique_vs_ecom",
      title: "Wyoming Boutique vs National E-Commerce",
      description:
        "A local Wyoming food specialist (+35% markup) faces an out-of-state E-Commerce Fulfillment hub (all 3 goods, lean auto food cover, -8% supply contracts) serving 5 states. Boutique A keeps ~60% of Wyoming food profitably, while E-Commerce B captures >50% of Wyoming's total retail spend and out-earns Boutique A through scale and contracts.",
      turns: 40,
      stateIds: ["wy", "tx", "mt", "nd", "sd"],
      stateNames: {
        wy: "Wyoming",
        tx: "Texas",
        mt: "Montana",
        nd: "North Dakota",
        sd: "South Dakota",
      },
      budgets: () => ({
        wy: { food: 400, consumer_goods: 300, electronics: 150 },
        tx: { food: 1200, consumer_goods: 950, electronics: 450 },
        mt: { food: 350, consumer_goods: 280, electronics: 140 },
        nd: { food: 300, consumer_goods: 240, electronics: 120 },
        sd: { food: 300, consumer_goods: 240, electronics: 120 },
      }),
      suppliers: () => [
        {
          id: "food_farms",
          name: "National Farms (-8% E-Com contract)",
          good: "food",
          outputUnits: 3200,
          askPrice: 1,
          unitCost: 0.65,
          sellToRetailPool: true,
        },
        {
          id: "cg_plants",
          name: "Consumer Goods Plants (-8% E-Com contract)",
          good: "consumer_goods",
          outputUnits: 2800,
          askPrice: 1,
          unitCost: 0.62,
          sellToRetailPool: true,
        },
        {
          id: "elec_plants",
          name: "Electronics Plants (-8% E-Com contract)",
          good: "electronics",
          outputUnits: 1600,
          askPrice: 1,
          unitCost: 0.6,
          sellToRetailPool: true,
        },
      ],
      contracts: () => [
        {
          id: "c-ecom-food",
          supplierId: "food_farms",
          buyerStoreId: "ecom_b",
          good: "food",
          volumeMode: "output_share",
          volumeValue: 0.5,
          priceOffset: -0.08,
        },
        {
          id: "c-ecom-cg",
          supplierId: "cg_plants",
          buyerStoreId: "ecom_b",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 0.6,
          priceOffset: -0.08,
        },
        {
          id: "c-ecom-elec",
          supplierId: "elec_plants",
          buyerStoreId: "ecom_b",
          good: "electronics",
          volumeMode: "output_share",
          volumeValue: 0.6,
          priceOffset: -0.08,
        },
      ],
      stores: [
        {
          id: "boutique_wy",
          name: "Boutique A (WY Food)",
          ownerId: "owner-boutique",
          homeStateId: "wy",
          strategyId: "brick_mortar",
          capacityUnits: 380,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.35 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "ecom_b",
          name: "E-Com B (National Hub)",
          ownerId: "owner-ecom",
          homeStateId: "tx",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 1400,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "replacement_cost", blanketMarkup: 0.32, overrides: { food: 0.28 } },
          ownerDistinctSectorTypes: 2,
        },
        {
          id: "tx_local",
          name: "Texas Local Mart",
          ownerId: "owner-tx",
          homeStateId: "tx",
          strategyId: "standard",
          capacityUnits: 1200,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.25 },
          ownerDistinctSectorTypes: 2,
        },
      ],
      focus: { good: "food", stateId: "wy", storeId: "boutique_wy" },
    }),

  aldi_national_chain: () =>
    baseScenario({
      id: "aldi_national_chain",
      title: "Aldi national chain vs Boutique & E-Commerce",
      description:
        "Aldi opens small, lean Food-only Brick & Mortar stores in all 5 states and pools their demand into one corporate-wide -8% farm supply contract. Combining zero interstate freight, single-sector focus, national chain scale, and bulk procurement lets Aldi sell food at +18%, winning ~70% of Wyoming food while E-Commerce B still dominates Wyoming consumer goods and electronics.",
      turns: 40,
      stateIds: ["wy", "tx", "mt", "nd", "sd"],
      stateNames: {
        wy: "Wyoming",
        tx: "Texas",
        mt: "Montana",
        nd: "North Dakota",
        sd: "South Dakota",
      },
      budgets: () => ({
        wy: { food: 400, consumer_goods: 300, electronics: 150 },
        tx: { food: 1200, consumer_goods: 950, electronics: 450 },
        mt: { food: 350, consumer_goods: 280, electronics: 140 },
        nd: { food: 300, consumer_goods: 240, electronics: 120 },
        sd: { food: 300, consumer_goods: 240, electronics: 120 },
      }),
      suppliers: () => [
        {
          id: "mega_farm",
          name: "Heartland MegaFarm (-8% Aldi corp contract)",
          good: "food",
          outputUnits: 1600,
          askPrice: 1,
          unitCost: 0.65,
          sellToRetailPool: true,
        },
        {
          id: "open_farms",
          name: "Regional Farms (open pool)",
          good: "food",
          outputUnits: 2000,
          askPrice: 1,
          unitCost: 0.65,
          sellToRetailPool: true,
        },
        {
          id: "cg_plants",
          name: "National Consumer Goods Plants",
          good: "consumer_goods",
          outputUnits: 2800,
          askPrice: 1,
          unitCost: 0.62,
          sellToRetailPool: true,
        },
        {
          id: "elec_plants",
          name: "National Electronics Plants",
          good: "electronics",
          outputUnits: 1600,
          askPrice: 1,
          unitCost: 0.6,
          sellToRetailPool: true,
        },
      ],
      contracts: () => [
        {
          id: "c-aldi-food",
          supplierId: "mega_farm",
          buyerOwnerId: "owner-aldi",
          good: "food",
          volumeMode: "output_share",
          volumeValue: 1,
          priceOffset: -0.08,
        },
        {
          id: "c-ecom-cg",
          supplierId: "cg_plants",
          buyerStoreId: "ecom_b",
          good: "consumer_goods",
          volumeMode: "output_share",
          volumeValue: 0.6,
          priceOffset: -0.06,
        },
        {
          id: "c-ecom-elec",
          supplierId: "elec_plants",
          buyerStoreId: "ecom_b",
          good: "electronics",
          volumeMode: "output_share",
          volumeValue: 0.6,
          priceOffset: -0.06,
        },
      ],
      stores: [
        {
          id: "boutique_wy",
          name: "Boutique A (WY Food)",
          ownerId: "owner-boutique",
          homeStateId: "wy",
          strategyId: "brick_mortar",
          capacityUnits: 340,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.35 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "ecom_b",
          name: "E-Com B (National Hub)",
          ownerId: "owner-ecom",
          homeStateId: "tx",
          strategyId: "ecommerce_fulfillment",
          capacityUnits: 1350,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "replacement_cost", blanketMarkup: 0.32, overrides: { food: 0.28 } },
          ownerDistinctSectorTypes: 2,
        },
        {
          id: "tx_local",
          name: "Texas Local Mart",
          ownerId: "owner-tx",
          homeStateId: "tx",
          strategyId: "standard",
          capacityUnits: 1100,
          range: ["food", "consumer_goods", "electronics"],
          pricing: { basis: "average_cost", blanketMarkup: 0.25 },
          ownerDistinctSectorTypes: 2,
        },
        {
          id: "aldi_wy",
          name: "Aldi WY",
          ownerId: "owner-aldi",
          homeStateId: "wy",
          strategyId: "brick_mortar",
          capacityUnits: 260,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "aldi_tx",
          name: "Aldi TX",
          ownerId: "owner-aldi",
          homeStateId: "tx",
          strategyId: "brick_mortar",
          capacityUnits: 620,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "aldi_mt",
          name: "Aldi MT",
          ownerId: "owner-aldi",
          homeStateId: "mt",
          strategyId: "brick_mortar",
          capacityUnits: 280,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "aldi_nd",
          name: "Aldi ND",
          ownerId: "owner-aldi",
          homeStateId: "nd",
          strategyId: "brick_mortar",
          capacityUnits: 250,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
        {
          id: "aldi_sd",
          name: "Aldi SD",
          ownerId: "owner-aldi",
          homeStateId: "sd",
          strategyId: "brick_mortar",
          capacityUnits: 250,
          range: ["food"],
          pricing: { basis: "average_cost", blanketMarkup: 0.18 },
          ownerDistinctSectorTypes: 1,
        },
      ],
      focus: { good: "food", stateId: "wy", storeId: "aldi_wy" },
    }),
};

export const SCENARIO_IDS = Object.keys(SCENARIOS);
export { SHOCK_START };
