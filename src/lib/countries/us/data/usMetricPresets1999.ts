/**
 * US region metrics for the 1999 world: anchored on 2019 regional structure
 * with sourced 1999 national changes (dot-com boom, federal budget surplus,
 * debt 58% GDP, pre-ACA uninsured higher, tough-on-crime peak incarceration).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { usMetricPresets2019, type MetricPresetBundle } from "./usMetricPresets";

export const US_METRIC_PRESETS_1999_SOURCES = [
  "Historical macro anchor: US general govt gross debt ~58.0% of GDP (1999, Clinton surplus era)",
  "World Bank WDI / UN IGME 1999: infant mortality 7.2 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 5.57 per 100k",
  "WHO/WDI 2000 proxy (series starts 2000): health expenditure 12.49% of GDP, physicians 26.0/10k",
  "WHO/WDI 1999: hospital beds 36.0 per 10k",
  "WPB 2000: incarceration 683 per 100k (1,937,482 prisoners)",
] as const;

export const usMetricPresets1999: MetricPresetBundle = projectMetricOverlay(usMetricPresets2019, {
  set: { "governance.debtToGdp": 58.0 },
  scale: {
    "economic.rdIntensity": 0.86,
    "economic.propertyValueIndex": 0.66,
    "economic.commercialValueIndex": 0.72,
    "economic.exportDependency": 0.78,
  },
  shift: {
    "economic.laborParticipation": 4.0,
    "economic.matchingFriction": -0.6,
    "economic.productivityGrowth": 1.2,
    "economic.manufacturingCompetitiveness": 8,
    "economic.economicFreedom": 2,
    "education.highSchoolGradRate": -7,
    "education.universityEnrollment": -10,
    "healthcare.uninsuredRate": 6.5,
    "healthcare.affordabilityIndex": 8,
    "healthcare.mentalHealthAccess": -14,
    "healthcare.socialCareQuality": -6,
    "healthcare.elderCareQuality": -5,
    "publicSafety.antiSocialBehaviourRate": 2,
    "publicSafety.firearmRights": -8,
    "environment.naturalDisasterPreparedness": -10,
    "environment.energyTransitionProgress": -24,
    "social.childPoverty": 2,
    "social.housingAffordability": -14,
    "social.roughSleeping": -0.6,
    "social.genderEquality": -10,
    "social.housingSupplyGrowth": 0.8,
    "governance.roboticsAdoption": -28,
    "governance.nationalPride": 14,
    "governance.civilLiberties": 4,
    "governance.militaryReadiness": 8,
    "governance.borderSecurity": -16,
    "population.demographicDecline": -10,
    "mediaInformation.stateMediaControl": -3,
  },
  regionShift: {
    CA: { "economic.propertyValueIndex": -12, "social.housingAffordability": -6 },
    NY: { "economic.propertyValueIndex": -8, "social.housingAffordability": -4 },
    TX: { "environment.energyTransitionProgress": -6 },
    MI: { "economic.manufacturingCompetitiveness": 6 },
    OH: { "economic.manufacturingCompetitiveness": 5 },
    WA: { "economic.rdIntensity": -0.2 },
  },
});
