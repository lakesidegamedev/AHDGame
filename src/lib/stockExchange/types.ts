import type { OperatingSectorType } from "@/lib/constants/corporations";

export type PriceChangeTimeframe = "1h" | "24h" | "48h";

export interface StockListing {
  _id: string;
  sequentialId: number;
  name: string;
  /** Stock ticker symbol; absent on pre-ticker legacy corps. */
  tickerSymbol?: string;
  type: OperatingSectorType;
  typeLabel: string;
  headquartersState: string;
  headquartersStateName: string;
  logoUrl?: string;
  /** Hex brand color when set on the corporation; charts fall back to a hash-based color if unset */
  brandColor?: string;
  /** Dividend rate 0-100 (percent of income distributed) */
  dividendRate?: number;
  sharePrice: number;
  totalShares: number;
  marketCap: number;
  totalRevenue: number | null;
  income: number | null;
  incomeBasis?: "settled" | "estimate" | "unavailable";
  incomeTurn?: number;
  /** Currency code for sharePrice/marketCap/totalRevenue/income (v0.2.6). */
  liquidCurrencyCode?: string | null;
  /** Anchor-normalized mirrors used for cross-currency sorting. */
  sharePriceAnchor?: number;
  marketCapAnchor?: number;
  totalRevenueAnchor?: number | null;
  incomeAnchor?: number | null;
  priceChange1h: number;
  priceChange24h: number;
  priceChange48h: number;
  avgSectorGrowth: number;
  /** Shares available in the public float (0 = no shares on market) */
  publicFloat: number;
  /**
   * Canonical tradability flag, persisted on the snapshot listing. Absent on
   * legacy snapshots; readers fall back to `isTradableListing`. False rows
   * render a non-tradable state, never a return badge.
   */
  isTradable?: boolean;
  /**
   * Venue this corporation lists on. `null` when its country has no configured
   * venue; those corps surface on the global board only. Mirrors
   * `StockExchangeListing.exchange`; keep the two in sync.
   */
  exchange: string | null;
  isNatcorp?: boolean;
  /** Present when isNatcorp; nation that owns this SoE; drives by-nation grouping. */
  countryOwnerId?: string;
  /** True when the corp is NPP-run; hidden from the list by default. */
  isNpp?: boolean;
  /** Explicit CEO class; missing legacy values are intentionally unknown. */
  ceoType?: "character" | "imperial" | "npp";
  isSubsidiary?: boolean;
  subsidiaryParentName?: string;
  ceo: {
    name: string;
    avatarUrl?: string;
    sequentialId?: number;
  } | null;
}

export type SortField =
  | "marketCap"
  | "sharePrice"
  | "income"
  | "name"
  | "revenue"
  | "priceChange"
  | "publicFloat"
  | "tickerSymbol"
  | "dividend";

export type SortDir = "asc" | "desc";
