import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * India 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `IN_NATIONAL_BUDGET_2027` (82% of GDP).
 */
export const inMetricPresets2027: MetricPresetBundle = {
  IN_NOR: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 6.4,
    "economic.unemploymentRate": 7.6,
  },
  IN_WES: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 7.1,
    "economic.unemploymentRate": 5.8,
  },
  IN_SOU: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 7.3,
    "economic.unemploymentRate": 5.2,
  },
  IN_EAS: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 5.8,
    "economic.unemploymentRate": 8.4,
  },
  IN_CEN: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 6.2,
    "economic.unemploymentRate": 7.0,
  },
  IN_NE: {
    "governance.debtToGdp": 82,
    "economic.gdpGrowth": 6.0,
    "economic.unemploymentRate": 7.8,
  },
};
