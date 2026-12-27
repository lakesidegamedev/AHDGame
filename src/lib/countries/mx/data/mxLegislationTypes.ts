import type { LegislationType } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * Mexico (MX) 2027 legislation catalog.
 * Country-specific federal statutes covering ISR corporate tax, IVA, USMCA
 * trade tariffs, nearshoring corridors, Pemex/CFE energy sovereignty,
 * Pension para el Bienestar, IMSS-Bienestar, public education, National Guard,
 * and federal labor reform.
 */

function mxPositions(domainLabel: string): LegislationType["positions"] {
  return [
    {
      positionId: "deputies_chair",
      name: `Chair, Chamber of Deputies Committee on ${domainLabel}`,
      chamber: "chamberOfDeputies",
    },
    {
      positionId: "deputies_vice",
      name: `Vice-Chair, Chamber of Deputies Committee on ${domainLabel}`,
      chamber: "chamberOfDeputies",
    },
  ];
}

export const mxLegislationTypes: LegislationType[] = [
  {
    _id: "mx_corporate_tax",
    countryScope: "mx",
    name: "Impuesto sobre la Renta Empresarial",
    description: "Sets the federal corporate income tax rate on business profits",
    explanation:
      "Balances Mexico's nearshoring competitiveness against social-spending revenue requirements.",
    policyDomain: "tax",
    subCategory: "Corporate taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "gdpGrowth", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: mxPositions("Finance and Public Credit"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("mx_corporate_tax", [
      {
        rate: 18,
        name: "Nearshoring Tax Competitiveness Act",
        description: "Lower corporate rate to attract North American investment",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 24,
        name: "Moderate Corporate Relief",
        description: "Targeted reduction for industrial exporters",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 30,
        name: "Statutory 30% ISR Rate",
        description: "Standard federal corporate income tax schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 35,
        name: "Progressive Corporate Surtax",
        description: "Higher levy on large conglomerates and banking profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 40,
        name: "Fiscal Equity Reform",
        description: "Steep corporate levy to expand welfare funding",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_iva_schedule",
    countryScope: "mx",
    name: "Ley del Impuesto al Valor Agregado (IVA)",
    description: "Sets the general federal value-added tax rate",
    explanation:
      "IVA is Mexico's primary indirect tax, with exemptions on basic foods and medicines.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: mxPositions("Finance and Public Credit"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("mx_iva_schedule", [
      {
        rate: 10,
        name: "Reduced IVA Act",
        description: "Lower consumption tax to ease household prices",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 16,
        name: "Standard 16% IVA",
        description: "Baseline federal value-added tax rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 20,
        name: "Expanded IVA Revenue Act",
        description: "Higher indirect rate to narrow federal deficits",
        stance: "left",
        economic: -2,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_customs_tariff",
    countryScope: "mx",
    name: "USMCA & External Trade Tariff Statute",
    description: "Sets external tariffs on imports from non-treaty trading partners",
    explanation:
      "Preserves duty-free USMCA integration while setting protective rates on third-country goods.",
    policyDomain: "tax",
    subCategory: "Trade",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "tradeBalance", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: mxPositions("Economy"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("mx_customs_tariff", [
      {
        rate: 2,
        name: "Open Supply-Chain Act",
        description: "Minimal external duties to lower industrial input costs",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 6,
        name: "Baseline External Tariff",
        description: "Current non-USMCA average tariff schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 15,
        name: "Domestic Content Protection Act",
        description: "Higher tariffs protecting textiles, steel, and auto parts",
        stance: "left",
        economic: -3,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_nearshoring_incentives",
    countryScope: "mx",
    name: "Nearshoring & Industrial Corridor Act",
    description: "Funds industrial parks, water access, and Isthmus/northern logistics links",
    explanation:
      "Targets infrastructure bottlenecks in Nuevo Leon, Bajio, and the Interoceanic Corridor.",
    policyDomain: "economic",
    subCategory: "Industrial policy",
    nationalOnly: true,
    budgetCategory: "infrastructure",
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "manufacturingCompetitiveness",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.8 },
      { metricCategoryId: "economic", metricId: "exportDependency", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: mxPositions("Economy"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_nearshoring_incentives",
        [
          {
            name: "Public Industrial Corridors Program",
            explanation: "Large federal investment in ports, rail, and southern industrial zones",
            stance: "left",
            economic: -3,
          },
          {
            name: "Targeted Corridor Co-Investment",
            explanation: "Mixed public-private funding for power, water, and border crossings",
            stance: "center",
            economic: 0,
          },
          {
            name: "Deregulated Private Parks",
            explanation: "Streamline permitting while minimizing direct federal spending",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.036, 0.024, 0.012]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_energy_sovereignty",
    countryScope: "mx",
    name: "Pemex & CFE Energy Sovereignty Reform",
    description: "Sets the balance between state utility dominance and private renewables",
    explanation:
      "Determines fiscal transfers to Pemex/CFE and grid access for private solar and wind producers.",
    policyDomain: "environment",
    subCategory: "Energy policy",
    nationalOnly: true,
    budgetCategory: "other",
    effectTarget: {
      metricCategoryId: "infrastructure",
      metricId: "powerGridReliability",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.6 },
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: mxPositions("Energy"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_energy_sovereignty",
        [
          {
            name: "State Energy Consolidation",
            explanation: "Strong federal backing for Pemex refining and CFE dispatch priority",
            stance: "left",
            economic: -3,
          },
          {
            name: "Mixed Dispatch Compact",
            explanation: "CFE majority share paired with regulated private renewables",
            stance: "center",
            economic: 0,
          },
          {
            name: "Competitive Clean Grid Opening",
            explanation: "Reduce Pemex subsidies and expand private renewable auctions",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.032, 0.018, 0.008]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_pension_bienestar",
    countryScope: "mx",
    name: "Pension para el Bienestar Act",
    description: "Sets universal non-contributory pension and social-transfer spending",
    explanation:
      "Mexico's flagship federal transfer program supporting seniors, students, and vulnerable households.",
    policyDomain: "welfare",
    subCategory: "Universal pensions",
    nationalOnly: true,
    budgetCategory: "socialSecurity",
    effectTarget: { metricCategoryId: "economic", metricId: "povertyRate", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "povertyRate", weight: -0.6 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: mxPositions("Wellbeing"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_pension_bienestar",
        [
          {
            name: "Expanded Universal Wellbeing Floor",
            explanation: "Broaden senior, disability, and youth cash stipends",
            stance: "left",
            economic: -3,
          },
          {
            name: "Constitutional Baseline Pension",
            explanation: "Maintain current universal pension indexing",
            stance: "center",
            economic: 0,
          },
          {
            name: "Means-Tested Pension Reform",
            explanation: "Target cash transfers to lower-income households to cut deficits",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.082, 0.068, 0.044]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_imss_bienestar",
    countryScope: "mx",
    name: "IMSS-Bienestar Universal Health Act",
    description:
      "Funds public clinics, hospitals, and medicine procurement for uninsured residents",
    explanation:
      "Centralizes healthcare delivery for informal-sector workers outside contributory IMSS/ISSSTE.",
    policyDomain: "healthcare",
    subCategory: "Universal healthcare",
    nationalOnly: true,
    budgetCategory: "healthcare",
    effectTarget: {
      metricCategoryId: "healthcare",
      metricId: "uninsuredRate",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "healthcare", metricId: "uninsuredRate", weight: -0.7 },
      { metricCategoryId: "healthcare", metricId: "affordabilityIndex", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: mxPositions("Health"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_imss_bienestar",
        [
          {
            name: "Universal Free Public Care",
            explanation: "Expand hospital staffing, rural clinics, and medicine supply",
            stance: "left",
            economic: -3,
          },
          {
            name: "Baseline IMSS-Bienestar",
            explanation: "Steady expansion across participating federal states",
            stance: "center",
            economic: 0,
          },
          {
            name: "Public-Private Health Vouchers",
            explanation: "Partner with private clinics and contain direct public outlays",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.045, 0.032, 0.02]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_public_education_act",
    countryScope: "mx",
    name: "Ley General de Educacion",
    description: "Funds public schools, teacher training, and technical institutes",
    explanation:
      "Strengthens secondary retention and technical engineering pipelines linked to North American industry.",
    policyDomain: "education",
    subCategory: "Public education",
    nationalOnly: true,
    budgetCategory: "education",
    effectTarget: {
      metricCategoryId: "education",
      metricId: "highSchoolGradRate",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "education", metricId: "highSchoolGradRate", weight: 0.7 },
      { metricCategoryId: "education", metricId: "workforceSkill", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: mxPositions("Education"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_public_education_act",
        [
          {
            name: "Universal School & Scholarship Push",
            explanation: "Boost teacher pay, rural schools, and universal student stipends",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Federal Education",
            explanation: "Balanced funding for basic and technical education",
            stance: "center",
            economic: 0,
          },
          {
            name: "Performance & Technical Choice",
            explanation: "Focus on vocational partnerships while curbing overhead",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.048, 0.038, 0.026]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_national_guard_security",
    countryScope: "mx",
    name: "Public Security & National Guard Statute",
    description: "Sets funding and operational scope for the National Guard and armed forces",
    explanation:
      "Governs federal security deployment, cartel deterrence, and coordination with state police.",
    policyDomain: "publicSafety",
    subCategory: "Internal security",
    nationalOnly: true,
    budgetCategory: "defense",
    effectTarget: {
      metricCategoryId: "publicSafety",
      metricId: "violentCrimeRate",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "publicSafety", metricId: "crimeRate", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: mxPositions("Public Security"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "mx_national_guard_security",
        [
          {
            name: "Social Prevention & Civilian Policing",
            explanation: "Emphasize local police grants and youth prevention programs",
            stance: "left",
            economic: -1,
            social: -2,
          },
          {
            name: "Integrated National Guard Mandate",
            explanation: "Maintain federal National Guard coordination under SEDENA",
            stance: "center",
            economic: 0,
            social: 0,
          },
          {
            name: "Hardened Enforcement Surge",
            explanation: "Expand intelligence, border security, and rapid-response forces",
            stance: "right",
            economic: 1,
            social: 3,
          },
        ],
        "both"
      ),
      [0.011, 0.008, 0.013]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "mx_labor_reform_act",
    countryScope: "mx",
    name: "Federal Labor Law & Minimum Wage Act",
    description: "Sets minimum-wage indexing and standard workweek rules",
    explanation:
      "Addresses real wage recovery, union democracy under USMCA, and formal-sector labor costs.",
    policyDomain: "labor",
    subCategory: "Labor standards",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "medianIncome", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "medianIncome", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.6 },
      { metricCategoryId: "social", metricId: "incomeInequality", weight: -0.4 },
    ],
    positions: mxPositions("Labor and Social Welfare"),
    policyOptions: policyOptions(
      "mx_labor_reform_act",
      [
        {
          name: "40-Hour Week & Rapid Wage Rise",
          explanation: "Reduce statutory workweek and accelerate minimum-wage hikes",
          stance: "left",
          economic: -3,
        },
        {
          name: "Gradual Wage Convergence",
          explanation: "Annual inflation-plus increases with phased compliance",
          stance: "center",
          economic: 0,
        },
        {
          name: "Flexible Productivity Wage Model",
          explanation: "Tie wage adjustments tightly to regional productivity",
          stance: "right",
          economic: 3,
        },
      ],
      "economic"
    ),
    source: "seed",
    isPermanent: true,
  },
];

export default mxLegislationTypes;
