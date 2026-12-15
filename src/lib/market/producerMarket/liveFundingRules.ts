/**
 * Live money flows around a funded producer turn. Each flow is one idempotent
 * money move with a stable key per world, turn and party, so a retried turn
 * never pays twice.
 *
 * - Public funding: the treasury's commodity outlay is minted into the
 *   country's public-buyer wallet. Unspent funding is burned at close.
 * - Construction funding: this turn's work on build orders is minted into the
 *   country's construction-buyer wallet and burned at close if unspent.
 * - Household opening: the one-time seed, minted once per world.
 * - Close: AI profit distribution and operating-payee income move to
 *   households; state-company remittances move to their treasury.
 *
 * Pure: plain data in, money-move descriptions out.
 */
import type { MoneyMove } from "@/lib/banking/moneyMove";
import {
  cashAmountWithinPrecision,
  cashDeltaIsRepresented,
} from "@/lib/banking/rules/representedCashDelta";
import { ZOD_CURRENCY_ENUM } from "@/lib/constants/currencies";
import { accountId, mintSinkAccount } from "@/lib/ledger/accounts";
import type { LedgerLeg } from "@/lib/ledger/types";

export const PRODUCER_ACCOUNTS = "producerEconomyAccounts";

export interface WalletAmount {
  walletId: string;
  /** Native currency of the wallet. */
  amountLocal: number;
  currencyCode: string;
  localPerAnchor: number;
}

const valuation = (w: WalletAmount) => ({
  currencyCode: w.currencyCode,
  localPerAnchor: w.localPerAnchor,
});

function positive(x: number): number {
  return Number.isFinite(x) && x > 0 ? x : 0;
}

/** Mints each public buyer's funding for this turn. */
export function publicFundingMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-public-funding:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_public_funding",
      turn,
      legs: [
        {
          kind: "mint",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "commodity share of the budget outlay the treasury already spent",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "public buyer funding",
        },
      ],
    }));
}

/** Credits funded transfers from outside the household book, including prior scheme payouts. */
export function householdTransferMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { privatePensionAnchor?: number })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-household-transfer:${worldEpoch}:${turn}:${r.walletId}`,
      kind: "producer_household_transfer",
      turn,
      legs: [
        {
          kind: "mint",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: r.privatePensionAnchor
            ? `household transfers including ${r.privatePensionAnchor} anchor paid by private pensions`
            : "transfer budget lines the treasury already spent",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "household transfer income",
        },
      ],
    }));
}

/**
 * Real closed-loop transfers of public-float capital income (equity dividends,
 * corporate bond coupons, sovereign bond coupons, and excess pool liquidity)
 * from `equityMarketPools` and `bondMarketPools` to state household wallets.
 *
 * Zero money creation: every move carries a guarded `debit` leg requiring
 * `cashLocal >= totalDebitLocal` on the market pool and matching `credit` legs
 * on household wallets that sum to the exact debit amount.
 */
export function floatPoolToHouseholdMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly {
    poolKind: "equity" | "bond";
    currencyCode: string;
    localPerAnchor: number;
    totalDebitLocal: number;
    credits: readonly { walletId: string; amountLocal: number }[];
  }[]
): MoneyMove[] {
  return rows
    .filter(
      (r) =>
        positive(r.totalDebitLocal) > 0 &&
        positive(r.localPerAnchor) > 0 &&
        r.credits.some((c) => positive(c.amountLocal) > 0)
    )
    .map((r) => {
      const collection = r.poolKind === "equity" ? "equityMarketPools" : "bondMarketPools";
      const val = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
      const validCredits = r.credits.filter((c) => positive(c.amountLocal) > 0);
      const debitAmount =
        Math.round(validCredits.reduce((sum, c) => sum + c.amountLocal, 0) * 100) / 100;
      return {
        key: `producer-float-household:${worldEpoch}:${turn}:${r.poolKind}:${r.currencyCode}`,
        kind:
          r.poolKind === "equity"
            ? "producer_equity_float_household_payout"
            : "producer_bond_float_household_payout",
        turn,
        legs: [
          {
            kind: "debit" as const,
            amount: debitAmount,
            valuation: val,
            collection,
            filter: { _id: r.currencyCode, cashLocal: { $gte: debitAmount } },
            path: "cashLocal",
            inc: { "lifetime.householdPayoutOut": debitAmount },
            note:
              r.poolKind === "equity"
                ? "public-float stock dividends paid from equity pool to households"
                : "public-float bond coupons paid from bond pool to households",
          },
          ...validCredits.map((c) => ({
            kind: "credit" as const,
            amount: c.amountLocal,
            valuation: val,
            collection: PRODUCER_ACCOUNTS,
            filter: { _id: c.walletId },
            path: "cash",
            note:
              r.poolKind === "equity"
                ? "household public-float dividend income"
                : "household public-float bond coupon income",
          })),
        ],
      };
    });
}

/**
 * Real double-entry bank deposit & withdrawal transfers between state household
 * wallets (`producerEconomyAccounts`) and the currency's bank deposit pool
 * (`centralBanks.externalBroadMoney`, which `bankingTurn` allocates across
 * private banks' `npcDeposits` & `cashReserves` for fractional-reserve lending).
 *
 * - `netDepositLocal > 0`: Household deposits savings INTO banking pool (guarded debit on household wallet).
 * - `netDepositLocal < 0`: Household withdraws savings FROM banking pool (guarded debit on `externalBroadMoney`).
 * Zero money creation or destruction — pure real deposit movement.
 */
export function householdBankDepositMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly {
    walletId: string;
    stateId: string;
    centralBankId: string;
    currencyCode: string;
    localPerAnchor: number;
    /** Positive = household deposits into banks; negative = household withdraws from banks. */
    netDepositLocal: number;
    centralBankCashLocal?: number;
    walletCashLocal?: number;
  }[]
): MoneyMove[] {
  return rows
    .filter(
      (r) =>
        Number.isFinite(r.netDepositLocal) &&
        Math.abs(r.netDepositLocal) >= 0.01 &&
        positive(r.localPerAnchor) > 0
    )
    .flatMap((r) => {
      const bankCash = r.centralBankCashLocal ?? 0;
      const limit =
        r.netDepositLocal > 0 && r.walletCashLocal !== undefined
          ? Math.min(r.netDepositLocal, Math.max(0, r.walletCashLocal))
          : r.netDepositLocal;
      const direction = Math.sign(limit);
      const bankQuote = cashAmountWithinPrecision(bankCash, limit);
      const amount =
        r.walletCashLocal === undefined ||
        cashDeltaIsRepresented(r.walletCashLocal, -direction * bankQuote)
          ? bankQuote
          : cashAmountWithinPrecision(r.walletCashLocal, -direction * bankQuote);
      if (!(amount > 0)) return [];
      if (!cashDeltaIsRepresented(bankCash, direction * amount)) return [];
      const val = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
      const isDeposit = r.netDepositLocal > 0;
      return [
        {
          key: `producer-hh-bank:${worldEpoch}:${turn}:${r.walletId}:${isDeposit ? "deposit" : "withdraw"}`,
          kind: isDeposit
            ? "producer_household_bank_deposit"
            : "producer_household_bank_withdrawal",
          turn,
          legs: isDeposit
            ? [
                {
                  kind: "debit" as const,
                  amount,
                  valuation: val,
                  collection: PRODUCER_ACCOUNTS,
                  filter: { _id: r.walletId, cash: { $gte: amount } },
                  path: "cash",
                  note: "household savings deposited into banking system",
                },
                {
                  kind: "credit" as const,
                  amount,
                  valuation: val,
                  collection: "centralBanks",
                  filter: { _id: r.centralBankId },
                  path: "externalBroadMoney",
                  note: "household deposits enter currency banking pool for private bank lending",
                },
              ]
            : [
                {
                  kind: "debit" as const,
                  amount,
                  valuation: val,
                  collection: "centralBanks",
                  filter: { _id: r.centralBankId, externalBroadMoney: { $gte: amount } },
                  path: "externalBroadMoney",
                  note: "household savings withdrawn from currency banking pool",
                },
                {
                  kind: "credit" as const,
                  amount,
                  valuation: val,
                  collection: PRODUCER_ACCOUNTS,
                  filter: { _id: r.walletId },
                  path: "cash",
                  note: "withdrawn bank savings enter household spending wallet",
                },
              ],
        },
      ];
    });
}

/**
 * Mints each household wallet's new household income (newHouseholdIncomeRules):
 * new money, not a budget line, so it has its own kinds for the money-created
 * audit: one for GDP growth, one for the population-times-wage top-up.
 */
export function newHouseholdIncomeMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { source?: "growth" | "spendingPower" })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => {
      const power = r.source === "spendingPower";
      return {
        key: `producer-household-${power ? "spending-power" : "new-income"}:${worldEpoch}:${turn}:${r.walletId}`,
        kind: power ? HOUSEHOLD_SPENDING_POWER_KIND : NEW_HOUSEHOLD_INCOME_KIND,
        turn,
        legs: [
          {
            kind: "mint",
            amount: r.amountLocal,
            valuation: valuation(r),
            note: power
              ? "household spending power top-up, sized by population and wages"
              : "new household income, sized by real GDP growth",
          },
          {
            kind: "credit",
            amount: r.amountLocal,
            valuation: valuation(r),
            collection: PRODUCER_ACCOUNTS,
            filter: { _id: r.walletId },
            path: "cash",
            note: power ? "household spending power top-up" : "new household income",
          },
        ],
      };
    });
}

/** Money-move kind of new household income: every unit of it is newly created money. */
export const NEW_HOUSEHOLD_INCOME_KIND = "producer_household_new_income";
/** Money-move kind of the spending power top-up: newly created money too. */
export const HOUSEHOLD_SPENDING_POWER_KIND = "producer_household_spending_power";
/** Money-move kind of conserved spending-power transfers from externalBroadMoney (delta M2 = 0). */
export const HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND = "producer_household_spending_power_transfer";

/**
 * Conserved double-entry spending-power transfers from a country's existing
 * broad-money pool (`centralBanks.externalBroadMoney`) to its state household
 * wallets (`producerEconomyAccounts`).
 *
 * One atomic move per country (one guarded debit on `externalBroadMoney` plus
 * matching per-state wallet credits summing to the exact debit) guarantees
 * zero M2 creation, zero overdraft, and no repeated debit account across states.
 */
export function conservedHouseholdSpendingPowerMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly {
    countryId: string;
    centralBankId: string;
    currencyCode: string;
    localPerAnchor: number;
    centralBankCashLocal: number;
    credits: readonly { walletId: string; amountLocal: number }[];
  }[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.localPerAnchor) > 0 && positive(r.centralBankCashLocal) > 0)
    .flatMap((r) => {
      const valid = r.credits
        .filter((c) => positive(c.amountLocal) >= 0.01)
        .sort((a, b) => (a.walletId < b.walletId ? -1 : 1));
      if (valid.length === 0) return [];
      const rawTotal = valid.reduce((sum, c) => sum + c.amountLocal, 0);
      if (!(rawTotal > 0)) return [];
      const scale = Math.min(1, r.centralBankCashLocal / rawTotal);
      const roundedCredits = valid
        .map((c) => ({
          walletId: c.walletId,
          cents: Math.floor(c.amountLocal * scale * 100),
        }))
        .filter((c) => c.cents > 0);
      if (roundedCredits.length === 0) return [];
      const sumCents = roundedCredits.reduce((sum, c) => sum + c.cents, 0);
      const debitAmount = cashAmountWithinPrecision(r.centralBankCashLocal, -sumCents / 100);
      if (
        !(debitAmount > 0) ||
        debitAmount > r.centralBankCashLocal ||
        !cashDeltaIsRepresented(r.centralBankCashLocal, -debitAmount)
      )
        return [];

      // Trim exactly the difference from the represented debit. Rounding each
      // credit again can put their sum outside the bank balance's precision.
      let centsToTrim = sumCents - Math.round(debitAmount * 100);
      if (centsToTrim > 0) {
        const largestFirst = [...roundedCredits].sort((a, b) => b.cents - a.cents);
        for (const credit of largestFirst) {
          const trim = Math.min(credit.cents, centsToTrim);
          credit.cents -= trim;
          centsToTrim -= trim;
          if (centsToTrim === 0) break;
        }
      }
      const finalCredits = roundedCredits.filter((credit) => credit.cents > 0);
      const val = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
      return [
        {
          key: `producer-hh-spending-power-transfer:${worldEpoch}:${turn}:${r.countryId}`,
          kind: HOUSEHOLD_SPENDING_POWER_TRANSFER_KIND,
          turn,
          legs: [
            {
              kind: "debit" as const,
              amount: debitAmount,
              valuation: val,
              collection: "centralBanks",
              filter: { _id: r.centralBankId, externalBroadMoney: { $gte: debitAmount } },
              path: "externalBroadMoney",
              note: "conserved household spending power transferred from broad-money pool",
            },
            ...finalCredits.map((c) => ({
              kind: "credit" as const,
              amount: c.cents / 100,
              valuation: val,
              collection: PRODUCER_ACCOUNTS,
              filter: { _id: c.walletId },
              path: "cash",
              note: "conserved household spending power transfer",
            })),
          ],
        },
      ];
    });
}

/** Burns what a public buyer did not spend. */
export function publicReturnMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-public-return:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_public_return",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "unspent public funding",
        },
        {
          kind: "burn",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "unspent public funding returns to the budget",
        },
      ],
    }));
}

type PublicWallet = WalletAmount & {
  countryId: string;
  budgetId: string;
  resetTarget?: ResetTreasuryCashTarget;
};

function treasuryLeg(budgetId: string, target?: ResetTreasuryCashTarget, minimum?: number) {
  const path = target?.path ?? "treasuryCashLocal";
  return {
    collection: target?.collection ?? "federalBudget",
    filter: {
      ...(target?.filter ?? { _id: budgetId }),
      ...(minimum === undefined ? {} : { [path]: { $gte: minimum } }),
    },
    path,
  } as const;
}

/**
 * Fiscal scale stage 2: the public buyer's funding is paid from the Treasury's
 * real cash instead of minted. One move per country (never batched: each has
 * its own guarded Treasury debit), keyed apart from the minted move.
 */
export function treasuryPublicFundingMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly PublicWallet[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-public-treasury:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_public_treasury_funding",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          ...treasuryLeg(r.budgetId, r.resetTarget, r.amountLocal),
          note: "public purchases paid from Treasury cash",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "public buyer funding",
        },
      ],
    }));
}

/** Fiscal scale stage 2: unspent public funding returns to Treasury cash instead of being burned. */
export function treasuryPublicReturnMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly PublicWallet[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-public-treasury-return:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_public_treasury_return",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId, cash: { $gte: r.amountLocal } },
          path: "cash",
          note: "unspent public funding",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          ...treasuryLeg(r.budgetId, r.resetTarget),
          note: "unspent public funding returns to Treasury cash",
        },
      ],
    }));
}

/** Canonical cash location of a state/regional budget (`regionalBudgets.financing.cash` or `stateBudgets.balance`). */
export interface StateBudgetCashSource {
  collection: "stateBudgets" | "regionalBudgets";
  budgetId: string;
  path: "balance" | "financing.cash";
  countryId: string;
  stateId: string;
  cashLocal: number;
}

/**
 * Funds each state's public transport buyer strictly from that state's
 * canonical budget cash (`regionalBudgets.financing.cash` or
 * `stateBudgets.balance`). Never draws federal Treasury cash and never mints
 * money on any fiscal stage. One guarded move per state (never batched).
 */
export function statePublicFundingMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & {
    countryId: string;
    stateId: string;
    collection: "stateBudgets" | "regionalBudgets";
    budgetId: string;
    path: "balance" | "financing.cash";
  })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-state-public-funding:${worldEpoch}:${turn}:${r.countryId}:${r.stateId}`,
      kind: "producer_state_public_funding",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: r.collection,
          filter: { _id: r.budgetId, [r.path]: { $gte: r.amountLocal } },
          path: r.path,
          note: "state transport purchases paid from state/regional budget cash",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "state public transport buyer funding",
        },
      ],
    }));
}

/** Returns unspent state public transport funding directly to the originating state/regional budget. */
export function statePublicReturnMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & {
    countryId: string;
    stateId: string;
    collection: "stateBudgets" | "regionalBudgets";
    budgetId: string;
    path: "balance" | "financing.cash";
  })[]
): MoneyMove[] {
  // Keep rounding residue below half a native cent in the buyer wallet so
  // the next return can include it without claiming a cash move for dust.
  return rows
    .filter((r) => positive(r.amountLocal) >= 0.005)
    .map((r) => ({
      key: `producer-state-public-return:${worldEpoch}:${turn}:${r.countryId}:${r.stateId}`,
      kind: "producer_state_public_return",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId, cash: { $gte: r.amountLocal } },
          path: "cash",
          note: "unspent state public transport funding",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: r.collection,
          filter: { _id: r.budgetId },
          path: r.path,
          note: "unspent state public transport funding returns to state/regional budget cash",
        },
      ],
    }));
}

/**
 * Fiscal scale stage 2: one country's tax collected from its household
 * wallets into Treasury cash. Each wallet debit is guarded by its own cash.
 */
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";

export function fiscalTaxMove(input: {
  worldEpoch: string;
  turn: number;
  countryId: string;
  budgetId: string;
  currencyCode: string;
  localPerAnchor: number;
  byPayer: readonly { id: string; amount: number }[];
  resetTarget?: ResetTreasuryCashTarget;
}): MoneyMove | null {
  const rows = input.byPayer.filter((row) => positive(row.amount) > 0);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  if (!(total > 0)) return null;
  const v = { currencyCode: input.currencyCode, localPerAnchor: input.localPerAnchor };
  return {
    key: `fiscal-scale-tax:${input.worldEpoch}:${input.turn}:${input.countryId}`,
    kind: "fiscal_scale_tax",
    turn: input.turn,
    legs: [
      ...rows.map((row) => ({
        kind: "debit" as const,
        amount: row.amount,
        valuation: v,
        collection: PRODUCER_ACCOUNTS,
        filter: { _id: row.id, cash: { $gte: row.amount } },
        path: "cash",
        note: "household taxes",
      })),
      {
        kind: "credit" as const,
        amount: total,
        valuation: v,
        collection: input.resetTarget ? input.resetTarget.collection : "federalBudget",
        filter: input.resetTarget ? input.resetTarget.filter : { _id: input.budgetId },
        path: input.resetTarget ? input.resetTarget.path : "treasuryCashLocal",
        note: "household taxes into Treasury cash",
      },
    ],
    // Every wallet is a distinct document, so the debits land in one batch
    // instead of a guarded write each.
    record: { batchIndependentDebits: true },
  };
}

/** Mints each construction buyer's funding: the turn's work on already-paid build orders. */
export function investmentFundingMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-investment-funding:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_investment_funding",
      turn,
      legs: [
        {
          kind: "mint",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "construction work on build orders already paid into the capex sink",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "construction buyer funding",
        },
      ],
    }));
}

/** Burns construction work no producer could supply this turn. */
export function investmentReturnMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-investment-return:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_investment_return",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "unbought construction work",
        },
        {
          kind: "burn",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "unbought construction work stays in the capex sink",
        },
      ],
    }));
}

export interface CapexEscrowRefundRow {
  corpId: string;
  filter: Record<string, unknown>;
  amountLocal: number;
  currencyCode: string;
  localPerAnchor: number;
}

/**
 * Returns leftover `material_v1` contingency escrow back to each corporation
 * upon order completion, drawing from the capex sink where placement stored it.
 */
export function capexEscrowRefundMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly CapexEscrowRefundRow[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => {
      const v = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
      return {
        key: `producer-capex-escrow-refund:${worldEpoch}:${turn}:${r.corpId}`,
        kind: "producer_capex_escrow_refund",
        turn,
        legs: [
          {
            kind: "mint",
            amount: r.amountLocal,
            valuation: v,
            note: "unused capex contingency buffer returned from capex sink",
          },
          {
            kind: "credit",
            amount: r.amountLocal,
            valuation: v,
            collection: "corporations",
            filter: r.filter,
            path: "liquidCapital",
            note: "unused capex escrow refunded on build completion",
          },
        ],
      };
    });
}

export interface CapexTreasuryEscrowRefundRow {
  countryId: string;
  budgetId: string;
  amountLocal: number;
  currencyCode: string;
  localPerAnchor: number;
  resetTarget?: ResetTreasuryCashTarget;
}

/**
 * Returns leftover `material_v1` contingency escrow from Treasury-funded SOE
 * growth orders back to the owning country's National Treasury cash.
 */
export function capexTreasuryEscrowRefundMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly CapexTreasuryEscrowRefundRow[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => {
      const v = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
      return {
        key: `producer-capex-treasury-refund:${worldEpoch}:${turn}:${r.countryId}`,
        kind: "producer_capex_treasury_refund",
        turn,
        legs: [
          {
            kind: "mint",
            amount: r.amountLocal,
            valuation: v,
            note: "unused SOE capex contingency buffer returned from capex sink",
          },
          {
            kind: "credit",
            amount: r.amountLocal,
            valuation: v,
            collection: r.resetTarget ? r.resetTarget.collection : "federalBudget",
            filter: r.resetTarget ? r.resetTarget.filter : { _id: r.budgetId },
            path: r.resetTarget ? r.resetTarget.path : "treasuryCashLocal",
            note: "unused SOE capex escrow refunded to Treasury on build completion",
          },
        ],
      };
    });
}

/**
 * Mints each background country's trading budget for this turn: what its macro
 * demand would spend at reference prices. Its money is not modelled in the
 * world economy, so the budget comes from outside, like a public buyer's, and
 * whatever remains in the wallet at close goes back there.
 */
export function backgroundFundingMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-background-funding:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_background_funding",
      turn,
      legs: [
        {
          kind: "mint",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "background economy import budget",
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "background economy trading wallet",
        },
      ],
    }));
}

/**
 * Burns a background country's closing cash: its unspent budget plus what its
 * exports earned. The wallet ends every turn empty, so money in (budget and
 * export receipts) equals money out (imports and this return).
 */
export function backgroundReturnMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly (WalletAmount & { countryId: string })[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-background-return:${worldEpoch}:${turn}:${r.countryId}`,
      kind: "producer_background_return",
      turn,
      legs: [
        {
          kind: "debit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "background economy closing cash",
        },
        {
          kind: "burn",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: "background economy trade settles outside the world economy",
        },
      ],
    }));
}

interface RevenueFlow {
  /** Move key and ledger kind stem, e.g. "tariff" gives producer-tariff-treasury. */
  stem: string;
  collected: string;
  intoTreasury: string;
  noBudget: string;
}

const TARIFF_FLOW: RevenueFlow = {
  stem: "tariff",
  collected: "import tariffs collected this turn",
  intoTreasury: "import tariffs into Treasury cash",
  noBudget: "import tariffs of a country without a budget",
};

const AUTOMATION_LEVY_FLOW: RevenueFlow = {
  stem: "automation_levy",
  collected: "automation levies collected this turn",
  intoTreasury: "automation levies into Treasury cash",
  noBudget: "automation levies of a country without a budget",
};

const WAGE_WITHHOLDING_FLOW: RevenueFlow = {
  stem: "wage_withholding",
  collected: "household wage withholding collected this turn",
  intoTreasury: "household wage withholding into Treasury cash",
  noBudget: "household wage withholding of a country without a budget",
};

export type RevenueRow = WalletAmount & {
  countryId: string;
  budgetId: string | null;
  resetTarget?: ResetTreasuryCashTarget;
};

function collectedRevenueMoves(
  flow: RevenueFlow,
  worldEpoch: string,
  turn: number,
  rows: readonly RevenueRow[]
): MoneyMove[] {
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-${flow.stem.replaceAll("_", "-")}-${r.budgetId ? "treasury" : "return"}:${worldEpoch}:${turn}:${r.countryId}`,
      kind: `producer_${flow.stem}_${r.budgetId ? "treasury" : "return"}`,
      turn,
      legs: [
        {
          kind: "debit" as const,
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId, cash: { $gte: r.amountLocal } },
          path: "cash",
          note: flow.collected,
        },
        r.budgetId
          ? {
              kind: "credit" as const,
              amount: r.amountLocal,
              valuation: valuation(r),
              ...treasuryLeg(r.budgetId, r.resetTarget),
              note: flow.intoTreasury,
            }
          : {
              kind: "burn" as const,
              amount: r.amountLocal,
              valuation: valuation(r),
              note: flow.noBudget,
            },
      ],
    }));
}

/**
 * Moves each country's collected import tariffs (producerTariffStage) out of
 * its tariff account. A country with a budget receives them as Treasury cash;
 * one without (a background country with no budget) has them leave the world
 * economy, as its trading budget does. Two kinds, so each batches on its own.
 */
export function tariffRevenueMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly RevenueRow[]
): MoneyMove[] {
  return collectedRevenueMoves(TARIFF_FLOW, worldEpoch, turn, rows);
}

/**
 * The same sweep for automation levies, under their own ledger kinds
 * (producer_automation_levy_treasury and producer_automation_levy_return) so
 * levy revenue is told apart from tariff revenue.
 */
export function automationLevyRevenueMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly RevenueRow[]
): MoneyMove[] {
  return collectedRevenueMoves(AUTOMATION_LEVY_FLOW, worldEpoch, turn, rows);
}

/**
 * Sweeps real household wage withholding (income + employee payroll taxes) from
 * each country's collection account into Treasury cash (or burns for unbudgeted
 * background economies).
 */
export function wageWithholdingRevenueMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly RevenueRow[]
): MoneyMove[] {
  return collectedRevenueMoves(WAGE_WITHHOLDING_FLOW, worldEpoch, turn, rows);
}

/**
 * Sweeps state-level household income tax withholding from a country's collection
 * account directly into each state budget's cash balance (`stateBudgets.balance`).
 */
export function stateWageWithholdingRevenueMoves(
  worldEpoch: string,
  turn: number,
  rows: readonly {
    countryId: string;
    walletId: string;
    currencyCode: string;
    localPerAnchor: number;
    debitLocal: number;
    credits: readonly { stateBudgetId: string; amountLocal: number }[];
  }[]
): MoneyMove[] {
  return rows.flatMap((r) => {
    const valid = r.credits.filter((c) => positive(c.amountLocal) > 0);
    const total = r.debitLocal;
    if (!(total > 0) || !(r.localPerAnchor > 0)) return [];
    const val = { currencyCode: r.currencyCode, localPerAnchor: r.localPerAnchor };
    return [
      {
        key: `producer-state-wage-withholding:${worldEpoch}:${turn}:${r.countryId}`,
        kind: "producer_state_wage_withholding",
        turn,
        legs: [
          {
            kind: "debit" as const,
            amount: total,
            valuation: val,
            collection: PRODUCER_ACCOUNTS,
            filter: { _id: r.walletId, cash: { $gte: total } },
            path: "cash",
            note: "state household wage withholding collected this turn",
          },
          ...valid.map((c) => ({
            kind: "credit" as const,
            amount: c.amountLocal,
            valuation: val,
            collection: "stateBudgets",
            filter: { _id: c.stateBudgetId },
            path: "balance",
            set: { wageWithholdingReceiptsLocal: { turn, amountLocal: c.amountLocal } },
            note: "state household wage withholding into state budget cash",
          })),
        ],
      },
    ];
  });
}

/**
 * Folds one turn's per-country moves of a single kind into ONE money move, so
 * the turn pays one journal claim and one bulk write instead of a claim and a
 * write per country. Every wallet still appears exactly once (the batch throws
 * otherwise), mint and burn legs touch no document, so the move qualifies for
 * batched independent debits. The key is deterministic per world, turn and
 * kind, so a retried turn replays the same move.
 */
export function batchProducerMoves(
  worldEpoch: string,
  turn: number,
  moves: readonly MoneyMove[]
): MoneyMove[] {
  if (moves.length === 0) return [];
  const kind = moves[0].kind;
  const seen = new Set<string>();
  const legs: MoneyMove["legs"] = [];
  for (const move of moves) {
    if (move.kind !== kind) throw new Error(`Cannot batch ${move.kind} with ${kind}`);
    if (move.turn !== turn) throw new Error(`Cannot batch a move from turn ${move.turn}`);
    for (const leg of move.legs) {
      if (leg.kind === "debit" || leg.kind === "credit") {
        const id = `${leg.collection}:${String(leg.filter?._id)}`;
        if (seen.has(id)) throw new Error(`Producer move batch repeats account ${id}`);
        seen.add(id);
      }
      legs.push(leg);
    }
  }
  return [
    {
      key: `${kind}-batch:${worldEpoch}:${turn}`,
      kind,
      turn,
      legs,
      record: { batchIndependentDebits: true },
    },
  ];
}

/** One-time household opening seed, keyed per world so it can only land once. */
export function householdOpeningMoves(
  worldEpoch: string,
  approvalReference: string,
  rows: readonly WalletAmount[]
): MoneyMove[] {
  if (!approvalReference.trim())
    throw new Error("Household opening cash requires an owner approval reference");
  return rows
    .filter((r) => positive(r.amountLocal) > 0)
    .map((r) => ({
      key: `producer-household-opening:${worldEpoch}:${r.walletId}`,
      kind: "producer_household_opening",
      record: { approvalReference },
      legs: [
        {
          kind: "mint",
          amount: r.amountLocal,
          valuation: valuation(r),
          note: `household opening cash (${approvalReference})`,
        },
        {
          kind: "credit",
          amount: r.amountLocal,
          valuation: valuation(r),
          collection: PRODUCER_ACCOUNTS,
          filter: { _id: r.walletId },
          path: "cash",
          note: "household opening cash",
        },
      ],
    }));
}

export interface CloseParty {
  collection: string;
  filter: Record<string, unknown>;
  path: string;
  id: string;
  currencyCode: string;
  localPerAnchor: number;
}

export interface CloseTransfer {
  reason: "ai_dividend" | "operating_income" | "state_remittance";
  from: CloseParty;
  to: CloseParty;
  /** Anchor value; each side is booked in its own currency at its own rate. */
  amountAnchor: number;
}

/** End-of-turn transfers, one move per source and reason. */
export function closeTransferMoves(
  worldEpoch: string,
  turn: number,
  transfers: readonly CloseTransfer[]
): MoneyMove[] {
  return transfers
    .filter(
      (t) => positive(t.amountAnchor) > 0 && t.from.localPerAnchor > 0 && t.to.localPerAnchor > 0
    )
    .map((t) => ({
      key: `producer-close:${worldEpoch}:${turn}:${t.reason}:${t.from.id}`,
      kind: `producer_${t.reason}`,
      turn,
      legs: [t.from, t.to].map((side, i) => ({
        kind: i === 0 ? ("debit" as const) : ("credit" as const),
        amount: t.amountAnchor * side.localPerAnchor,
        valuation: { currencyCode: side.currencyCode, localPerAnchor: side.localPerAnchor },
        collection: side.collection,
        filter: side.filter,
        path: side.path,
        note: t.reason,
      })),
    }));
}

/** Transition floor payments: unspent public funding to an over-built sector's owner. */
export function transitionSupportMoves(
  worldEpoch: string,
  turn: number,
  payments: readonly { payeeKey: string; amountAnchor: number; from: CloseParty; to: CloseParty }[]
): MoneyMove[] {
  return payments
    .filter(
      (p) => positive(p.amountAnchor) > 0 && p.from.localPerAnchor > 0 && p.to.localPerAnchor > 0
    )
    .map((p) => ({
      key: `producer-transition:${worldEpoch}:${turn}:${p.payeeKey}`,
      kind: "producer_transition_support",
      turn,
      legs: [p.from, p.to].map((side, i) => ({
        kind: i === 0 ? ("debit" as const) : ("credit" as const),
        amount: p.amountAnchor * side.localPerAnchor,
        valuation: { currencyCode: side.currencyCode, localPerAnchor: side.localPerAnchor },
        collection: side.collection,
        filter: side.filter,
        path: side.path,
        note: "transition revenue floor",
      })),
    }));
}

/**
 * Ledger legs witnessing one applied producer money move, so the ledger
 * reconciler sees the funded market's transfers, mints and burns beside the
 * settlement it already witnesses. Mints draw from and burns pay into a named
 * account per move kind, so every entry balances. Null when a leg cannot be
 * named (unknown collection or currency).
 */
export function producerMoveLedgerLegs(move: MoneyMove): LedgerLeg[] | null {
  const legs: LedgerLeg[] = [];
  for (const leg of move.legs) {
    if (!(leg.amount > 0)) continue;
    const currency = ZOD_CURRENCY_ENUM.find((c) => c === leg.valuation?.currencyCode);
    const rate = leg.valuation?.localPerAnchor;
    if (!currency || !rate || !(rate > 0)) return null;
    const anchor = leg.amount / rate;
    if (leg.kind === "mint" || leg.kind === "burn") {
      const sign = leg.kind === "mint" ? -1 : 1;
      legs.push({
        account: mintSinkAccount(leg.kind === "mint" ? 1 : -1, move.kind, currency),
        amount: sign * leg.amount,
        currencyCode: currency,
        anchorAmount: sign * anchor,
        role: "primary",
      });
      continue;
    }
    if (
      leg.collection === "equityMarketPools" ||
      leg.collection === "stateBudgets" ||
      leg.collection === "regionalBudgets"
    ) {
      // `equityMarketPools`, `stateBudgets`, and `regionalBudgets` are outside
      // `balanceSnapshot`; represent their leg on the shadow ledger as a named
      // transfer contra so `economy_wallet` reconciles.
      const sign = leg.kind === "debit" ? -1 : 1;
      legs.push({
        account: mintSinkAccount(leg.kind === "debit" ? 1 : -1, move.kind, currency),
        amount: sign * leg.amount,
        currencyCode: currency,
        anchorAmount: sign * anchor,
        role: "contra",
      });
      continue;
    }
    const kind =
      leg.collection === "corporations"
        ? "corporation"
        : leg.collection === PRODUCER_ACCOUNTS
          ? "economy_wallet"
          : leg.collection === "federalBudget" || leg.collection === "resetNationalTreasuries"
            ? "government_cash"
            : leg.collection === "bondMarketPools"
              ? "bond_pool"
              : leg.collection === "centralBanks" && leg.path === "externalBroadMoney"
                ? "external_deposits"
                : null;
    const ref = leg.filter?._id;
    if (!kind || ref == null) return null;
    const sign = leg.kind === "debit" ? -1 : 1;
    legs.push({
      account: accountId(kind, String(ref), currency),
      amount: sign * leg.amount,
      currencyCode: currency,
      anchorAmount: sign * anchor,
      role: "primary",
    });
  }
  return legs.length >= 2 ? legs : null;
}
