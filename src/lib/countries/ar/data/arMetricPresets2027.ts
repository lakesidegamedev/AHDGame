import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Argentina 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `AR_NATIONAL_BUDGET_2027` (78% of GDP).
 */
export const arMetricPresets2027: MetricPresetBundle = {
  AR_BA: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 3.0,
    "economic.unemploymentRate": 7.4,
  },
  AR_COR: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 3.4,
    "economic.unemploymentRate": 6.8,
  },
  AR_SFE: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 3.3,
    "economic.unemploymentRate": 7.1,
  },
  AR_CUY: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 2.9,
    "economic.unemploymentRate": 6.2,
  },
  AR_NOA: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 3.6,
    "economic.unemploymentRate": 7.8,
  },
  AR_NEA: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 2.2,
    "economic.unemploymentRate": 8.4,
  },
  AR_PAT: {
    "governance.debtToGdp": 78,
    "economic.gdpGrowth": 5.2,
    "economic.unemploymentRate": 5.1,
  },
};
