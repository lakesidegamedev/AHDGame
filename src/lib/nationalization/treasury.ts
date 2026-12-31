import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  loadFxRatesByCurrency,
  requireCurrencyRate,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { computeDrawAllowance } from "./ceoFinance";
import { DEFAULT_TREASURY_DRAW_CAP } from "./constants";
import { buildTxDocs, loadTxThresholds } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";
export { settleFundedTreasuryCompensation } from "@/lib/nationalization/treasuryCompensation";
import type { Db, ObjectId } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode, writeGovBudgetLocal } from "@/lib/currency/govBudgetFields";
import { getCurrencyFxRate } from "@/lib/currency/corporationCapital";
import { roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";
import { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";

import {
  resolveTreasuryCashOptions,
  witnessTreasuryCash,
  type TreasuryCashFlow,
  type TreasuryCashOptions,
  FLOW_ACCOUNTING,
} from "./treasuryLedger";
import {
  cashCreditLegTarget,
  cashDebitLegTarget,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { BankingTransition, TransitionProjection } from "@/lib/banking/rules/boundary";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import { type MoneyMoveRecordLeg } from "@/lib/banking/moneyMove";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { treasuryPaymentWitness } from "@/lib/budget/treasuryPaymentWitness";

/**
 * Opt-in government-side witness for an event-driven caller whose own rows do
 * not already evidence the treasury. Callers that emit a government row leave
 * it out, so no flow is witnessed twice.
 */
export interface TreasuryWitness {
  flow: TreasuryCashFlow;
  key?: string;
  /** Applies the credit at most once: a replay under the same key matches no treasury and moves nothing. */
  onceKey?: string;
  site?: string;
  /** Internal marker set after the funded cash receipt has landed. */
  fundedTransitionLanded?: boolean;
  ledger?: TreasuryCashOptions;
  /** The corporation the caller's counterparty rows settle against, when it only passes the cash through. */
  passThroughCorpId?: string;
}

async function witnessTreasuryLeg(
  db: Db,
  witness: TreasuryWitness | undefined,
  countryId: CountryId,
  amount: number,
  now: Date,
  site: string
): Promise<void> {
  if (!witness || witness.fundedTransitionLanded) return;
  if (witness.ledger?.context?.treasuryCashLedgerEnabled) return;
  await witnessTreasuryCash(db, witness.ledger, {
    flow: witness.flow,
    account: { kind: "government", countryId },
    amount,
    now,
    site: `treasury:${site}`,
    passThroughCorpId: witness.passThroughCorpId,
  });
}

/**
 * Government cash account for nationalization money flows.
 *
 * All "government money" — nationalization compensation, CEO treasury draws,
 * privatization proceeds, SOE remittance and loss-backing — moves the country's
 * signed `federalBudget.treasuryBalance` (the unified national cash position; see
 * the live-treasury-balance spec §5). The balance is allowed to go negative (the
 * country takes on debt); FX-intervention reserves live in a separate
 * `centralBanks.reserveBalance` field and are untouched here. Each flow keeps its
 * corp-side counterparty, so money is conserved — only the account changed.
 */

/**
 * The durable receipt for a funded Treasury expense: a guarded debit of
 * spendable cash, the burn that settles it outside Treasury, the signed fiscal
 * projection, and any noncash effects the expense buys. Effects ride the same
 * receipt, so a refused or replayed debit can never apply them unpaid or twice.
 */
function fundedTreasuryExpenseTransition(input: {
  countryId: CountryId;
  amount: number;
  currency: CurrencyCode;
  rate: number;
  turn: number;
  now: Date;
  witness: TreasuryWitness & { key: string };
  effects?: TransitionProjection[];
  resetTarget?: ResetTreasuryCashTarget;
}): BankingTransition {
  const { countryId, amount, witness } = input;
  const debitTarget = cashDebitLegTarget(
    input.resetTarget ? new Map([[countryId, input.resetTarget]]) : undefined,
    countryId,
    { countryId },
    amount
  );
  return {
    key: `treasury-nationalization:${witness.key}`,
    kind: "treasury_funded_expense",
    turn: input.turn,
    currency: input.currency,
    legs: [
      {
        kind: "debit",
        amount,
        collection: debitTarget.collection,
        filter: debitTarget.filter,
        path: debitTarget.path,
        note: "Fund the nationalization or SOE expense from spendable Treasury cash",
      },
      { kind: "burn", amount, note: "Settle the expense outside Treasury cash" },
    ],
    projections: [
      {
        collection: "federalBudget",
        filter: { countryId },
        update: { $inc: { treasuryBalance: -amount }, $set: { updatedAt: input.now } },
        note: "Update signed fiscal position after the funded expense",
      },
      ...(input.effects ?? []),
      ...treasuryPaymentWitness({
        key: `treasury-nationalization:${witness.key}`,
        country: countryId,
        currency: input.currency,
        amount,
        rate: input.rate,
        turn: input.turn,
        now: input.now,
        signedPositionOwned: true,
        txType: FLOW_ACCOUNTING[witness.flow].txType,
        reason: FLOW_ACCOUNTING[witness.flow].reason,
      }),
    ],
    event: {
      kind: "monetary.executed",
      command: witness.site ?? "nationalization.treasury",
      subjectType: "government",
      subjectId: countryId,
      amount,
      meta: { flow: witness.flow },
    },
  };
}

/**
 * Move `delta` (signed, country-local currency) on the country's treasury balance.
 *
 * Every nationalization/SOE/privatization cash flow funnels through here as a
 * cash-only `$inc` (concurrent-safe). `debt.principal` belongs to the bond
 * ledger (see bonds/sovereignPrincipal.ts) and is correctly left alone.
 * Returns whether a treasury matched, so callers witness only cash that landed.
 */
async function incTreasuryBalance(
  db: Db,
  countryId: CountryId,
  delta: number,
  now: Date,
  witness?: TreasuryWitness
): Promise<boolean> {
  const ledger = witness ? await resolveTreasuryCashOptions(db, witness.ledger) : undefined;
  if (ledger?.context?.treasuryCashLedgerEnabled) {
    if (witness) witness.fundedTransitionLanded = true;
    if (delta > 0) {
      throw new Error(
        `Funded Treasury credit for ${countryId} requires a durable paired source leg`
      );
    }
    if (!witness?.key) throw new Error("Funded Treasury movement requires a stable receipt key");
    const currency =
      ledger.context.treasuryCurrencies.get(countryId) ??
      (await loadTreasuryCurrency(db, countryId));
    const transition = fundedTreasuryExpenseTransition({
      countryId,
      amount: Math.abs(delta),
      currency,
      rate: treasuryAnchorValuation({
        countryId,
        currencyCode: currency,
        preset: ledger.context.preset,
        observedRate: ledger.context.rates.get(currency),
      }).anchorRate,
      turn: ledger.context.turn,
      now,
      witness: { ...witness, key: witness.key },
      resetTarget: ledger.context.resetTreasuryTargets?.get(countryId),
    });
    const result = await settleTransition(db, transition);
    if (result.status === "rejected" || result.status === "partial") {
      throw new Error(result.error ?? "Funded Treasury expense is incomplete");
    }
    return result.status === "applied" || result.status === "replayed";
  }
  const receipt = witness?.onceKey ? `appliedRecoveryCredits.${witness.onceKey}` : null;
  const result = await federalBudgetCollection(db).updateOne(
    receipt ? { countryId, [receipt]: { $exists: false } } : { countryId },
    {
      $inc: { treasuryBalance: delta },
      $set: { updatedAt: now, ...(receipt ? { [receipt]: now } : {}) },
    }
  );
  return (result?.matchedCount ?? 0) > 0;
}

/** The country's Treasury account identity, for receipts that must freeze the exact document. */
async function loadTreasuryAccount(
  db: Db,
  countryId: CountryId
): Promise<{ _id: FederalBudget["_id"] }> {
  const treasury = await federalBudgetCollection(db).findOne(
    { countryId },
    { projection: { _id: 1 } }
  );
  if (!treasury) throw new Error(`Treasury for ${countryId} is unavailable`);
  return treasury;
}

/** Resolve the denomination of the persisted treasury, including 2027 EUR budgets. */
export async function loadTreasuryCurrency(db: Db, countryId: CountryId): Promise<CurrencyCode> {
  const budget = await federalBudgetCollection(db).findOne(
    { countryId },
    { projection: { countryId: 1, currencyCode: 1 } }
  );
  return resolveCountryCurrencyCode(budget ?? { countryId }) ?? "USD";
}

/**
 * Debit `payoutAnchor` (₳) of nationalization compensation from the country's
 * treasury, converting to home currency at `fxByCurrency`. Returns the local
 * amount debited. The debit is unconditional — an unaffordable payout simply
 * pushes the treasury further into the hole (national debt) rather than being
 * blocked, consistent with the unified-treasury model. Seizure (0 payout) moves
 * nothing.
 */
export async function debitTreasuryCompensation(
  db: Db,
  countryId: CountryId,
  payoutAnchor: number,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  now: Date,
  witness?: TreasuryWitness,
  treasuryCurrency?: CurrencyCode
): Promise<number> {
  if (payoutAnchor <= 0) return 0;

  const currency = treasuryCurrency ?? (await loadTreasuryCurrency(db, countryId));
  const rate = fxByCurrency.get(currency) ?? 1;
  const payoutLocal = Math.round(writeGovBudgetLocal(payoutAnchor, currency, rate));

  if (await incTreasuryBalance(db, countryId, -payoutLocal, now, witness)) {
    await witnessTreasuryLeg(db, witness, countryId, -payoutLocal, now, "compensation");
  }
  return payoutLocal;
}

/**
 * Debit an already-local amount from a country's treasury. Mirror of
 * `creditTreasuryProceeds`, for money the state hands back rather than
 * collects (C4 group loss relief). Unconditional, like every other treasury
 * debit here: an unaffordable refund pushes the treasury further into debt
 * rather than being silently withheld.
 */
export async function debitTreasury(
  db: Db,
  countryId: CountryId,
  amountLocal: number,
  now: Date,
  witness?: TreasuryWitness
): Promise<number> {
  if (!(amountLocal > 0)) return 0;
  const amount = Math.round(amountLocal);
  if (await incTreasuryBalance(db, countryId, -amount, now, witness)) {
    await witnessTreasuryLeg(db, witness, countryId, -amount, now, "debitTreasury");
  }
  return amount;
}

/**
 * Credit divestiture proceeds (privatization IPO float sale, spec §13.2) to the
 * country's treasury, in home currency. `proceedsLocal` is already denominated in
 * the country's currency (the spun-out corp's sharePrice is local), so no FX
 * conversion is applied. Returns the local amount credited. Inverse of
 * {@link debitTreasuryCompensation}; symmetric double-entry with the share-float pool.
 */
export async function creditTreasuryProceeds(
  db: Db,
  countryId: CountryId,
  proceedsLocal: number,
  now: Date,
  witness?: TreasuryWitness
): Promise<number> {
  if (proceedsLocal <= 0) return 0;
  const amount = Math.round(proceedsLocal);
  if (await incTreasuryBalance(db, countryId, amount, now, witness)) {
    await witnessTreasuryLeg(db, witness, countryId, amount, now, "proceeds");
  }
  return amount;
}

/**
 * Credit a country's treasury with an amount denominated in ₳, converting to
 * that country's OWN currency first.
 *
 * Use this instead of `creditTreasuryProceeds` whenever the payer and the
 * receiving country can differ. Fines and assessments are debited from the
 * corporation in the CORPORATION's currency; handing that same figure to
 * `creditTreasuryProceeds`, which expects country-local units, silently treats
 * (say) 50,000 GBP as 50,000 USD, so a cross-border payer over- or under-pays
 * the government by the whole exchange-rate difference.
 *
 * Returns the local amount credited.
 */
export async function creditTreasuryProceedsFromAnchor(
  db: Db,
  countryId: CountryId,
  proceedsAnchor: number,
  now: Date,
  witness?: TreasuryWitness
): Promise<number> {
  if (!(proceedsAnchor > 0)) return 0;
  const currency = await loadTreasuryCurrency(db, countryId);
  const rate = await getCurrencyFxRate(db, currency);
  const amount = Math.round(writeGovBudgetLocal(proceedsAnchor, currency, rate));
  if (amount <= 0) return 0;
  if (await incTreasuryBalance(db, countryId, amount, now, witness)) {
    await witnessTreasuryLeg(db, witness, countryId, amount, now, "proceedsFromAnchor");
  }
  return amount;
}

/** Flows whose payer's own rows evidence the cash, so the Treasury leg adds no witness of its own. */
export type PayerEvidencedProceedsFlow =
  "incorporation_fee" | "founding_confidence_premium" | "index_fund_charter_fee";

type PairedProceedsFlow =
  | "privatization_ipo"
  | "privatization_auction_proceeds"
  | "nationalization_compensation"
  | PayerEvidencedProceedsFlow;

function isWitnessedProceedsFlow(
  flow: PairedProceedsFlow
): flow is Extract<PairedProceedsFlow, TreasuryCashFlow> {
  return (
    flow !== "incorporation_fee" &&
    flow !== "founding_confidence_premium" &&
    flow !== "index_fund_charter_fee"
  );
}

/**
 * Credit Treasury proceeds whose payer already parted with the cash outside
 * the Treasury ledger (a bid escrow, an IPO float that no buyer funds). Under
 * the funded Treasury ledger the credit settles as one durable receipt: the
 * spendable-cash credit, the named mint that is its source leg, and the signed
 * fiscal projection, keyed so a retry cannot pay twice. With the funded ledger
 * off it is the plain proceeds credit.
 *
 * Pass `amountAnchor` when the figure is in anchor units, `amountLocal` when it
 * is already in the country's own currency. Returns the local amount credited.
 */
export async function creditTreasuryProceedsPaired(
  db: Db,
  input: {
    countryId: CountryId;
    now: Date;
    flow: PairedProceedsFlow;
    key: string;
    site: string;
    amountLocal?: number;
    amountAnchor?: number;
    ledger?: TreasuryCashOptions;
  }
): Promise<number> {
  const options = await resolveTreasuryCashOptions(db, input.ledger);
  const context = options.context;
  const funded = context?.treasuryCashLedgerEnabled === true;
  const currencyOf = async (): Promise<CurrencyCode> =>
    context?.treasuryCurrencies.get(input.countryId) ??
    (await loadTreasuryCurrency(db, input.countryId));
  let amount = input.amountLocal ?? 0;
  if (input.amountAnchor !== undefined) {
    const currency = await currencyOf();
    amount = writeGovBudgetLocal(
      input.amountAnchor,
      currency,
      await getCurrencyFxRate(db, currency)
    );
  }
  amount = Math.round(amount);
  if (!(amount > 0)) return 0;
  if (!funded || !context) {
    // Fee flows are already evidenced by the payer's own rows, so the plain credit must not witness them again.
    await creditTreasuryProceeds(
      db,
      input.countryId,
      amount,
      input.now,
      isWitnessedProceedsFlow(input.flow) ? { flow: input.flow, ledger: input.ledger } : undefined
    );
    return amount;
  }

  const currency = await currencyOf();
  const rate = treasuryAnchorValuation({
    countryId: input.countryId,
    currencyCode: currency,
    preset: context.preset,
    observedRate: context.rates.get(currency),
  }).anchorRate;
  const valuation = { currencyCode: currency, localPerAnchor: rate };
  const treasury = await loadTreasuryAccount(db, input.countryId);
  const creditTarget = cashCreditLegTarget(context.resetTreasuryTargets, input.countryId, {
    _id: treasury._id,
    countryId: input.countryId,
  });
  const settled = await settleTransition(db, {
    key: `treasury-proceeds:${input.key}`,
    kind: "treasury_paired_proceeds",
    turn: context.turn,
    currency,
    legs: [
      {
        kind: "credit",
        amount,
        valuation,
        collection: creditTarget.collection,
        filter: creditTarget.filter,
        path: creditTarget.path,
        note: "Deliver the proceeds to spendable Treasury cash",
      },
      {
        kind: "mint",
        amount,
        valuation,
        note: "Source of cash the payer already gave up outside the Treasury ledger",
      },
    ],
    projections: [
      {
        collection: "federalBudget",
        filter: { _id: treasury._id },
        update: { $inc: { treasuryBalance: amount }, $set: { updatedAt: input.now } },
        note: "Update signed fiscal position after the paired proceeds",
      },
      ...(isWitnessedProceedsFlow(input.flow)
        ? treasuryPaymentWitness({
            key: `treasury-proceeds:${input.key}`,
            country: input.countryId,
            currency,
            amount,
            rate,
            turn: context.turn,
            now: input.now,
            signedPositionOwned: true,
            incoming: true,
            txType: FLOW_ACCOUNTING[input.flow].txType,
            reason: FLOW_ACCOUNTING[input.flow].reason,
          })
        : []),
    ],
    event: {
      kind: "monetary.executed",
      command: input.site,
      subjectType: "government",
      subjectId: input.countryId,
      amount,
      meta: { flow: input.flow },
    },
  });
  if (settled.status !== "applied" && settled.status !== "replayed") {
    throw new Error(settled.error ?? "Paired Treasury proceeds are incomplete");
  }
  if (settled.error) throw new Error(settled.error);
  return amount;
}

/**
 * Collect a corporation's payment (a fine or assessment) into spendable
 * Treasury cash as one durable receipt: the guarded corporation debit, the
 * Treasury credit and the signed fiscal projection settle together under `key`.
 * Returns `null` when the funded Treasury ledger is off (the caller keeps its
 * legacy path), `0` when the corporation cannot cover the payment (nothing
 * moved) and the Treasury amount credited otherwise.
 */
export async function collectFundedCorporationPayment(
  db: Db,
  input: {
    countryId: CountryId;
    corpId: ObjectId;
    corpCurrency: CurrencyCode;
    amountLocal: number;
    key: string;
    now: Date;
    flow: "regulatory_fine";
    site: string;
    ledger?: TreasuryCashOptions;
  }
): Promise<number | null> {
  const options = await resolveTreasuryCashOptions(db, input.ledger);
  const context = options.context;
  if (!context?.treasuryCashLedgerEnabled) return null;
  const amount = Math.round(input.amountLocal);
  if (!(amount > 0)) return 0;

  const treasuryCurrency =
    context.treasuryCurrencies.get(input.countryId) ??
    COUNTRY_CURRENCY_MAP[input.countryId] ??
    "USD";
  const treasuryRate = treasuryAnchorValuation({
    countryId: input.countryId,
    currencyCode: treasuryCurrency,
    preset: context.preset,
    observedRate: context.rates.get(treasuryCurrency),
  }).anchorRate;
  const corporationRate =
    context.rates.get(input.corpCurrency) ??
    (input.corpCurrency === treasuryCurrency ? treasuryRate : 1);
  const treasuryAmount =
    input.corpCurrency === treasuryCurrency ? amount : (amount / corporationRate) * treasuryRate;
  if (!(treasuryAmount > 0)) return 0;
  const treasury = await loadTreasuryAccount(db, input.countryId);

  const key = `treasury-corporation-payment:${input.key}`;
  const settled = await settleTransition(db, {
    key,
    kind: "treasury_corporation_payment",
    turn: context.turn,
    currency: input.corpCurrency,
    legs: [
      {
        kind: "debit",
        amount,
        valuation: { currencyCode: input.corpCurrency, localPerAnchor: corporationRate },
        collection: "corporations",
        filter: { _id: input.corpId, liquidCapital: { $gte: amount } },
        path: "liquidCapital",
        note: "Take the fine or assessment from the corporation's actual cash",
      },
      {
        kind: "credit",
        amount: treasuryAmount,
        valuation: { currencyCode: treasuryCurrency, localPerAnchor: treasuryRate },
        ...cashCreditLegTarget(context.resetTreasuryTargets, input.countryId, {
          _id: treasury._id,
          countryId: input.countryId,
        }),
        note: "Deliver the payment to spendable Treasury cash",
      },
    ],
    projections: [
      {
        collection: "federalBudget",
        filter: { _id: treasury._id },
        update: { $inc: { treasuryBalance: treasuryAmount }, $set: { updatedAt: input.now } },
        note: "Update signed fiscal position after the funded corporation payment",
      },
      ...treasuryPaymentWitness({
        key,
        country: input.countryId,
        currency: treasuryCurrency,
        amount: treasuryAmount,
        rate: treasuryRate,
        turn: context.turn,
        now: input.now,
        signedPositionOwned: true,
        incoming: true,
        txType: FLOW_ACCOUNTING[input.flow].txType,
        reason: FLOW_ACCOUNTING[input.flow].reason,
      }),
    ],
    event: {
      kind: "monetary.executed",
      command: input.site,
      subjectType: "corporation",
      subjectId: input.corpId.toString(),
      amount: treasuryAmount,
      meta: { flow: input.flow },
    },
  });
  if (settled.status === "replayed" && !settled.error) return treasuryAmount;
  if (settled.status === "rejected" && (await refusedBeforeAnyCashMoved(db, key))) return 0;
  if (settled.status !== "applied") {
    throw new Error(settled.error ?? "Funded corporation payment is incomplete");
  }
  return treasuryAmount;
}

/**
 * Cover an SOE operating-loss shortfall (spec §11.2 — SOEs cannot go bankrupt).
 * Unconditional debit of the treasury in home currency (the national budget's
 * cash account). `shortfallAnchor` is the positive ₳ amount needed to bring the
 * SOE's liquidCapital back to zero. Returns the local amount debited.
 */
export async function coverSoeOperatingLoss(
  db: Db,
  countryId: CountryId,
  shortfallAnchor: number,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  now: Date,
  ledger?: TreasuryCashOptions,
  treasuryCurrency?: CurrencyCode,
  operationKey?: string
): Promise<number> {
  if (shortfallAnchor <= 0) return 0;
  const currency = treasuryCurrency ?? (await loadTreasuryCurrency(db, countryId));
  const rate = fxByCurrency.get(currency) ?? 1;
  const local = Math.round(writeGovBudgetLocal(shortfallAnchor, currency, rate));
  const witness: TreasuryWitness = {
    flow: "soe_loss_backing",
    key: operationKey,
    ledger,
    site: "treasury:coverSoeOperatingLoss",
  };
  if (
    (await incTreasuryBalance(db, countryId, -local, now, witness)) &&
    !witness.fundedTransitionLanded
  ) {
    await witnessTreasuryCash(db, ledger, {
      flow: "soe_loss_backing",
      account: { kind: "government", countryId },
      amount: -local,
      now,
      site: "treasury:coverSoeOperatingLoss",
    });
  }
  return local;
}

/**
 * Debit the owning treasury for a state capex grant — the budgeted line that
 * buys back one turn of depreciation on a state enterprise's capacity (plants
 * tier; see `applyStateCapexGrants`).
 *
 * Deliberately NOT `drawFromTreasury`: the money never becomes corp cash. The
 * state pays the builder and the enterprise receives PLANT, so the grant cannot
 * be diverted into a discretionary build order — which is what keeps the P3b
 * anti-exploit ("an SOE cannot have the treasury fund an unbounded build")
 * closed. Without funded Treasury cash the debit is unconditional, exactly like
 * {@link coverSoeOperatingLoss}: an unaffordable grant pushes the signed balance
 * into debt. With funded cash a grant that buys capacity goes through
 * {@link settleFundedSoeCapexGrant} instead. Returns the local amount debited.
 */
export async function debitTreasurySoeCapex(
  db: Db,
  countryId: CountryId,
  grantAnchor: number,
  fxByCurrency: ReadonlyMap<CurrencyCode, number>,
  now: Date,
  ledger?: TreasuryCashOptions,
  treasuryCurrency?: CurrencyCode,
  operationKey?: string
): Promise<number> {
  if (!(grantAnchor > 0)) return 0;
  const currency = treasuryCurrency ?? (await loadTreasuryCurrency(db, countryId));
  const rate = fxByCurrency.get(currency) ?? 1;
  const local = Math.round(writeGovBudgetLocal(grantAnchor, currency, rate));
  if (local <= 0) return 0;
  const witness: TreasuryWitness = {
    flow: "soe_capex_grant",
    key: operationKey,
    ledger,
    site: "treasury:debitTreasurySoeCapex",
  };
  if (
    (await incTreasuryBalance(db, countryId, -local, now, witness)) &&
    !witness.fundedTransitionLanded
  ) {
    await witnessTreasuryCash(db, ledger, {
      flow: "soe_capex_grant",
      account: { kind: "government", countryId },
      amount: -local,
      now,
      site: "treasury:debitTreasurySoeCapex",
    });
  }
  return local;
}

/**
 * Settle one country's state capex grant from funded Treasury cash. The debit
 * and every capacity write it buys share one durable receipt: the capacity
 * lands only once the cash has, a retry of the same turn finishes the original
 * plan without paying again, and a Treasury that cannot cover the whole grant
 * buys nothing. That refusal is a funding constraint, not a failure, so the
 * caller keeps processing every other country and corporation.
 */
export async function settleFundedSoeCapexGrant(
  db: Db,
  input: {
    countryId: CountryId;
    grantAnchor: number;
    fxByCurrency: ReadonlyMap<CurrencyCode, number>;
    now: Date;
    ledger: TreasuryCashOptions;
    treasuryCurrency?: CurrencyCode;
    key: string;
    capacity: TransitionProjection[];
  }
): Promise<{ status: "paid" | "unfunded" | "pending"; amountLocal: number; error?: string }> {
  const context = input.ledger.context;
  if (!context?.treasuryCashLedgerEnabled) {
    throw new Error("Funded SOE capex grant requires the Treasury cash ledger");
  }
  if (!(input.grantAnchor > 0) || input.capacity.length === 0) {
    return { status: "unfunded", amountLocal: 0 };
  }
  const currency =
    input.treasuryCurrency ??
    context.treasuryCurrencies.get(input.countryId) ??
    (await loadTreasuryCurrency(db, input.countryId));
  const rate = input.fxByCurrency.get(currency) ?? 1;
  const amountLocal = Math.round(writeGovBudgetLocal(input.grantAnchor, currency, rate));
  if (amountLocal <= 0) return { status: "unfunded", amountLocal: 0 };
  const result = await settleTransition(
    db,
    fundedTreasuryExpenseTransition({
      countryId: input.countryId,
      amount: amountLocal,
      currency,
      rate: treasuryAnchorValuation({
        countryId: input.countryId,
        currencyCode: currency,
        preset: context.preset,
        observedRate: context.rates.get(currency),
      }).anchorRate,
      turn: context.turn,
      now: input.now,
      witness: { flow: "soe_capex_grant", key: input.key, site: "treasury:debitTreasurySoeCapex" },
      effects: input.capacity,
    })
  );
  if (result.status === "rejected") {
    return { status: "unfunded", amountLocal: 0, error: result.error };
  }
  if (result.status === "partial") {
    throw new Error(result.error ?? "Funded SOE capex grant is incomplete");
  }
  if (result.status === "replayed" && result.error) {
    return { status: "pending", amountLocal: 0, error: result.error };
  }
  return { status: "paid", amountLocal: result.status === "applied" ? amountLocal : 0 };
}

/**
 * CEO treasury draw (spec P6g §5.2): move `amountLocal` (already in the country's
 * currency — a NatCorp's liquidCapital is local) from the treasury into the
 * National Corporation's liquidCapital. The debit is unconditional — a draw is
 * permitted even when it pushes the treasury negative. The per-turn
 * `treasuryDrawCap` (set by the treasury minister; 0 disables draws entirely) is
 * the only hard limit, enforced by the route. Returns `{ ok: true, amount }`.
 */
export async function drawFromTreasury(
  db: Db,
  input: TreasuryTransferInput & { actorId?: ObjectId },
  now: Date,
  ledger?: TreasuryCashOptions
): Promise<{ ok: true; amount: number; corporationAmount: number } | { ok: false; error: string }> {
  const amount = Math.round(input.amountLocal);
  if (!Number.isFinite(amount) || amount <= 0)
    return { ok: false, error: "Draw must be a positive finite amount." };
  return withAtomicResult(db, async (db) => {
    const blocked = await fenceEconomicTurn(db);
    if (blocked) return { ok: false as const, error: blocked.error };
    const [corp, budget, state, options, rates] = await Promise.all([
      corporationsCollection(db).findOne(
        { _id: input.corpId, countryOwnerId: input.countryId },
        {
          projection: {
            name: 1,
            countryId: 1,
            countryOwnerId: 1,
            liquidCurrencyCode: 1,
            ceoId: 1,
            ceoVacant: 1,
            treasuryDrawCap: 1,
            treasuryDrawTurn: 1,
            treasuryDrawnThisTurn: 1,
          },
        }
      ),
      federalBudgetCollection(db).findOne(
        { countryId: input.countryId },
        { projection: { countryId: 1, currencyCode: 1, treasuryBalance: 1, treasuryCashLocal: 1 } }
      ),
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentTurn: 1 } }),
      resolveTreasuryCashOptions(db, ledger),
      loadFxRatesByCurrency(db),
    ]);
    if (
      !corp ||
      !budget ||
      !state ||
      (input.actorId && (corp.ceoVacant || !corp.ceoId?.equals(input.actorId)))
    )
      return {
        ok: false as const,
        error: "Treasury, corporation or seated CEO changed. Refresh and try again.",
      };
    const turn = state.currentTurn;
    const allowance = computeDrawAllowance({
      cap: corp.treasuryDrawCap ?? DEFAULT_TREASURY_DRAW_CAP,
      drawnThisTurn: corp.treasuryDrawnThisTurn ?? 0,
      sameTurn: corp.treasuryDrawTurn === turn,
    });
    if (amount > allowance)
      return {
        ok: false as const,
        error: `Draw exceeds this turn's remaining allowance (${allowance}).`,
      };
    const treasuryCurrency = resolveCountryCurrencyCode(budget);
    const corporationCurrency = resolveCorpLiquidCurrencyCode(corp);
    if (!treasuryCurrency || !corporationCurrency || corporationCurrency !== input.corpCurrency)
      return { ok: false as const, error: "Treasury draw denomination is unavailable or changed." };
    const sourceRate = requireCurrencyRate(treasuryCurrency, rates.get(treasuryCurrency));
    const destinationRate = requireCurrencyRate(
      corporationCurrency,
      rates.get(corporationCurrency)
    );
    const anchor = amount / sourceRate;
    const corporationAmount = anchor * destinationRate;
    if (!Number.isFinite(corporationAmount) || corporationAmount <= 0)
      return { ok: false as const, error: "Draw conversion is outside the supported range." };
    const funded = options.context?.treasuryCashLedgerEnabled === true;
    const resetTarget = funded
      ? options.context?.resetTreasuryTargets?.get(input.countryId)
      : undefined;
    if (resetTarget) {
      const resetDebit = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
        db
      ).updateOne(
        { ...resetTarget.filter, cash: { $gte: amount } },
        { $inc: { cash: -amount }, $set: { updatedAt: now } }
      );
      if (resetDebit.matchedCount !== 1)
        return {
          ok: false as const,
          error: "Treasury has insufficient spendable cash for this draw.",
        };
    }
    const debit = await federalBudgetCollection(db).updateOne(
      {
        _id: budget._id,
        ...(funded && !resetTarget ? { treasuryCashLocal: { $gte: amount } } : {}),
      },
      {
        $inc: {
          treasuryBalance: -amount,
          ...(funded && !resetTarget ? { treasuryCashLocal: -amount } : {}),
        },
        $set: { updatedAt: now },
      }
    );
    if (debit.matchedCount !== 1)
      return {
        ok: false as const,
        error: "Treasury has insufficient spendable cash for this draw.",
      };
    const credit = await corporationsCollection(db).updateOne(
      { _id: corp._id },
      {
        $inc: { liquidCapital: corporationAmount },
        $set: {
          treasuryDrawnThisTurn:
            (corp.treasuryDrawTurn === turn ? (corp.treasuryDrawnThisTurn ?? 0) : 0) + amount,
          treasuryDrawTurn: turn,
          updatedAt: now,
        },
      }
    );
    if (credit.matchedCount !== 1) throw new Error("Treasury draw recipient disappeared");
    const [thresholds, turnLengthMinutes] = await Promise.all([
      loadTxThresholds(db),
      loadTurnLengthMinutes(db),
    ]);
    const rows = buildTxDocs(
      [
        {
          type: "soe_treasury_draw",
          turn,
          createdAt: now,
          subjectType: "government",
          countryId: input.countryId,
          subjectName: input.countryId,
          amount: -amount,
          anchorAmount: -anchor,
          currencyCode: treasuryCurrency,
          counterpartyType: "corporation",
          counterpartyId: corp._id,
          meta: { countryId: input.countryId },
        },
        {
          type: "soe_treasury_draw",
          turn,
          createdAt: now,
          subjectType: "corporation",
          subjectId: corp._id,
          subjectName: corp.name,
          amount: corporationAmount,
          anchorAmount: anchor,
          currencyCode: corporationCurrency,
          counterpartyType: "government",

          meta: { countryId: input.countryId },
        },
      ],
      thresholds,
      turnLengthMinutes,
      rates
    );
    if (rows.length) await financialTxLogCollection(db).insertMany(rows);
    await witnessTreasuryTransfer(
      db,
      { context: options.context ? { ...options.context, pending: undefined } : null },
      "soe_treasury_draw",
      input,
      now,
      { treasury: -amount, corporation: corporationAmount }
    );
    return { ok: true as const, amount, corporationAmount };
  });
}

/**
 * Per-turn NatCorp profit remittance (spec P6g §5.1): move `amountLocal` from the
 * corp's liquidCapital to the treasury. Inverse of {@link drawFromTreasury}.
 * Returns the amount moved. The corp's profit has already accrued to liquidCapital
 * in the corp turn, so this just transfers the remitted share out.
 */
export async function remitToTreasury(
  db: Db,
  input: TreasuryTransferInput,
  now: Date,
  ledger?: TreasuryCashOptions,
  receipts?: SoeRemittanceReceipts
): Promise<number> {
  const amount = Math.round(input.amountLocal);
  // A preloaded receipt is resumed even when this attempt's quote is zero.
  if (amount <= 0 && !receipts) return 0;

  const options = await resolveTreasuryCashOptions(db, ledger);
  if (options.context?.treasuryCashLedgerEnabled) {
    const context = options.context;
    const key = soeRemittanceKey(context.turn, input.corpId);
    // The receipt an earlier attempt froze owns this key. Its amount and rates
    // stand; the live quote below is only priced when no receipt exists.
    const receipt = receipts
      ? receipts.get(key)
      : ((await loadSoeRemittanceReceipts(db, context.turn, [input.corpId])).get(key) ?? null);
    if (receipt) return resumeSoeRemittanceReceipt(db, receipt, input, context.turn);
    if (amount <= 0) return 0;
    const treasuryCurrency =
      context.treasuryCurrencies.get(input.countryId) ??
      COUNTRY_CURRENCY_MAP[input.countryId] ??
      "USD";
    const corporationRate = context.rates.get(input.corpCurrency) ?? 1;
    const treasuryRate = treasuryAnchorValuation({
      countryId: input.countryId,
      currencyCode: treasuryCurrency,
      preset: context.preset,
      observedRate: context.rates.get(treasuryCurrency),
    }).anchorRate;
    const amountAnchor = amount / corporationRate;
    const treasuryAmount = roundSavingsAmount(amountAnchor * treasuryRate, treasuryCurrency);
    const treasury = await loadTreasuryAccount(db, input.countryId);
    const creditTarget = cashCreditLegTarget(context.resetTreasuryTargets, input.countryId, {
      _id: treasury._id,
      countryId: input.countryId,
    });
    const settled = await settleTransition(db, {
      key,
      kind: "soe_profit_remittance",
      turn: context.turn,
      currency: input.corpCurrency,
      legs: [
        {
          kind: "debit",
          amount,
          valuation: { currencyCode: input.corpCurrency, localPerAnchor: corporationRate },
          collection: "corporations",
          filter: { _id: input.corpId },
          path: "liquidCapital",
          note: "Take the realized remittance from the state enterprise's actual cash",
        },
        {
          kind: "credit",
          amount: treasuryAmount,
          valuation: { currencyCode: treasuryCurrency, localPerAnchor: treasuryRate },
          collection: creditTarget.collection,
          filter: creditTarget.filter,
          path: creditTarget.path,
          note: "Deliver the remittance to spendable Treasury cash",
        },
      ],
      projections: [
        {
          collection: "federalBudget",
          filter: { _id: treasury._id },
          update: { $inc: { treasuryBalance: treasuryAmount }, $set: { updatedAt: now } },
          note: "Update signed fiscal position after the funded SOE remittance",
        },
        soeRemittanceCashWitness({
          key,
          turn: context.turn,
          now,
          corporation: input.corpId.toString(),
          country: input.countryId,
          corporationCurrency: input.corpCurrency,
          treasuryCurrency,
          amount,
          treasuryAmount,
          corporationRate,
          treasuryRate,
        }),
      ],
      event: {
        kind: "monetary.executed",
        command: "turn.soe.remittance",
        subjectType: "corporation",
        subjectId: input.corpId.toString(),
        amount: treasuryAmount,
        meta: {
          sourceCurrency: input.corpCurrency,
          destinationCurrency: treasuryCurrency,
          sourceLocalPerAnchor: corporationRate,
          destinationLocalPerAnchor: treasuryRate,
        },
      },
    });
    if (settled.status === "replayed" && !settled.error) return 0;
    if (settled.status === "rejected" && (await refusedBeforeAnyCashMoved(db, key))) return 0;
    if (settled.status !== "applied") {
      throw new Error(settled.error ?? "Funded SOE remittance is incomplete");
    }
    return amount;
  }

  if (amount <= 0) return 0;
  const debited = await corporationsCollection(db).updateOne(
    { _id: input.corpId },
    { $inc: { liquidCapital: -amount }, $set: { updatedAt: now } }
  );
  const credited = await incTreasuryBalance(db, input.countryId, amount, now);
  await witnessTreasuryTransfer(db, options, "soe_remittance", input, now, {
    corporation: (debited?.matchedCount ?? 0) > 0 ? -amount : 0,
    treasury: credited ? amount : 0,
  });
  return amount;
}

/** The settlement journal key of one enterprise's remittance in one turn. */
export function soeRemittanceKey(turn: number, corpId: ObjectId): string {
  return `treasury-soe-remittance:${turn}:${corpId.toString()}`;
}

/** A remittance receipt as the settlement journal froze it. */
export interface SoeRemittanceReceipt {
  _id: string;
  kind?: string;
  transitionKind?: string;
  turn?: number;
  status?: string;
  error?: string;
  legs?: MoneyMoveRecordLeg[];
  projections?: { applied?: boolean; appliedAt?: Date | null }[];
  event?: { command?: string; subjectId?: string };
}

/** Receipts keyed by journal key; a missing key means no earlier attempt claimed it. */
export type SoeRemittanceReceipts = ReadonlyMap<string, SoeRemittanceReceipt>;

/** One read for every enterprise the sweep may remit for this turn. */
export async function loadSoeRemittanceReceipts(
  db: Db,
  turn: number,
  corpIds: readonly ObjectId[]
): Promise<Map<string, SoeRemittanceReceipt>> {
  if (corpIds.length === 0) return new Map();
  const rows = await bankMoneyMovesCollection<SoeRemittanceReceipt>(db)
    .find(
      { _id: { $in: corpIds.map((id) => soeRemittanceKey(turn, id)) } },
      {
        projection: {
          kind: 1,
          transitionKind: 1,
          turn: 1,
          status: 1,
          error: 1,
          legs: 1,
          projections: 1,
          event: 1,
        },
      }
    )
    .toArray();
  return new Map(rows.map((row) => [row._id, row]));
}

function validFrozenLeg(
  leg: MoneyMoveRecordLeg | undefined,
  kind: "debit" | "credit",
  collection: string,
  path: string
): leg is MoneyMoveRecordLeg & { valuation: { currencyCode: string; localPerAnchor: number } } {
  return (
    leg?.kind === kind &&
    leg.collection === collection &&
    leg.path === path &&
    Number.isFinite(leg.amount) &&
    leg.amount > 0 &&
    typeof leg.valuation?.currencyCode === "string" &&
    Number.isFinite(leg.valuation.localPerAnchor) &&
    leg.valuation.localPerAnchor > 0
  );
}

/**
 * Why `receipt` is not this enterprise's remittance for this turn, or null when
 * it is. Anything unreadable fails closed: the receipt is never repriced,
 * resumed or skipped on a guess.
 */
function soeRemittanceOwnershipError(
  receipt: SoeRemittanceReceipt,
  input: TreasuryTransferInput,
  turn: number
): string | null {
  const corpId = input.corpId.toString();
  const [debit, credit] = receipt.legs ?? [];
  if (receipt.kind !== "soe_profit_remittance" || receipt.transitionKind !== receipt.kind)
    return "is not an SOE remittance";
  if (receipt.turn !== turn) return "belongs to another turn";
  if (receipt.legs?.length !== 2) return "does not have the remittance legs";
  if (
    !validFrozenLeg(debit, "debit", "corporations", "liquidCapital") ||
    String(debit.filter?._id) !== corpId ||
    debit.valuation.currencyCode !== input.corpCurrency
  )
    return "does not debit this enterprise's cash";
  if (
    !(
      validFrozenLeg(credit, "credit", "federalBudget", "treasuryCashLocal") &&
      credit.filter?.countryId === input.countryId
    ) &&
    !(
      validFrozenLeg(credit, "credit", "resetNationalTreasuries", "cash") &&
      credit.filter?._id === input.countryId
    )
  )
    return "does not credit this country's Treasury cash";
  if (receipt.event?.command !== "turn.soe.remittance" || receipt.event.subjectId !== corpId)
    return "does not name this enterprise";
  return null;
}

/**
 * Finish, or honour, the remittance an earlier attempt of this turn froze.
 *
 * Returns the enterprise cash this call debited, so the caller folds it into
 * its turn-start snapshot exactly once: zero for a receipt that already
 * settled or was refused before any cash moved, and the frozen debit when a
 * receipt that stopped before its debit is finished here.
 */
async function resumeSoeRemittanceReceipt(
  db: Db,
  receipt: SoeRemittanceReceipt,
  input: TreasuryTransferInput,
  turn: number
): Promise<number> {
  const ownership = soeRemittanceOwnershipError(receipt, input, turn);
  if (ownership) throw new Error(`SOE remittance receipt ${receipt._id} ${ownership}`);
  const legs = receipt.legs ?? [];
  const projectionsDone = (receipt.projections ?? []).every((p) => p.applied || p.appliedAt);
  if (receipt.status === "applied" && legs.every((leg) => leg.applied) && projectionsDone) return 0;
  if (receipt.status === "rejected") {
    if (await refusedBeforeAnyCashMoved(db, receipt._id)) return 0;
    throw new Error(receipt.error ?? `SOE remittance receipt ${receipt._id} was rejected`);
  }
  const resumed = await resumeSettlement(db, receipt._id);
  if (resumed.status === "rejected" && (await refusedBeforeAnyCashMoved(db, receipt._id))) return 0;
  if (resumed.status !== "applied") {
    throw new Error(resumed.error ?? `SOE remittance receipt ${receipt._id} is incomplete`);
  }
  // An operator-reconciled `applied` receipt already moved its cash.
  return receipt.status === "applied" || legs[0]?.applied ? 0 : (legs[0]?.amount ?? 0);
}

/**
 * True only when the journal under `key` is terminally rejected because its
 * guarded debit refused, with no leg landed. Nothing moved, so the remittance
 * is simply not paid this turn, on the first attempt and on every replay of
 * the same key. Partial receipts and malformed transitions do not qualify.
 */
async function refusedBeforeAnyCashMoved(db: Db, key: string): Promise<boolean> {
  const receipt = await bankMoneyMovesCollection<{
    _id: string;
    status?: string;
    legs?: MoneyMoveRecordLeg[];
  }>(db).findOne({ _id: key }, { projection: { status: 1, legs: 1 } });
  const legs = receipt?.legs ?? [];
  return (
    receipt?.status === "rejected" &&
    legs.length > 0 &&
    legs.every((leg) => !leg.applied) &&
    legs.some((leg) => leg.kind === "debit" && typeof leg.refusal === "string")
  );
}

/** A treasury and enterprise transfer; `corpCurrency` is the enterprise's ledger account currency. */
export interface TreasuryTransferInput {
  countryId: CountryId;
  corpId: ObjectId;
  amountLocal: number;
  corpCurrency: CurrencyCode;
}

/** Witness each landed leg of a transfer under one context and settlement reason. */
async function witnessTreasuryTransfer(
  db: Db,
  ledger: TreasuryCashOptions | undefined,
  flow: "soe_remittance" | "soe_treasury_draw",
  input: TreasuryTransferInput,
  now: Date,
  landed: { treasury: number; corporation: number }
): Promise<void> {
  if (landed.treasury === 0 && landed.corporation === 0) return;
  const options = await resolveTreasuryCashOptions(db, ledger);
  const site = `treasury:${flow}`;
  await witnessTreasuryCash(db, options, {
    flow,
    account: { kind: "corporation", corpId: input.corpId.toString(), currency: input.corpCurrency },
    amount: landed.corporation,
    now,
    site,
  });
  await witnessTreasuryCash(db, options, {
    flow,
    account: { kind: "government", countryId: input.countryId },
    amount: landed.treasury,
    now,
    site,
  });
}
import { soeRemittanceCashWitness } from "./soeRemittanceLedger";
