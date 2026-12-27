"use client";

import { useCallback } from "react";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import { formatPartyCountryMoney } from "@/lib/utils/formattersCore";

/**
 * Preset-aware currency symbol for a country's current home currency.
 * A euro-adopted world renders EUR (€) for Italy, not the legacy ITL (₤).
 */
export function useCountryCurrencyPrefix(): (
  countryIdOrCurrencyCode?: string,
  explicitCurrencyCode?: string
) => string {
  const preset = useWorldFlags().preset;
  return useCallback(
    (countryIdOrCurrencyCode?: string, explicitCurrencyCode?: string) =>
      getCurrencyPrefix(countryIdOrCurrencyCode, explicitCurrencyCode, preset),
    [preset]
  );
}

/**
 * Preset-aware formatter for party / politician / statute amounts in a
 * country's home currency.
 */
export function usePartyCountryMoney(): (amount: number, countryId: string) => string {
  const preset = useWorldFlags().preset;
  return useCallback(
    (amount: number, countryId: string) => formatPartyCountryMoney(amount, countryId, preset),
    [preset]
  );
}
