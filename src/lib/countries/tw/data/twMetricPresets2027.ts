import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Taiwan 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `TW_NATIONAL_BUDGET_2027` (31% of GDP).
 */
export const twMetricPresets2027: MetricPresetBundle = {
  TW_NOR: {
    "governance.debtToGdp": 31,
    "economic.gdpGrowth": 3.5,
    "economic.unemploymentRate": 3.1,
  },
  TW_CEN: {
    "governance.debtToGdp": 31,
    "economic.gdpGrowth": 2.9,
    "economic.unemploymentRate": 3.4,
  },
  TW_SOU: {
    "governance.debtToGdp": 31,
    "economic.gdpGrowth": 2.8,
    "economic.unemploymentRate": 3.5,
  },
  TW_EAS: {
    "governance.debtToGdp": 31,
    "economic.gdpGrowth": 2.1,
    "economic.unemploymentRate": 3.8,
  },
  TW_OFF: {
    "governance.debtToGdp": 31,
    "economic.gdpGrowth": 2.0,
    "economic.unemploymentRate": 3.7,
  },
};
