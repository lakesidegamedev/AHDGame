/**
 * B7 — bank supervision: capital adequacy, stress tests, and forced recap.
 *
 * The solvency pass already models a bank RUN: confidence falls, depositors
 * flee, and a bank that cannot meet withdrawals fails. That is the market
 * disciplining a bank after the fact.
 *
 * What did not exist is a supervisor disciplining it BEFORE the fact. Nothing
 * required a bank to hold capital against its loan book, so the profitable move
 * was to lever as far as the deposit ceiling allowed and let confidence be
 * whatever it turned out to be — capital was a number posted once at charter
 * and never looked at again.
 *
 * ## Capital is the bank's own money, not the cash in the drawer
 *
 * The first version of this module measured capital as `postedCapital +
 * liquidCapital`: the money posted at charter plus whatever cash the CORPORATION
 * happened to be holding, which was also where the bank kept its money. Money drawn on the discount window lands in
 * `liquidCapital` (`discountWindowCommands.ts:80` increments it directly), and
 * so does a CB margin draw. Both are somebody else's claim on the bank, and
 * both counted as the bank's own capital.
 *
 * The consequence was not subtle: **borrowing raised your capital ratio**. A
 * bank one draw away from breaching the minimum could cure the breach by
 * drawing on the emergency facility that exists precisely because it is in
 * trouble. Capital is now:
 *
 *   equity = cashReserves − discountWindow − cbMargin − interbank
 *
 * A draw moves cash and the matching liability together and leaves the ratio
 * exactly where it was, which is the whole point: emergency liquidity should
 * keep a bank alive without making it look solvent.
 *
 * ## Why deposits are absent from that line
 *
 * Because in this engine deposits are not cash. `bankingTurn` phase (b) moves
 * `npcDeposits` against the central bank's `externalBroadMoney` and never
 * touches `liquidCapital`; deposit flight in `bankSolvencyTurn` does the same
 * in reverse. The deposit base is a claim the bank must hold
 * `reserveRatio × deposits` of cash against — that is the liquidity test in the
 * solvency pass, and the reserve floor on the corp treasury — and it is
 * deliberately not a capital test.
 *
 * Subtracting the full deposit base here would be double-counting a liability
 * whose matching asset the engine does not model, and it would report every
 * honestly-run bank in the world as insolvent the moment it took a deposit. The
 * loan book is funded by that deposit base (`bankingTurn` caps it at
 * `deposits × (1 − reserveRatio)`), which is why loans do not add to equity
 * either: originating a loan grows the denominator and leaves the numerator
 * alone, so lending costs you ratio, exactly as it should.
 *
 * ## Two thresholds, two different consequences
 *
 * A single threshold would make supervision binary: fine one turn, dead the
 * next. Two makes it a gradient a player can act inside.
 *
 *  - **Below the STRESS ratio** the bank is not in danger, but it fails the
 *    supervisor's scenario. It keeps operating and keeps its charter; what it
 *    loses is the right to distribute. A bank that cannot survive a downturn
 *    on paper does not get to pay its owner in the meantime.
 *  - **Below the MINIMUM ratio** the bank is undercapitalized in fact. It has
 *    `RECAP_GRACE_TURNS` to post more capital. Miss that and the charter is
 *    revoked and the existing resolution machinery runs.
 *
 * ## Why the stress scenario is published rather than random
 *
 * The supervisor applies one published shock: a fraction of the loan book goes
 * bad at once. A player can compute their own result before the supervisor
 * does, which is what makes the requirement a constraint to plan against
 * rather than a periodic surprise. Same reasoning as the C3 bands, the C5
 * threshold and the B4 resolve clock.
 *
 * The shock is no longer flat across every bank. It is now derived from the
 * credit bands the book is actually made of (see `creditBands.ts`), so a
 * conservative book is shocked at ~3% and an aggressive one at ~15% — the flat
 * number every bank used to get regardless of what it had lent into.
 */

import {
  STRESS_LOSS_FRACTION,
  stressLossFraction,
  type BookTranche,
} from "@/lib/banking/rules/creditBands";
import {
  MIN_CAPITAL_RATIO,
  STRESS_CAPITAL_RATIO,
  effectiveMinCapitalRatio,
  effectiveStressCapitalRatio,
  regulatoryCapital,
  type BankBorrowings as Borrowings,
  type CapitalStanding as Standing,
} from "@/lib/banking/rules/balanceSheet";

export { STRESS_LOSS_FRACTION };

// MIN_CAPITAL_RATIO and STRESS_CAPITAL_RATIO live beside the balance sheet,
// which also caps distributions with them.
export { MIN_CAPITAL_RATIO, STRESS_CAPITAL_RATIO };

/** Turns an undercapitalized bank has to post capital before its charter goes. */
export const RECAP_GRACE_TURNS = 12;

export type { CapitalStanding, BankBorrowings } from "@/lib/banking/rules/balanceSheet";
export {
  mayDistribute,
  borrowingsFromCharter,
  totalBorrowings,
} from "@/lib/banking/rules/balanceSheet";

export interface CapitalAssessmentInput {
  /**
   * The bank's ring-fenced cash (`bankCharter.cashReserves`).
   *
   * NOT the corporation's `liquidCapital`, and NOT summed with `postedCapital`:
   * posting capital moves cash into this balance and increments `postedCapital`
   * as a memo of where it came from, so adding the two would count the same
   * money twice.
   */
  cashReserves: number;
  /** Risk assets, not a funding source. See the note on deposits above. */
  totalLoans: number;
  /**
   * Required rather than optional, and required is the point: an omitted
   * liability silently inflates equity, which is the exact bug this module used
   * to have. Pass `{}` for a bank that has borrowed nothing, so that saying "no
   * borrowings" is a thing you did rather than a thing you forgot.
   */
  borrowings: Borrowings;
  propBookMarkValue?: number;
  sovereignTreasuryMarkValue?: number;
  /** Book composition for the band-weighted shock. Omit for the flat fallback. */
  bookTranches?: readonly BookTranche[];
  /** Legislated shift to minimum and post-stress capital ratios (percentage points). */
  capitalOffsetPp?: number;
}

export interface CapitalPosition {
  /** Equity: assets less every non-shareholder claim. May be negative. */
  capitalAnchor: number;
  /** Risk assets: the loan book plus any marked proprietary book. */
  riskAssetsAnchor: number;
  capitalRatio: number;
  /** Ratio after the published shock is absorbed by capital. */
  stressedCapitalRatio: number;
  /** Share of the book assumed to default at once, from its band mix. */
  appliedStressLossFraction: number;
  standing: Standing;
}

const finite = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) ? n : 0);

export function assessCapital(input: CapitalAssessmentInput): CapitalPosition {
  // Deliberately NOT floored at zero: a bank that owes more than it holds is
  // insolvent, and the supervisor needs to see that rather than a clamped zero
  // that reads the same as a bank with no capital but no hole. The line itself
  // is `regulatoryCapital` from `balanceSheet.ts`; it is computed there so the
  // console, the solvency pass and this module cannot drift apart.
  const capitalAnchor = regulatoryCapital(
    {
      cashReserves: input.cashReserves,
      ...input.borrowings,
    },
    { sovereignTreasuryMarkValue: input.sovereignTreasuryMarkValue }
  );

  const riskAssetsAnchor =
    Math.max(0, finite(input.totalLoans)) +
    Math.max(0, finite(input.propBookMarkValue)) +
    Math.max(0, finite(input.sovereignTreasuryMarkValue));

  const appliedStressLossFraction = input.bookTranches
    ? stressLossFraction(input.bookTranches)
    : STRESS_LOSS_FRACTION;

  // A bank with no risk assets has lent nothing, so there is nothing for
  // capital to be inadequate against — unless equity is already negative, in
  // which case it is insolvent on its deposit book alone and saying "adequate"
  // would be reporting a hole as health.
  if (riskAssetsAnchor <= 0) {
    const solvent = capitalAnchor >= 0;
    return {
      capitalAnchor,
      riskAssetsAnchor: 0,
      capitalRatio: solvent ? 1 : 0,
      stressedCapitalRatio: solvent ? 1 : 0,
      appliedStressLossFraction,
      standing: solvent ? "adequate" : "undercapitalized",
    };
  }

  const capitalRatio = capitalAnchor / riskAssetsAnchor;

  // The shock burns capital; the book it is measured against shrinks by the
  // same losses, because a defaulted loan stops being an asset.
  const lossAnchor = riskAssetsAnchor * appliedStressLossFraction;
  const stressedCapital = capitalAnchor - lossAnchor;
  const stressedAssets = riskAssetsAnchor - lossAnchor;
  const stressedCapitalRatio =
    stressedAssets > 0 ? stressedCapital / stressedAssets : stressedCapital > 0 ? 1 : 0;

  const minRatio = effectiveMinCapitalRatio(input.capitalOffsetPp);
  const stressRatio = effectiveStressCapitalRatio(input.capitalOffsetPp);

  const standing: Standing =
    capitalRatio < minRatio
      ? "undercapitalized"
      : stressedCapitalRatio < stressRatio
        ? "stressed"
        : "adequate";

  return {
    capitalAnchor,
    riskAssetsAnchor,
    capitalRatio,
    stressedCapitalRatio,
    appliedStressLossFraction,
    standing,
  };
}

/**
 * Capital the bank must post to clear the minimum. Zero when it already does.
 *
 * Solves for the posting that brings the ratio to exactly the minimum, so the
 * number shown to the player is the number that actually cures the breach
 * rather than a guess they have to iterate on.
 */
export function capitalShortfall(position: CapitalPosition, capitalOffsetPp = 0): number {
  if (position.standing !== "undercapitalized") return 0;
  const required = position.riskAssetsAnchor * effectiveMinCapitalRatio(capitalOffsetPp);
  return Math.max(0, Math.ceil(required - position.capitalAnchor));
}

/** Is a bank past its recapitalization deadline? */
export function recapDeadlineExpired(
  undercapitalizedSinceTurn: number | undefined,
  currentTurn: number
): boolean {
  if (typeof undercapitalizedSinceTurn !== "number") return false;
  return currentTurn - undercapitalizedSinceTurn >= RECAP_GRACE_TURNS;
}
