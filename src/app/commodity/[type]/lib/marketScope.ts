import { getStateDisplayName } from "@/lib/commodity-map/commodityRegionMappings";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_DISPLAY_LABELS } from "@/lib/constants/countryDisplayLabels";
import { getCountryDisplayLabel } from "@/lib/countries/rules/countryDisplayLabels";
import { isStateRegister } from "@/lib/stockExchange/rules/exchangeRegistry";
import { importCoverage, stateImportsShare } from "@/lib/trade/postImportGap";
import type { CommodityDetail, CorpVolume, SyntheticDemandSource } from "../types";
import {
  countryCommodityViewBalance,
  EMPTY_FUNDED_COUNTRY_MARKET,
  fundedCountryTradeTotals,
  type FundedCountryMarket,
} from "@/lib/market/producerMarket/fundedCountryViewRules";
import {
  CARRIED_STOCK_LABEL,
  marketRows,
  rowsTotal,
  wholeUnitsAddingUp,
  type MarketRowBlock,
} from "./marketRows";

export interface CommodityMarketScope {
  activeCountry: CountryId | null;
  activeState: string | null;
  marketLabel: string;
  marketCaption: string;
  marketPrice: number;
  priceChange: number;
  supply: number;
  demand: number;
  balance: number;
  /**
   * Units imported into this market, or null when imports are unknown (global
   * view, or a world without reachable books). Display-only: `balance` stays
   * the own-production figure and callers net this out via `postImportBalance`.
   */
  imports: number | null;
  /**
   * "funded_orders": a country view whose supply is what producers offered and
   * demand what buyers ordered on last turn's funded market. "stored": every
   * other view (world, state, or a country on a turn with no funded book).
   */
  demandBasis: "funded_orders" | "stored";
  /** Units the country's buyers received last turn; null when not recorded or not a funded view. */
  filled: number | null;
  /** Household substitution orders left out of `demand`, units per turn; 0 when none. */
  spilloverRequested: number;
  /** The country's funded book with trade both ways; null outside a funded country view. */
  fundedMarket: FundedCountryMarket | null;
  /** Imports attributed to each state in scope (deficit-weighted); empty when unknown. */
  stateImports: Record<string, number>;
  regionCount: number;
  stateSupply: Record<string, number>;
  stateDemand: Record<string, number>;
  statePrices: Record<string, number>;
  stateCountryMap: Record<string, string>;
  capacityByState?: Record<string, number>;
  totalCapacity?: number;
  topProducers: CorpVolume[];
  topConsumers: CorpVolume[];
  marketingBudgets?: CommodityDetail["marketingBudgets"];
  syntheticDemandSources: SyntheticDemandSource[];
}

function roundedDomesticParts(block: MarketRowBlock, unitemizedLabel: string) {
  const attributed = rowsTotal(block.rows);
  const remainder = Math.max(0, block.total - attributed);
  const parts = [
    ...block.rows.map(({ key, label, units }) => ({
      label: key === "unattributed" ? unitemizedLabel : label,
      units,
    })),
    { label: "Unattributed", units: remainder },
  ];
  const basis = attributed + remainder;
  const rounded = wholeUnitsAddingUp(
    parts.map(({ units }) => (basis > 0 ? (units / basis) * block.total : 0))
  );
  return parts
    .map(({ label }, i) => ({ label, units: rounded.parts[i]! }))
    .filter(({ units }) => units > 0);
}

/** Reconciled whole units per turn for a funded country card and its trade rows. */
export function fundedCountryDisplay(market: FundedCountryMarket) {
  const totals = fundedCountryTradeTotals(market);
  const domestic = {
    supply: Math.round(totals.domestic.supply),
    demand: Math.round(totals.domestic.demand),
  };
  const supply = Math.round(totals.tradeInclusive.supply);
  const demand = Math.round(totals.tradeInclusive.demand);
  const orders = Math.round(totals.domesticOrders);
  const imports = supply - domestic.supply;
  const substitutions = orders - domestic.demand;
  const exports = demand - orders;
  const attribution = marketRows(market, { world: false })!;
  const localSupply = roundedDomesticParts(attribution.supply, "Local offers");
  return {
    domestic,
    balance: supply - demand,
    carriedStock: localSupply.find((part) => part.label === CARRIED_STOCK_LABEL)?.units ?? 0,
    sold: totals.sold === null ? null : Math.round(totals.sold),
    soldShare: totals.sold !== null && market.supply > 0 ? totals.sold / market.supply : null,
    supply: {
      label: "Supply with imports",
      total: supply,
      local: localSupply,
      trade: market.imports > 0 ? [{ label: "Imports", units: imports }] : [],
    },
    demand: {
      label: "Demand with substitution and exports",
      total: demand,
      local: roundedDomesticParts(attribution.demand, "Domestic first-choice orders"),
      trade: [
        {
          label: "Substitution orders",
          units: substitutions,
          present: market.spilloverRequested > 0,
        },
        { label: "Exports", units: exports, present: market.exports > 0 },
      ].filter((part) => part.present),
    },
  };
}

function percentChangeFromBase(value: number, basePrice: number): number {
  if (basePrice <= 0) return 0;
  return Math.round(((value - basePrice) / basePrice) * 10000) / 100;
}

function filterStateMap<T extends number>(
  map: Record<string, T> | undefined,
  countryId: CountryId | null,
  stateCountryMap: Record<string, string>
): Record<string, T> {
  if (!map) return {};
  if (!countryId) return map;
  return Object.fromEntries(
    Object.entries(map).filter(([stateId]) => stateCountryMap[stateId] === countryId)
  );
}

function sumValues(map: Record<string, number> | undefined): number {
  if (!map) return 0;
  return Object.values(map).reduce((sum, value) => sum + value, 0);
}

/** Imports booked for a country, or null when this world has no reachable books. */
function countryImports(data: CommodityDetail, countryId: string | undefined): number | null {
  if (!countryId) return null;
  const book = data.reachableBooks?.[countryId];
  return book ? Math.max(0, book.imports) : null;
}

function allocateStateImports(
  data: CommodityDetail,
  countryId: string | undefined,
  stateIds: string[]
): Record<string, number> {
  const imports = countryImports(data, countryId);
  if (imports === null || !countryId) return {};
  const { supply, demand } = countryCommodityViewBalance(
    data,
    countryId,
    new Map(Object.entries(data.stateCountryMap ?? {}))
  );
  const coverage = importCoverage(supply, demand, imports);
  return Object.fromEntries(
    stateIds.map((id) => [
      id,
      stateImportsShare(data.stateSupply?.[id] ?? 0, data.stateDemand?.[id] ?? 0, coverage),
    ])
  );
}

export function buildCommodityMarketScope(
  data: CommodityDetail,
  activeCountry: CountryId | null,
  activeState?: string | null,
  preset?: string
): CommodityMarketScope {
  const stateCountryMap = data.stateCountryMap ?? {};

  if (activeState) {
    // stateCountryMap arrives as Record<string, string> from the server. A
    // stale code (removed/renamed country) would crash every
    // COUNTRY_DISPLAY_LABELS lookup below and downstream (HeroPanel,
    // drilldown), so validate before trusting it as a CountryId.
    const rawStateCountry = stateCountryMap[activeState];
    const stateCountry =
      (rawStateCountry && rawStateCountry in COUNTRY_DISPLAY_LABELS
        ? (rawStateCountry as CountryId)
        : undefined) ?? activeCountry;
    const stateSupply = data.stateSupply?.[activeState] ?? 0;
    const stateDemand = data.stateDemand?.[activeState] ?? 0;
    const statePrice = data.statePrices?.[activeState] ?? data.basePrice;
    const stateName = stateCountry ? getStateDisplayName(stateCountry, activeState) : activeState;
    const singleStateMap: Record<string, string> = stateCountry
      ? { [activeState]: stateCountry }
      : {};
    const countryStateIds = Object.keys(stateCountryMap).filter(
      (id) => stateCountry && stateCountryMap[id] === stateCountry
    );
    const allStateImports = allocateStateImports(data, stateCountry ?? undefined, countryStateIds);
    const activeStateImports = activeState in allStateImports ? allStateImports[activeState] : null;

    return {
      activeCountry: stateCountry ?? null,
      activeState,
      marketLabel: `${stateName} Market`,
      marketCaption: stateCountry
        ? `Filtered to ${stateName}, ${COUNTRY_DISPLAY_LABELS[stateCountry]?.name ?? stateCountry}.`
        : `Filtered to ${stateName}.`,
      marketPrice: statePrice,
      priceChange: percentChangeFromBase(statePrice, data.basePrice),
      supply: stateSupply,
      demand: stateDemand,
      balance: stateSupply - stateDemand,
      demandBasis: "stored",
      filled: null,
      spilloverRequested: 0,
      fundedMarket: null,
      imports: activeStateImports,
      stateImports: activeStateImports === null ? {} : { [activeState]: activeStateImports },
      regionCount: 1,
      stateSupply: { [activeState]: stateSupply },
      stateDemand: { [activeState]: stateDemand },
      statePrices: { [activeState]: statePrice },
      stateCountryMap: singleStateMap,
      capacityByState:
        data.capacityByState?.[activeState] !== undefined
          ? { [activeState]: data.capacityByState[activeState] }
          : undefined,
      totalCapacity: data.capacityByState?.[activeState],
      topProducers: (stateCountry ? data.topProducersByCountry?.[stateCountry] : undefined) ?? [],
      topConsumers: (stateCountry ? data.topConsumersByCountry?.[stateCountry] : undefined) ?? [],
      marketingBudgets: data.marketingBudgets?.filter(
        (row) => row.headquartersState === activeState
      ),
      syntheticDemandSources: [],
    };
  }

  if (!activeCountry) {
    // The world market as the sum of the country books when the turn has
    // them, so its rows add up to the totals shown. Trade between countries
    // nets out worldwide: every sale is counted once, by the selling country.
    const world = data.worldMarket ? { ...data.worldMarket, imports: 0, exports: 0 } : null;
    const supply = world ? world.supply : data.globalSupply;
    const demand = world ? world.demand : data.globalDemand;
    return {
      activeCountry: null,
      activeState: null,
      marketLabel: "Global Market",
      marketCaption: "Aggregated across all enabled countries.",
      marketPrice: data.globalPrice,
      priceChange: percentChangeFromBase(data.globalPrice, data.basePrice),
      supply,
      demand,
      balance: supply - demand,
      demandBasis: world ? "funded_orders" : "stored",
      filled: world ? world.filled : null,
      spilloverRequested: world ? world.spilloverRequested : 0,
      fundedMarket: world,
      imports: null,
      stateImports: {},
      regionCount: Object.keys(stateCountryMap).length,
      stateSupply: data.stateSupply,
      stateDemand: data.stateDemand,
      statePrices: data.statePrices,
      stateCountryMap,
      capacityByState: data.capacityByState,
      totalCapacity: data.totalCapacity,
      topProducers: data.topProducers,
      topConsumers: data.topConsumers,
      marketingBudgets: data.marketingBudgets,
      syntheticDemandSources: data.syntheticDemandSources,
    };
  }

  const countryStateCountryMap = Object.fromEntries(
    Object.entries(stateCountryMap).filter(([, countryId]) => countryId === activeCountry)
  );
  const countryStateSupply = filterStateMap(data.stateSupply, activeCountry, stateCountryMap);
  const countryStateDemand = filterStateMap(data.stateDemand, activeCountry, stateCountryMap);
  const countryStatePrices = filterStateMap(data.statePrices, activeCountry, stateCountryMap);
  const countryCapacityByState = filterStateMap(
    data.capacityByState,
    activeCountry,
    stateCountryMap
  );

  const funded =
    data.nationalBalanceSource === "funded_book"
      ? (data.fundedCountryBooks?.[activeCountry] ?? EMPTY_FUNDED_COUNTRY_MARKET)
      : null;
  const { supply, demand } = countryCommodityViewBalance(
    data,
    activeCountry,
    new Map(Object.entries(stateCountryMap))
  );
  const marketPrice = data.nationalPrices?.[activeCountry] ?? data.globalPrice;
  // Only a real bourse names the commodity market. A command economy's state
  // register is a listing venue for its enterprises, not a price-setting
  // exchange, so it falls back to the country name ("Russia Market", not
  // "GOSPLAN Market") - the same branch venue-less countries already took.
  // In 2027-default, RU (MOEX) and UKR (PFTS) are tradable markets.
  const activeCountryConfig = getCountryDisplayLabel(activeCountry, preset);
  const marketVenue = isStateRegister(activeCountry, preset)
    ? undefined
    : activeCountryConfig?.exchangeName;
  const exchangeName = marketVenue ?? activeCountryConfig?.name ?? activeCountry;

  return {
    activeCountry,
    activeState: null,
    marketLabel: `${exchangeName} Market`,
    marketCaption: funded
      ? `Filtered to ${activeCountryConfig?.name ?? activeCountry}. Local offers and first-choice orders are from the last turn.`
      : `Filtered to ${activeCountryConfig?.name ?? activeCountry}.`,
    marketPrice,
    priceChange: percentChangeFromBase(marketPrice, data.basePrice),
    supply,
    demand,
    balance: supply - demand,
    demandBasis: funded ? "funded_orders" : "stored",
    filled: funded?.filled ?? null,
    spilloverRequested: funded?.spilloverRequested ?? 0,
    fundedMarket: funded,
    imports: funded?.imports ?? countryImports(data, activeCountry),
    stateImports: allocateStateImports(data, activeCountry, Object.keys(countryStateCountryMap)),
    regionCount: Object.keys(countryStateCountryMap).length,
    stateSupply: countryStateSupply,
    stateDemand: countryStateDemand,
    statePrices: countryStatePrices,
    stateCountryMap: countryStateCountryMap,
    capacityByState: countryCapacityByState,
    totalCapacity: sumValues(countryCapacityByState),
    topProducers: data.topProducersByCountry?.[activeCountry] ?? [],
    topConsumers: data.topConsumersByCountry?.[activeCountry] ?? [],
    marketingBudgets: data.marketingBudgets?.filter((row) => row.countryId === activeCountry),
    syntheticDemandSources: [],
  };
}
