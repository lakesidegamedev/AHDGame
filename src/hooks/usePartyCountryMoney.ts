"use client";

import { useCallback } from "react";
import { useWorldPreset } from "@/hooks/useWorldPreset";
import { formatPartyCountryMoney } from "@/lib/utils/formattersCore";

/**
 * Preset-aware formatter for party / politician / statute amounts in a
 * country's home currency.
 */
export function usePartyCountryMoney(): (amount: number, countryId: string) => string {
  const preset = useWorldPreset();
  return useCallback(
    (amount: number, countryId: string) => formatPartyCountryMoney(amount, countryId, preset),
    [preset]
  );
}
