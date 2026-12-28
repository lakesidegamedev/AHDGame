import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

/**
 * South Korea 2027 metric presets (continuity calibration).
 * Debt ratio aligned to `KR_NATIONAL_BUDGET_2027` (54% of GDP).
 */
export const krMetricPresets2027: MetricPresetBundle = {
  KR_SEO: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 2.3,
    "economic.unemploymentRate": 2.9,
  },
  KR_GYE: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 2.5,
    "economic.unemploymentRate": 2.8,
  },
  KR_BUS: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 1.9,
    "economic.unemploymentRate": 3.2,
  },
  KR_JEO: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 1.8,
    "economic.unemploymentRate": 3.3,
  },
  KR_CHU: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 2.4,
    "economic.unemploymentRate": 2.7,
  },
  KR_GAN: {
    "governance.debtToGdp": 54,
    "economic.gdpGrowth": 1.6,
    "economic.unemploymentRate": 3.4,
  },
};
