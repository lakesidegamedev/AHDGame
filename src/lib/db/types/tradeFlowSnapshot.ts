import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CommodityType } from "@/lib/constants/commodities";
import type { ReachableBooksDoc } from "@/lib/trade/reachableBook";
import type { ArbitrageShadowEntry } from "@/lib/trade/rules/arbitrageShadow";

/**
 * Per-turn snapshot of cleared inter-country trade. One document per turn,
 * self-populating each turn (no migration). All monetary values are in ₳
 * (anchor) — display layers convert to the viewer's currency. Written by the
 * commodity-price turn phase in Phase 2; this interface locks the contract.
 */
export interface TradeFlowSnapshot {
  _id: ObjectId;
  turn: number;
  updatedAt: Date;
  /** Per-commodity directed flow matrices and rollups (₳). */
  commodities: Partial<Record<CommodityType, CommodityTradeFlows>>;
  /** Country-level rollup across all commodities (₳). */
  national: Partial<Record<CountryId, NationalTradeRollup>>;
  /** World totals (₳). */
  world: { grossVolume: number; clearedVolume: number; unclearedSurplus: number };
  /**
   * Per-country reachable market books in commodity units, for surfaces quoting what a seller can actually reach. Optional: older documents lack it; callers fall back to global figures.
   */
  books?: ReachableBooksDoc;
  /**
   * Shadow measurement for price-gap routing: per commodity, uncleared
   * surplus that could reach a higher-priced unmet deficit, and shipped units
   * that went to a lower-priced market. Telemetry only; nothing reads it back.
   */
  arbitrageShadow?: Partial<Record<CommodityType, ArbitrageShadowEntry>>;
}

export interface CommodityTradeFlows {
  /** flow[exporter][importer] in ₳ value; exporter ≠ importer. */
  flow: Record<string, Record<string, number>>;
  /** Per country: cleared exports/imports/net plus residual (₳). */
  perCountry: Record<string, { exports: number; imports: number; net: number; uncleared: number }>;
  /** Total ₳ value that changed hands for this commodity. */
  worldVolume: number;
}

export interface NationalTradeRollup {
  exports: number;
  imports: number;
  net: number;
  topPartnerSurplus?: { countryId: CountryId; net: number };
  topPartnerDeficit?: { countryId: CountryId; net: number };
}
