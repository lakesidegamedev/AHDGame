import type { MetricPresetBundle } from "@/lib/seeds/metricPresets";
import { zaStateMetrics2027 } from "./zaStateMetrics2027";

/**
 * South Africa 2027 metric presets derived from `zaStateMetrics2027`.
 * Covers economic, education, health, infrastructure, safety, environment,
 * social, governance, population, and media indicators per macro-region.
 */
export const zaMetricPresets2027: MetricPresetBundle = Object.fromEntries(
  zaStateMetrics2027.map((m) => [
    String(m._id),
    {
      "governance.debtToGdp": m.governance.debtToGdp.value,
      "governance.budgetBalance": m.governance.budgetBalance.value,
      "governance.governmentTransparency": m.governance.governmentTransparency.value,
      "governance.publicTrust": m.governance.publicTrust.value,
      "economic.gdpGrowth": m.economic.gdpGrowth.value,
      "economic.unemploymentRate": m.economic.unemploymentRate.value,
      "economic.povertyRate": m.economic.povertyRate.value,
      "economic.laborParticipation": m.economic.laborParticipation.value,
      "economic.rdIntensity": m.economic.rdIntensity.value,
      "economic.exportDependency": m.economic.exportDependency.value,
      "economic.manufacturingCompetitiveness": m.economic.manufacturingCompetitiveness.value,
      "education.literacyRate": m.education.literacyRate.value,
      "education.workforceSkill": m.education.workforceSkill.value,
      "healthcare.lifeExpectancy": m.healthcare.lifeExpectancy.value,
      "healthcare.physicianRate": m.healthcare.physicianRate.value,
      "infrastructure.powerGridReliability": m.infrastructure.powerGridReliability.value,
      "infrastructure.broadbandAccess": m.infrastructure.broadbandAccess.value,
      "publicSafety.violentCrimeRate": m.publicSafety.violentCrimeRate.value,
      "environment.renewableEnergy": m.environment.renewableEnergy.value,
      "environment.airQuality": m.environment.airQuality.value,
      "social.incomeInequality": m.social.incomeInequality.value,
      "population.urbanizationRate": m.population.urbanizationRate.value,
      "mediaInformation.pressFreedom": m.mediaInformation.pressFreedom.value,
    },
  ])
);
