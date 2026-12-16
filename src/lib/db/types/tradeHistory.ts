import type { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";

/**
 * Why the trade was created. Drives Transaction History UI grouping and
 * distinguishes explicit player action (moves rates strongly) from
 * income-flow auto-conversions (moves rates too, but not a trading decision).
 * Undefined on legacy rows; treat as "manual".
 */
export type TradeSource =
  | "manual" // explicit market-maker trade (Trade form)
  | "direct" // P2P direct-fill (accepting an open offer)
  | "limit_order" // limit order executed (now or during turn processing)
  | "auto_purchase" // auto-convert triggered by share/bond purchase shortfall
  | "auto_purchase_reversal" // undo of an auto_purchase whose purchase then failed
  | "auto_dividend" // auto-convert of a dividend credit to player's home currency
  | "auto_coupon" // auto-convert of a bond coupon credit to player's home currency
  | "api"; // trade initiated via user API key

export interface TradeHistoryEntry {
  _id: ObjectId;
  buyerCharacterId: ObjectId;
  /** null = market maker (system-provided liquidity) */
  sellerCharacterId: ObjectId | null;
  fromCurrency: CurrencyCode;
  toCurrency: CurrencyCode;
  /** Amount in fromCurrency */
  amount: number;
  /** Exact destination wallet credit, including spread and rounding. Older rows reconstruct it. */
  receivedAmount?: number;
  /** Exchange rate at time of execution */
  rate: number;
  /** Spread charged on this trade */
  spread: number;
  /**
   * The trade's size in ₳ at execution, for the trader's size fee over the
   * volume lookback. Absent on rows written before it existed.
   */
  anchorAmount?: number;
  turn: number;
  createdAt: Date;
  /** Why the trade happened. Optional for backward compat — legacy rows are "manual". */
  source?: TradeSource;
  /**
   * Optional reference to the originating entity for income-flow conversions.
   * For `auto_dividend`: the paying corporation's ObjectId as a string.
   * For `auto_coupon`: the paying bond's ObjectId as a string.
   * Lets the UI display "Dividend from Sony" / "Coupon from US T-Bill 2.5%".
   */
  sourceRef?: string;
}
