import type { LegislationType, LegislationTypePosition } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

function inPositions(domainLabel: string): LegislationTypePosition[] {
  return [
    {
      positionId: "in_chair",
      name: `Chair, Lok Sabha Committee on ${domainLabel}`,
      chamber: "lokSabha",
    },
    {
      positionId: "in_vice",
      name: `Vice-Chair, Lok Sabha Committee on ${domainLabel}`,
      chamber: "lokSabha",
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
    countryScope: "in",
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
    positions: inPositions(spec.subCategory),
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
 * India's 2027 Union legislative catalog (pairs with `in_income_tax_rate`
 * in `expanded2027Legislation.ts` for 13 statutory levers total).
 */
export const inLegislationTypes: LegislationType[] = [
  {
    _id: "in_corporate_tax",
    countryScope: "in",
    name: "Corporate Tax Schedule (Income Tax Act)",
    description: "Sets the effective domestic corporate income tax rate",
    explanation:
      "Concessional Section 115BAA and manufacturing tax rates governing Indian-incorporated enterprises.",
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
    positions: inPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("in_corporate_tax", [
      {
        rate: 10,
        name: "Pro-Investment Relief Act",
        description: "Steep domestic corporate rate cut",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 15,
        name: "Make in India Tax Concession",
        description: "Lower rate for industrial expansion",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 22,
        name: "Section 115BAA Baseline",
        description: "Standard domestic corporate tax rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 28,
        name: "Corporate Surcharge Act",
        description: "Raise corporate levies on large firms",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 35,
        name: "Super-Profits Corporate Levy",
        description: "High rate on corporate earnings",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "in_foreign_corporate_tax",
    countryScope: "in",
    name: "Non-Resident Corporate Tax Act",
    description: "Sets the effective tax rate on foreign corporate branches in India",
    explanation:
      "Taxation of foreign multinationals operating in India, balancing FDI competitiveness with revenue.",
    policyDomain: "tax",
    subCategory: "Business taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "exportDependency", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.35 },
    ],
    positions: inPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
    policyOptions: taxRateOptions("in_foreign_corporate_tax", [
      {
        rate: 12,
        name: "FDI Tax Holiday Act",
        description: "Sharp reduction to attract global capital",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 18,
        name: "Foreign Parity Relief",
        description: "Competitive rate for overseas firms",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 22,
        name: "Unified Corporate Rate",
        description: "Aligned domestic and foreign baseline",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 30,
        name: "Non-Resident Surcharge",
        description: "Higher levy on foreign branch profits",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 40,
        name: "Legacy Foreign Branch Rate",
        description: "Restrictive rate on non-resident firms",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "in_gst_tax",
    countryScope: "in",
    name: "Goods and Services Tax Act",
    description: "Sets the effective nationwide GST consumption tax rate",
    explanation:
      "Unified indirect tax administered through the GST Council across goods and services.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: -0.6 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: inPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("in_gst_tax", [
      {
        rate: 5,
        name: "Essential Goods GST Floor",
        description: "Minimal consumption levy",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 10,
        name: "Simplified Low GST",
        description: "Reduced unified GST slab",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 15,
        name: "Weighted GST Schedule",
        description: "Standard effective multi-slab GST rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 20,
        name: "Expanded Revenue GST",
        description: "Higher slabs to fund public outlays",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 26,
        name: "Luxury and Sin Cess Expansion",
        description: "Elevated indirect tax burden",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "in_epfo_payroll_tax",
    countryScope: "in",
    name: "EPFO and Social Code Contributions Act",
    description: "Sets the effective employer and employee payroll contribution rate",
    explanation:
      "Statutory provident fund and social security contributions under the Code on Social Security.",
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
    positions: inPositions("Labour"),
    taxRateChange: { scope: "federal", taxType: "payrollTax" },
    policyOptions: taxRateOptions("in_epfo_payroll_tax", [
      {
        rate: 2,
        name: "Informal Sector Relief",
        description: "Minimal mandatory payroll levy",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 4,
        name: "Formalization Incentive Rate",
        description: "Lower employer contribution burden",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 6,
        name: "Social Code Baseline",
        description: "Standard effective EPFO contribution",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 9,
        name: "Expanded Pension Contribution",
        description: "Higher formal-sector payroll funding",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 12,
        name: "Universal Social Payroll Levy",
        description: "Broad-based contribution expansion",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  {
    _id: "in_customs_tariff",
    countryScope: "in",
    name: "Customs Tariff Act",
    description: "Sets the average applied customs duty on imported goods",
    explanation:
      "Trade protection and Make in India import duties balancing domestic manufacturing and input costs.",
    policyDomain: "tax",
    subCategory: "Trade taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: inPositions("Commerce"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("in_customs_tariff", [
      {
        rate: 2,
        name: "Open Trade Tariff Schedule",
        description: "Low average import duties",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 5,
        name: "FTA Alignment Act",
        description: "Moderate customs rationalization",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 8,
        name: "Baseline Customs Tariff",
        description: "Standard applied import duty",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 14,
        name: "Atmanirbhar Protective Duties",
        description: "Higher duties shielding local industry",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 20,
        name: "Import Substitution Tariff Wall",
        description: "High protective customs barrier",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
  },
  spendingLaw({
    id: "in_defence_modernisation",
    name: "Atmanirbhar Defence Modernisation Act",
    description:
      "Sets Union defence expenditure across Army, Navy, Air Force, and indigenous procurement",
    explanation:
      "Funds border deterrence, naval expansion in the Indian Ocean, and domestic Tejas, Rafale, and artillery programmes.",
    policyDomain: "defense",
    subCategory: "Defence",
    budgetCategory: "defense",
    effectMetricCategory: "governance",
    effectMetricId: "publicSafetyConfidence",
    gdpFractions: [0.032, 0.026, 0.021, 0.017, 0.013],
    labels: [
      "Two-Front Force Expansion",
      "Enhanced Indigenisation Drive",
      "Union Defence Baseline",
      "Procurement Rationalisation",
      "Lean Deterrence Posture",
    ],
    explanations: [
      "Major surge in carrier, fighter, and mountain-corps spending",
      "Accelerate domestic defence manufacturing and modernization",
      "Baseline 2027 Union defence allocation",
      "Slow capital outlays and trim operating overhead",
      "Minimal defensive budget focused on core deterrence",
    ],
  }),
  spendingLaw({
    id: "in_ayushman_bharat_health",
    name: "Ayushman Bharat Public Health Act",
    description: "Sets Union public healthcare, hospital expansion, and insurance funding",
    explanation:
      "Covers PM-JAY hospital insurance, primary health centres, and national vaccination and maternal health missions.",
    policyDomain: "healthcare",
    subCategory: "Health",
    budgetCategory: "healthcare",
    effectMetricCategory: "healthcare",
    effectMetricId: "lifeExpectancy",
    gdpFractions: [0.04, 0.032, 0.025, 0.018, 0.012],
    labels: [
      "Universal Public Health Guarantee",
      "Expanded PM-JAY Coverage",
      "Ayushman Bharat Baseline",
      "Targeted Subsidy Reform",
      "Market-Led Health Financing",
    ],
    explanations: [
      "Major expansion of free public hospitals and universal coverage",
      "Broader inpatient cover and district medical colleges",
      "Baseline 2027 Union healthcare outlay",
      "Limit Union subsidies to lowest-income households",
      "Shift health delivery primarily to private providers",
    ],
  }),
  spendingLaw({
    id: "in_nep_education_funding",
    name: "National Education Policy Funding Act",
    description: "Sets Union funding for schools, IITs, skill missions, and research",
    explanation:
      "Implements NEP 2020 priorities across Samagra Shiksha, higher education institutions, and vocational training.",
    policyDomain: "education",
    subCategory: "Education",
    budgetCategory: "education",
    effectMetricCategory: "education",
    effectMetricId: "literacyRate",
    gdpFractions: [0.048, 0.038, 0.03, 0.022, 0.015],
    labels: [
      "6% GDP Education Push",
      "Expanded NEP Implementation",
      "Union Education Baseline",
      "Targeted University Funding",
      "Decentralised Education Retrenchment",
    ],
    explanations: [
      "Aggressive ramp toward the 6% education target",
      "Expand IITs, digital classrooms, and teacher hiring",
      "Baseline 2027 Union education outlay",
      "Prioritise flagship institutes while trimming grants",
      "Shift primary school funding back to states and fees",
    ],
  }),
  spendingLaw({
    id: "in_mgnrega_social_protection",
    name: "MGNREGA and Food Security Act",
    description: "Sets Union rural employment, food subsidy, and welfare transfers",
    explanation:
      "Funds the public distribution system, rural employment guarantee, LPG subsidies, and direct benefit transfers.",
    policyDomain: "social",
    subCategory: "Social Welfare",
    budgetCategory: "socialSecurity",
    effectMetricCategory: "economic",
    effectMetricId: "povertyRate",
    gdpFractions: [0.08, 0.067, 0.055, 0.041, 0.028],
    labels: [
      "Expanded Rural Guarantee",
      "Enhanced Welfare Transfers",
      "Union Welfare Baseline",
      "Direct-Benefit Streamlining",
      "Welfare Subsidy Rollback",
    ],
    explanations: [
      "Raise wage days and expand universal food security",
      "Increase LPG, pension, and rural employment outlays",
      "Baseline 2027 Union social protection spending",
      "Tighten targeting via biometric direct transfers",
      "Substantially reduce food and employment subsidies",
    ],
  }),
  spendingLaw({
    id: "in_pm_gati_shakti_infra",
    name: "PM Gati Shakti Infrastructure Act",
    description: "Sets Union capital expenditure for railways, highways, ports, and power grids",
    explanation:
      "Multi-modal logistics, dedicated freight corridors, national highways, and green hydrogen and solar transmission buildout.",
    policyDomain: "infrastructure",
    subCategory: "Infrastructure",
    budgetCategory: "infrastructure",
    effectMetricCategory: "infrastructure",
    effectMetricId: "roadCondition",
    gdpFractions: [0.065, 0.055, 0.045, 0.032, 0.02],
    labels: [
      "Accelerated Capex Surge",
      "Expanded Rail and Highway Build",
      "PM Gati Shakti Baseline",
      "PPP Infrastructure Shift",
      "Fiscal Capex Restraint",
    ],
    explanations: [
      "Front-loaded buildout of freight corridors and grid upgrades",
      "Expand expressways, ports, and metro rail allocations",
      "Baseline 2027 Union infrastructure capex",
      "Rely more heavily on private concessions",
      "Defer non-essential public works projects",
    ],
  }),
  spendingLaw({
    id: "in_union_administration",
    name: "Union Civil Administration and PLI Act",
    description:
      "Sets Union administration, digital public infrastructure, and PLI industrial incentives",
    explanation:
      "Covers central ministries, judiciary, Aadhaar and UPI digital rails, and Production Linked Incentives for electronics and chips.",
    policyDomain: "governance",
    subCategory: "Administration",
    budgetCategory: "other",
    effectMetricCategory: "economic",
    effectMetricId: "manufacturingCompetitiveness",
    gdpFractions: [0.058, 0.05, 0.042, 0.033, 0.024],
    labels: [
      "Expanded PLI and State Capacity",
      "Semiconductor and Digital Push",
      "Union Administration Baseline",
      "Administrative Efficiency Drive",
      "Minimal Central Overhead",
    ],
    explanations: [
      "Broaden PLI subsidies across chips, EVs, and textiles",
      "Scale digital public goods and administrative capacity",
      "Baseline 2027 Union admin and industrial outlay",
      "Consolidate ministries and trim discretionary schemes",
      "Cut industrial subsidies and central staff sharply",
    ],
  }),
  spendingLaw({
    id: "in_finance_commission_grants",
    name: "Finance Commission State Devolution Grants Act",
    description: "Sets Union fiscal transfers and equalization grants to Indian states",
    explanation:
      "Statutory transfers distributed by the Finance Commission across states for local services and disaster relief.",
    policyDomain: "economic",
    subCategory: "Federalism",
    budgetCategory: "stateGrants",
    isGrant: true,
    effectMetricCategory: "governance",
    effectMetricId: "publicTrust",
    gdpFractions: [0.048, 0.04, 0.032, 0.024, 0.016],
    labels: [
      "Expanded State Devolution",
      "Enhanced Equalisation Grants",
      "Finance Commission Baseline",
      "Conditional Transfer Reform",
      "Reduced Union Transfers",
    ],
    explanations: [
      "Increase vertical share flowing to state treasuries",
      "Boost transfers for lagging eastern and northeastern states",
      "Baseline 2027 Union grant pool",
      "Tie state grants to fiscal-deficit milestones",
      "Trim Union grants and expand state own-source taxes",
    ],
  }),
];
