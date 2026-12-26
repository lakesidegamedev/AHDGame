/**
 * Japan region metrics for the 1999 world: anchored on 2019 regional structure
 * with sourced 1999 national changes (Lost Decade stagnation, post-1997 bank
 * crisis, rising debt to 113.5% GDP, pre-Fukushima nuclear, low renewables).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { jpMetricPresets2019, type MetricPresetBundle } from "./jpMetricPresets";

export const JP_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: Japan general govt gross debt 113.5% of GDP (1999)",
  "World Bank WDI / UN WPP 1999: median age 40.4, 16.9% aged 65+, urban 78.5%, pop 126.6M",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 10.73 yrs, tertiary 26.4%, secondary 51.9%",
  "World Bank WDI / UN IGME 1999: infant mortality 3.4 per 1,000 live births",
  "UNODC via WDI 1999: homicide rate 0.58 per 100k",
  "WHO/WDI 2000 proxy: health expenditure 7.03% of GDP, physicians 19.3/10k; 1999 beds 148/10k",
  "WPB 2000: incarceration 48 per 100k",
] as const;

export const jpMetricPresets1999: MetricPresetBundle = projectMetricOverlay(jpMetricPresets2019, {
  set: { "governance.debtToGdp": 113.5 },
  scale: {
    "economic.rdIntensity": 0.9,
    "economic.propertyValueIndex": 1.15,
    "economic.commercialValueIndex": 1.12,
    "economic.exportDependency": 0.72,
  },
  shift: {
    "economic.laborParticipation": -2,
    "economic.matchingFriction": 1.5,
    "economic.productivityGrowth": -0.2,
    "economic.manufacturingCompetitiveness": 4,
    "economic.regulatoryBurden": 8,
    "economic.economicFreedom": -6,
    "education.highSchoolGradRate": -2,
    "education.universityEnrollment": -12,
    "education.academicPressure": 8,
    "healthcare.mentalHealthAccess": -20,
    "healthcare.socialCareQuality": -12,
    "healthcare.elderCareQuality": -8,
    "infrastructure.transportEfficiency": -4,
    "environment.naturalDisasterPreparedness": -8,
    "environment.nuclearSafety": 8,
    "environment.energyTransitionProgress": -22,
    "social.childPoverty": -2,
    "social.housingAffordability": 10,
    "social.workLifeBalance": -8,
    "social.foreignWorkerIntegration": -12,
    "social.genderEquality": -18,
    "governance.roboticsAdoption": -18,
    "governance.nationalPride": 4,
    "governance.civilLiberties": -3,
    "population.demographicDecline": -10,
    "mediaInformation.stateMediaControl": 3,
  },
  regionShift: {
    KAN: { "economic.propertyValueIndex": 15, "social.housingAffordability": 4 },
    KNS: { "economic.propertyValueIndex": 10 },
    HOK: { "economic.matchingFriction": 1.2, "economic.propertyValueIndex": -6 },
  },
});
