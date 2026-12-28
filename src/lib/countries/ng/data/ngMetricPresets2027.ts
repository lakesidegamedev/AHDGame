/**
 * 2027 Nigeria authored metric-preset overlay (continuity calibration).
 *
 * Projects post-2019 structural shifts forward to January 2027: public debt
 * aligned with `NATIONAL_FIGURES_2027.NG.grossDebt` (32.8%), modest gains in
 * schooling/R&D/energy transition, and gradual urbanization. Keeps every zone
 * distinct from `ngMetricPresets2019`.
 */

import { ngMetricPresets2019, type MetricPresetBundle } from "./ngMetricPresets";

const NATIONAL_DELTAS_2027: Record<string, number> = {
  "economic.rdIntensity": 0.05,
  "economic.productivityGrowth": 0.4,
  "economic.manufacturingCompetitiveness": 3,
  "education.highSchoolGradRate": 4,
  "education.universityEnrollment": 2,
  "infrastructure.transportEfficiency": 3,
  "environment.energyTransitionProgress": 5,
  "governance.debtToGdp": -5.2, // 38 -> 32.8 matching NATIONAL_FIGURES_2027.NG.grossDebt
  "governance.roboticsAdoption": 4,
  "social.housingSupplyGrowth": 0.5,
  "population.demographicDecline": 2,
};

export const ngMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  Object.entries(ngMetricPresets2019).map(([region, metrics]) => {
    const next: Record<string, number> = { ...metrics };
    for (const [key, delta] of Object.entries(NATIONAL_DELTAS_2027)) {
      if (key in next) {
        next[key] = Math.round((next[key] + delta) * 100) / 100;
      }
    }
    return [region, next];
  })
);
