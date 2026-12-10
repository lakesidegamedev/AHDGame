import { withTurnValueSettlement } from "./withTurnValueSettlement";
/**
 * NPP savings interest (v3 full-agency finance).
 *
 * Mirrors the forex character path in `savingsInterestTurn.ts` — two-phase
 * quarterly compounding — but operates on the `npps` collection using the
 * NPP-mirrored `currencyBalances` fields. Kept in its own function (called from
 * the character phase, gated by v3) so the player accrual logic is untouched.
 *
 * Scope deliberately narrower than the player path: NPP savings do NOT write the
 * player-facing `savingsLedger`, emit tx-log entries, or feed the national
 * savings balance (inflation signal). Those are player UX / macro accounting;
 * the NPP balance + compounding is what the wealth-concentration sim metric
 * needs. Each pass is a single bulkWrite, so this stays cheap at scale.
 */

import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { FOREX_ACTIVE_CURRENCIES } from "@/lib/constants/currencies";
import {
  accrueSavingsInterestForTurn,
  interestEligibleBalance,
  payableSavingsInterest,
  SAVINGS_CREDIT_INTERVAL_TURNS,
} from "@/lib/currency/rules/savingsInterest";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { Document } from "mongodb";

export async function processNppSavingsInterest(
  db: Db,
  turn: number,
  resolvePrime: (currency: CurrencyCode) => number,
  resolveInflation: (currency: CurrencyCode) => number = () => 0,
  resolvePoolTotal: (currency: CurrencyCode) => number = () => 0,
  depositBonusPercent = 0,
  _rerunSafe = false
): Promise<{ nppsAccrued: number; totalInterest: number }> {
  return withTurnValueSettlement(db, "npp-savings-interest", turn, (db) =>
    settleNppSavingsInterest(
      db,
      turn,
      resolvePrime,
      resolveInflation,
      resolvePoolTotal,
      depositBonusPercent,
      true
    )
  );
}

async function settleNppSavingsInterest(
  db: Db,
  turn: number,
  resolvePrime: (currency: CurrencyCode) => number,
  resolveInflation: (currency: CurrencyCode) => number,
  resolvePoolTotal: (currency: CurrencyCode) => number,
  depositBonusPercent: number,
  rerunSafe: boolean
): Promise<{ nppsAccrued: number; totalInterest: number }> {
  // Phase 1: accrue this turn's interest into the pending bucket for any NPP
  // holding savings in an active currency.
  const accrualFilter = {
    savingsAccrualTurn: { $ne: turn },
    $or: FOREX_ACTIVE_CURRENCIES.map((c) => ({
      [`currencyBalances.savings.${c}`]: { $gt: 0 },
    })),
  };
  const accrualNpps = await (
    await getNppsCollection(db)
  )
    .find(accrualFilter)
    .project({ _id: 1, currencyBalances: 1 })
    .toArray();

  const accrualOps: { updateOne: { filter: object; update: object } }[] = [];
  for (const npp of accrualNpps) {
    const savings = npp.currencyBalances?.savings ?? {};
    const perNppInc: Record<string, number> = {};
    for (const [code, bal] of Object.entries(savings)) {
      const oldBalance = typeof bal === "number" ? bal : 0;
      if (oldBalance <= 0) continue;
      const currency = code as CurrencyCode;
      const prime = resolvePrime(currency);
      const eligible = interestEligibleBalance(oldBalance, resolvePoolTotal(currency));
      const interest = accrueSavingsInterestForTurn(
        eligible,
        prime,
        resolveInflation(currency),
        depositBonusPercent
      );
      if (interest <= 0) continue;
      perNppInc[`currencyBalances.pendingSavingsInterest.${currency}`] = interest;
    }
    if (Object.keys(perNppInc).length > 0) {
      // Stamp in the same update: a rerun of this turn's accrual skips an NPP already accrued.
      accrualOps.push({
        updateOne: {
          filter: {
            _id: npp._id,
            ...(rerunSafe ? { savingsAccrualTurn: { $ne: turn } } : {}),
          },
          update: rerunSafe
            ? { $inc: perNppInc, $set: { savingsAccrualTurn: turn } }
            : { $inc: perNppInc },
        },
      });
    }
  }
  if (accrualOps.length > 0) {
    await nppsCollection<Document>(db).bulkWrite(accrualOps);
  }

  // Pay whole currency units and keep the remainder in pending interest.
  let totalInterest = 0;
  const isQuarterlyCredit = turn > 0 && turn % SAVINGS_CREDIT_INTERVAL_TURNS === 0;
  if (isQuarterlyCredit) {
    const creditFilter = {
      $or: FOREX_ACTIVE_CURRENCIES.map((c) => ({
        [`currencyBalances.pendingSavingsInterest.${c}`]: { $gt: 0 },
      })),
    };
    const creditNpps = await (
      await getNppsCollection(db)
    )
      .find(creditFilter)
      .project({ _id: 1, currencyBalances: 1 })
      .toArray();

    const creditOps: { updateOne: { filter: object; update: object } }[] = [];
    for (const npp of creditNpps) {
      const pending = npp.currencyBalances?.pendingSavingsInterest ?? {};
      const perNppInc: Record<string, number> = {};
      for (const [code, pendingAmt] of Object.entries(pending)) {
        const currency = code as CurrencyCode;
        const amount = payableSavingsInterest(pendingAmt ?? 0, currency);
        if (amount <= 0) continue;
        totalInterest += amount;
        perNppInc[`currencyBalances.savings.${currency}`] = amount;
        perNppInc[`currencyBalances.interestEarned.${currency}`] = amount;
        perNppInc[`currencyBalances.pendingSavingsInterest.${currency}`] = -amount;
      }
      if (Object.keys(perNppInc).length > 0) {
        creditOps.push({
          updateOne: { filter: { _id: npp._id }, update: { $inc: perNppInc } },
        });
      }
    }
    if (creditOps.length > 0) {
      await nppsCollection<Document>(db).bulkWrite(creditOps);
    }
  }

  return { nppsAccrued: accrualOps.length, totalInterest };
}
