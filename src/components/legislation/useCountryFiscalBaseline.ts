"use client";

import { useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CountryFiscalBaseline } from "@/lib/legislature/rules/fiscalImpactPreview";
import { fetchJson } from "@/lib/observability/fetchJson";
import { budgetApiUrl } from "@/lib/urls";

interface FederalBudgetPreviewResponse {
  budget?: {
    gdp?: number;
    gdpSmoothed?: number;
    revenue?: { total?: number };
    spending?: { total?: number };
    debt?: { principal?: number; ceiling?: number };
  };
  liveGdpUnits?: number;
}

/**
 * Loads the live national budget baseline once for bill proposal modals so the
 * Live Fiscal Impact Preview can project surplus/deficit and debt-ceiling shifts.
 */
export function useCountryFiscalBaseline(
  countryId: CountryId,
  enabled = true
): CountryFiscalBaseline | null {
  const [baseline, setBaseline] = useState<CountryFiscalBaseline | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetchJson<FederalBudgetPreviewResponse>(budgetApiUrl(countryId), {
      feature: "fiscal-impact-preview-baseline",
      signal: controller.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (controller.signal.aborted || !data?.budget) return;
        const b = data.budget;
        const gdp =
          typeof b.gdpSmoothed === "number" && b.gdpSmoothed > 0
            ? b.gdpSmoothed
            : typeof data.liveGdpUnits === "number" && data.liveGdpUnits > 0
              ? data.liveGdpUnits
              : (b.gdp ?? 0);
        setBaseline({
          gdp,
          annualRevenue: b.revenue?.total ?? 0,
          annualSpending: b.spending?.total ?? 0,
          debtPrincipal: b.debt?.principal ?? 0,
          debtCeiling: b.debt?.ceiling ?? 0,
        });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && error instanceof Error) {
          setBaseline(null);
        }
      });
    return () => controller.abort();
  }, [countryId, enabled]);

  return baseline;
}
