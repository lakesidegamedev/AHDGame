import type { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";

/**
 * Pre-computed stock exchange listing data, generated once per turn to avoid
 * expensive queries when the bot or UI requests stock data.
 *
 * Currency semantics: `sharePrice`, `totalRevenue`, `income`, `marketCap`
 * render as the corp's `liquidCurrencyCode`. `*Anchor` siblings hold the same
 * values normalized to ₳ for cross-corp sort and aggregates across listings.
 * Pre-forex listings (no `liquidCurrencyCode`) pass through; anchor equals
 * local.
 */
export interface StockExchangeListing {
  _id: ObjectId;
  sequentialId: number;
  name: string;
  /**
   * Stock ticker symbol copied from the source corporation. Absent on
   * pre-ticker legacy corps; UI falls back to the corp name.
   */
  tickerSymbol?: string;
  type: string;
  typeLabel: string;
  headquartersState: string;
  headquartersStateName: string;
  logoUrl?: string;
  brandColor?: string;
  dividendRate: number;
  sharePrice: number;
  totalShares: number;
  marketCap: number;
  totalRevenue: number | null;
  income: number | null;
  incomeBasis?: "settled" | "estimate" | "unavailable";
  incomeTurn?: number;
  /**
   * Currency that `sharePrice` / `marketCap` / `totalRevenue` / `income`
   * are denominated in. Missing on pre-forex listings; UI treats that
   * as "render in player's wallet preference only."
   */
  liquidCurrencyCode?: CurrencyCode | null;
  /** Anchor (₳) mirrors for cross-corp sort + aggregation. */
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
   * Canonical tradability flag: false when the row cannot be traded
   * (zero/non-finite totalShares or publicFloat). Absent on pre-#2033
   * snapshots; readers fall back to `isTradableListing(listing)` from the
   * canonical module, never a local re-derivation. Lets the UI tell a
   * non-tradable firm apart from a tradable listing with a real zero return.
   */
  isTradable?: boolean;
  /**
   * Venue this corporation is listed on ("NYSE", "GOSPLAN", …). `null` when the
   * corp's country has no configured venue — such corps appear in the `global`
   * snapshot only, never on another country's exchange.
   */
  exchange: string | null;
  isNatcorp: boolean;
  /**
   * Present when isNatcorp — the countryId of the nation that owns this
   * state-owned enterprise. Drives the by-nation grouping in the stock list
   * UI (a country can own a dozen+ SoEs; the UI collapses them into one
   * expandable row per nation rather than ~15 flat sibling rows).
   */
  countryOwnerId?: string;
  /**
   * True when the corp is NPP-run (ceoType === "npp"). NPP corps are
   * economically negligible flavor (~0.09% of total market cap); the UI sorts
   * them below player corps and hides them by default behind a toggle (t834).
   */
  isNpp?: boolean;
  /** Explicit CEO class for public-run labels; absent legacy rows stay unknown. */
  ceoType?: "character" | "imperial" | "npp";
  /** True when another corporation holds over 50% of shares */
  isSubsidiary?: boolean;
  /** Present when isSubsidiary — controlling corporate parent name */
  subsidiaryParentName?: string;
  ceo: {
    name: string;
    avatarUrl?: string;
    sequentialId?: number;
  } | null;
}

export interface StockExchangeSnapshot {
  /** Exchange API key (e.g. "nyse", "ftse", "nikkei", "tsx", "dax") or "global" */
  _id: string;
  /** Turn when this snapshot was generated */
  turn: number;
  /** Exchange display name */
  exchangeName: string;
  /** Pre-computed listings sorted by market cap descending */
  listings: StockExchangeListing[];
  /**
   * Count of privately-held corporations (isPrivate: true, not
   * hiddenFromExchange) scoped to this exchange — 0 if none. These corps
   * exist (players see them founded via the wire ticker) but never appear
   * in `listings` until they IPO; the UI surfaces this count so the absence
   * reads as "private, not yet listed" rather than "broken."
   */
  unlistedPrivateCount?: number;
  /** When this snapshot was created */
  createdAt: Date;
}
