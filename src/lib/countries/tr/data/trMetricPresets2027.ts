/**
 * 2027 Turkey authored metric-preset overlay (continuity calibration).
 *
 * Projects post-2023 structural shifts forward to January 2027: public debt
 * aligned with `NATIONAL_FIGURES_2027.TR.grossDebt` (22.6%), modest gains in
 * R&D, broadband, renewables, and median age. Keeps every region distinct from
 * `trMetricPresetsModern` (2019/2023).
 */

import { trMetricPresetsModern } from "./trMetricPresetsModern";
import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";

const NATIONAL_DELTAS_2027: Record<string, number> = {
  "economic.rdIntensity": 0.2,
  "economic.gdpGrowth": -0.9, // 4.5 -> 3.6 matching NATIONAL_FIGURES_2027.TR.realGrowth
  "economic.productivityGrowth": 0.2,
  "economic.exportDependency": 2,
  "education.highSchoolGradRate": 3,
  "education.universityEnrollment": 2,
  "healthcare.mentalHealthAccess": 2,
  "infrastructure.broadbandAccess": 4,
  "infrastructure.transportEfficiency": 3,
  "environment.renewableEnergy": 5,
  "environment.energyTransitionProgress": 6,
  "environment.naturalDisasterPreparedness": 4,
  "governance.debtToGdp": -7.4, // 30 -> 22.6 matching NATIONAL_FIGURES_2027.TR.grossDebt
  "governance.roboticsAdoption": 5,
  "social.childPoverty": -2,
  "population.demographicDecline": 3,
};

export const trMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  Object.entries(trMetricPresetsModern).map(([region, metrics]) => {
    const next: Record<string, number> = { ...metrics };
    for (const [key, delta] of Object.entries(NATIONAL_DELTAS_2027)) {
      if (key in next) {
        next[key] = Math.round((next[key] + delta) * 100) / 100;
      }
    }
    return [region, next];
  })
);
