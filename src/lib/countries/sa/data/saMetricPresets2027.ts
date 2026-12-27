import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Saudi Arabia 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `SA_NATIONAL_BUDGET_2027` (30% of GDP).
 */
export const saMetricPresets2027: MetricPresetBundle = {
  SA_RIY: {
    "governance.debtToGdp": 30,
    "economic.gdpGrowth": 3.5,
    "economic.unemploymentRate": 4.2,
  },
  SA_MEK: {
    "governance.debtToGdp": 30,
    "economic.gdpGrowth": 3.0,
    "economic.unemploymentRate": 5.0,
  },
  SA_EAS: {
    "governance.debtToGdp": 30,
    "economic.gdpGrowth": 3.4,
    "economic.unemploymentRate": 4.0,
  },
  SA_MAD: {
    "governance.debtToGdp": 30,
    "economic.gdpGrowth": 2.7,
    "economic.unemploymentRate": 5.4,
  },
  SA_NOR: {
    "governance.debtToGdp": 30,
    "economic.gdpGrowth": 2.4,
    "economic.unemploymentRate": 6.0,
  },
};
