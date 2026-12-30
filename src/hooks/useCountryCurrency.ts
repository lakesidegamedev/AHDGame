"use client";

import { useCallback } from "react";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";

/**
 * Preset-aware currency symbol for a country's current home currency.
 * A euro-adopted world renders EUR (€) for Italy, not the legacy ITL (₤).
 */
export function useCountryCurrencyPrefix(): (
  countryIdOrCurrencyCode?: string,
  explicitCurrencyCode?: string
) => string {
  const preset = useWorldPreset();
  return useCallback(
    (countryIdOrCurrencyCode?: string, explicitCurrencyCode?: string) =>
      getCurrencyPrefix(countryIdOrCurrencyCode, explicitCurrencyCode, preset),
    [preset]
  );
}
