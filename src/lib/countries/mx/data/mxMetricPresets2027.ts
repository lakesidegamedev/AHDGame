import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Mexico 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `MX_NATIONAL_BUDGET_2027` (51% of GDP).
 */
export const mxMetricPresets2027: MetricPresetBundle = {
  MX_CEN: {
    "governance.debtToGdp": 51,
    "economic.gdpGrowth": 2.2,
    "economic.unemploymentRate": 2.9,
  },
  MX_NOR: {
    "governance.debtToGdp": 51,
    "economic.gdpGrowth": 3.0,
    "economic.unemploymentRate": 2.5,
  },
  MX_OCC: {
    "governance.debtToGdp": 51,
    "economic.gdpGrowth": 2.3,
    "economic.unemploymentRate": 2.8,
  },
  MX_SUR: {
    "governance.debtToGdp": 51,
    "economic.gdpGrowth": 1.5,
    "economic.unemploymentRate": 3.5,
  },
  MX_PEN: {
    "governance.debtToGdp": 51,
    "economic.gdpGrowth": 2.0,
    "economic.unemploymentRate": 3.1,
  },
};
