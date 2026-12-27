import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * Australia 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `AU_NATIONAL_BUDGET_2027` (49.5% of GDP).
 */
export const auMetricPresets2027: MetricPresetBundle = {
  AU_NSW: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.1,
    "economic.unemploymentRate": 4.2,
  },
  AU_VIC: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.2,
    "economic.unemploymentRate": 4.3,
  },
  AU_QLD: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.5,
    "economic.unemploymentRate": 4.1,
  },
  AU_WA: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.7,
    "economic.unemploymentRate": 3.7,
  },
  AU_SA: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 1.8,
    "economic.unemploymentRate": 4.4,
  },
  AU_TAS: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 1.5,
    "economic.unemploymentRate": 4.6,
  },
  AU_ACT: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.3,
    "economic.unemploymentRate": 3.4,
  },
  AU_NT: {
    "governance.debtToGdp": 49.5,
    "economic.gdpGrowth": 2.0,
    "economic.unemploymentRate": 4.5,
  },
};
