import type { ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { OperatingSectorType } from "../../constants/corporations";
import type { FundMandate } from "@/lib/indexFunds/rules/mandate";

export type IndexFundScope = "country" | "global";
/**
 * `broad` and `sector` are equity index funds with a bond reserve; `bond` is a
 * bond fund: no equities, a cash buffer, and the rest in the bonds its
 * definition's universe allows (see `BOND_FUND_DEFINITIONS`).
 */
export type IndexFundKind = "broad" | "sector" | "bond";
export type IndexFundStatus = "active" | "paused" | "winding_down" | "delisted";
export type IndexFundPauseReason = "manual" | "backing_ratio" | "constituent_delisted";

export interface IndexFundTargetConstituent {
  corporationId: ObjectId;
  /** Target portfolio weight, represented as a 0..1 fraction. */
  targetWeight: number;
  /** Constituent market cap converted to the fund anchor currency at weight-lock time. */
  marketCapAnchor: number;
}

/**
 * A7 listing standards: how many consecutive rebalances a corporation has
 * failed. Only failing corporations are carried; passing clears the record, and
 * a corporation that leaves the index's mandate entirely is dropped from the
 * list rather than kept at a stale count.
 */
export interface IndexFundListingFailureStreak {
  corporationId: ObjectId;
  consecutiveFailures: number;
  failures: string[];
}

export interface IndexFundHolding {
  corporationId: ObjectId;
  shares: number;
  avgCostPerShareAnchor?: number;
  /** Last observed holding value in the fund anchor currency. */
  lastValueAnchor?: number;
}

export interface IndexFundBondAllocation {
  countryId: CountryId;
  /** Anchor-currency principal allocated when stock float is not available. */
  principalAnchor: number;
  couponRate: number;
}

export interface IndexFund {
  /** Revision fencing resting-order reservations against fills and currency changes. */
  shareOrderRevision?: number;
  _id: ObjectId;
  slug: string;
  name: string;
  tickerSymbol: string;
  scope: IndexFundScope;
  kind: IndexFundKind;
  /** Absent on pre-mandate books until the compatible policy is persisted. */
  mandate?: FundMandate;
  /** Present for country-scoped funds. Omitted only for the global top-50 fund. */
  countryId?: CountryId;
  /** Present for sector funds. */
  sectorType?: OperatingSectorType;
  anchorCurrencyCode: CurrencyCode;
  status: IndexFundStatus;
  pauseReason?: IndexFundPauseReason;
  pausedAt?: Date;
  pausedByUserId?: ObjectId;
  quotedNav: number;
  unitSupply: number;
  reserveUnits: number;
  cashAnchor: number;
  /** Latest acknowledged scheme subscription turn for each pension holder. */
  pensionSubscriptionTurns?: Record<string, number>;
  targetConstituents: IndexFundTargetConstituent[];
  holdings: IndexFundHolding[];
  bondAllocations?: IndexFundBondAllocation[];
  backingRatio?: number;
  lastRebalancedAt?: Date;
  /** Serializes non-transactional redemption fallback on standalone Mongo. */
  redemptionLock?: { token: ObjectId; expiresAt: Date };
  /**
   * Present only on a background country's national index: the fund
   * holds cash marked to the country's aggregate output index, never
   * equities or bonds, so the turn's fund passes leave it alone.
   */
  nationalIndex?: { entityId: string; markToken?: string };
  /** A7: failing-corporation streaks, for the incumbent grace period. */
  listingFailureStreaks?: IndexFundListingFailureStreak[];

  // ── A5 sponsorship ──────────────────────────────────────────────────
  /**
   * Present only on SPONSORED funds. Absent means a system-seeded fund: no
   * sponsor, no fee, and no wind-up path. Every sponsorship field is optional
   * for exactly that reason - the seeded funds must stay byte-identical.
   */
  sponsorCorporationId?: ObjectId;
  sponsorName?: string;
  /** Annual expense ratio as a 0..1 fraction of AUM, capped at charter. */
  expenseRatioAnnual?: number;
  charteredAtTurn?: number;
  /**
   * Seed cash posted by the sponsor (anchor units). New contracts buy ordinary
   * units; existing contracts retain their legacy residual policy.
   */
  seedCapitalAnchor?: number;
  /** Existing contracts keep their residual rights; new seed cash buys units. */
  seedAccounting?: "legacy_residual" | "paid_units";
  /** Committed with both fee cash legs; retries cannot charge the turn again. */
  lastExpenseFeeTurn?: number;
  /** Running total of expense fees this fund has paid its sponsor (₳). */
  feesPaidToSponsorAnchor?: number;
  /** Turn the sponsor initiated wind-up; set with `status: "winding_down"`. */
  windDownStartedAtTurn?: number;
  createdAt: Date;
  updatedAt: Date;
}

export type IndexFundHolderKind =
  | "character"
  | "corporation"
  | "imperial_character"
  | "npp"
  | "fund_reserve"
  // A8 phase 2: a union pension scheme investing its assets. Anchor-denominated
  // like the NPP holder, because scheme assets are ₳ and never touch a wallet.
  | "pension_scheme";

export interface IndexFundPosition {
  _id: ObjectId;
  fundId: ObjectId;
  holderKind: IndexFundHolderKind;
  corporationId?: ObjectId;
  characterId?: ObjectId;
  imperialCharacterId?: ObjectId;
  nppId?: ObjectId;
  pensionSchemeId?: ObjectId;
  units: number;
  avgNavAnchor?: number;
  /**
   * Units acquired BEFORE the ticket #857 currency-scale fix, when subscribe
   * charged the raw ₳ magnitude as native (no × rate). These units redeem
   * rate-free (₳ magnitude credited as native, matching what was paid) so the
   * fix does not hand pre-fix holders a rate× windfall. Drained before normal
   * (post-fix) units on debit. Absent = treat all units as legacy (conservative:
   * never over-pays); new positions are created with legacyUnits: 0.
   */
  legacyUnits?: number;
  /** Turn a pension scheme's subscription last landed on this position; a rerun skips it. */
  lastSubscriptionTurn?: number;
  createdAt: Date;
  updatedAt: Date;
}

export type IndexFundTransactionKind =
  | "subscription"
  | "redemption"
  | "redemption_queued"
  | "public_float_buy"
  | "public_float_sell"
  | "dividend_reinvest"
  | "dividend_pass_through"
  | "bond_allocation"
  | "bond_sale"
  | "rebalance"
  /** Holding in a dissolved corporation removed at zero: no buyer can exist. */
  | "holding_writeoff"
  | "cross_fund_buy"
  | "cross_fund_sell"
  | "liquidity_quote_buy"
  | "liquidity_quote_sell"
  | "capital_injection"
  /** A national index fund marked to its country's output index. */
  | "national_index_mark"
  // A5 sponsorship
  | "sponsor_seed_capital"
  | "expense_fee"
  | "wind_up_distribution"
  | "seed_capital_return";

export interface IndexFundTransaction {
  _id: ObjectId;
  fundId: ObjectId;
  kind: IndexFundTransactionKind;
  turn?: number;
  holderKind?: IndexFundHolderKind;
  characterId?: ObjectId;
  imperialCharacterId?: ObjectId;
  nppId?: ObjectId;
  pensionSchemeId?: ObjectId;
  corporationId?: ObjectId;
  units?: number;
  shares?: number;
  navAnchor?: number;
  amountAnchor: number;
  note?: string;
  createdAt: Date;
}

export type IndexFundRedemptionStatus = "queued" | "partial" | "processing" | "paid" | "cancelled";

export interface IndexFundRedemptionQueueEntry {
  _id: ObjectId;
  fundId: ObjectId;
  // Pension schemes have no redemption path (see `schemeInvesting.ts`), so they
  // cannot appear in the queue either.
  holderKind: Exclude<IndexFundHolderKind, "fund_reserve" | "pension_scheme">;
  characterId?: ObjectId;
  imperialCharacterId?: ObjectId;
  nppId?: ObjectId;
  units: number;
  requestedNavAnchor: number;
  requestedAmountAnchor: number;
  paidAmountAnchor: number;
  /**
   * True for queue rows whose units were already removed from fund unitSupply
   * at redemption request time. These rows are cash payables and must be
   * subtracted from NAV backing until paid.
   */
  unitsBurnedAtRequest?: boolean;
  /**
   * The ₳ → native multiplier applied when crediting this queued payout to a
   * wallet. Absent means credit rate-free (× 1). NPP credits ignore this.
   */
  redeemFxRate?: number;
  status: IndexFundRedemptionStatus;
  /** Why a cancelled row was written off. Absent on rows closed any other way. */
  cancelReason?: "holder_missing";
  /** Set while the cron owns this payout. Processing rows require reconciliation after a crash. */
  processingStartedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface IndexFundSnapshot {
  _id: ObjectId;
  fundId: ObjectId;
  turn: number;
  quotedNav: number;
  unitSupply: number;
  cashAnchor: number;
  totalHoldingsValueAnchor: number;
  backingRatio: number;
  targetConstituents: IndexFundTargetConstituent[];
  createdAt: Date;
}
