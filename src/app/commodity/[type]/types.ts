import type { PriceCapBasis } from "@/lib/market/priceCapBasis";
import type { CommodityPriceAttribution } from "@/lib/market/priceAttribution";
import type { CorporationType, OperatingSectorType } from "@/lib/constants/corporations";
import type { CountryId } from "@/lib/constants/countries";
import type {
  FundedCountryMarket,
  NationalBalanceSource,
} from "@/lib/market/producerMarket/fundedCountryViewRules";

export interface HistoryPoint {
  turn: number;
  price: number;
  supply: number;
  demand: number;
}

export interface SectorFlow {
  sectorType: OperatingSectorType;
  label: string;
  rate: number;
}

export interface CorpVolume {
  corpId: string;
  name: string;
  type?: CorporationType;
  typeLabel?: string;
  sequentialId?: number;
  logoUrl?: string;
  units: number;
}

export interface MarketingBudget extends Omit<CorpVolume, "units"> {
  dailyBudgetAnchor: number;
  headquartersState?: string;
  countryId?: string;
}

export interface DemandDriver {
  type: string;
  label: string;
  description: string;
  sourceLabel?: string;
  sourceUnits?: number;
  sourceShare?: number;
  consumerNote?: string;
}

export interface SyntheticDemandSource {
  name: string;
  type: "system";
  units: number;
  /** Units the buyer actually received, when the market records it. */
  receivedUnits?: number;
  description: string;
}

export interface CommodityDetail {
  politicalAdvertising?: {
    _id: string;
    orders: number;
    requested: number;
    spent: number;
    refunded: number;
  }[];
  commodity: string;
  label: string;
  icon: string;
  colors: string;
  unit: string;
  basePrice: number;
  /** What the price cap is a multiple of; null when the config could not be read. */
  priceCapBasis?: PriceCapBasis | null;
  /** Stored breakdown of the applied global price. */
  priceAttribution?: CommodityPriceAttribution | null;
  globalPrice: number;
  globalSupply: number;
  globalDemand: number;
  /** What the price reads: world supply without the background economy's sales; per turn. Not world supply. */
  pricingSupply?: number;
  /** What the price reads for demand; per turn. */
  pricingDemand?: number;
  priceChange: number;
  annualPriceChange: number;
  statePrices: Record<string, number>;
  stateSupply: Record<string, number>;
  stateDemand: Record<string, number>;
  freightMode?: "funded" | "sourcing";
  /** Freight-only, state-scoped load/capacity and a one-hop full-capacity estimate. */
  freightNetwork?: {
    turn: number | null;
    states: Record<
      string,
      { observedLoad: number; capacity: number; fullCapacityOneHopEstimate: number | null }
    >;
  };
  /** Authoritative per-country supply (includes federal injections not in state maps). */
  nationalSupply?: Record<string, number>;
  /** Authoritative per-country demand (includes federal injections not in state maps). */
  nationalDemand?: Record<string, number>;
  /** Authoritative per-country market prices from the turn engine. */
  nationalPrices?: Record<string, number>;
  /**
   * "funded_book": nationalSupply/nationalDemand are what each country's
   * producers offered and buyers ordered on last turn's funded market, public
   * and military buyers included. "modelled": the stored national totals.
   */
  nationalBalanceSource?: NationalBalanceSource;
  /** Per-country funded market, present only when the source is "funded_book". */
  fundedCountryBooks?: Record<string, FundedCountryMarket>;
  /** The world market as the sum of `fundedCountryBooks`, splits included. */
  worldMarket?: FundedCountryMarket;
  /** "settled": producer and consumer lists are what companies offered and ordered on the market. */
  volumeSource?: "settled" | "estimated";
  /**
   * Per-country reachable market book for this commodity: own production
   * against the demand that country's sellers can actually serve.
   * Absent until a world has run a turn on 1.1.2 or later, which hides the
   * map's Reachable lens rather than painting every market empty.
   */
  reachableBooks?: Record<
    string,
    {
      supply: number;
      demand: number;
      domesticDemand: number;
      imports: number;
      exports: number;
      blockedSupply: number;
      untradedSupply: number;
    }
  >;
  /** Maps stateId → countryId for multi-country commodity views */
  stateCountryMap?: Record<string, string>;
  regionalGovernmentPurchases?: {
    turn: number;
    byState: Record<string, number>;
    unlocated: number;
    otherRegional: number;
  } | null;
  /** Per-state extraction ceiling (units/turn). Only populated for extractable resources. */
  capacityByState?: Record<string, number>;
  /** Sum of `capacityByState` across enabled countries (units/turn). */
  totalCapacity?: number;
  /**
   * Latest flow-ledger row (marketSystemMode >= "ledger", audit t806 Fix 3/D0):
   * pooled world availability last turn. undefined when the mode is off.
   */
  flows?: {
    basis: "ledger_aggregate";
    clearingBasis: "global_pooled_availability";
    turn: number;
    clearedUnits: number;
    clearedUnitsPooled: number;
    unmetDemandUnits: number;
    unmetDemandUnitsPooled: number;
    surplusUnits: number;
    surplusUnitsPooled: number;
    /** Shadow inventory: null for non-storable commodities. */
    stockUnits: number | null;
    coverTurns: number | null;
  };
  /** Stored price drivers in plain terms; null when the price row has no attribution. */
  scarcityBreakdown?: import("@/lib/market/priceBreakdownRules").ScarcityBreakdown | null;
  turn: number;
  history: HistoryPoint[];
  suppliers: SectorFlow[];
  consumers: SectorFlow[];
  topProducers: CorpVolume[];
  topConsumers: CorpVolume[];
  /** Current configured daily budgets in ₳, not settled spend or demand units. Heavy advertising only. */
  marketingBudgets?: MarketingBudget[];
  topProducersByCountry?: Partial<Record<CountryId, CorpVolume[]>>;
  topConsumersByCountry?: Partial<Record<CountryId, CorpVolume[]>>;
  /**
   * Realized physical-unit basis shared with corporation commodity
   * pages. Top Consumers excludes marketing-budget demand for advertising;
   * current budgets are separate from recorded demand.
   */
  volumeBasis?: {
    basis: "realized_physical_units";
    turn: number;
    roundingDecimals: number;
    roundingTolerance: number;
    extractionException: boolean;
    advertisingBudgetSeparate: boolean;
  };
  demandDriver: DemandDriver | null;
  syntheticDemandSources: SyntheticDemandSource[];
  /** Household purchases of this good through stores and direct, from the latest settled turn. */
  householdChannel?: import("@/lib/stores/rules/storeRules").HouseholdChannelTotals & {
    turn: number;
  };
}

export type ChartView = "price" | "supply_demand";
