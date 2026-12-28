/**
 * 2027 Turkey authored metric-preset overlay (continuity calibration).
 *
 * Projects post-2023 structural shifts forward to January 2027: public debt
 * aligned with `NATIONAL_FIGURES_2027.TR.grossDebt` (22.6%), modest gains in
 * R&D, broadband, renewables, and median age, PLUS distinct regional tilts
 * across all eight Turkish macro-regions (`TR_IST`..`TR_CEN`) so regions do
 * not share flat copy-paste figures. Keeps the six `TR_MODERN_OBSERVED_METRICS`
 * fields intact for `trMetricPresetsModern.test.ts`.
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

const REGIONAL_TILTS_2027: Record<string, Record<string, number>> = {
  TR_IST: {
    "economic.medianIncome": 195_000,
    "economic.povertyRate": 11,
    "economic.costOfLiving": 124,
    "economic.gdpGrowth": 4.2,
    "economic.smallBusinessFormation": 8.0,
    "economic.rdIntensity": 2.2,
    "economic.exportDependency": 42,
    "economic.manufacturingCompetitiveness": 78,
    "education.highSchoolGradRate": 75,
    "education.workforceSkill": 74,
    "infrastructure.broadbandAccess": 94,
    "infrastructure.publicTransit": 78,
    "infrastructure.roadCondition": 76,
    "environment.airQuality": 44,
    "population.populationGrowth": 1.1,
    "population.migrationRate": 2.0,
  },
  TR_ANK: {
    "economic.medianIncome": 176_000,
    "economic.povertyRate": 12,
    "economic.costOfLiving": 112,
    "economic.gdpGrowth": 3.8,
    "economic.rdIntensity": 2.6,
    "economic.exportDependency": 28,
    "economic.manufacturingCompetitiveness": 72,
    "education.highSchoolGradRate": 79,
    "education.workforceSkill": 78,
    "infrastructure.broadbandAccess": 93,
    "infrastructure.publicTransit": 72,
    "infrastructure.roadCondition": 78,
    "population.populationGrowth": 0.9,
    "population.migrationRate": 1.4,
  },
  TR_IZM: {
    "economic.medianIncome": 158_000,
    "economic.povertyRate": 14,
    "economic.costOfLiving": 106,
    "economic.gdpGrowth": 3.9,
    "economic.smallBusinessFormation": 7.2,
    "economic.rdIntensity": 1.7,
    "economic.exportDependency": 38,
    "economic.manufacturingCompetitiveness": 74,
    "education.highSchoolGradRate": 73,
    "education.workforceSkill": 71,
    "infrastructure.broadbandAccess": 91,
    "infrastructure.roadCondition": 74,
    "environment.renewableEnergy": 54,
    "population.populationGrowth": 0.7,
    "population.migrationRate": 1.1,
  },
  TR_MED: {
    "economic.medianIncome": 136_000,
    "economic.povertyRate": 19,
    "economic.costOfLiving": 102,
    "economic.gdpGrowth": 3.7,
    "economic.smallBusinessFormation": 6.4,
    "economic.exportDependency": 31,
    "economic.manufacturingCompetitiveness": 62,
    "infrastructure.broadbandAccess": 88,
    "environment.renewableEnergy": 52,
    "environment.airQuality": 58,
    "population.populationGrowth": 0.8,
    "population.migrationRate": 0.9,
  },
  TR_BLA: {
    "economic.medianIncome": 118_000,
    "economic.povertyRate": 21,
    "economic.costOfLiving": 92,
    "economic.gdpGrowth": 2.9,
    "economic.rdIntensity": 1.0,
    "economic.exportDependency": 24,
    "economic.manufacturingCompetitiveness": 58,
    "education.highSchoolGradRate": 66,
    "infrastructure.roadCondition": 64,
    "infrastructure.broadbandAccess": 84,
    "environment.renewableEnergy": 60,
    "environment.airQuality": 68,
    "population.populationGrowth": 0.1,
    "population.migrationRate": -0.8,
  },
  TR_ESA: {
    "economic.medianIncome": 92_000,
    "economic.povertyRate": 30,
    "economic.costOfLiving": 84,
    "economic.gdpGrowth": 2.8,
    "economic.smallBusinessFormation": 4.2,
    "economic.rdIntensity": 0.75,
    "economic.exportDependency": 16,
    "economic.manufacturingCompetitiveness": 48,
    "education.highSchoolGradRate": 58,
    "education.workforceSkill": 54,
    "infrastructure.roadCondition": 58,
    "infrastructure.broadbandAccess": 79,
    "infrastructure.infrastructureInvestmentGap": 38,
    "environment.airQuality": 62,
    "population.populationGrowth": 0.3,
    "population.migrationRate": -1.4,
  },
  TR_SEA: {
    "economic.medianIncome": 88_000,
    "economic.povertyRate": 33,
    "economic.costOfLiving": 82,
    "economic.gdpGrowth": 3.4,
    "economic.smallBusinessFormation": 4.8,
    "economic.rdIntensity": 0.7,
    "economic.exportDependency": 22,
    "economic.manufacturingCompetitiveness": 54,
    "education.highSchoolGradRate": 55,
    "education.workforceSkill": 52,
    "infrastructure.roadCondition": 56,
    "infrastructure.broadbandAccess": 78,
    "infrastructure.infrastructureInvestmentGap": 40,
    "environment.renewableEnergy": 55,
    "population.populationGrowth": 1.3,
    "population.migrationRate": -0.9,
  },
  TR_CEN: {
    "economic.medianIncome": 122_000,
    "economic.povertyRate": 20,
    "economic.costOfLiving": 90,
    "economic.gdpGrowth": 3.3,
    "economic.rdIntensity": 1.15,
    "economic.exportDependency": 26,
    "economic.manufacturingCompetitiveness": 64,
    "education.highSchoolGradRate": 67,
    "infrastructure.roadCondition": 68,
    "infrastructure.broadbandAccess": 85,
    "environment.airQuality": 56,
    "population.populationGrowth": 0.3,
    "population.migrationRate": -0.4,
  },
};

export const trMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  Object.entries(trMetricPresetsModern).map(([region, metrics]) => {
    const next: Record<string, number> = { ...metrics };
    for (const [key, delta] of Object.entries(NATIONAL_DELTAS_2027)) {
      if (key in next) {
        next[key] = Math.round((next[key] + delta) * 100) / 100;
      }
    }
    const tilts = REGIONAL_TILTS_2027[region];
    if (tilts) {
      for (const [key, value] of Object.entries(tilts)) {
        next[key] = value;
      }
    }
    return [region, next];
  })
);
