/**
 * UK region metrics for the 1999 world: anchored on 2019 regional structure
 * with sourced 1999 national changes (early New Labour term, budget surplus,
 * debt 40.5% GDP, pre-NHS-expansion waits, lower house-price-to-income ratios).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { ukMetricPresets2019, type MetricPresetBundle } from "./ukMetricPresets";

export const UK_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: UK general govt gross debt 40.5% of GDP (1999; budget surplus +0.77%)",
  "World Bank WDI / UN WPP 1999: median age 36.4, urban 79.6%, pop 58.7M",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 9.86 yrs, tertiary 23.3%, secondary 41.9%",
  "World Bank WDI / UN IGME 1999: infant mortality 5.6 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 1.4 per 100k",
  "WHO/WDI 2000 proxy: health expenditure 7.15% of GDP; 1999 beds 42/10k, physicians 19.1/10k",
  "WPB 2000 (England & Wales): incarceration 124 per 100k",
] as const;

export const ukMetricPresets1999: MetricPresetBundle = projectMetricOverlay(ukMetricPresets2019, {
  set: { "governance.debtToGdp": 40.5 },
  scale: {
    "economic.propertyValueIndex": 0.52,
    "economic.commercialValueIndex": 0.62,
    "social.housingAffordability": 0.62,
  },
  shift: {
    "economic.laborParticipation": -2,
    "economic.matchingFriction": 1.6,
    "economic.productivityGrowth": 1.2,
    "economic.manufacturingCompetitiveness": 5,
    "economic.regulatoryBurden": -4,
    "economic.economicFreedom": -3,
    "education.highSchoolGradRate": -8,
    "education.gcseAttainment": -8,
    "education.universityEnrollment": -14,
    "healthcare.nhsWaitingTime": 4,
    "healthcare.mentalHealthAccess": -14,
    "healthcare.socialCareQuality": -6,
    "healthcare.elderCareQuality": -5,
    "infrastructure.transportEfficiency": -5,
    "publicSafety.antiSocialBehaviourRate": 2,
    "environment.naturalDisasterPreparedness": -8,
    "environment.energyTransitionProgress": -30,
    "social.childPoverty": 6,
    "social.foreignWorkerIntegration": -10,
    "social.genderEquality": -12,
    "social.housingSupplyGrowth": 0.4,
    "governance.devolutionSatisfaction": 6,
    "governance.roboticsAdoption": -24,
    "governance.militaryReadiness": 10,
    "population.demographicDecline": -8,
    "mediaInformation.bbcTrust": 12,
  },
  regionShift: {
    LON: { "economic.propertyValueIndex": -10, "social.housingAffordability": -1.2 },
    SCO: { "governance.devolutionSatisfaction": 8 },
    WAL: { "governance.devolutionSatisfaction": 5 },
    NIR: { "governance.devolutionSatisfaction": 4, "publicSafety.antiSocialBehaviourRate": 2 },
  },
});
