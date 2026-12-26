/**
 * China region metrics for the 1999 world: anchored on 2019 regional structure
 * with sourced 1999 national changes (pre-WTO accession, SOE xiagang layoffs,
 * 1998 housing-privatization start, low urban share and debt).
 */
import { projectMetricOverlay } from "@/lib/seeds/rules/projectMetricOverlay";
import { cnMetricPresets2019, type MetricPresetBundle } from "./cnMetricPresets";

export const CN_METRIC_PRESETS_1999_SOURCES = [
  "IMF WEO Oct 2026: China general govt gross debt 21.6% of GDP (1999; social security mostly excluded)",
  "World Bank WDI / UN WPP 1999: urban 34.8%, median age 28.4 (pop 1.253B)",
  "Barro-Lee 2013 v2.2 (2000, pop 25+): avg schooling 7.0 yrs, tertiary 4.3%, no schooling 13.5%",
  "World Bank WDI / UN IGME 1999: infant mortality 31.9 per 1,000 live births",
  "UNODC/IndexMundi 2000 proxy: homicide rate 2.08 per 100k",
  "WHO/WDI 2000 proxy: health expenditure 4.45% of GDP; 1999 beds 25.2/10k, physicians 12.4/10k",
  "WPB 2000: sentenced prison population 111 per 100k (excludes administrative detention)",
] as const;

export const cnMetricPresets1999: MetricPresetBundle = projectMetricOverlay(cnMetricPresets2019, {
  set: { "governance.debtToGdp": 21.6 },
  scale: {
    "economic.rdIntensity": 0.32,
    "economic.propertyValueIndex": 0.38,
    "economic.commercialValueIndex": 0.42,
    "economic.exportDependency": 0.65,
    "education.universityEnrollment": 0.22,
  },
  shift: {
    "economic.matchingFriction": 1.8,
    "economic.productivityGrowth": 1.2,
    "economic.manufacturingCompetitiveness": -28,
    "economic.regulatoryBurden": 15,
    "economic.economicFreedom": -12,
    "education.highSchoolGradRate": -24,
    "education.academicPressure": -6,
    "healthcare.uninsuredRate": 18,
    "healthcare.affordabilityIndex": -12,
    "healthcare.mentalHealthAccess": -22,
    "healthcare.socialCareQuality": -15,
    "healthcare.elderCareQuality": -10,
    "infrastructure.transportEfficiency": -42,
    "environment.naturalDisasterPreparedness": -24,
    "environment.nuclearSafety": -12,
    "environment.energyTransitionProgress": -38,
    "social.childPoverty": 20,
    "social.housingAffordability": -30,
    "social.workLifeBalance": 6,
    "social.genderEquality": 3,
    "governance.roboticsAdoption": -56,
    "governance.nationalPride": -6,
    "governance.civilLiberties": -3,
    "governance.militaryReadiness": -15,
    "population.demographicDecline": -24,
    "mediaInformation.stateMediaControl": 2,
  },
  regionShift: {
    DB: { "economic.manufacturingCompetitiveness": 10, "economic.matchingFriction": 1.5 },
    HN: { "economic.economicFreedom": 6, "economic.exportDependency": 6 },
    HD: { "economic.propertyValueIndex": -12, "economic.rdIntensity": -0.2 },
    XB: { "social.childPoverty": 5, "education.highSchoolGradRate": -5 },
  },
});
