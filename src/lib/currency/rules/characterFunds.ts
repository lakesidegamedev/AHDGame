import type { CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";

/**
 * Minimum fields needed for personal wealth operations.
 * Satisfied by both Character and ImperialCharacter.
 */
export interface PersonalWealthHolder {
  countryId: string;
  cashOnHand?: number;
  savingsOnHand?: number;
  currencyBalances?: {
    personal: Partial<Record<CurrencyCode, number>>;
    savings?: Partial<Record<CurrencyCode, number>>;
    interestEarned?: Partial<Record<CurrencyCode, number>>;
  };
  autoConvertEnabled?: boolean;
  savingsAccountsOpened?: Partial<Record<CurrencyCode, boolean>>;
  savingsInterestEarnedLifetime?: number;
}

/**
 * Get personal balance in a specific currency.
 * Pre-forex: returns `cashOnHand` (ignores currencyCode since there is only one pool).
 * Post-forex: returns `currencyBalances.personal[currencyCode]` or 0.
 */
export function getPersonalBalance(
  character: PersonalWealthHolder,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): number {
  if (forexEnabled && character.currencyBalances) {
    return character.currencyBalances.personal[currencyCode] ?? 0;
  }
  return character.cashOnHand ?? 0;
}

/**
 * Liquid cash only; use `getTotalPersonalWealth` for liquid + savings.
 */
export function getSavingsBalance(
  character: PersonalWealthHolder,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): number {
  if (forexEnabled && character.currencyBalances) {
    return character.currencyBalances.savings?.[currencyCode] ?? 0;
  }
  const home = getHomeCurrency(character);
  if (currencyCode !== home) return 0;
  return character.savingsOnHand ?? 0;
}

export function isSavingsAccountOpened(
  character: PersonalWealthHolder,
  currencyCode: CurrencyCode
): boolean {
  return character.savingsAccountsOpened?.[currencyCode] === true;
}

/**
 * Get total personal wealth across all currencies.
 * Pre-forex: returns `cashOnHand` + `savingsOnHand`.
 * Post-forex with exchangeRates: converts all balances to USD-equivalent using rates.
 * Post-forex without exchangeRates: returns home currency balance only.
 */
export function getTotalPersonalWealth(
  character: PersonalWealthHolder,
  forexEnabled: boolean,
  exchangeRates?: Partial<Record<CurrencyCode, number>>,
  preset?: string
): number {
  if (forexEnabled && character.currencyBalances) {
    const personal = character.currencyBalances.personal ?? {};
    const savings = character.currencyBalances.savings ?? {};
    const codes = new Set([...Object.keys(personal), ...Object.keys(savings)]) as Set<CurrencyCode>;
    const combined: Partial<Record<CurrencyCode, number>> = {};
    for (const code of codes) {
      combined[code] = (personal[code] ?? 0) + (savings[code] ?? 0);
    }
    if (exchangeRates) {
      const usdRate = exchangeRates.USD ?? 1;
      return Object.entries(combined).reduce((sum, [code, val]) => {
        const rate = exchangeRates[code as CurrencyCode] ?? usdRate;
        if (rate <= 0) return sum;
        return sum + (val ?? 0) / rate;
      }, 0);
    }
    const homeCurrency = getHomeCurrency(character, preset);
    return combined[homeCurrency] ?? 0;
  }
  return (character.cashOnHand ?? 0) + (character.savingsOnHand ?? 0);
}

/**
 * Liquid personal cash only (excludes high-yield savings). Used for wallet line items;
 * use `getTotalPersonalWealth` for net worth including savings.
 */
export function getTotalPersonalLiquidWealth(
  character: PersonalWealthHolder,
  forexEnabled: boolean,
  exchangeRates?: Partial<Record<CurrencyCode, number>>,
  preset?: string
): number {
  if (forexEnabled && character.currencyBalances) {
    const personal = character.currencyBalances.personal ?? {};
    if (exchangeRates) {
      const usdRate = exchangeRates.USD ?? 1;
      return Object.entries(personal).reduce((sum, [code, val]) => {
        const rate = exchangeRates[code as CurrencyCode] ?? usdRate;
        if (rate <= 0) return sum;
        return sum + (val ?? 0) / rate;
      }, 0);
    }
    const homeCurrency = getHomeCurrency(character, preset);
    return personal[homeCurrency] ?? 0;
  }
  return character.cashOnHand ?? 0;
}

/**
 * Savings only, converted when rates provided (same rules as total wealth).
 */
export function getTotalSavingsWealth(
  character: PersonalWealthHolder,
  forexEnabled: boolean,
  exchangeRates?: Partial<Record<CurrencyCode, number>>,
  preset?: string
): number {
  if (forexEnabled && character.currencyBalances) {
    const savings = character.currencyBalances.savings ?? {};
    if (exchangeRates) {
      const usdRate = exchangeRates.USD ?? 1;
      return Object.entries(savings).reduce((sum, [code, val]) => {
        const rate = exchangeRates[code as CurrencyCode] ?? usdRate;
        if (rate <= 0) return sum;
        return sum + (val ?? 0) / rate;
      }, 0);
    }
    const homeCurrency = getHomeCurrency(character, preset);
    return savings[homeCurrency] ?? 0;
  }
  return character.savingsOnHand ?? 0;
}

/**
 * Lifetime interest credited to savings for one currency (from ledger accrual counters).
 */
export function getLifetimeInterestEarnedInCurrency(
  character: PersonalWealthHolder,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): number {
  if (forexEnabled && character.currencyBalances?.interestEarned) {
    return character.currencyBalances.interestEarned[currencyCode] ?? 0;
  }
  if (!forexEnabled && currencyCode === getHomeCurrency(character)) {
    return character.savingsInterestEarnedLifetime ?? 0;
  }
  return 0;
}

/**
 * Get the home currency for a character based on their countryId.
 * Preset-aware: a 2027-default run resolves euro members to EUR;
 * an omitted preset keeps the legacy era-blind map behavior.
 */
export function getHomeCurrency(character: PersonalWealthHolder, preset?: string): CurrencyCode {
  if (preset !== undefined) {
    return getSeedCurrencyCode(character.countryId as CountryId, preset);
  }
  return (COUNTRY_CURRENCY_MAP[character.countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
    "USD") as CurrencyCode;
}

/** Build $inc update for personal balance in a specific currency. */
export function buildPersonalBalanceInc(
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): Record<string, number> {
  if (forexEnabled) {
    return { [`currencyBalances.personal.${currencyCode}`]: amount };
  }
  return { cashOnHand: amount };
}

/** Increment savings only (e.g. interest accrual). */
export function buildSavingsBalanceInc(
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): Record<string, number> {
  if (forexEnabled) {
    return { [`currencyBalances.savings.${currencyCode}`]: amount };
  }
  return { savingsOnHand: amount };
}

/** Move funds from liquid personal to savings (deposit). */
export function buildTransferToSavingsInc(
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): Record<string, number> {
  if (forexEnabled) {
    return {
      [`currencyBalances.personal.${currencyCode}`]: -amount,
      [`currencyBalances.savings.${currencyCode}`]: amount,
    };
  }
  return { cashOnHand: -amount, savingsOnHand: amount };
}

/** Move funds from savings to liquid personal (withdrawal). */
export function buildTransferFromSavingsInc(
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): Record<string, number> {
  if (forexEnabled) {
    return {
      [`currencyBalances.personal.${currencyCode}`]: amount,
      [`currencyBalances.savings.${currencyCode}`]: -amount,
    };
  }
  return { cashOnHand: amount, savingsOnHand: -amount };
}

export function buildSetSavingsAccountOpened(
  currencyCode: CurrencyCode,
  opened: boolean
): Record<string, boolean> {
  return { [`savingsAccountsOpened.${currencyCode}`]: opened };
}

/** Build $set update for personal balance in a specific currency. */
export function buildPersonalBalanceSet(
  amount: number,
  currencyCode: CurrencyCode,
  forexEnabled: boolean
): Record<string, number> {
  if (forexEnabled) {
    return { [`currencyBalances.personal.${currencyCode}`]: amount };
  }
  return { cashOnHand: amount };
}
