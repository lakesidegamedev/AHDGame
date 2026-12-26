/**
 * Nigeria region metrics for the 1999 world: anchored on 2019 regional
 * structure with sourced 1999 national changes (Fourth Republic transition,
 * pre-Paris-Club debt at 46.1% GDP, pre-GSM telecoms and pre-2004 reforms).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { ngMetricPresets2019, type MetricPresetBundle } from "./ngMetricPresets";

export const NG_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: Nigeria general govt gross debt 46.1% of GDP (1999; pre-Paris-Club relief)",
  "World Bank WDI / UN WPP 1999 modelled: pop 123.0M, median age 16.8, urban 42.4%",
  "UIS/WDI nearest attainment (no Barro-Lee): 2003 adult literacy 54.8%, 2006 primary+ 59.5%",
  "World Bank WDI / UN IGME 1999: infant mortality 97.7 per 1,000 live births",
  "WHO/WDI 2000 proxy: health expenditure 3.2% of GDP, physicians 2.7/10k (homicide/beds unavailable)",
  "WPB 2000: incarceration 36 per 100k",
] as const;

export const ngMetricPresets1999: MetricPresetBundle = projectMetricOverlay(ngMetricPresets2019, {
  set: { "governance.debtToGdp": 46.1 },
  scale: {
    "economic.propertyValueIndex": 0.65,
    "economic.commercialValueIndex": 0.68,
    "economic.exportDependency": 1.2,
  },
  shift: {
    "economic.laborParticipation": -3,
    "economic.matchingFriction": 1.5,
    "economic.productivityGrowth": -1.2,
    "economic.ruralRevitalization": -6,
    "economic.foodSecurity": -6,
    "economic.manufacturingCompetitiveness": -4,
    "economic.regulatoryBurden": 6,
    "economic.economicFreedom": -8,
    "education.highSchoolGradRate": -12,
    "education.universityEnrollment": -5,
    "healthcare.uninsuredRate": 14,
    "healthcare.affordabilityIndex": -8,
    "healthcare.mentalHealthAccess": -8,
    "healthcare.socialCareQuality": -8,
    "healthcare.elderCareQuality": -6,
    "infrastructure.transportEfficiency": -6,
    "environment.naturalDisasterPreparedness": -8,
    "environment.energyTransitionProgress": -10,
    "social.childPoverty": 10,
    "social.housingAffordability": -6,
    "social.genderEquality": -8,
    "governance.devolutionSatisfaction": -8,
    "governance.roboticsAdoption": -10,
    "governance.civilLiberties": -10,
    "governance.militaryReadiness": 10,
    "population.demographicDecline": -8,
    "mediaInformation.stateMediaControl": 14,
  },
  regionShift: {
    SOUTH_WEST: { "economic.propertyValueIndex": -8, "infrastructure.transportEfficiency": -4 },
    SOUTH_SOUTH: { "economic.exportDependency": 6, "environment.energyTransitionProgress": -3 },
    NORTH_EAST: { "publicSafety.knifeCrimeRate": -1.5, "social.childPoverty": 4 },
  },
});
