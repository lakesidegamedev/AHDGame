/**
 * 2027 Brazil authored metric-preset overlay (continuity calibration).
 *
 * Projects post-2019 structural shifts forward to January 2027: higher public
 * debt (consistent with `NATIONAL_FIGURES_2027.BR.grossDebt`), expanded
 * renewable build-out, modest gains in schooling/R&D, and an older demographic
 * profile. Keeps every region distinct from `brMetricPresets2019`.
 */

import { brMetricPresets2019, type MetricPresetBundle } from "./brMetricPresets";

const NATIONAL_DELTAS_2027: Record<string, number> = {
  "economic.rdIntensity": 0.15,
  "economic.productivityGrowth": 0.2,
  "economic.exportDependency": 2,
  "education.highSchoolGradRate": 4,
  "education.universityEnrollment": 3,
  "healthcare.mentalHealthAccess": 3,
  "infrastructure.transportEfficiency": 3,
  "environment.energyTransitionProgress": 8,
  "environment.naturalDisasterPreparedness": 3,
  "governance.debtToGdp": 25.3, // 74 -> 99.3 matching NATIONAL_FIGURES_2027.BR.grossDebt
  "governance.roboticsAdoption": 6,
  "social.childPoverty": -3,
  "population.demographicDecline": 6,
};

export const brMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  Object.entries(brMetricPresets2019).map(([region, metrics]) => {
    const next: Record<string, number> = { ...metrics };
    for (const [key, delta] of Object.entries(NATIONAL_DELTAS_2027)) {
      if (key in next) {
        next[key] = Math.round((next[key] + delta) * 100) / 100;
      }
    }
    return [region, next];
  })
);
