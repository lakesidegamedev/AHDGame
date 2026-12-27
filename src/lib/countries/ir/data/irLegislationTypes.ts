import type { LegislationType } from "@/lib/db/types/legislation";
import {
  policyOptions,
  taxRateOptions,
  withGdpFractionCosts,
} from "@/lib/seeds/reference/policyOptionHelpers";

/**
 * Iran (IR) 2027 legislation catalog.
 * Country-specific statutes covering corporate taxation, VAT, customs,
 * fuel subsidies, resistance economy policy, grid/petrochemicals,
 * defense deterrence, welfare transfers, health, and technical education.
 */

function irPositions(domainLabel: string): LegislationType["positions"] {
  return [
    {
      positionId: "majlis_chair",
      name: `Chair, Majlis Committee on ${domainLabel}`,
      chamber: "majlis",
    },
    {
      positionId: "majlis_vice",
      name: `Vice-Chair, Majlis Committee on ${domainLabel}`,
      chamber: "majlis",
    },
  ];
}

export const irLegislationTypes: LegislationType[] = [
  {
    _id: "ir_corporate_tax",
    countryScope: "ir",
    name: "Corporate & Foundation Profit Tax Act",
    description: "Sets the statutory tax rate on private, state, and holding profits",
    explanation:
      "Governs tax obligations across manufacturing firms, commercial holdings, and semi-public foundations.",
    policyDomain: "tax",
    subCategory: "Corporate taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "gdpGrowth", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: irPositions("Economic Affairs"),
    taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
    policyOptions: taxRateOptions("ir_corporate_tax", [
      {
        rate: 10,
        name: "Production Relief Decree",
        description: "Cut profit taxes to revive private industry",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 18,
        name: "Enterprise Incentive Act",
        description: "Lower rate for domestic manufacturing reinvestment",
        stance: "right",
        economic: 2,
        social: 0,
      },
      {
        rate: 25,
        name: "Statutory 25% Corporate Tax",
        description: "Standard corporate tax rate under the Direct Taxation Act",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 33,
        name: "Holding Accountability Levy",
        description: "Expand corporate and foundation tax capture",
        stance: "left",
        economic: -2,
        social: 0,
      },
      {
        rate: 42,
        name: "Fiscal Mobilization Statute",
        description: "High tax rate to reduce deficit monetization",
        stance: "left",
        economic: -4,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_vat_schedule",
    countryScope: "ir",
    name: "Value Added Tax Statute",
    description: "Sets the national VAT rate across goods and commercial services",
    explanation:
      "A core pillar of non-oil fiscal revenue intended to reduce dependence on hydrocarbon exports.",
    policyDomain: "tax",
    subCategory: "Consumption taxation",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.5 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: irPositions("Economic Affairs"),
    taxRateChange: { scope: "federal", taxType: "salesTax" },
    policyOptions: taxRateOptions("ir_vat_schedule", [
      {
        rate: 5,
        name: "Inflation Relief VAT",
        description: "Lower consumption taxes on households",
        stance: "right",
        economic: 3,
        social: 0,
      },
      {
        rate: 10,
        name: "Standard 10% VAT",
        description: "Current permanent VAT law rate",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 15,
        name: "Fiscal Consolidation VAT",
        description: "Higher rate to fund budget obligations",
        stance: "left",
        economic: -2,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_customs_tariff",
    countryScope: "ir",
    name: "Import Substitution & Customs Tariff Act",
    description: "Sets external customs duties protecting domestic production",
    explanation:
      "Controls trade barriers between domestic manufacturing protection and consumer price pressures.",
    policyDomain: "tax",
    subCategory: "Trade",
    nationalOnly: true,
    effectTarget: { metricCategoryId: "economic", metricId: "tradeBalance", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "smallBusinessFormation", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "tradeBalance", weight: 0.4 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.4 },
    ],
    positions: irPositions("Industry and Trade"),
    taxRateChange: { scope: "federal", taxType: "tariffs" },
    policyOptions: taxRateOptions("ir_customs_tariff", [
      {
        rate: 4,
        name: "Open Import Corridor",
        description: "Reduce customs barriers to ease inflation and supply bottlenecks",
        stance: "right",
        economic: 4,
        social: 0,
      },
      {
        rate: 12,
        name: "Balanced Customs Schedule",
        description: "Baseline external tariff protecting key sectors",
        stance: "center",
        economic: 0,
        social: 0,
      },
      {
        rate: 24,
        name: "Strict Import Substitution",
        description: "Steep tariffs to shield domestic factories and conserve FX",
        stance: "left",
        economic: -3,
        social: 0,
      },
    ]),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_fuel_subsidy_reform",
    countryScope: "ir",
    name: "Targeted Subsidies & Fuel Rationing Act",
    description: "Sets domestic gasoline, gas, and electricity subsidy obligations",
    explanation:
      "Balances heavily subsidized consumer energy prices against fiscal deficits and grid strain.",
    policyDomain: "economic",
    subCategory: "Energy subsidies",
    nationalOnly: true,
    budgetCategory: "other",
    effectTarget: { metricCategoryId: "economic", metricId: "costOfLiving", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "economic", metricId: "costOfLiving", weight: 0.6 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.7 },
    ],
    positions: irPositions("Plan and Budget"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_fuel_subsidy_reform",
        [
          {
            name: "Universal Low-Price Fuel Quota",
            explanation: "Maintain deep fuel and gas price subsidies for all households",
            stance: "left",
            economic: -3,
          },
          {
            name: "Two-Tier Rationing System",
            explanation: "Subsidized base quota with market rates for excess usage",
            stance: "center",
            economic: 0,
          },
          {
            name: "Gradual Subsidy Phase-Out",
            explanation: "Align domestic fuel prices closer to export parity",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.058, 0.038, 0.018]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_resistance_economy",
    countryScope: "ir",
    name: "Resistance Economy Industrial Policy",
    description: "Funds domestic import substitution, metallurgy, and knowledge-based firms",
    explanation:
      "Directs industrial credit and development funds toward sanctioned supply-chain bottlenecks.",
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
      { metricCategoryId: "economic", metricId: "manufacturingCompetitiveness", weight: 0.7 },
      { metricCategoryId: "economic", metricId: "rdIntensity", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: irPositions("Industry and Trade"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_resistance_economy",
        [
          {
            name: "State Industrial Mobilization",
            explanation: "Heavy public backing for steel, auto, and petrochemical complexes",
            stance: "left",
            economic: -3,
          },
          {
            name: "Balanced Industrial Support",
            explanation: "Targeted credit lines for domestic manufacturers",
            stance: "center",
            economic: 0,
          },
          {
            name: "Private Enterprise Liberalization",
            explanation: "Reduce state industrial outlays and ease licensing",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.032, 0.02, 0.008]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_energy_grid_act",
    countryScope: "ir",
    name: "Power Grid & Petrochemical Expansion Act",
    description: "Funds electricity generation, gas pipelines, and solar capacity upgrades",
    explanation:
      "Addresses seasonal electricity deficits, aging thermal plants, and industrial gas demand.",
    policyDomain: "environment",
    subCategory: "Grid infrastructure",
    nationalOnly: true,
    budgetCategory: "infrastructure",
    effectTarget: {
      metricCategoryId: "infrastructure",
      metricId: "powerGridReliability",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "infrastructure", metricId: "powerGridReliability", weight: 0.8 },
      { metricCategoryId: "environment", metricId: "renewableEnergy", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: irPositions("Energy"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_energy_grid_act",
        [
          {
            name: "Emergency Grid Modernization",
            explanation: "Accelerated state buildout of generation and transmission lines",
            stance: "left",
            economic: -2,
          },
          {
            name: "Baseline Grid Maintenance",
            explanation: "Standard capital maintenance across power utilities",
            stance: "center",
            economic: 0,
          },
          {
            name: "Independent Power Producer Access",
            explanation: "Open grid contracts to private solar and gas developers",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.034, 0.02, 0.01]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_defense_deterrence",
    countryScope: "ir",
    name: "Defense & Missile Industry Appropriations",
    description: "Sets annual allocations for Artesh, IRGC deterrence, and domestic arms output",
    explanation:
      "Balances conventional readiness, drone and missile deterrence programs, and fiscal pressure.",
    policyDomain: "defense",
    subCategory: "Defense appropriations",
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
    positions: irPositions("National Security and Foreign Policy"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_defense_deterrence",
        [
          {
            name: "Expanded Deterrence Posture",
            explanation: "Higher funding for air defense, missile brigades, and drones",
            stance: "left",
            economic: -2,
          },
          {
            name: "Standard Defense Allocation",
            explanation: "Maintain existing Artesh and IRGC operational readiness",
            stance: "center",
            economic: 0,
          },
          {
            name: "Fiscal Containment Posture",
            explanation: "Cap procurement to relieve pressure on the national budget",
            stance: "right",
            economic: 2,
          },
        ],
        "economic"
      ),
      [0.052, 0.035, 0.022]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_social_welfare_act",
    countryScope: "ir",
    name: "Social Security & Cash Transfer Act",
    description: "Sets pension support, food coupons, and cash transfers for households",
    explanation:
      "Mitigates the social impact of high inflation and currency depreciation on low-income families.",
    policyDomain: "welfare",
    subCategory: "Social protection",
    nationalOnly: true,
    budgetCategory: "socialSecurity",
    effectTarget: { metricCategoryId: "social", metricId: "foodInsecurity", scope: "national" },
    effectTargetsWeighted: [
      { metricCategoryId: "social", metricId: "foodInsecurity", weight: -0.6 },
      { metricCategoryId: "social", metricId: "socialCohesion", weight: 0.5 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.6 },
    ],
    positions: irPositions("Social Affairs"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_social_welfare_act",
        [
          {
            name: "Inflation-Indexed Transfers",
            explanation: "Expand direct cash and staple-food voucher payments",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Social Protection",
            explanation: "Baseline pension and targeted household relief",
            stance: "center",
            economic: 0,
          },
          {
            name: "Targeted Austerity Relief",
            explanation: "Limit cash transfers to lower-income deciles only",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.072, 0.055, 0.034]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_universal_health_plan",
    countryScope: "ir",
    name: "Health Transformation Plan",
    description: "Sets funding for public hospitals, clinics, and essential medicine access",
    explanation:
      "Supports domestic pharmaceutical production and lowers out-of-pocket medical costs.",
    policyDomain: "healthcare",
    subCategory: "Public health",
    nationalOnly: true,
    budgetCategory: "healthcare",
    effectTarget: {
      metricCategoryId: "healthcare",
      metricId: "affordabilityIndex",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "healthcare", metricId: "affordabilityIndex", weight: 0.7 },
      { metricCategoryId: "healthcare", metricId: "lifeExpectancy", weight: 0.4 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: irPositions("Health and Medical Treatment"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_universal_health_plan",
        [
          {
            name: "Expanded Public Health Coverage",
            explanation: "Subsidize hospital fees and domestic pharmaceutical stockpiles",
            stance: "left",
            economic: -3,
          },
          {
            name: "Baseline Health Plan",
            explanation: "Maintain national insurance and provincial hospital networks",
            stance: "center",
            economic: 0,
          },
          {
            name: "Private Clinic Co-Pay Model",
            explanation: "Reduce public subsidies and widen private insurance tiers",
            stance: "right",
            economic: 3,
          },
        ],
        "economic"
      ),
      [0.044, 0.03, 0.018]
    ),
    source: "seed",
    isPermanent: true,
  },
  {
    _id: "ir_higher_education_act",
    countryScope: "ir",
    name: "Universities & Technical Education Act",
    description: "Funds public schools, engineering universities, and vocational training",
    explanation:
      "Supports Iran's strong STEM graduate pipeline and regional technical institutions.",
    policyDomain: "education",
    subCategory: "Education funding",
    nationalOnly: true,
    budgetCategory: "education",
    effectTarget: {
      metricCategoryId: "education",
      metricId: "workforceSkill",
      scope: "national",
    },
    effectTargetsWeighted: [
      { metricCategoryId: "education", metricId: "workforceSkill", weight: 0.8 },
      { metricCategoryId: "education", metricId: "literacyRate", weight: 0.3 },
      { metricCategoryId: "economic", metricId: "economicFreedom", weight: -0.35 },
      { metricCategoryId: "governance", metricId: "budgetBalance", weight: -0.5 },
    ],
    positions: irPositions("Education and Research"),
    policyOptions: withGdpFractionCosts(
      policyOptions(
        "ir_higher_education_act",
        [
          {
            name: "Expanded Public STEM Investment",
            explanation: "Increase teacher salaries and public university research grants",
            stance: "left",
            economic: -3,
          },
          {
            name: "Standard Education Budget",
            explanation: "Maintain core schooling and technical institute funding",
            stance: "center",
            economic: 0,
          },
          {
            name: "Tuition & Private Campus Model",
            explanation: "Shift greater funding share to private universities",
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
];

export default irLegislationTypes;
