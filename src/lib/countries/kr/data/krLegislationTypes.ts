import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

function krPositions(domainLabel: string): LegislationTypePosition[] {
  return [
    {
      positionId: "kr_chair",
      name: `Chair, National Assembly Committee on ${domainLabel}`,
      chamber: "nationalAssembly",
    },
    {
      positionId: "kr_vice",
      name: `Vice-Chair, National Assembly Committee on ${domainLabel}`,
      chamber: "nationalAssembly",
    },
  ];
}

function spendingLaw(spec: {
  id: string;
  name: string;
  description: string;
  explanation: string;
  policyDomain: string;
  subCategory: string;
  budgetCategory: string;
  effectMetricCategory: string;
  effectMetricId: string;
  isGrant?: boolean;
  gdpFractions: [number, number, number, number, number];
  labels: [string, string, string, string, string];
  explanations: [string, string, string, string, string];
}): LegislationType {
  return {
    _id: spec.id,
    countryScope: "kr",
    name: spec.name,
    description: spec.description,
    explanation: spec.explanation,
    policyDomain: spec.policyDomain,
    subCategory: spec.subCategory,
    budgetCategory: spec.budgetCategory,
    ...(spec.isGrant ? { isGrant: true } : {}),
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: spec.effectMetricCategory,
      metricId: spec.effectMetricId,
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.2 },
    ],
    positions: krPositions(spec.subCategory),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        spec.id,
        [
          {
            name: spec.labels[0],
            explanation: spec.explanations[0],
            stance: "left",
            economic: -5,
            social: 0,
          },
          {
            name: spec.labels[1],
            explanation: spec.explanations[1],
            stance: "left",
            economic: -2,
            social: 0,
          },
          {
            name: spec.labels[2],
            explanation: spec.explanations[2],
            stance: "center",
            economic: 0,
            social: 0,
          },
          {
            name: spec.labels[3],
            explanation: spec.explanations[3],
            stance: "right",
            economic: 2,
            social: 0,
          },
          {
            name: spec.labels[4],
            explanation: spec.explanations[4],
            stance: "right",
            economic: 5,
            social: 0,
          },
        ],
        "economic"
      ),
      spec.gdpFractions
    ),
    source: "seed",
    isPermanent: true,
  };
}

/**
 * South Korea's 2027 National Assembly legislative catalog (pairs with
 * `kr_income_tax_rate` in `expanded2027Legislation.ts` for 13 levers total).
 */
export const krLegislationTypes: LegislationType[] = [
  {
    _id: "kr_corporate_tax",
    countryScope: "kr",
    name: "Corporate Tax Act",
    description: "Sets the effective domestic corporate income tax rate",
    explanation:
      "Multi-bracket corporate taxation applied to Korean chaebol and SMEs, shaped by R&D and investment credits.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "smallBusinessFormation",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.7 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
    ],
    positions: krPositions("Strategy and Finance"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("kr_corporate_tax", [
      {
        rate: 12,
        name: "Global Hub Rate Cut",
        description: "Major reduction to boost capex",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 17,
        name: "Industrial Competitiveness Cut",
        description: "Lower domestic corporate bracket",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 21,
        name: "Baseline Corporate Schedule",
        description: "Effective 2027 corporate rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 25,
        name: "Top-Bracket Restoration",
        description: "Higher tax on largest conglomerates",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 30,
        name: "Chaebol Excess Profit Levy",
        description: "Elevated top corporate tax rate",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "kr_foreign_corporate_tax",
    countryScope: "kr",
    name: "Foreign Investment Corporate Tax Act",
    description: "Sets the effective tax rate on foreign-owned corporations in South Korea",
    explanation:
      "Tax treatment of overseas semiconductor, finance, and manufacturing subsidiaries operating in Korea.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "exportDependency", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: krPositions("Strategy and Finance"),
    taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
    policyOptions: taxRateOptions("kr_foreign_corporate_tax", [
      {
        rate: 12,
        name: "FEZ Foreign Tax Relief",
        description: "Deep incentive for inbound FDI",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 17,
        name: "Competitive Subsidiary Rate",
        description: "Moderate foreign corporate relief",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 21,
        name: "Aligned Corporate Rate",
        description: "Parity with domestic corporate rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 26,
        name: "Foreign Branch Surcharge",
        description: "Higher levy on non-resident profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 32,
        name: "Elevated Offshore Branch Tax",
        description: "High rate on foreign subsidiaries",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "kr_vat_tax",
    countryScope: "kr",
    name: "Value-Added Tax Act",
    description: "Sets the national VAT rate on goods and services",
    explanation:
      "South Korea's broad-based 10% VAT established in 1977, anchoring indirect national tax receipts.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: -0.6 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: krPositions("Strategy and Finance"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("kr_vat_tax", [
      {
        rate: 5,
        name: "Emergency VAT Cut",
        description: "Sharp cut to support household demand",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 8,
        name: "Targeted VAT Relief",
        description: "Modest reduction below 10%",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 10,
        name: "Standard 10% VAT",
        description: "Established national VAT rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 13,
        name: "Demographic Welfare VAT",
        description: "Higher VAT to fund aging society",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 16,
        name: "European-Level VAT Act",
        description: "Major indirect tax expansion",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "kr_national_pension_payroll",
    countryScope: "kr",
    name: "National Pension Contribution Act",
    description: "Sets the effective National Pension and social insurance payroll rate",
    explanation:
      "Payroll contributions supporting Korea's National Pension Service and employment insurance funds.",
    policyDomain: "tax",
    subCategory: "Payroll taxation",
    nationalOnly: true,
    effectTarget: {
      metricCategoryId: "economic",
      metricId: "laborParticipation",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "unemploymentRate", weight: -0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: krPositions("Health and Welfare"),
    taxRateChange: { scope: "federal", taxType: "payrollTax" },
    policyOptions: taxRateOptions("kr_national_pension_payroll", [
      {
        rate: 4,
        name: "SME Payroll Relief",
        description: "Sharp cut to social contributions",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 7,
        name: "Employment Contribution Cut",
        description: "Moderate employer payroll relief",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 9,
        name: "NPS Statutory Baseline",
        description: "Baseline 9% contribution benchmark",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 12,
        name: "Pension Sustainability Reform",
        description: "Gradual hike for long-term solvency",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 15,
        name: "Expanded Aging-Fund Rate",
        description: "High contribution securing payouts",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "kr_customs_tariff",
    countryScope: "kr",
    name: "Customs Act",
    description: "Sets the average applied import tariff rate",
    explanation:
      "Reflects South Korea's extensive FTA network while preserving selective agricultural protections.",
    policyDomain: "tax",
    subCategory: "Trade taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: krPositions("Trade and Industry"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("kr_customs_tariff", [
      {
        rate: 0.5,
        name: "Full FTA Liberalisation",
        description: "Near-zero average customs duties",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 2,
        name: "Raw-Input Duty Reduction",
        description: "Lower tariffs on industrial inputs",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 3.5,
        name: "Baseline Customs Rate",
        description: "Standard 2027 applied average duty",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 7,
        name: "Supply-Chain Safeguard Tariff",
        description: "Targeted protection on key goods",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 12,
        name: "Defensive Trade Barrier",
        description: "Elevated agricultural and industrial duties",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  spendingLaw({
    id: "kr_defense_reform_funding",
    name: "Defense Innovation 4.0 Act",
    description:
      "Sets national defense outlays for peninsula deterrence, KF-21, Aegis, and missile defense",
    explanation:
      "Modernizes the ROK Army, Navy, and Air Force alongside domestic K-defense export capabilities.",
    policyDomain: "defense",
    subCategory: "Defence",
    budgetCategory: "defense",
    effectMetricCategory: "governance",
    effectMetricId: "publicSafetyConfidence",
    gdpFractions: [0.036, 0.03, 0.025, 0.02, 0.016],
    labels: [
      "Full Three-Axis Deterrence Surge",
      "Enhanced K-Defense Modernisation",
      "National Defense Baseline",
      "Operational Efficiency Reform",
      "Restrained Garrison Budget",
    ],
    explanations: [
      "Accelerate stealth, submarine, and missile-defense buildout",
      "Raise pay for conscripts and expand KF-21 procurement",
      "Baseline 2027 Republic of Korea defense budget",
      "Slow multi-year acquisition schedules",
      "Cap defense growth to fund demographic priorities",
    ],
  }),
  spendingLaw({
    id: "kr_nhis_health_funding",
    name: "National Health Insurance and Regional Care Act",
    description:
      "Sets national funding for NHIS subsidies, essential regional hospitals, and medical capacity",
    explanation:
      "Supports Korea's universal National Health Insurance Service, rural trauma centres, and elderly long-term care.",
    policyDomain: "healthcare",
    subCategory: "Health",
    budgetCategory: "healthcare",
    effectMetricCategory: "healthcare",
    effectMetricId: "physicianRate",
    gdpFractions: [0.068, 0.058, 0.048, 0.038, 0.028],
    labels: [
      "Comprehensive Public Medical Surge",
      "Expanded Regional Hospital Fund",
      "NHIS Baseline",
      "Cost-Containment Reform",
      "Restrained Health Subsidies",
    ],
    explanations: [
      "Expand public hospitals and full catastrophic care cover",
      "Increase medical-school capacity and rural physician pay",
      "Baseline 2027 central health subsidy",
      "Tighten reimbursement growth and utilisation checks",
      "Lower treasury share of NHIS funding",
    ],
  }),
  spendingLaw({
    id: "kr_education_rd_funding",
    name: "Education, Talent, and R&D Investment Act",
    description:
      "Sets national funding for schools, universities, semiconductor talent, and national R&D",
    explanation:
      "Combines Ministry of Education outlays with Korea's high-intensity science, computing, and bio R&D budgets.",
    policyDomain: "education",
    subCategory: "Education",
    budgetCategory: "education",
    effectMetricCategory: "economic",
    effectMetricId: "rdIntensity",
    gdpFractions: [0.058, 0.05, 0.042, 0.034, 0.026],
    labels: [
      "Global R&D Superpower Push",
      "Expanded University and Research Grants",
      "Education and R&D Baseline",
      "Targeted Performance Grants",
      "Demographic Reallocation Cut",
    ],
    explanations: [
      "Lift R&D and regional university budgets aggressively",
      "Boost semiconductor engineering and childcare support",
      "Baseline 2027 education and science funding",
      "Align school grants with shrinking student cohorts",
      "Reduce public R&D and tuition subsidies",
    ],
  }),
  spendingLaw({
    id: "kr_national_pension_welfare",
    name: "Demographic Response and Social Welfare Act",
    description:
      "Sets national spending on basic pensions, low-fertility childcare, housing, and livelihood aid",
    explanation:
      "Addresses rapid aging and record-low fertility through parental leave, child allowances, and elder support.",
    policyDomain: "social",
    subCategory: "Social Welfare",
    budgetCategory: "socialSecurity",
    effectMetricCategory: "population",
    effectMetricId: "populationGrowth",
    gdpFractions: [0.125, 0.11, 0.095, 0.08, 0.065],
    labels: [
      "Comprehensive Birth and Care Push",
      "Expanded Child and Pension Support",
      "Social Welfare Baseline",
      "Means-Tested Welfare Reform",
      "Fiscal Consolidation Cut",
    ],
    explanations: [
      "Dramatically expand parental leave, childcare, and pensions",
      "Increase basic pension and newborn housing subsidies",
      "Baseline 2027 welfare and pension outlay",
      "Focus transfers on lowest-income seniors and families",
      "Freeze non-contributory welfare expansion",
    ],
  }),
  spendingLaw({
    id: "kr_k_new_deal_infra",
    name: "Balanced Regional Transit and Grid Act",
    description: "Sets national capital spending for GTX rail, KTX lines, ports, and power grids",
    explanation:
      "Connects metropolitan commuter rail, Busan and Honam logistics corridors, and semiconductor-cluster power grids.",
    policyDomain: "infrastructure",
    subCategory: "Infrastructure",
    budgetCategory: "infrastructure",
    effectMetricCategory: "infrastructure",
    effectMetricId: "publicTransit",
    gdpFractions: [0.038, 0.031, 0.025, 0.018, 0.012],
    labels: [
      "National Mega-Transit Buildout",
      "Expanded GTX and Grid Upgrades",
      "SOC Infrastructure Baseline",
      "Selective Maintenance Focus",
      "Capex Austerity Schedule",
    ],
    explanations: [
      "Accelerate nationwide high-speed rail and grid links",
      "Expand capital-region GTX lines and industrial water",
      "Baseline 2027 SOC infrastructure outlay",
      "Defer regional airport and secondary highway projects",
      "Limit outlays to core maintenance and safety",
    ],
  }),
  spendingLaw({
    id: "kr_state_administration",
    name: "K-Chips Semiconductor and Administration Act",
    description:
      "Sets central administration, digital government, and advanced-industry policy funding",
    explanation:
      "Funds ministries, courts, diplomatic posts, and strategic semiconductor, battery, and nuclear-export support.",
    policyDomain: "governance",
    subCategory: "Administration",
    budgetCategory: "other",
    effectMetricCategory: "economic",
    effectMetricId: "manufacturingCompetitiveness",
    gdpFractions: [0.042, 0.035, 0.028, 0.021, 0.015],
    labels: [
      "Expanded K-Chips Industrial Fund",
      "Enhanced Strategic Tech Support",
      "State Administration Baseline",
      "Streamlined Ministry Budget",
      "Lean Central Government",
    ],
    explanations: [
      "Major public backing for fabs, packaging, and AI compute",
      "Scale industrial transition and export finance",
      "Baseline 2027 general administration outlay",
      "Consolidate redundant agencies and trim overhead",
      "Cut discretionary subsidies and operating expenses",
    ],
  }),
  spendingLaw({
    id: "kr_local_allocation_tax",
    name: "Local Allocation Tax Act",
    description: "Sets central equalization transfers to metropolitan cities and provinces",
    explanation:
      "Formula-driven fiscal transfers balancing revenue across Seoul Capital Area and non-capital provinces.",
    policyDomain: "economic",
    subCategory: "Regional Finance",
    budgetCategory: "stateGrants",
    isGrant: true,
    effectMetricCategory: "governance",
    effectMetricId: "publicTrust",
    gdpFractions: [0.034, 0.028, 0.022, 0.016, 0.011],
    labels: [
      "Balanced-Region Transfer Surge",
      "Expanded Provincial Equalisation",
      "Local Allocation Baseline",
      "Formula Efficiency Review",
      "Local Tax Autonomy Shift",
    ],
    explanations: [
      "Boost transfers heavily to Honam, Yeongnam, and Gangwon",
      "Raise equalization pool for aging rural provinces",
      "Baseline 2027 local allocation grant pool",
      "Tie grants to local investment and population plans",
      "Reduce central grants and expand local surtaxes",
    ],
  }),
];
