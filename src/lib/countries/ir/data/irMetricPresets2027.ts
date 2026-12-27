import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Iran 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `IR_NATIONAL_BUDGET_2027` (36% of GDP).
 */
export const irMetricPresets2027: MetricPresetBundle = {
  IR_TEH: {
    "governance.debtToGdp": 36,
    "economic.gdpGrowth": 2.1,
    "economic.unemploymentRate": 8.4,
  },
  IR_KHU: {
    "governance.debtToGdp": 36,
    "economic.gdpGrowth": 2.0,
    "economic.unemploymentRate": 11.2,
  },
  IR_ISF: {
    "governance.debtToGdp": 36,
    "economic.gdpGrowth": 1.8,
    "economic.unemploymentRate": 9.2,
  },
  IR_KHO: {
    "governance.debtToGdp": 36,
    "economic.gdpGrowth": 1.5,
    "economic.unemploymentRate": 9.8,
  },
  IR_AZE: {
    "governance.debtToGdp": 36,
    "economic.gdpGrowth": 1.6,
    "economic.unemploymentRate": 10.0,
  },
};
