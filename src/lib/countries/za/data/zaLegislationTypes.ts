import type { LegislationType } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * South Africa (ZA) 2027 legislation catalog.
 * Country-specific acts covering corporate tax, VAT, SACU customs, Eskom
 * grid unbundling, NHI healthcare, SRD social grants, B-BBEE transformation,
 * Transnet rail/port reform, basic/higher education, and SANDF modernization.
 */

function zaPositions(domainLabel: string): LegislationType["positions"] {
  return [
    {
      positionId: "na_chair",
      name: `Chair, National Assembly Portfolio Committee on ${domainLabel}`,
      chamber: "nationalAssembly",
    },
    {
      positionId: "na_vice",
      name: `Vice-Chair, National Assembly Portfolio Committee on ${domainLabel}`,
      chamber: "nationalAssembly",
    },
  ];
}

export const zaLegislationTypes: LegislationType[] = [
  {
    _id: "za_corporate_tax",
    countryScope: "za",
    name: "Corporate Income Tax Amendment Act",
    description: "Sets the national corporate income tax rate on resident companies",
    explanation:
      "Balances South Africa's investment appeal against acute fiscal consolidation needs.",
    policyDomain: "tax",
    subCategory: "Corporate taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "gdpGrowth", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: zaPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("za_corporate_tax", [
      {
        rate: 18,
        name: "Growth & Investment Tax Cut",
        description: "Lower corporate rate to spur domestic hiring and mining capex",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 23,
        name: "Moderate Competitiveness Relief",
        description: "Trim statutory corporate tax burden",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 27,
        name: "Statutory 27% CIT Rate",
        description: "Current South African corporate income tax rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 32,
        name: "Redistributive Corporate Levy",
        description: "Higher corporate rate to stabilize social spending",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 38,
        name: "Solidarity & Resource Surtax",
        description: "Steep tax on corporate and extractive profits",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_vat_schedule",
    countryScope: "za",
    name: "Value-Added Tax Act",
    description: "Sets the national VAT rate across non-exempt goods and services",
    explanation:
      "VAT is a major pillar of National Treasury revenue with zero-rating for staple foods.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: zaPositions("Finance"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("za_vat_schedule", [
      {
        rate: 12,
        name: "Cost-of-Living VAT Relief",
        description: "Lower indirect tax burden on households",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 15,
        name: "Standard 15% VAT",
        description: "Current national value-added tax rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 18,
        name: "Fiscal Consolidation VAT",
        description: "Higher VAT to stabilize debt-to-GDP trajectory",
        stance: "left",
        economic: -2,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_customs_tariff",
    countryScope: "za",
    name: "SACU Common External Tariff Statute",
    description: "Sets external customs duties within the Southern African Customs Union",
    explanation:
      "Balances industrial localization for autos and steel with affordable consumer imports.",
    policyDomain: "tax",
    subCategory: "Trade",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "tradeBalance", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.3 },
    ],
    positions: zaPositions("Trade, Industry and Competition"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("za_customs_tariff", [
      {
        rate: 2,
        name: "Open Export Hub Tariff",
        description: "Minimal duties to lower industrial input costs",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 6,
        name: "SACU Standard Tariff",
        description: "Current average external customs duty",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 14,
        name: "Industrial Protection Tariff",
        description: "Higher barriers safeguarding domestic steel and apparel",
        stance: "left",
        economic: -3,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_eskom_energy_reform",
    countryScope: "za",
    name: "Electricity Regulation & Eskom Unbundling Act",
    description: "Governs grid unbundling, independent power producers, and debt relief",
    explanation:
      "Ending chronic load-shedding through transmission upgrades and competitive renewable generation.",
    policyDomain: "environment",
    subCategory: "Power grid",
    nationalOnly: true,
    budgetCategory: "infrastructure",
    effectTarget: {
      metricCategoryId: "infrastructure",
      metricId: "powerGridReliability",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.8 },
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: zaPositions("Mineral Resources and Energy"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_eskom_energy_reform",
        [
          {
            name: "State Utility Recapitalization",
            explanation: "Keep generation vertically integrated with heavy Treasury bailouts",
            stance: "left",
            economic: -3,
          },
          {
            name: "Phased Eskom Unbundling",
            explanation: "Separate National Transmission Company with balanced IPP procurement",
            stance: "center",
            economic: 0,
          },
          {
            name: "Competitive Power Market Opening",
            explanation: "Accelerate private solar, wind, and wheeling across the grid",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.036, 0.022, 0.01]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_nhi_healthcare",
    countryScope: "za",
    name: "National Health Insurance (NHI) Act",
    description: "Sets the scope of universal public health financing and private schemes",
    explanation:
      "Central point of coalition debate between universal single-payer financing and hybrid coverage.",
    policyDomain: "healthcare",
    subCategory: "Health financing",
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
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: zaPositions("Health"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_nhi_healthcare",
        [
          {
            name: "Full Single-Payer NHI Fund",
            explanation: "Replace private medical schemes with a consolidated national fund",
            stance: "left",
            economic: -4,
          },
          {
            name: "Staged Hybrid Health Compact",
            explanation: "Strengthen public clinics while retaining private medical schemes",
            stance: "center",
            economic: 0,
          },
          {
            name: "Public-Private Hospital Partnerships",
            explanation: "Expand private insurance incentives and contain public outlays",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.064, 0.044, 0.028]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_social_relief_grants",
    countryScope: "za",
    name: "Social Relief of Distress & Grants Act",
    description: "Sets funding for child support, old-age, and unemployment relief grants",
    explanation: "Supports millions of households facing structural unemployment above 30%.",
    policyDomain: "welfare",
    subCategory: "Social grants",
    nationalOnly: true,
    budgetCategory: "socialSecurity",
    effectTarget: { metricCategoryId: "social", metricId: "foodInsecurity", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "social", metricId: "foodInsecurity", weight: -0.6 },
      { metricCategoryId: "economic", metricId: "povertyRate", weight: -0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: zaPositions("Social Development"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_social_relief_grants",
        [
          {
            name: "Universal Basic Income Grant",
            explanation: "Convert SRD grants into a permanent expanded income floor",
            stance: "left",
            economic: -4,
          },
          {
            name: "Baseline SASSA & SRD Grants",
            explanation: "Maintain existing child, old-age, and distress grant levels",
            stance: "center",
            economic: 0,
          },
          {
            name: "Work-Linked Grant Reform",
            explanation: "Shift funding toward job-creation stipends to cap fiscal growth",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.078, 0.056, 0.036]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_bbbee_transformation",
    countryScope: "za",
    name: "B-BBEE Economic Transformation Framework",
    description: "Sets empowerment equity, procurement, and workplace transformation rules",
    explanation:
      "Balances historical redress and inclusive ownership against compliance burdens on investors.",
    policyDomain: "economic",
    subCategory: "Economic transformation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "social", metricId: "socialMobility", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "social", metricId: "socialMobility", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.6 },
      { metricCategoryId: "social", metricId: "incomeInequality", weight: -0.4 },
    ],
    positions: zaPositions("Trade, Industry and Competition"),
    policyOptions: policyOptions(
      "za_bbbee_transformation",
      [
        {
          name: "Strict Equity & Procurement Targets",
          explanation: "Tighten mandatory ownership thresholds across large employers",
          stance: "left",
          economic: -3,
        },
        {
          name: "Balanced Scorecard Framework",
          explanation: "Maintain existing enterprise development and skills weighting",
          stance: "center",
          economic: 0,
        },
        {
          name: "Needs-Based Empowerment Reform",
          explanation: "Replace race-based quotas with poverty- and SME-focused incentives",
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
    _id: "za_transnet_logistics",
    countryScope: "za",
    name: "Freight Rail & Port Logistics Reform Act",
    description: "Funds Transnet rail recovery and third-party access to Durban and Richards Bay",
    explanation:
      "Restores bulk mineral and agricultural export throughput undermined by rail degradation.",
    policyDomain: "infrastructure",
    subCategory: "Freight and ports",
    nationalOnly: true,
    budgetCategory: "infrastructure",
    effectTarget: {
      metricCategoryId: "infrastructure",
      metricId: "roadCondition",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "exportDependency", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: zaPositions("Transport"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_transnet_logistics",
        [
          {
            name: "State Rail & Port Overhaul",
            explanation: "Treasury-funded locomotive and terminal restoration under Transnet",
            stance: "left",
            economic: -3,
          },
          {
            name: "Regulated Open-Access Rail",
            explanation: "Co-investment with private freight operators on core corridors",
            stance: "center",
            economic: 0,
          },
          {
            name: "Full Terminal Concessions",
            explanation: "Long-term private leases for major container and bulk ports",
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
    _id: "za_education_funding",
    countryScope: "za",
    name: "Basic Education & NSFAS Higher Ed Act",
    description: "Funds provincial schools, TVET colleges, and university student aid",
    explanation:
      "South Africa's largest single functional spending line, tackling skills shortages and youth unemployment.",
    policyDomain: "education",
    subCategory: "Basic and higher education",
    nationalOnly: true,
    budgetCategory: "education",
    effectTarget: {
      metricCategoryId: "education",
      metricId: "workforceSkill",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "education", metricId: "workforceSkill", weight: 0.8 },
      { metricCategoryId: "education", metricId: "highSchoolGradRate", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: zaPositions("Basic Education"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_education_funding",
        [
          {
            name: "Expanded Fee-Free Higher Education",
            explanation: "Broaden NSFAS grants and rural school infrastructure funding",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Education Envelope",
            explanation: "Maintain core provincial schooling and TVET allocations",
            stance: "center",
            economic: 0,
          },
          {
            name: "Skills-Focused Loan Reform",
            explanation: "Pair merit-based bursaries with employer-backed apprenticeships",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.076, 0.062, 0.048]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "za_sandf_modernization",
    countryScope: "za",
    name: "Defence Review & Border Security Act",
    description: "Sets SANDF readiness, peacekeeping, and border-protection funding",
    explanation:
      "Addresses aging airlift and naval fleets alongside regional SADC stabilization missions.",
    policyDomain: "defense",
    subCategory: "Defense readiness",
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
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: zaPositions("Defence and Military Veterans"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "za_sandf_modernization",
        [
          {
            name: "Comprehensive Defence Recapitalization",
            explanation: "Restore airlift, maritime patrol, and land-force readiness",
            stance: "left",
            economic: -2,
          },
          {
            name: "Baseline SANDF Allocation",
            explanation: "Maintain core border security and peacekeeping commitments",
            stance: "center",
            economic: 0,
          },
          {
            name: "Lean Peacekeeping Force",
            explanation: "Contain defense outlays to prioritize domestic fiscal space",
            stance: "right",
            economic: 2,
          },
        ],
        "economic"
      ),
      [0.014, 0.008, 0.005]
    ),
    source: "seed",
    isPermanent: true,
  },
];

export default zaLegislationTypes;
