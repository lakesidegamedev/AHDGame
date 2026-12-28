import type { Db, ObjectId } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencyCodes";
import { CURRENCY_ANCHOR_COUNTRY } from "@/lib/constants/currencyCodes";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import {
  buildPersonalBalanceInc,
  buildPersonalBalanceSet,
  buildSavingsBalanceInc,
  buildSetSavingsAccountOpened,
  buildTransferFromSavingsInc,
  buildTransferToSavingsInc,
  getHomeCurrency,
  getLifetimeInterestEarnedInCurrency,
  getPersonalBalance,
  getSavingsBalance,
  getTotalPersonalLiquidWealth,
  getTotalPersonalWealth,
  getTotalSavingsWealth,
  isSavingsAccountOpened,
  type PersonalWealthHolder,
} from "@/lib/currency/rules/characterFunds";

export {
  buildPersonalBalanceInc,
  buildPersonalBalanceSet,
  buildSavingsBalanceInc,
  buildSetSavingsAccountOpened,
  buildTransferFromSavingsInc,
  buildTransferToSavingsInc,
  getHomeCurrency,
  getLifetimeInterestEarnedInCurrency,
  getPersonalBalance,
  getSavingsBalance,
  getTotalPersonalLiquidWealth,
  getTotalPersonalWealth,
  getTotalSavingsWealth,
  isSavingsAccountOpened,
  type PersonalWealthHolder,
};

// ── Bulk write operation builders ───────────────────────────────────────────────
// For use in turn processing where operations are batched into bulkWrite calls.

/**
 * Build a bulkWrite updateOne operation to increment personal balance.
 * Drop-in replacement for the pattern:
 *   { updateOne: { filter: { _id }, update: { $inc: { cashOnHand: amount } } } }
 */
export function buildPersonalBalanceBulkOp(
  characterId: ObjectId,
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
) {
  return {
    updateOne: {
      filter: { _id: characterId },
      update: { $inc: buildPersonalBalanceInc(amount, currencyCode, forexEnabled) },
    },
  };
}

export function buildSavingsBalanceBulkOp(
  characterId: ObjectId,
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
) {
  return {
    updateOne: {
      filter: { _id: characterId },
      update: { $inc: buildSavingsBalanceInc(amount, currencyCode, forexEnabled) },
    },
  };
}

/**
 * Interest accrual: credits savings balance and lifetime interest-earned counters together.
 */
export function buildSavingsInterestAccrualBulkOp(
  characterId: ObjectId,
  interest: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
) {
  const inc = forexEnabled
    ? {
        [`currencyBalances.savings.${currencyCode}`]: interest,
        [`currencyBalances.interestEarned.${currencyCode}`]: interest,
      }
    : {
        savingsOnHand: interest,
        savingsInterestEarnedLifetime: interest,
      };
  return {
    updateOne: {
      filter: { _id: characterId },
      update: { $inc: inc },
    },
  };
}

// ── FX rate loader ──────────────────────────────────────────────────────────────

/**
 * Load the live FX rate for a character's home currency (local per 1 ₳).
 *
 * Returns { rate, ok: true } on success.
 * Returns { rate: 1.0, ok: false } when the rate document is missing or
 * invalid — callers must decide the failure policy:
 *   - API routes: hard-fail 503
 *   - Turn processing: fall back to INITIAL_RATES
 *
 * All named currencies — including USD — float against ₳ and must use the
 * live rate from the exchangeRates collection. ₳ is its own anchor unit;
 * there is no currency that is 1:1 with ₳ by definition. See
 * `src/lib/currency/corporationCapital.ts` header comment.
 */
export async function loadCharacterFxRate(
  db: Db,
  homeCurrency: CurrencyCode
): Promise<{ rate: number; ok: boolean }> {
  const anchorCountry = CURRENCY_ANCHOR_COUNTRY[homeCurrency];
  const rateDoc =
    (anchorCountry
      ? await exchangeRatesCollection(db).findOne(
          { _id: anchorCountry, currencyCode: homeCurrency },
          { projection: { rate: 1 } }
        )
      : null) ??
    (await exchangeRatesCollection(db).findOne(
      { currencyCode: homeCurrency },
      { projection: { rate: 1 } }
    ));
  if (!rateDoc || !Number.isFinite(rateDoc.rate) || rateDoc.rate <= 0) {
    return { rate: 1.0, ok: false };
  }
  return { rate: rateDoc.rate, ok: true };
}
