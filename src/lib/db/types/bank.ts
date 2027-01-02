import type { ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import type { BondHolder } from "@/lib/db/types/bond";

export type BankTreasuryHolderSnapshot = Omit<
  BondHolder,
  "characterId" | "imperialCharacterId" | "corporationId" | "fundId" | "nppId" | "bankId"
> & {
  characterId?: string;
  imperialCharacterId?: string;
  corporationId?: string;
  fundId?: string;
  nppId?: string;
  bankId?: string;
};

/**
 * Private banking (1.1). A corporation owning at least one `financial` sector
 * may charter exactly one bank. Charter type is retail XOR investment while
 * the era's Glass-Steagall separation is in force; a repeal unlocks universal.
 */
export type BankCharterType = "retail" | "investment" | "universal";

export type BankCharterStatus = "active" | "revoked" | "failed";

/** Where a character's per-currency savings balance is held. */
export type SavingsHolder = "centralBank" | string; // string = bank corp id (hex)

/**
 * Sub-document on Corporation. Balance-sheet quantities are home-currency
 * face values; the deposit/loan ledgers are the per-account source of truth
 * and these are cached aggregates recomputed by bankingTurn.
 */
export interface BankCharter {
  type: BankCharterType;
  status: BankCharterStatus;
  currency: CurrencyCode;
  charteredTurn: number;
  /** CEO may sweep vault cash above the funded-liquidity floor into short sovereign bills. */
  sovereignTreasuryAutoSweep?: boolean;
  /**
   * Optional CEO setting (0..100): share of positive net banking income to
   * automatically upstream to the holding company at the end of each banking
   * turn, strictly capped by distributable surplus reserves & capital adequacy.
   */
  autoUpstreamPercent?: number;
  /** Idempotency guard for the end-of-turn auto-upstream sweep. */
  lastAutoUpstreamTurn?: number;
  /** Conservative executable-bid mark for this charter epoch's sovereign treasury book. */
  sovereignTreasuryMarkValue?: number;
  /** Turn the executable-bid treasury mark was last refreshed. */
  lastTreasuryMarkTurn?: number;
  /** Idempotency key for the automatic sweep at the end of a banking turn. */
  lastTreasurySweepTurn?: number;
  /** Capital posted at charter; absorbs losses before depositors do. */
  postedCapital: number;
  /** Cumulative taxpayer capital delivered through funded financial-crisis rescues. */
  publicRescueCapital?: number;
  /** CEO-set offsets against prime, bounded by the Regulation Q corridor. */
  depositOffset: number;
  lendingOffset: number;
  /**
   * Cached deposit aggregate (recomputed each bankingTurn): player-held pointer
   * deposits (characters with savingsHolder[CODE] = this bank) + npcDeposits.
   */
  totalDeposits?: number;
  totalLoans?: number;
  /**
   * @deprecated Legacy mirror of `cashReserves`, written once per banking turn
   * and therefore stale between turns. Nothing writes it any more: cash moves
   * only through the money primitive, and a second copy of a balance is a
   * second answer waiting to disagree. Kept on the type so old documents
   * deserialize; read `cashReserves`.
   */
  reserves?: number;
  /**
   * The bank's own cash, ring-fenced from `corporation.liquidCapital`.
   *
   * The corporation spends `liquidCapital`; the bank spends this. Every banking
   * cash flow — deposit interest, loan servicing, insurance premiums, discount
   * window, prop desk, interbank — moves this balance and never the parent's.
   * The boundary is crossed only by `banking/bankCash.ts`: freely inward,
   * supervised outward.
   *
   * Absent on charters written before the ring-fence; treat as 0 via
   * `getCashReserves`.
   */
  cashReserves?: number;
  /**
   * CEO's household lending stance. Sets which credit bands the bank will
   * originate into from now on; it never re-prices or re-rates a loan already
   * on the book. See `banking/creditBands.ts`.
   */
  lendingProfile?: import("@/lib/banking/rules/creditBands").LendingProfileId;
  /**
   * CEO's risk-tiered named lending policy: spread add-ons (pp), minimum
   * debt-service coverage multipliers, and collateral cap factors by borrower
   * credit tier (`clean`, `priorDefault`, `activePenalty`).
   */
  riskTierPolicy?: import("@/lib/banking/rules/riskTierPolicy").RiskTierLendingPolicy;
  /** Turn the charter type was last switched. Absent = never switched. */
  charterSwitchTurn?: number;
  /** Charter type is locked until this turn. See `CHARTER_SWITCH_COOLDOWN_TURNS`. */
  charterSwitchCooldownUntilTurn?: number;
  /**
   * Captured NPC household deposits in home-currency face value. Moved each
   * bankingTurn between this charter and the CB's externalBroadMoney.
   */
  npcDeposits?: number;
  /**
   * Player savings the bank owes as a REAL, cash-backed liability: the sum
   * of the savings accounts whose holder is this bank, maintained as a
   * projection by the savings commands once accounts are authoritative for
   * the currency. Absent (or ignored) before then, when player balances are
   * still pointers the bank never received cash for.
   */
  playerDeposits?: number;
  /**
   * 0..1 solvency/liquidity confidence, recomputed each bankSolvencyTurn.
   * Drives NPC deposit flight and the published warning band.
   */
  confidence?: number;
  /** Contagion panic remaining; counts down by 1 each bankSolvencyTurn (floor 0). */
  panicTurns?: number;
  /** Crisis bank stress not yet worth a whole panic turn; see crises/v2/bankStress. */
  stressCarry?: number;
  /** Last turn a push reached the carry; the carry halves for each turn skipped. */
  stressCarryTurn?: number;
  /** Published warning band one turn ahead of NPC flight bite (players see this). */
  warningBand?: "green" | "amber" | "red";
  /**
   * Idempotency key for bankSolvencyTurn - standalone Mongo has no transactions.
   * Set to the processed turn at the END of that bank's solvency pass.
   */
  lastSolvencyTurn?: number;
  /** Share of financial-sector capacity allocated to the branch network (vs commodity output), 0..1. */
  branchCapacityShare?: number;
  /**
   * Cached deposit ceiling recomputed each bankingTurn from financial-sector
   * capacity × branchCapacityShare × DEPOSIT_CEILING_PER_CAPACITY_UNIT.
   */
  depositCeiling?: number;
  /** Refused counterparties. Index funds blacklist every constituent. */
  blacklist?: {
    corporationIds?: string[];
    characterIds?: string[];
    indexFundIds?: string[];
  };
  /**
   * Opt-in loan approval. When true, new named loans land `pending` and the CEO
   * accepts or rejects each from the bank console instead of them auto-granting.
   * Absent/false = the historical objective auto-approval. See `banking/loanApproval.ts`.
   */
  requireApproval?: boolean;
  /**
   * Idempotency key for bankingTurn - standalone Mongo has no transactions.
   * Set to the processed turn at the END of that bank's pass.
   */
  lastBankingTurn?: number;
  /**
   * Realized net banking income from the most recent banking pass, in the
   * charter currency. Principal movements are excluded: interest income,
   * deposit interest, insurance, defaults, and facility interest are earnings
   * lines, while lending and repayment only exchange one balance-sheet asset
   * for another.
   */
  lastBankingIncome?: number;
  /** Turn represented by `lastBankingIncome`. */
  lastBankingIncomeTurn?: number;
  /** Last turn on which the national Bank Levy was deducted from vault cash (replay guard). */
  lastBankLevyTurn?: number;
  /** Bank Levy amount deducted on `lastBankLevyTurn` (bank native currency). */
  lastBankLevyPaid?: number;
  /** Per-turn covered liabilities base settled on `lastBankLevyTurn` (bank native currency). */
  lastBankLevyCoveredBase?: number;
  /** Coupon cash actually paid to this charter in the income turn: sovereign bills and prop-book corporate bonds alike. */
  lastBankingSovereignCouponIncome?: number;
  /** Realized gain or loss on paid sovereign sales/redemptions with known cost basis. */
  lastBankingTreasuryRealizedGain?: number;
  /** Lifetime cash-paid bond coupons; incremented atomically with the reserve credit. */
  sovereignCouponIncomePaidLifetime?: number;
  /** Lifetime bond coupons consumed into published banking income. */
  sovereignCouponIncomeBookedLifetime?: number;
  /** Lifetime known-basis Treasury gain/loss; incremented atomically with vault credit. */
  treasuryRealizedGainPaidLifetime?: number;
  /** Lifetime Treasury gain/loss consumed into published banking income. */
  treasuryRealizedGainBookedLifetime?: number;
  /** Actual primary underwriting fees included in lastBankingIncome. */
  lastBankingUnderwritingFees?: number;
  lastBankingUnderwritingFeesTurn?: number;
  /**
   * Per-turn earnings split behind `lastBankingIncome`, in the charter
   * currency. Stamped by the same banking pass (same turn as
   * `lastBankingIncomeTurn`) so the console can show interest paid vs earned
   * without re-deriving them. All are magnitudes (>= 0); the sign lives in
   * the label (paid = expense, collected/received = income).
   */
  /** Deposit interest credited to player + NPC depositors this pass (expense). */
  lastBankingDepositInterest?: number;
  /** Loan interest collected from the named + household books (income). */
  lastBankingLoanInterest?: number;
  /** Fees earned on new household + named principal in this banking pass. */
  lastBankingLoanOriginationFees?: number;
  /** Named-loan origination fees booked in this banking pass (subset of lastBankingLoanOriginationFees). */
  lastBankingNamedLoanOriginationFees?: number;
  /** Lifetime named-loan origination fees withheld at disbursement. */
  namedLoanOriginationFeesPaidLifetime?: number;
  /** Lifetime named-loan origination fees consumed into published banking income. */
  namedLoanOriginationFeesBookedLifetime?: number;
  /** Named and household origination fees earned by this charter epoch. */
  loanOriginationFeesLifetime?: number;
  /** Interbank interest paid as borrower (expense). Landed after the main pass. */
  lastBankingInterbankInterestPaid?: number;
  /** Interbank interest received as lender (income). Landed after the main pass. */
  lastBankingInterbankInterestReceived?: number;
  /** CB margin + discount-window interest due this pass (expense). */
  lastBankingFacilityInterest?: number;
  /** Interest on Reserve Balances (IORB) earned from the central bank this pass (income). */
  lastBankingIorbIncome?: number;
  /** Turn idempotency stamp for IORB payout. */
  lastIorbTurn?: number;
  /** Active Prompt Corrective Action restrictions imposed by the central bank supervisor. */
  supervisoryOrder?: import("@/lib/banking/rules/supervision").SupervisoryOrder | null;
  /** Deposit-insurance premium paid this pass (expense). */
  lastBankingInsurancePremium?: number;
  /** Loan principal written off as defaults this pass (charge). */
  lastBankingWriteoffs?: number;
  /**
   * Idempotency key for depositor resolution after failure. Set when
   * resolveFailedBankDepositors finishes (insurance payouts / haircuts / holder flips).
   */
  depositorsResolvedTurn?: number;
  /** Turn the insured cash claim fully resolved, for matched later recoveries. */
  insuranceResolutionTurn?: number;
  /** Resolution turn whose cash shortfall entered the measured premium cohort. */
  insuranceMeasuredClaimTurn?: number;
  /**
   * Turn on which resolution of a failed estate was claimed. Set before the
   * waterfall moves any money, so a crashed resolution reads as `resolving`
   * and is finished by recovery rather than re-run from the start.
   */
  resolutionClaimedTurn?: number;
  /**
   * Reason given when a revocation claimed the estate, kept until the status
   * flips so a revocation that crashed after claiming can be finished by the
   * recovery worker with the reason it was started with.
   */
  pendingRevocationReason?: string;
  revokedTurn?: number;
  revokedReason?: string;
  failedTurn?: number;
  /**
   * Proprietary trading book (investment / universal). Marked each
   * bankSolvencyTurn; cash legs settle against the market counterparty.
   */
  propBook?: PropPosition[];
  /** Outstanding principal borrowed on the interbank market (not retail totalLoans). */
  interbankDebt?: number;
  /** Outstanding CB margin-line principal (cash created at the CB on draw). */
  cbMarginDebt?: number;
  /**
   * The part of `cbMarginDebt` that arrived as a central-bank liquidity
   * injection rather than a draw the bank chose. Still owed and repayable, but
   * carries no interest: an injection a bank cannot refuse must not drain its
   * capital. Always <= cbMarginDebt.
   */
  cbLiquidityAdvanceDebt?: number;
  /**
   * B8 discount window: outstanding emergency-liquidity principal owed to the
   * central bank. Deposit-taking charters only. Carries a penalty rate AND a
   * confidence penalty while outstanding — see `banking/discountWindow.ts`.
   */
  discountWindowDebt?: number;
  /** Idempotency key for discount-window interest servicing in bankingTurn. */
  lastDiscountWindowTurn?: number;
  /** Window interest the bank could not pay, accrued against its headroom. */
  discountWindowArrears?: number;
  /** Cached sum of prop-book mark values; refreshed each bankSolvencyTurn. */
  propBookMarkValue?: number;
  /** Idempotency key for CB margin interest servicing in bankingTurn. */
  lastCbMarginTurn?: number;
  /**
   * CB margin interest the bank could not pay, accumulated. Rolls into the
   * principal the draw cap is measured against, so a bank that keeps missing
   * payments loses headroom instead of borrowing interest-free forever.
   */
  cbMarginArrears?: number;

  // ── B7 supervision ──────────────────────────────────────────────────
  /** Capital standing at the last supervisory pass. Absent = never assessed. */
  capitalStanding?: import("@/lib/banking/rules/capitalAdequacy").CapitalStanding;
  /** Capital / risk assets at the last pass, rounded to 4dp for display. */
  capitalRatio?: number;
  /** The same ratio after the published supervisory shock. */
  stressedCapitalRatio?: number;
  /**
   * Share of the loan book the last supervisory pass assumed would default at
   * once, derived from the book's credit-band mix. Published so the console can
   * show the shock this bank was measured against.
   */
  appliedStressLossFraction?: number;
  /**
   * Turn the CURRENT undercapitalization began. Cleared the moment the bank is
   * back above the minimum, so curing and later breaching again earns a fresh
   * grace period rather than inheriting a stale clock.
   */
  undercapitalizedSinceTurn?: number;
  /**
   * Turn the bank's marked assets first fell short of what it owes, while it
   * was still liquid enough for a cure window. Cleared once equity is back;
   * the solvency pass resolves the bank if the hole is still open at the
   * deadline.
   */
  insolventSinceTurn?: number;
  /** Idempotency key for the supervisory pass. */
  lastSupervisionTurn?: number;
}

/** Frozen intent and replay identity for one funded bank treasury trade. */
export interface BankTreasuryTradeReceipt {
  _id: string;
  bankId: ObjectId;
  charteredTurn: number;
  bondId: ObjectId;
  currency: CurrencyCode;
  side: "buy" | "sell";
  /** Primary offers reserve unissued units and pay the government directly. */
  primary?: {
    countryId: import("@/lib/constants/countriesCoreTables").CountryId;
    budgetId: string;
    annualCoupon: number;
    markPerUnitLocal: number;
    maxCostLocal: number;
    localPerAnchor: number;
    ledgerShadow: boolean;
    ledgerTurn: number;
    /** Financial quote guards, preserved with the actual accepted primary intent. */
    balanceGuard: Record<string, unknown>;
    cashReservesAtQuote: number;
  };
  /** Original whole-unit request before cash and pool-depth clamps. */
  requestedUnits: number;
  /** Frozen source lots reserved by a multi-lot sale. */
  allocations?: Array<{ lotId: string; units: number }>;
  /** Exact holder array observed when sale pricing and source lots were frozen. */
  holderSnapshot?: BankTreasuryHolderSnapshot[];
  units: number;
  pricePerUnitLocal: number;
  amountLocal: number;
  /** Complete frozen basis of allocated sale lots; absent if any lot basis is unknown. */
  costBasisLocal?: number;
  turn: number;
  /** A failed-estate sale that must finish before depositor resolution closes. */
  resolutionSale?: true;
  status: "open" | "completed" | "rejected";
  createdAt: Date;
  updatedAt: Date;
  error?: string;
}

/**
 * Collection: bankCharterHistory. Snapshot of a charter sub-doc when it leaves
 * active use (revoke, failure, or overwrite on recharter).
 */
export interface BankCharterHistoryEntry {
  _id: ObjectId;
  corporationId: ObjectId;
  charter: BankCharter;
  archivedTurn: number;
  reason: "revoked" | "failed" | "recharter";
}

/** Collection: bankLoans. One doc per named loan (NPC bulk book lives on the charter). */
export interface BankLoan {
  sbaLine?: boolean;
  sbaCountry?: string;
  sbaSubsidyRatio?: number;
  sbaDue?: number;
  sbaPaid?: number;
  sbaVersion?: number;
  sbaLastPaymentTurn?: number;
  sbaLastPayment?: number;

  _id: ObjectId;
  bankCorporationId: ObjectId;
  /** Charter epoch that originated this loan. Legacy values use originatedTurn until backfilled. */
  charteredTurn?: number;
  currency: CurrencyCode;
  borrowerType: "corporation" | "character" | "npcBulk";
  borrowerId?: ObjectId;
  /**
   * Credit band, for `npcBulk` tranches. The household book is one doc per
   * band rather than one lump, which is what lets the console report it by
   * rating and the supervisor shock it by composition.
   *
   * Absent on named player loans (they carry the borrower's own rating) and on
   * books originated before the split, which are reported under
   * `creditBands.LEGACY_BAND`.
   */
  creditBand?: import("@/lib/banking/rules/creditBands").CreditBandId;
  principal: number;
  /** Quoted fee withheld from named-loan proceeds. Absent legacy requests pay no fee. */
  originationFee?: number;
  outstanding: number;
  /** Actual cash principal recovered from pledged property or build refunds. */
  collateralRecoveredLocal?: number;
  ratePercent: number;
  originatedTurn: number;
  /** Contract length in turns (required for named player loans). */
  termTurns: number;
  /**
   * `pending` = awaiting CEO decision on a bank whose charter has
   * `requireApproval` set; principal is NOT disbursed and does NOT count against
   * the loan book until accepted. `rejected` = CEO declined; terminal, no money
   * moved. All other states are live/closed loans. See `banking/loanApproval.ts`.
   */
  status: "pending" | "current" | "arrears" | "defaulted" | "repaid" | "rejected" | "written_off";
  /** Turn a `pending` loan was requested (for CEO queue ordering / staleness). */
  requestedTurn?: number;
  /** Turn a pending loan was accepted or rejected. */
  decisionTurn?: number;
  /** Optional CEO-supplied reason shown to the borrower on rejection. */
  rejectedReason?: string;
  /** Consecutive shortfall turns while in arrears; defaults at ARREARS_DEFAULT_TURNS. */
  arrearsTurns?: number;
  /** Turn the loan transitioned into `defaulted`. */
  defaultedAtTurn?: number;
  /** Machine-readable reason the loan defaulted (e.g. `"missed_payments"`). */
  defaultReason?: string;
  /** Principal amount recorded as written off at default or CEO write-off. */
  writtenOffAmount?: number;
  /** Turn a CEO explicitly wrote off the loan. */
  writtenOffAtTurn?: number;
  /** Turn a CEO last restructured the loan. */
  restructuredAtTurn?: number;
  /** Unpaid interest accrued during delinquent turns; settled before principal on future payments. */
  unpaidInterest?: number;
  /** Idempotency key for turn processing — standalone Mongo has no transactions. */
  lastProcessedTurn?: number;
  /** Lender decision lock for a reserved construction claim, before any cash moves. */
  constructionDecision?: "approve" | "reject";
  /** One stable cash receipt owns debt quoting until its projections finish. */
  constructionSettlementOwner?: string;
  /** Timestamp when an in-flight voluntary early repayment acquired the loan lock. */
  repaymentLockAt?: Date;
  /** Sector pledge attached to a paid build, with principal capped by new construction cost. */
  constructionCollateral?: {
    claimId: string;
    sectorId: ObjectId;
    quotedCostLocal: number;
    constructionCostLocal: number;
  };
}

/** Collection: depositInsuranceFunds. One per currency; premium-funded, Treasury backstop. */
export interface DepositInsuranceFund {
  _id: CurrencyCode;
  balance: number;
  /** Insured cap in local currency, era/FX-anchored at seed and re-anchorable. */
  insuredCap: number;
  premiumsCollectedLifetime: number;
  payoutsLifetime: number;
  treasuryBackstopLifetime: number;
  /** Cumulative Treasury backstop repaid from dead-bank loan recoveries. */
  treasuryBackstopRepaidLifetime?: number;
  /** New-cohort insured currency exposure, summed once per bank-turn. */
  insuredDepositExposureTurnsLifetime?: number;
  /** Gross deposit-book claims resolved after the measured cohort began. */
  measuredGrossClaimsSincePricingStart?: number;
  /** Post-resolution borrower cash recovered for measured-cohort claims. */
  measuredRecoveriesSincePricingStart?: number;
  /** Number of measured-cohort resolutions with a positive gross claim. */
  measuredPaidClaimsSincePricingStart?: number;
  /** First turn with measured exposure; legacy lifetime totals predate it. */
  pricingEvidenceStartTurn?: number;
  lastProcessedTurn?: number;
}

/** Collection: interbankLoans. Retail bank lends non-reserved deposits to an investment bank. */
export interface InterbankLoan {
  _id: ObjectId;
  lenderCorporationId: ObjectId;
  borrowerCorporationId: ObjectId;
  currency: CurrencyCode;
  principal: number;
  outstanding: number;
  ratePercent: number;
  originatedTurn: number;
  status: "current" | "defaulted" | "repaid";
  /** Consecutive interest shortfall turns; defaults at ARREARS_DEFAULT_TURNS. */
  arrearsTurns?: number;
  lastProcessedTurn?: number;
}

/** Prop-book position on an investment/universal bank (marked in bankSolvencyTurn). */
export interface PropPosition {
  asset: "equity" | "bond" | "indexUnit" | "forex";
  /** Corp id / bond id / fund id / currency code depending on asset. */
  ref: string;
  units: number;
  costBasis: number;
  markValue?: number;
}
