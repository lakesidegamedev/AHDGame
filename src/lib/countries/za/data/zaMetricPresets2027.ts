import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * South Africa 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `ZA_NATIONAL_BUDGET_2027` (74% of GDP).
 */
export const zaMetricPresets2027: MetricPresetBundle = {
  ZA_GAU: {
    "governance.debtToGdp": 74,
    "economic.gdpGrowth": 2.0,
    "economic.unemploymentRate": 29.0,
  },
  ZA_WCP: {
    "governance.debtToGdp": 74,
    "economic.gdpGrowth": 2.4,
    "economic.unemploymentRate": 21.0,
  },
  ZA_KZN: {
    "governance.debtToGdp": 74,
    "economic.gdpGrowth": 1.6,
    "economic.unemploymentRate": 33.5,
  },
  ZA_ECP: {
    "governance.debtToGdp": 74,
    "economic.gdpGrowth": 1.2,
    "economic.unemploymentRate": 38.0,
  },
  ZA_NOR: {
    "governance.debtToGdp": 74,
    "economic.gdpGrowth": 1.5,
    "economic.unemploymentRate": 33.0,
  },
};
