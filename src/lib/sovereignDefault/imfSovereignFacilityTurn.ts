import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { getImfCorporation } from "@/lib/imf/resolveImfCorporation";
import { computeImfFacilityPaymentTurn } from "@/lib/imf/imfFacilityMath";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import {
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import {
  IMF_SOVEREIGN_AMORTIZATION_TURNS,
  IMF_SOVEREIGN_INCOME_CAPTURE_DEFAULT,
} from "./constants";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { loadResetTreasuryCashTargets } from "@/lib/resetFinance/treasuryTarget";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { emitTx, emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import { loadTurnLengthMinutes } from "@/lib/financialTxLog/expiresAt";
import type { FederalBudget } from "@/lib/db/types/budget";

const PRINCIPAL_EPS = 1e-6;

const paymentProjection = {
  countryId: 1,
  currencyCode: 1,
  treasuryCashLocal: 1,
  treasuryBalance: 1,
  "revenue.total": 1,
  imfSovereignBailoutActive: 1,
  imfSovereignFacilityLastPaymentTurn: 1,
  imfSovereignFacilityPrincipalOutstanding: 1,
  imfSovereignFacilityIncomeCaptureFraction: 1,
  imfSovereignFacilityAnnualRate: 1,
  imfSovereignFacilityAmortizationTurnsRemaining: 1,
} as const;

class ImfPaymentGuardMiss extends Error {}

/** Debit the available sovereign cash and service its facility once per turn. */
export async function processSovereignImfFacilityPayments(
  db: Db,
  turn: number
): Promise<{ paymentsApplied: number }> {
  const active = await federalBudgetCollection(db)
    .find({ imfSovereignBailoutActive: true }, { projection: paymentProjection })
    .toArray();
  if (active.length === 0) return { paymentsApplied: 0 };
  if (!Number.isInteger(turn) || turn < 0)
    throw new Error("Sovereign IMF payment requires a valid turn");

  const singleCountry = active.length === 1;
  const [imf, config, fx, thresholds, turnLengthMinutes] = await Promise.all([
    getImfCorporation(db),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
    loadFxRatesByCurrency(db),
    singleCountry ? undefined : loadTxThresholds(db),
    singleCountry ? undefined : loadTurnLengthMinutes(db),
  ]);
  if (!imf) return { paymentsApplied: 0 };
  const recipient = imf;
  const funded = config?.treasuryCashLedgerEnabled === true;
  const resetTargets = funded
    ? await loadResetTreasuryCashTargets(
        db,
        active.map((b) => String(b.countryId))
      )
    : new Map();
  const now = new Date();

  const settle = async (tx: Db, budgets: FederalBudget[]) => {
    const ops: AnyBulkWriteOperation<FederalBudget>[] = [];
    const resetOps: AnyBulkWriteOperation<ResetNationalTreasurySnapshot>[] = [];
    const entries: TxInput[] = [];
    let totalCredit = 0;
    const resetTargetsInTx =
      funded && resetTargets.size > 0
        ? await loadResetTreasuryCashTargets(
            tx,
            budgets.map((b) => String(b.countryId))
          )
        : resetTargets;
    for (const budget of budgets) {
      if (
        !budget.imfSovereignBailoutActive ||
        (budget.imfSovereignFacilityLastPaymentTurn ?? -1) >= turn
      )
        continue;
      const principal = budget.imfSovereignFacilityPrincipalOutstanding ?? 0;
      if (principal <= PRINCIPAL_EPS) continue;
      const resetTarget = funded ? resetTargetsInTx.get(String(budget.countryId)) : undefined;
      const cashField = funded ? "treasuryCashLocal" : "treasuryBalance";
      const available = resetTarget
        ? Math.max(0, resetTarget.cashLocal)
        : Math.max(0, budget[cashField] ?? 0);
      const currency = (budget.currencyCode ??
        COUNTRY_CURRENCY_MAP[budget.countryId as CountryId]) as CurrencyCode;
      const rate = fx.get(currency);
      if (!rate || !Number.isFinite(rate) || rate <= 0)
        throw new Error("Sovereign IMF payment requires a valid treasury quote");
      const imfRate = fxRateForCorpFromMap(recipient, fx);
      const capture = Math.max(
        0,
        Math.min(
          1,
          budget.imfSovereignFacilityIncomeCaptureFraction ?? IMF_SOVEREIGN_INCOME_CAPTURE_DEFAULT
        )
      );
      const revenue = Math.max(0, budget.revenue?.total ?? 0) / TURNS_PER_YEAR;
      const split = computeImfFacilityPaymentTurn({
        principalOutstanding: principal,
        annualRatePercent: budget.imfSovereignFacilityAnnualRate ?? 0,
        remainingTurns:
          budget.imfSovereignFacilityAmortizationTurnsRemaining ?? IMF_SOVEREIGN_AMORTIZATION_TURNS,
        turnIncome: capture > 0 ? Math.min(revenue, available / capture) : 0,
        incomeCapFraction: capture,
      });
      const cleared = split.newPrincipal <= PRINCIPAL_EPS;
      const anchor = corpCapitalToAnchor(split.actualPayment, currency, rate);
      const creditAmount = anchorToCorpLiquidCapital(anchor, recipient, imfRate);
      if (resetTarget && split.actualPayment > 0) {
        resetOps.push({
          updateOne: {
            filter: { ...resetTarget.filter, cash: resetTarget.cashLocal },
            update: { $inc: { cash: -split.actualPayment }, $set: { updatedAt: now } },
          },
        });
      }
      ops.push({
        updateOne: {
          filter: {
            _id: budget._id,
            imfSovereignBailoutActive: true,
            imfSovereignFacilityLastPaymentTurn: { $not: { $gte: turn } },
            imfSovereignFacilityPrincipalOutstanding: principal,
            imfSovereignFacilityAnnualRate: budget.imfSovereignFacilityAnnualRate ?? {
              $exists: false,
            },
            imfSovereignFacilityAmortizationTurnsRemaining:
              budget.imfSovereignFacilityAmortizationTurnsRemaining ?? { $exists: false },
            imfSovereignFacilityIncomeCaptureFraction:
              budget.imfSovereignFacilityIncomeCaptureFraction ?? { $exists: false },
            currencyCode: budget.currencyCode ?? { $exists: false },
            countryId: budget.countryId,
            "revenue.total": budget.revenue?.total ?? null,
            ...(resetTarget ? {} : { [cashField]: budget[cashField] ?? null }),
          },
          update: {
            $set: {
              imfSovereignFacilityLastPaymentTurn: turn,
              imfSovereignFacilityPrincipalOutstanding: cleared ? 0 : split.newPrincipal,
              imfSovereignFacilityAmortizationTurnsRemaining: cleared ? 0 : split.newRemainingTurns,
              ...(cleared ? { imfSovereignBailoutActive: false } : {}),
              updatedAt: now,
            },
            $inc: {
              treasuryBalance: -split.actualPayment,
              ...(funded && !resetTarget ? { treasuryCashLocal: -split.actualPayment } : {}),
              imfSovereignFacilityCumulativePaidAnchor: anchor,
            },
          },
        },
      });
      if (split.actualPayment <= PRINCIPAL_EPS) continue;
      totalCredit += creditAmount;
      const meta = {
        kind: "sovereign_imf_facility",
        settlementId: `sovereign-imf:${budget._id}:${turn}`,
        principalLocal: split.principalPortion,
        interestLocal: split.interestPortion,
        treasuryCurrency: currency,
      };
      entries.push({
        type: "bank_loan_repayment",
        turn,
        createdAt: now,
        subjectType: "government",
        subjectName: budget.countryId,
        countryId: budget.countryId,
        amount: -split.actualPayment,
        anchorAmount: -anchor,
        currencyCode: currency,
        counterpartyType: "corporation",
        counterpartyId: recipient._id,
        counterpartyName: recipient.name,
        meta,
      });
      entries.push({
        type: "bank_loan_repayment",
        turn,
        createdAt: now,
        subjectType: "corporation",
        subjectId: recipient._id,
        subjectName: recipient.name,
        amount: creditAmount,
        anchorAmount: anchor,
        currencyCode: resolveCorpLiquidCurrencyCode(recipient) ?? "USD",
        counterpartyType: "government",
        counterpartyName: budget.countryId,
        meta,
      });
    }
    if (!ops.length) return 0;
    const updated = await federalBudgetCollection(tx).bulkWrite(ops);
    if (updated.matchedCount !== ops.length)
      throw new ImfPaymentGuardMiss("Sovereign IMF source changed");
    if (resetOps.length > 0) {
      const updatedReset =
        await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(tx).bulkWrite(
          resetOps
        );
      if (updatedReset.matchedCount !== resetOps.length)
        throw new ImfPaymentGuardMiss("Sovereign IMF reset source changed");
    }
    if (entries.length) {
      const credited = await corporationsCollection(tx).updateOne(
        {
          _id: recipient._id,
          liquidCurrencyCode: recipient.liquidCurrencyCode ?? { $exists: false },
          countryId: recipient.countryId,
        },
        { $inc: { liquidCapital: totalCredit }, $set: { updatedAt: now } }
      );
      if (credited.matchedCount !== 1) throw new Error("Sovereign IMF recipient changed");
      if (thresholds)
        await emitTxBulk(tx, entries, thresholds, { turnLengthMinutes, ratesByCurrency: fx });
      else {
        const [debitEntry, creditEntry] = entries;
        await emitTx(tx, debitEntry!);
        await emitTx(tx, creditEntry!);
      }
    }
    return entries.length / 2;
  };

  try {
    return { paymentsApplied: await withSessionDb(db, (tx) => settle(tx, active)) };
  } catch (error) {
    if (!(error instanceof ImfPaymentGuardMiss) || boundSession(db)) throw error;
  }
  let paymentsApplied = 0;
  for (const { _id } of active) {
    paymentsApplied += await withSessionDb(db, async (tx) => {
      const current = await federalBudgetCollection(tx).findOne(
        { _id },
        { projection: paymentProjection }
      );
      return current ? settle(tx, [current]) : 0;
    });
  }
  return { paymentsApplied };
}
