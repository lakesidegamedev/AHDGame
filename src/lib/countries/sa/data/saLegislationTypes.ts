import type { LegislationType } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * Saudi Arabia (SA) 2027 legislation catalog.
 * Country-specific statutes covering taxation, Vision 2030 diversification,
 * Nitaqat Saudization, energy subsidies, defense localization, health,
 * education, and the Citizen Account safety net.
 *
 * Economic axis: -5 statist/state-led to +5 market/liberal.
 * Social axis: -5 reformist/secular to +5 traditional/conservative.
 */

function saPositions(domainLabel: string): LegislationType["positions"] {
  return [
    {
      positionId: "shura_chair",
      name: `Chair, Majlis al-Shura Committee on ${domainLabel}`,
      chamber: "majlisAlShura",
    },
    {
      positionId: "shura_vice",
      name: `Vice-Chair, Majlis al-Shura Committee on ${domainLabel}`,
      chamber: "majlisAlShura",
    },
  ];
}

export const saLegislationTypes: LegislationType[] = [
  {
    _id: "sa_corporate_tax",
    countryScope: "sa",
    name: "Income Tax & Zakat Corporate Statute",
    description: "Sets corporate tax and Zakat obligations on enterprises in the Kingdom",
    explanation:
      "Saudi Arabia levies Zakat on domestic GCC-owned firms and corporate income tax on foreign equity shares.",
    policyDomain: "tax",
    subCategory: "Corporate taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "gdpGrowth", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
    ],
    positions: saPositions("Financial Affairs"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("sa_corporate_tax", [
      {
        rate: 5,
        name: "Investment Free-Zone Decree",
        description: "Minimal levy to attract multinational headquarters",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 12,
        name: "Competitive Corporate Rate",
        description: "Lower levy across non-oil industrial sectors",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 20,
        name: "Statutory 20% Rate",
        description: "Baseline corporate income tax schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 28,
        name: "Non-Oil Consolidation Levy",
        description: "Raise corporate contributions to fund diversification",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 36,
        name: "Sovereign Windfall Statute",
        description: "Steep levy on excess corporate and resource profits",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_vat_schedule",
    countryScope: "sa",
    name: "Value Added Tax (ZATCA) Statute",
    description: "Sets the national VAT rate administered by ZATCA",
    explanation:
      "Introduced as part of fiscal diversification, VAT is the Kingdom's largest non-oil tax revenue source.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: saPositions("Financial Affairs"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("sa_vat_schedule", [
      {
        rate: 5,
        name: "GCC Baseline VAT",
        description: "Return to the original 5% VAT rate",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 10,
        name: "Reduced VAT Act",
        description: "Moderate relief for household consumption",
        stance: "right",
        economic: 1,
        social: 0,
      },
      {
        rate: 15,
        name: "Standard 15% VAT",
        description: "Current ZATCA value-added tax schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 20,
        name: "Expanded VAT Reserve",
        description: "Higher rate to accelerate non-oil balance",
        stance: "left",
        economic: -2,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_customs_tariff",
    countryScope: "sa",
    name: "GCC Common External Tariff Statute",
    description: "Sets baseline customs duties on non-GCC imports",
    explanation:
      "Balances open trade hub ambitions at Red Sea and Gulf ports with domestic industrial protection.",
    policyDomain: "tax",
    subCategory: "Trade",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "tradeBalance", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: saPositions("Economy and Planning"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("sa_customs_tariff", [
      {
        rate: 0,
        name: "Open Port Tariff Waiver",
        description: "Zero baseline duties for global logistics hubs",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 5,
        name: "GCC Common Tariff",
        description: "Standard 5% external customs schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 12,
        name: "Industrial Localization Tariff",
        description: "Higher duties shielding domestic factories",
        stance: "left",
        economic: -3,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_vision2030_investment",
    countryScope: "sa",
    name: "Vision 2030 PIF Industrial Diversification Act",
    description:
      "Directs sovereign capital toward non-oil manufacturing, tourism, and gigaprojects",
    explanation:
      "Sets the pace of Public Investment Fund co-investment and fiscal transfers for economic diversification.",
    policyDomain: "economic",
    subCategory: "Industrial policy",
    nationalOnly: true,
    budgetCategory: "other",
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "manufacturingCompetitiveness",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.8 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: saPositions("Economy and Planning"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_vision2030_investment",
        [
          {
            name: "Accelerated Gigaproject Mandate",
            explanation: "Maximum state-led investment across NEOM, tourism, and logistics",
            stance: "left",
            economic: -3,
          },
          {
            name: "Balanced Vision 2030 Pace",
            explanation: "Staged sovereign co-investment with private partners",
            stance: "center",
            economic: 0,
          },
          {
            name: "Private-Sector Led Diversification",
            explanation: "Scale back direct outlays and rely on private capital markets",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.055, 0.032, 0.012]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_saudization_nitaqat",
    countryScope: "sa",
    name: "Nitaqat Saudization Labor Mandate",
    description: "Sets nationalization quotas for private-sector employment of Saudi citizens",
    explanation:
      "Tighter quotas raise citizen employment and wages while increasing labor compliance costs for firms.",
    policyDomain: "labor",
    subCategory: "Workforce nationalization",
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "laborParticipation",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "laborParticipation", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.6 },
      { metricCategoryId: "economic", metricId: "matchingFriction", weight: 0.4 },
    ],
    positions: saPositions("Human Resources"),
    policyOptions: policyOptions(
      "sa_saudization_nitaqat",
      [
        {
          name: "Strict Sectoral Quotas",
          explanation: "High Saudization targets across skilled and service industries",
          stance: "left",
          economic: -3,
        },
        {
          name: "Standard Nitaqat Bands",
          explanation: "Balanced quotas tied to company size and sector",
          stance: "center",
          economic: 0,
        },
        {
          name: "Flexible Talent Framework",
          explanation: "Lower quotas to maximize private-sector hiring flexibility",
          stance: "right",
          economic: 3,
        },
      ],
      "economic"
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_energy_subsidy_reform",
    countryScope: "sa",
    name: "Domestic Energy & Fuel Subsidy Framework",
    description: "Balances administered domestic fuel and power prices against fiscal efficiency",
    explanation:
      "Reforming below-market fuel and electricity tariffs reduces fiscal drag and encourages renewables.",
    policyDomain: "environment",
    subCategory: "Energy pricing",
    nationalOnly: true,
    budgetCategory: "infrastructure",
    effectTarget: {
      metricCategoryId: "environment",
      metricId: "renewableEnergy",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: saPositions("Energy and Industry"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_energy_subsidy_reform",
        [
          {
            name: "Broad Household & Industrial Subsidies",
            explanation: "Low fixed tariffs across fuel, desalination, and power",
            stance: "left",
            economic: -3,
          },
          {
            name: "Phased Tariff Calibration",
            explanation: "Gradual alignment with international energy benchmarks",
            stance: "center",
            economic: 0,
          },
          {
            name: "Market-Priced Energy & Grid Reform",
            explanation: "Full pass-through pricing with targeted clean-energy tenders",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.048, 0.025, 0.008]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_defense_localization",
    countryScope: "sa",
    name: "SAMI Defense Localization Program",
    description: "Funds domestic military manufacturing toward the 50% localization target",
    explanation:
      "Channels defense procurement through Saudi Arabian Military Industries and joint ventures.",
    policyDomain: "defense",
    subCategory: "Defense procurement",
    nationalOnly: true,
    budgetCategory: "defense",
    effectTarget: {
      metricCategoryId: "governance",
      metricId: "militaryReadiness",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "governance", metricId: "militaryReadiness", weight: 0.8 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.3 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: saPositions("Security and Military Affairs"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_defense_localization",
        [
          {
            name: "Accelerated Localization Drive",
            explanation: "Heavy capital grants for domestic air defense and munitions plants",
            stance: "left",
            economic: -2,
          },
          {
            name: "Baseline Defense Budget",
            explanation: "Steady modernization and selective offset partnerships",
            stance: "center",
            economic: 0,
          },
          {
            name: "Streamlined Foreign Procurement",
            explanation: "Focus on core readiness while containing defense outlays",
            stance: "right",
            economic: 2,
          },
        ],
        "economic"
      ),
      [0.082, 0.068, 0.048]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_healthcare_transformation",
    countryScope: "sa",
    name: "Health Sector Transformation & Insurance Act",
    description: "Sets funding for public health clusters and mandatory employer insurance",
    explanation:
      "Modernizes public hospital networks alongside expanding private health insurance coverage.",
    policyDomain: "healthcare",
    subCategory: "Health delivery",
    nationalOnly: true,
    budgetCategory: "healthcare",
    effectTarget: {
      metricCategoryId: "healthcare",
      metricId: "publicHealthPreparedness",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "healthcare", metricId: "publicHealthPreparedness", weight: 0.7 },
      { metricCategoryId: "healthcare", metricId: "affordabilityIndex", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: saPositions("Health"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_healthcare_transformation",
        [
          {
            name: "Universal Public Cluster Expansion",
            explanation: "Full public hospital expansion and subsidized specialist care",
            stance: "left",
            economic: -3,
          },
          {
            name: "Hybrid Public-Insurance Model",
            explanation: "National clusters paired with regulated private coverage",
            stance: "center",
            economic: 0,
          },
          {
            name: "Privatized Provider Competition",
            explanation: "Shift delivery toward competitive private hospital groups",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.068, 0.052, 0.036]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_education_reform",
    countryScope: "sa",
    name: "Human Capability Development Program",
    description: "Funds public universities, technical colleges, and overseas scholarships",
    explanation:
      "Prioritizes STEM skills, vocational training, and global research partnerships under Vision 2030.",
    policyDomain: "education",
    subCategory: "Workforce education",
    nationalOnly: true,
    budgetCategory: "education",
    effectTarget: {
      metricCategoryId: "education",
      metricId: "workforceSkill",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "education", metricId: "workforceSkill", weight: 0.8 },
      { metricCategoryId: "education", metricId: "testPerformance", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: saPositions("Education and Scientific Research"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_education_reform",
        [
          {
            name: "Expanded Scholarship & R&D Mandate",
            explanation: "Broad public funding for STEM institutes and overseas study",
            stance: "left",
            economic: -3,
          },
          {
            name: "Balanced Capability Framework",
            explanation: "Core public schooling with targeted technical academies",
            stance: "center",
            economic: 0,
          },
          {
            name: "Private University & Voucher Model",
            explanation: "Lower public outlays with expanded private-sector partnerships",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.068, 0.054, 0.038]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "sa_citizen_account",
    countryScope: "sa",
    name: "Citizen Account & Social Protection Transfer",
    description: "Sets direct monthly cash transfers offsetting living-cost and tariff reforms",
    explanation:
      "Protects lower- and middle-income Saudi households from VAT and fuel-price adjustments.",
    policyDomain: "welfare",
    subCategory: "Cash transfers",
    nationalOnly: true,
    budgetCategory: "socialSecurity",
    effectTarget: { metricCategoryId: "social", metricId: "foodInsecurity", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "social", metricId: "socialMobility", weight: 0.6 },
      { metricCategoryId: "social", metricId: "foodInsecurity", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: saPositions("Social Affairs"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "sa_citizen_account",
        [
          {
            name: "Enhanced Household Protection",
            explanation: "Expanded monthly transfers covering rising housing and food costs",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Citizen Account",
            explanation: "Means-tested cash support for eligible households",
            stance: "center",
            economic: 0,
          },
          {
            name: "Narrow Targeted Safety Net",
            explanation: "Restrict transfers strictly to lowest-income families",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.072, 0.055, 0.032]
    ),
    source: "seed",
    isPermanent: true,
  },
];

export default saLegislationTypes;
