/**
 * The single definition of a bank's balance sheet. Every phase, pass, route, and
 * panel reads its lines from here; no other module may redefine bankEquity,
 * requiredReserves, the deposit ceiling, the run line, or the confidence
 * denominators.
 *
 * The two deposit kinds are not interchangeable, ever:
 * - npcDeposits are CASH-BACKED. bankingTurn moves real money from the central
 *   bank's externalBroadMoney into the bank's cashReserves, so they are a real
 *   liability and sit in every reserve and equity denominator.
 * - savingsHolder is a POINTER. The balance never leaves
 *   character.currencyBalances.savings; only the label changes. No cash arrived,
 *   so it is not a liability, not in the reserve denominator, not in equity, and
 *   returning it moves no money. It binds only the deposit ceiling, which is a
 *   capacity rule, not a cash rule.
 *
 * Two capital lines, deliberately: bookEquity caps owner distributions and
 * regulatoryCapital is the supervisor's loss-absorption anchor. They differ
 * because the supervisor excludes the deposit base and loan book from its ratio
 * while the owner cannot count depositor money as their own. Both are computed
 * here from the same inputs so the difference is a stated design choice, not
 * drift.
 */

import type { BankCharter } from "@/lib/db/types/bank";

/** Supervisory standing. Defined here so the distribution gate has no cycle. */
export type CapitalStanding =
  /** Meets the minimum and survives the stress scenario. */
  | "adequate"
  /** Meets the minimum but fails the scenario: distributions barred. */
  | "stressed"
  /** Below the minimum: recapitalize or lose the charter. */
  | "undercapitalized";

/**
 * May this bank distribute to its owner (upstream, dividends, prop risk)?
 *
 * Only an ADEQUATE bank may. A bank that cannot survive the published scenario
 * does not get to pay its owner in the meantime, and one below the minimum
 * obviously does not.
 */
export function mayDistribute(standing: CapitalStanding): boolean {
  return standing === "adequate";
}

/** Everything the bank owes somebody other than its shareholders. */
export interface BankBorrowings {
  discountWindowDebt?: number;
  discountWindowArrears?: number;
  cbMarginDebt?: number;
  cbMarginArrears?: number;
  interbankDebt?: number;
}

type BorrowingCharter = Pick<
  BankCharter,
  | "discountWindowDebt"
  | "discountWindowArrears"
  | "cbMarginDebt"
  | "cbMarginArrears"
  | "interbankDebt"
>;

/**
 * Charter fields every balance-sheet line reads. Kept as one type so a new
 * liability field is added in one place and every line picks it up.
 */
export type BalanceSheetCharter = BorrowingCharter &
  Pick<
    BankCharter,
    | "npcDeposits"
    | "playerDeposits"
    | "cashReserves"
    | "totalLoans"
    | "propBookMarkValue"
    | "sovereignTreasuryMarkValue"
    | "appliedStressLossFraction"
  >;

/**
 * Whether player savings held at the bank count as cash-backed liabilities.
 *
 * False is the legacy pointer model: no cash arrived, so no liability. True
 * is the account model, where the backing cash was transferred into the vault
 * when the holder changed and the bank genuinely owes the balance. The switch
 * is per currency (see the banking policy's read cohort) and every line below
 * honours it, so a bank's reserve requirement, equity, ceiling and run line
 * all move together the turn a currency switches.
 */
export interface BalanceSheetOptions {
  playerDepositsAreLiabilities?: boolean;
  /** Active-epoch sovereign bills marked at executable bid, never reserve cash. */
  sovereignTreasuryMarkValue?: number;
}

function finite(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function nonNegative(value: number | null | undefined): number {
  return Math.max(0, finite(value));
}

/** Sum of a charter's borrowings. Keeps call sites from forgetting a field. */
export function borrowingsFromCharter(
  charter: BorrowingCharter | null | undefined
): BankBorrowings {
  return {
    discountWindowDebt: charter?.discountWindowDebt,
    discountWindowArrears: charter?.discountWindowArrears,
    cbMarginDebt: charter?.cbMarginDebt,
    cbMarginArrears: charter?.cbMarginArrears,
    interbankDebt: charter?.interbankDebt,
  };
}

export function totalBorrowings(borrowings: BankBorrowings): number {
  return (
    nonNegative(borrowings.discountWindowDebt) +
    nonNegative(borrowings.discountWindowArrears) +
    nonNegative(borrowings.cbMarginDebt) +
    nonNegative(borrowings.cbMarginArrears) +
    nonNegative(borrowings.interbankDebt)
  );
}

/** Cash the bank holds. Absent on charters written before the ring-fence. */
export function getCashReserves(
  charter: Pick<BankCharter, "cashReserves"> | null | undefined
): number {
  return finite(charter?.cashReserves);
}

/**
 * Deposits that actually credited `cashReserves`. See the module note: player
 * pointer balances are excluded because no cash ever arrived for them.
 */
export function cashBackedDeposits(
  charter: Pick<BankCharter, "npcDeposits" | "playerDeposits"> | null | undefined,
  options: BalanceSheetOptions = {}
): number {
  return (
    nonNegative(charter?.npcDeposits) +
    (options.playerDepositsAreLiabilities ? nonNegative(charter?.playerDeposits) : 0)
  );
}

/**
 * Player pointer deposits: the cached total book less the cash-backed part.
 *
 * Derived rather than stored because `totalDeposits` is the aggregate
 * `bankingTurn` recomputes, and a stored second copy is one more thing that can
 * disagree with it.
 */
export function pointerDeposits(
  charter: Pick<BankCharter, "npcDeposits" | "totalDeposits"> | null | undefined
): number {
  return Math.max(0, nonNegative(charter?.totalDeposits) - cashBackedDeposits(charter));
}

/** Reserves the bank must retain: `cashBackedDeposits x reserveRatio`. */
export function requiredReserves(
  charter: Pick<BankCharter, "npcDeposits" | "playerDeposits"> | null | undefined,
  reserveRatio: number,
  options: BalanceSheetOptions = {}
): number {
  return cashBackedDeposits(charter, options) * nonNegative(reserveRatio);
}

/**
 * Book equity: the shareholders' claim once every non-shareholder is paid.
 *
 *   equity = cash + loans - cashBackedDeposits - borrowings
 *
 * The prop book is deliberately absent from the asset side: it is marked to a
 * moving market and force-liquidated under stress, so counting it would let an
 * owner upstream cash against a valuation the same turn's liquidation can
 * erase. Arrears ARE in the borrowings side: unpaid interest is still owed,
 * and excluding it overstates equity by exactly the amount the bank cannot
 * pay.
 */
export function bankEquity(
  charter: BalanceSheetCharter | null | undefined,
  options: BalanceSheetOptions = {}
): number {
  const treasuryMark =
    options.sovereignTreasuryMarkValue ?? charter?.sovereignTreasuryMarkValue ?? 0;
  const assets =
    getCashReserves(charter) + nonNegative(charter?.totalLoans) + nonNegative(treasuryMark);
  const liabilities =
    cashBackedDeposits(charter, options) + totalBorrowings(borrowingsFromCharter(charter));
  return assets - liabilities;
}

/**
 * Supervisory capital: own cash less every borrowed claim on it.
 *
 * Excludes deposits and loans on purpose; `capitalAdequacy.ts` documents why at
 * length. The property that matters is that a draw on the discount window moves
 * cash and liability together and leaves this line unchanged, so a bank cannot
 * borrow its way out of a capital breach.
 */
export function regulatoryCapital(
  charter: BalanceSheetCharter | null | undefined,
  options: BalanceSheetOptions = {}
): number {
  const treasuryMark =
    options.sovereignTreasuryMarkValue ?? charter?.sovereignTreasuryMarkValue ?? 0;
  return (
    nonNegative(charter?.cashReserves) +
    nonNegative(treasuryMark) -
    totalBorrowings(borrowingsFromCharter(charter))
  );
}

/**
 * Leverage cap on the NPC deposit base: at most this multiple of book equity.
 *
 * Capacity alone used to size the ceiling, so a bank with a large financial
 * sector but no capital could anchor billions it did not stand behind. 12x sits
 * above the live solvent banks and drives a negative-equity bank's ceiling to
 * zero, so the normal per-turn outflow unwinds it.
 */
export const NPC_DEPOSIT_MAX_EQUITY_LEVERAGE = 12;

/** Cash below this share of required reserves fails a red-banded bank. */
export const RUN_FAILURE_COVER_FRACTION = 0.5;

/** Capital as a share of the loan book below which a bank must recapitalize. */
export const MIN_CAPITAL_RATIO = 0.08;

/** Safe bounds on the legislated minimum capital ratio. */
const MIN_CAPITAL_RATIO_FLOOR = 0.04;
const MIN_CAPITAL_RATIO_CEILING = 0.16;

/** Ratio the bank must still clear AFTER the supervisory shock to distribute. */
export const STRESS_CAPITAL_RATIO = 0.06;

/** Safe bounds on the legislated post-stress capital ratio. */
const STRESS_CAPITAL_RATIO_FLOOR = 0.03;
const STRESS_CAPITAL_RATIO_CEILING = 0.13;

/** Effective minimum capital ratio after a legislated offset in percentage points. */
export function effectiveMinCapitalRatio(capitalOffsetPp = 0): number {
  const offset =
    typeof capitalOffsetPp === "number" && Number.isFinite(capitalOffsetPp) ? capitalOffsetPp : 0;
  if (offset === 0) return MIN_CAPITAL_RATIO;
  return Math.max(
    MIN_CAPITAL_RATIO_FLOOR,
    Math.min(MIN_CAPITAL_RATIO_CEILING, MIN_CAPITAL_RATIO + offset / 100)
  );
}

/** Effective post-stress capital ratio after a legislated offset in percentage points. */
export function effectiveStressCapitalRatio(capitalOffsetPp = 0): number {
  const offset =
    typeof capitalOffsetPp === "number" && Number.isFinite(capitalOffsetPp) ? capitalOffsetPp : 0;
  if (offset === 0) return STRESS_CAPITAL_RATIO;
  return Math.max(
    STRESS_CAPITAL_RATIO_FLOOR,
    Math.min(STRESS_CAPITAL_RATIO_CEILING, STRESS_CAPITAL_RATIO + offset / 100)
  );
}

/**
 * Flat share of the book assumed to default at once when no band mix is
 * known. `creditBands.ts` replaces it with a band-weighted figure per bank.
 */
export const STRESS_LOSS_FRACTION = 0.15;

/**
 * Capital a bank must keep after paying its owner, so the payout cannot leave
 * it below adequacy: at least the minimum ratio on its risk assets, and enough
 * to clear the stress ratio after the published shock. Cash leaving does not
 * shrink risk assets, so this is a fixed floor under book equity for the
 * distribution.
 */
export function capitalRetainedOnDistribution(
  riskAssets: number,
  stressLossFraction: number = STRESS_LOSS_FRACTION,
  capitalOffsetPp: number = 0
): number {
  const assets = nonNegative(riskAssets);
  if (assets <= 0) return 0;
  const loss = assets * Math.min(1, nonNegative(stressLossFraction));
  const minRatio = effectiveMinCapitalRatio(capitalOffsetPp);
  const stressRatio = effectiveStressCapitalRatio(capitalOffsetPp);
  return Math.max(minRatio * assets, loss + stressRatio * (assets - loss));
}

export interface BankBalanceSheetInput extends BalanceSheetOptions {
  charter: BalanceSheetCharter & Pick<BankCharter, "totalDeposits" | "capitalStanding">;
  /** Reserve requirement for the charter currency, 0..1. */
  reserveRatio: number;
  /**
   * Ceiling implied by branch capacity, from `capacityAllocation.ts`. Omit when
   * the caller has not loaded the corp's sectors; the equity cap still applies.
   */
  capacityCeiling?: number;
  /** Legislated shift to bank minimum and stress capital ratios (percentage points). */
  capitalOffsetPp?: number;
}

/**
 * Every balance-sheet line, computed once, for every consumer.
 *
 * Turn phases, the solvency pass, the console API and the UI all read this.
 * If a number a player can see is not on this object, it should be.
 */
export interface BankBalanceSheet {
  cashReserves: number;
  /** Cash-backed deposits: household, plus player once the currency's accounts are live. */
  cashBackedDeposits: number;
  /** Player savings the bank owes as real liabilities (0 under the pointer model). */
  playerDeposits: number;
  /** Player savings pointed at this bank under the pointer model: no cash, no liability. */
  pointerDeposits: number;
  totalLoans: number;
  propBookMarkValue: number;
  sovereignTreasuryMarkValue: number;
  borrowings: BankBorrowings;
  totalBorrowings: number;
  /** Owner's claim. Ceiling on every distribution. */
  bookEquity: number;
  /** Supervisor's loss-absorbing anchor. */
  regulatoryCapital: number;
  requiredReserves: number;
  /** Cash above the requirement. Not the same as distributable. */
  reserveSurplus: number;
  /** What the owner may actually take out right now. */
  distributable: number;
  /** Equity that stays in the bank after any payout, so it remains adequate. */
  retainedCapital: number;
  /** Ceiling from branch capacity, before the equity cap. */
  capacityCeiling: number;
  /** Ceiling from equity: `max(0, equity) x 12`. */
  equityCeiling: number;
  /** The binding deposit ceiling: the lower of the two. */
  depositCeiling: number;
  /** Which of the two ceilings binds right now. */
  depositCeilingBinds: "capacity" | "equity";
  /** Cash below this fails the bank once its published band is red. */
  runLine: number;
  /** cash / required, uncapped. 1 means exactly meeting the requirement. */
  reserveCoverRatio: number;
  /** Distance to the run line. Negative means already under it. */
  headroomToRunLine: number;
}

export function bankBalanceSheet(input: BankBalanceSheetInput): BankBalanceSheet {
  const charter = input.charter;
  const options: BalanceSheetOptions = {
    playerDepositsAreLiabilities: input.playerDepositsAreLiabilities === true,
    sovereignTreasuryMarkValue:
      input.sovereignTreasuryMarkValue ?? charter.sovereignTreasuryMarkValue ?? 0,
  };
  const cash = getCashReserves(charter);
  const npc = cashBackedDeposits(charter, options);
  const loans = nonNegative(charter?.totalLoans);
  const borrowings = borrowingsFromCharter(charter);
  const borrowed = totalBorrowings(borrowings);
  const equity = bankEquity(charter, options);
  const required = requiredReserves(charter, input.reserveRatio, options);
  const reserveSurplus = cash - required;

  const capacityCeiling = nonNegative(input.capacityCeiling);
  const equityCeiling = Math.max(0, equity) * NPC_DEPOSIT_MAX_EQUITY_LEVERAGE;
  const depositCeiling =
    input.capacityCeiling === undefined ? equityCeiling : Math.min(capacityCeiling, equityCeiling);

  // Two ceilings, take the lower: the reserve requirement, and book
  // equity above the adequate-bank capital floor (below it is depositors'
  // cushion). Zero unless the supervisor calls the bank adequate.
  const standing = charter?.capitalStanding;
  const riskAssets =
    loans +
    nonNegative(charter?.propBookMarkValue) +
    nonNegative(options.sovereignTreasuryMarkValue);
  const stressFraction = Number.isFinite(charter?.appliedStressLossFraction)
    ? charter!.appliedStressLossFraction!
    : STRESS_LOSS_FRACTION;
  const retainedCapital = capitalRetainedOnDistribution(
    riskAssets,
    stressFraction,
    input.capitalOffsetPp
  );
  const distributable =
    standing && !mayDistribute(standing)
      ? 0
      : Math.max(0, Math.min(reserveSurplus, equity - retainedCapital));

  const runLine = RUN_FAILURE_COVER_FRACTION * required;

  return {
    cashReserves: cash,
    cashBackedDeposits: npc,
    playerDeposits: options.playerDepositsAreLiabilities ? nonNegative(charter?.playerDeposits) : 0,
    pointerDeposits: options.playerDepositsAreLiabilities ? 0 : pointerDeposits(charter),
    totalLoans: loans,
    propBookMarkValue: nonNegative(charter?.propBookMarkValue),
    sovereignTreasuryMarkValue: nonNegative(options.sovereignTreasuryMarkValue),
    borrowings,
    totalBorrowings: borrowed,
    bookEquity: equity,
    regulatoryCapital: regulatoryCapital(charter, options),
    requiredReserves: required,
    reserveSurplus,
    distributable,
    retainedCapital,
    capacityCeiling,
    equityCeiling,
    depositCeiling,
    depositCeilingBinds: equityCeiling <= capacityCeiling ? "equity" : "capacity",
    runLine,
    reserveCoverRatio: required > 0 ? cash / required : 1,
    headroomToRunLine: cash - runLine,
  };
}

/**
 * Lower the capacity-derived ceiling to what the bank's equity can stand behind.
 *
 * Kept as a named export because the deposit-acceptance path has a capacity
 * ceiling and an equity figure in hand but no full charter.
 */
export function equityCappedDepositCeiling(capacityCeiling: number, equity: number): number {
  return Math.min(
    nonNegative(capacityCeiling),
    Math.max(0, finite(equity)) * NPC_DEPOSIT_MAX_EQUITY_LEVERAGE
  );
}

/**
 * One cap, stated the way a player needs to read it.
 *
 * and 1113 are all the same complaint: the console showed a
 * number that stopped the player doing something and never said where the
 * number came from, so the only way to learn a cap was to hit it. Every cap
 * that can block an action ships its formula and the values currently in that
 * formula, from the same computation that enforces it.
 */
export interface BankCapExplainer {
  key: "depositCeiling" | "requiredReserves" | "distributable" | "runLine" | "bookEquity";
  label: string;
  /** The rule, in symbols. */
  formula: string;
  /** The rule, with this bank's numbers in it. `unit` says how to render the
   *  number; money is the default. The renderer used to sniff "ratio" out of
   *  the label, which turned any relabelled fraction into "$0". */
  inputs: { label: string; value: number; unit?: "money" | "percent" }[];
  value: number;
  /** One line naming what moves it. */
  lever: string;
}

export function explainBankCaps(
  sheet: BankBalanceSheet,
  options: { depositTaking?: boolean } = {}
): BankCapExplainer[] {
  const rows: BankCapExplainer[] = [
    {
      key: "bookEquity",
      label: "Book equity",
      formula: "cash + loans out - household deposits - borrowings",
      inputs: [
        { label: "Cash", value: sheet.cashReserves },
        { label: "Loans out", value: sheet.totalLoans },
        { label: "Household deposits", value: sheet.cashBackedDeposits },
        { label: "Borrowings", value: sheet.totalBorrowings },
      ],
      value: sheet.bookEquity,
      lever: "Post capital, or earn it: retained interest counts the same as posted capital.",
    },
    {
      key: "requiredReserves",
      label: "Required reserves",
      formula: "household deposits x reserve ratio",
      inputs: [
        { label: "Household deposits", value: sheet.cashBackedDeposits },
        {
          label: "Reserve ratio",
          value:
            sheet.cashBackedDeposits > 0 ? sheet.requiredReserves / sheet.cashBackedDeposits : 0,
          unit: "percent",
        },
      ],
      value: sheet.requiredReserves,
      lever:
        "Player savings pointed at the bank are not in this line; only household deposits are.",
    },
    {
      key: "depositCeiling",
      label: "Deposit ceiling",
      formula: "min(branch capacity ceiling, book equity x 12)",
      inputs: [
        { label: "Branch capacity ceiling", value: sheet.capacityCeiling },
        { label: "Book equity x 12", value: sheet.equityCeiling },
      ],
      value: sheet.depositCeiling,
      lever:
        sheet.depositCeilingBinds === "equity"
          ? "Equity binds: post capital to raise the ceiling. Branches alone will not move it."
          : "Capacity binds: build financial capacity or raise the branch share.",
    },
    {
      key: "distributable",
      label: "Withdrawable to the parent",
      formula: "min(cash - required reserves, book equity), and 0 unless capital is adequate",
      inputs: [
        { label: "Cash above requirement", value: sheet.reserveSurplus },
        { label: "Book equity", value: sheet.bookEquity },
      ],
      value: sheet.distributable,
      lever:
        "Reserves above the requirement are still mostly depositor money; equity is the real ceiling.",
    },
    {
      key: "runLine",
      label: "Run line",
      formula: "0.5 x required reserves (fails the bank while the band is red)",
      inputs: [
        { label: "Required reserves", value: sheet.requiredReserves },
        { label: "Cash now", value: sheet.cashReserves },
      ],
      value: sheet.runLine,
      lever: "Hold more cash, or lend less, or shed deposits to lower the requirement.",
    },
  ];
  // A charter with no branch network holds no deposits, so the deposit ceiling
  // is not one of its limits and must not be explained as one.
  return options.depositTaking === false
    ? rows.filter((row) => row.key !== "depositCeiling")
    : rows;
}
