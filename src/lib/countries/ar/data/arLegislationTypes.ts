import type { LegislationType } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * Argentina (AR) 2027 legislation catalog. Centre options match the opening
 * budget in `nationalBudget2027.ts`; the personal income tax law lives with the
 * other expanded 2027 countries in `expanded2027Legislation.ts`.
 */

function arPositions(domainLabel: string): LegislationType["positions"] {
  return [
    {
      positionId: "deputies_chair",
      name: `Chair, Chamber of Deputies Committee on ${domainLabel}`,
      chamber: "arDeputy",
    },
    {
      positionId: "deputies_vice",
      name: `Vice-Chair, Chamber of Deputies Committee on ${domainLabel}`,
      chamber: "arDeputy",
    },
  ];
}

export const arLegislationTypes: LegislationType[] = [
  {
    _id: "ar_corporate_tax",
    countryScope: "ar",
    name: "Ley de Impuesto a las Ganancias (Sociedades)",
    description: "Sets the federal corporate income tax rate on business profits",
    explanation:
      "Weighs investment after years of capital flight against the revenue the federal budget depends on.",
    policyDomain: "tax",
    subCategory: "Corporate taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "gdpGrowth", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: arPositions("Budget and Finance"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("ar_corporate_tax", [
      {
        rate: 18,
        name: "Investment Shock Act",
        description: "Deep corporate rate cut to draw capital back into the country",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 24,
        name: "Phased Corporate Relief",
        description: "Gradual reduction for firms that reinvest profits",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 30,
        name: "Standard 30% Company Rate",
        description: "Current federal corporate income tax schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 35,
        name: "Progressive Corporate Schedule",
        description: "Higher rate on the largest companies and banks",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 40,
        name: "Extraordinary Profits Levy",
        description: "Steep corporate rate to fund social programs",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_iva_schedule",
    countryScope: "ar",
    name: "Ley del Impuesto al Valor Agregado (IVA)",
    description: "Sets the general federal value-added tax rate",
    explanation:
      "IVA is the largest shared federal tax, so its rate reaches both household prices and provincial transfers.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: arPositions("Budget and Finance"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("ar_iva_schedule", [
      {
        rate: 15,
        name: "Reduced IVA Act",
        description: "Lower consumption tax to ease household prices",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 21,
        name: "Standard 21% IVA",
        description: "Current general value-added tax rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 25,
        name: "Expanded IVA Revenue Act",
        description: "Higher consumption tax to close the deficit",
        stance: "left",
        economic: -2,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_customs_tariff",
    countryScope: "ar",
    name: "Mercosur External Tariff Statute",
    description: "Sets tariffs on imports from outside Mercosur",
    explanation:
      "Protects domestic industry at the price of dearer machinery, parts and consumer goods.",
    policyDomain: "tax",
    subCategory: "Trade",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "tradeBalance", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: arPositions("Industry and Trade"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("ar_customs_tariff", [
      {
        rate: 4,
        name: "Open Trade Act",
        description: "Low external duties to cut prices and input costs",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 11,
        name: "Common External Tariff",
        description: "Current average Mercosur tariff schedule",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 20,
        name: "National Industry Protection Act",
        description: "Higher tariffs shielding textiles, electronics and car parts",
        stance: "left",
        economic: -3,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_investment_regime",
    countryScope: "ar",
    name: "Large Investment Incentive Regime",
    description:
      "Sets public works spending and terms for large energy, mining and transport projects",
    explanation:
      "Chooses between state-built infrastructure and long guarantees for private investors.",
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
    positions: arPositions("Public Works"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_investment_regime",
        [
          {
            name: "National Public Works Plan",
            explanation: "Federal funding for roads, rail, housing and industrial parks",
            stance: "left",
            economic: -3,
          },
          {
            name: "Shared Investment Regime",
            explanation: "Public works paired with stable terms for large private projects",
            stance: "center",
            economic: 0,
          },
          {
            name: "Private Investment Guarantee",
            explanation: "Long tax and currency guarantees with minimal public works",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.03, 0.018, 0.009]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_energy_subsidy_reform",
    countryScope: "ar",
    name: "Energy Tariff and Subsidy Act",
    description: "Sets federal subsidies for household power, gas and transport",
    explanation: "Subsidies hold down bills but absorb federal money and discourage new supply.",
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
    positions: arPositions("Energy and Fuels"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_energy_subsidy_reform",
        [
          {
            name: "Universal Tariff Freeze",
            explanation: "Broad subsidies keep power, gas and transport bills low",
            stance: "left",
            economic: -3,
          },
          {
            name: "Income-Based Subsidies",
            explanation: "Support is kept for low and middle income households",
            stance: "center",
            economic: 0,
          },
          {
            name: "Full Cost Tariffs",
            explanation: "Bills reflect supply costs, with a narrow social tariff",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.026, 0.014, 0.005]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_pension_mobility",
    countryScope: "ar",
    name: "Pension Mobility and Family Allowance Act",
    description: "Sets pension indexing and universal child allowance spending",
    explanation:
      "Pensions and allowances are the largest federal expense and lose value quickly when prices rise.",
    policyDomain: "welfare",
    subCategory: "Pensions and allowances",
    nationalOnly: true,
    budgetCategory: "socialSecurity",
    effectTarget: { metricCategoryId: "governance", metricId: "publicTrust", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "governance", metricId: "publicTrust", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: arPositions("Social Security"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_pension_mobility",
        [
          {
            name: "Above-Inflation Pension Recovery",
            explanation: "Pensions and child allowances rise faster than prices",
            stance: "left",
            economic: -3,
          },
          {
            name: "Monthly Inflation Indexing",
            explanation: "Benefits follow the consumer price index each month",
            stance: "center",
            economic: 0,
          },
          {
            name: "Contribution-Based Pension Reform",
            explanation: "Higher retirement ages and benefits tied to contributions",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.112, 0.095, 0.072]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_public_health_act",
    countryScope: "ar",
    name: "Public Health Coverage Act",
    description: "Funds public hospitals, vaccines and medicine for people without insurance",
    explanation: "Public hospitals carry patients who fall outside union and private health plans.",
    policyDomain: "healthcare",
    subCategory: "Universal healthcare",
    nationalOnly: true,
    budgetCategory: "healthcare",
    effectTarget: { metricCategoryId: "healthcare", metricId: "uninsuredRate", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "healthcare", metricId: "uninsuredRate", weight: -0.7 },
      { metricCategoryId: "healthcare", metricId: "publicHealthPreparedness", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: arPositions("Health"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_public_health_act",
        [
          {
            name: "Integrated National Health System",
            explanation: "Expanded hospitals and free medicine in every province",
            stance: "left",
            economic: -3,
          },
          {
            name: "Mixed Public and Union Coverage",
            explanation: "Current balance of public hospitals and union health plans",
            stance: "center",
            economic: 0,
          },
          {
            name: "Open Health Plan Competition",
            explanation: "Patients choose plans while direct federal spending falls",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.044, 0.032, 0.021]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_education_financing_act",
    countryScope: "ar",
    name: "Education Financing Act",
    description: "Funds teacher pay, public universities and technical schools",
    explanation:
      "Free public universities and provincial schools depend on steady federal support.",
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
    positions: arPositions("Education"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_education_financing_act",
        [
          {
            name: "Guaranteed Education Floor",
            explanation: "Higher teacher pay, scholarships and university budgets",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Education Financing",
            explanation: "Current federal support for schools and universities",
            stance: "center",
            economic: 0,
          },
          {
            name: "Performance-Based Financing",
            explanation: "Funding follows results, with audits and leaner budgets",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.046, 0.034, 0.023]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_federal_security_defense",
    countryScope: "ar",
    name: "Federal Security and Defense Act",
    description: "Sets funding for the armed forces, coast guard and federal police",
    explanation: "Balances military renewal and border control against local crime prevention.",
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
    positions: arPositions("National Defense and Internal Security"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ar_federal_security_defense",
        [
          {
            name: "Community Prevention Program",
            explanation: "Local policing grants and youth prevention programs",
            stance: "left",
            economic: -1,
            social: -2,
          },
          {
            name: "Joint Federal Security Mandate",
            explanation: "Current federal forces and gradual military renewal",
            stance: "center",
            economic: 0,
            social: 0,
          },
          {
            name: "Hardline Security and Rearmament",
            explanation: "More federal police, stricter enforcement and new equipment",
            stance: "right",
            economic: 1,
            social: 3,
          },
        ],
        "both"
      ),
      [0.01, 0.008, 0.013]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ar_labor_contract_act",
    countryScope: "ar",
    name: "Labor Contract and Minimum Wage Act",
    description: "Sets minimum wage policy, severance and collective bargaining rules",
    explanation:
      "Many workers are off the books, so the law weighs protection against formal hiring.",
    policyDomain: "labor",
    subCategory: "Labor standards",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "medianIncome", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "medianIncome", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.6 },
      { metricCategoryId: "social", metricId: "incomeInequality", weight: -0.4 },
    ],
    positions: arPositions("Labor Legislation"),
    policyOptions: policyOptions(
      "ar_labor_contract_act",
      [
        {
          name: "Strong Union Bargaining Act",
          explanation: "Sector-wide agreements and faster minimum wage increases",
          stance: "left",
          economic: -3,
        },
        {
          name: "Registered Work Compact",
          explanation: "Current protections with simpler registration for small firms",
          stance: "center",
          economic: 0,
        },
        {
          name: "Labor Modernization Act",
          explanation: "Severance funds, longer trial periods and company-level bargaining",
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

export default arLegislationTypes;
