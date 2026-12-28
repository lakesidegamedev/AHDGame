/**
 * Powers for the ministries most countries share.
 *
 * Nigeria and every country on the shared cabinet list (France, Italy, Brazil
 * and the rest) use these seat ids. The tables name no country, so any of them
 * can show the text as it is. Effect sizes match the US and UK ministries.
 */
import type {
  CabinetPositionMechanics,
  MinisterialOrderConfig,
  TierOption,
} from "./cabinetMechanicsTypes";
import { DEFAULT_ORDER_DURATION } from "./cabinetMechanicsTypes";

type Effects = Record<string, number>;
type Stance = readonly [id: string, label: string, description: string, effects: Effects];
type Action = readonly [name: string, description: string, effects: Effects];
type Order = readonly [id: string, name: string, description: string, effects: Effects];

interface SharedPowers {
  tier: readonly [name: string, description: string, first: Stance, second: Stance];
  region: Action;
  emergency: Action;
  orders: readonly [Order, Order];
  bondProfile?: CabinetPositionMechanics["bondProfile"];
}

const POWERS: Record<string, SharedPowers> = {
  secretary_to_government: {
    tier: [
      "Government Coordination",
      "Decide how ministries work together: open government or tight message control.",
      [
        "open_government",
        "Open Government",
        "Publish more of the government's work. Raises transparency, costs a little of the budget balance.",
        { "governance.governmentTransparency": 0.02, "governance.budgetBalance": -0.01 },
      ],
      [
        "message_control",
        "Message Control",
        "Keep ministries on one message. Raises social cohesion, slightly lowers transparency.",
        { "social.socialCohesion": 0.02, "governance.governmentTransparency": -0.01 },
      ],
    ],
    region: [
      "Regional Delivery Unit",
      "Send a delivery team to one region to raise public trust there.",
      { "governance.publicTrust": 0.05 },
    ],
    emergency: [
      "Crisis Coordination",
      "Coordinate the response to a crisis in one region, raising trust and social cohesion for a time.",
      { "governance.publicTrust": 0.06, "social.socialCohesion": 0.06 },
    ],
    orders: [
      [
        "shared_delivery_review",
        "Delivery Review",
        "Review how well ministries deliver, for a temporary rise in public trust.",
        { "governance.publicTrust": 0.04 },
      ],
      [
        "shared_open_records",
        "Open Records Drive",
        "Release government records, for a temporary rise in transparency.",
        { "governance.governmentTransparency": 0.04 },
      ],
    ],
  },
  minister_of_finance: {
    tier: [
      "Fiscal Policy",
      "Set the balance between growth and sound finances.",
      [
        "austerity",
        "Fiscal Restraint",
        "Protect the budget balance. Growth slows and poverty rises slightly.",
        {
          "governance.budgetBalance": 0.03,
          "economic.gdpGrowth": -0.02,
          "economic.povertyRate": 0.01,
        },
      ],
      [
        "expansion",
        "Expansion",
        "Put growth first. Poverty falls slightly and the budget balance weakens.",
        {
          "economic.gdpGrowth": 0.02,
          "economic.povertyRate": -0.01,
          "governance.budgetBalance": -0.03,
        },
      ],
    ],
    region: [
      "Regional Development Fund",
      "Direct development money to one region, raising growth and reducing poverty.",
      { "economic.gdpGrowth": 0.04, "economic.povertyRate": -0.03 },
    ],
    emergency: [
      "Emergency Economic Support",
      "Send emergency support to one region, raising growth and easing living costs for a time.",
      { "economic.gdpGrowth": 0.08, "economic.costOfLiving": -0.04 },
    ],
    orders: [
      [
        "shared_budget_review",
        "Emergency Budget Review",
        "Find savings in the national budget, for a temporary rise in growth.",
        { "economic.gdpGrowth": 0.03 },
      ],
      [
        "shared_jobs_stimulus",
        "Jobs Stimulus",
        "Fund a short jobs stimulus, for a temporary fall in unemployment.",
        { "economic.unemploymentRate": -0.03 },
      ],
    ],
    bondProfile: {
      name: "Government Bond Maturities",
      description: "Choose how new government debt is split between shorter and longer bonds.",
    },
  },
  minister_of_petroleum_resources: {
    tier: [
      "Petroleum Policy",
      "Choose between selling more abroad and keeping fuel cheap at home.",
      [
        "export_first",
        "Export First",
        "Sell more abroad. Improves the trade balance and raises living costs.",
        { "economic.tradeBalance": 0.02, "economic.costOfLiving": 0.01 },
      ],
      [
        "domestic_supply",
        "Domestic Supply",
        "Keep more fuel at home. Lowers living costs and weakens the trade balance.",
        { "economic.costOfLiving": -0.02, "economic.tradeBalance": -0.01 },
      ],
    ],
    region: [
      "Producing Region Investment",
      "Invest in one producing region to raise its growth.",
      { "economic.gdpGrowth": 0.04 },
    ],
    emergency: [
      "Emergency Fuel Release",
      "Release fuel reserves in one region, lowering living costs for a time.",
      { "economic.costOfLiving": -0.05, "economic.gdpGrowth": 0.05 },
    ],
    orders: [
      [
        "shared_export_licensing",
        "Export Licensing Round",
        "Open a new licensing round, for a temporary rise in the trade balance.",
        { "economic.tradeBalance": 0.04 },
      ],
      [
        "shared_fuel_price_support",
        "Fuel Price Support",
        "Support fuel prices at the pump, for a temporary fall in living costs.",
        { "economic.costOfLiving": -0.03 },
      ],
    ],
  },
  minister_of_defence: {
    tier: [
      "Military Readiness",
      "Set how prepared the armed forces are, and what that costs.",
      [
        "reduced",
        "Reduced",
        "Stand forces down. Helps the budget balance and lowers public safety confidence.",
        { "governance.budgetBalance": 0.02, "publicSafety.publicSafetyConfidence": -0.02 },
      ],
      [
        "elevated",
        "Elevated",
        "Keep forces ready. Raises public safety confidence and costs the budget.",
        { "publicSafety.publicSafetyConfidence": 0.02, "governance.budgetBalance": -0.02 },
      ],
    ],
    region: [
      "Garrison Support",
      "Base more personnel in one region, raising trust and cutting unemployment.",
      { "governance.publicTrust": 0.03, "economic.unemploymentRate": -0.03 },
    ],
    emergency: [
      "Emergency Deployment",
      "Deploy troops to help one region, raising public safety confidence for a time.",
      { "publicSafety.publicSafetyConfidence": 0.12, "social.socialCohesion": -0.04 },
    ],
    orders: [
      [
        "shared_defence_review",
        "National Defence Review",
        "Review the country's defences, for a temporary rise in public safety confidence.",
        { "publicSafety.publicSafetyConfidence": 0.04 },
      ],
      [
        "shared_veterans_support",
        "Veterans Support",
        "Help veterans into work, for a temporary fall in unemployment.",
        { "economic.unemploymentRate": -0.03 },
      ],
    ],
  },
  minister_of_foreign_affairs: {
    tier: [
      "Diplomatic Stance",
      "Decide what the country's diplomats put first.",
      [
        "commercial",
        "Commercial Diplomacy",
        "Win export deals. Improves the trade balance and raises living costs slightly.",
        { "economic.tradeBalance": 0.02, "economic.costOfLiving": 0.01 },
      ],
      [
        "supply_security",
        "Supply Security",
        "Secure cheaper imports. Lowers living costs and weakens the trade balance slightly.",
        { "economic.costOfLiving": -0.02, "economic.tradeBalance": -0.01 },
      ],
    ],
    region: [
      "Investment Mission",
      "Bring foreign investors to one region to raise its growth.",
      { "economic.gdpGrowth": 0.04 },
    ],
    emergency: [
      "Crisis Diplomacy",
      "Secure urgent supplies for one region, raising growth and easing living costs for a time.",
      { "economic.gdpGrowth": 0.05, "economic.costOfLiving": -0.04 },
    ],
    orders: [
      [
        "shared_diplomatic_summit",
        "Diplomatic Summit",
        "Host a summit with trade partners, for a temporary rise in the trade balance.",
        { "economic.tradeBalance": 0.04 },
      ],
      [
        "shared_relief_mission",
        "International Relief Mission",
        "Lead a relief mission abroad, for a temporary rise in public trust.",
        { "governance.publicTrust": 0.04 },
      ],
    ],
  },
  minister_of_interior: {
    tier: [
      "Internal Security",
      "Set how strictly police and borders are run.",
      [
        "relaxed",
        "Relaxed",
        "Lighter checks. Lowers living costs, and crime rises.",
        { "publicSafety.crimeRate": 0.02, "economic.costOfLiving": -0.02 },
      ],
      [
        "strict",
        "Strict",
        "Tighter checks. Crime falls, and living costs rise.",
        { "publicSafety.crimeRate": -0.02, "economic.costOfLiving": 0.02 },
      ],
    ],
    region: [
      "Policing Priority",
      "Send extra police to one region to cut crime there.",
      { "publicSafety.crimeRate": -0.05 },
    ],
    emergency: [
      "Emergency Policing",
      "Surge police into one region. Crime falls for a time, and social cohesion drops there.",
      { "publicSafety.crimeRate": -0.12, "social.socialCohesion": -0.05 },
    ],
    orders: [
      [
        "shared_policing_directive",
        "Policing Directive",
        "Put more officers on patrol, for a temporary fall in crime.",
        { "publicSafety.crimeRate": -0.04 },
      ],
      [
        "shared_public_safety_campaign",
        "Public Safety Campaign",
        "Run a national safety campaign, for a temporary rise in public safety confidence.",
        { "publicSafety.publicSafetyConfidence": 0.04 },
      ],
    ],
  },
  minister_of_justice: {
    tier: [
      "Justice Policy",
      "Choose between rehabilitation and tougher sentences.",
      [
        "rehabilitation",
        "Rehabilitation",
        "Help offenders reform. Reoffending falls and crime rises slightly.",
        { "publicSafety.recidivismRate": -0.02, "publicSafety.crimeRate": 0.01 },
      ],
      [
        "tough_sentencing",
        "Tough Sentencing",
        "Pass longer sentences. Crime falls and reoffending rises slightly.",
        { "publicSafety.crimeRate": -0.02, "publicSafety.recidivismRate": 0.01 },
      ],
    ],
    region: [
      "Anti-Corruption Office",
      "Open an anti-corruption office in one region to cut corruption there.",
      { "governance.corruptionIndex": -0.05 },
    ],
    emergency: [
      "Special Prosecutor",
      "Appoint a special prosecutor in one region. Corruption falls and trust rises for a time.",
      { "governance.corruptionIndex": -0.08, "governance.publicTrust": 0.04 },
    ],
    orders: [
      [
        "shared_judicial_reform",
        "Judicial Reform",
        "Tighten rules for judges and officials, for a temporary fall in corruption.",
        { "governance.corruptionIndex": -0.04 },
      ],
      [
        "shared_court_backlog",
        "Court Backlog Drive",
        "Clear waiting cases, for a temporary fall in crime.",
        { "publicSafety.crimeRate": -0.03 },
      ],
    ],
  },
  minister_of_health: {
    tier: [
      "Health Priorities",
      "Decide whether money goes to preventing illness or treating it.",
      [
        "prevention",
        "Prevention",
        "Fund prevention. Preventable deaths fall and care becomes slightly less affordable.",
        { "healthcare.preventableMortality": -0.02, "healthcare.affordabilityIndex": -0.01 },
      ],
      [
        "treatment",
        "Affordable Treatment",
        "Fund treatment. Care becomes more affordable and preventable deaths rise slightly.",
        { "healthcare.affordabilityIndex": 0.02, "healthcare.preventableMortality": 0.01 },
      ],
    ],
    region: [
      "Regional Health Investment",
      "Invest in one region's health services and emergency preparedness.",
      { "healthcare.affordabilityIndex": 0.04, "healthcare.publicHealthPreparedness": 0.03 },
    ],
    emergency: [
      "Public Health Emergency",
      "Send medical teams to one region, cutting preventable deaths for a time.",
      { "healthcare.preventableMortality": -0.1, "healthcare.publicHealthPreparedness": 0.08 },
    ],
    orders: [
      [
        "shared_vaccination_drive",
        "Vaccination Drive",
        "Run a national vaccination drive, for a temporary fall in preventable deaths.",
        { "healthcare.preventableMortality": -0.04 },
      ],
      [
        "shared_clinic_funding",
        "Clinic Funding",
        "Give clinics extra money, for a temporary rise in health care affordability.",
        { "healthcare.affordabilityIndex": 0.04 },
      ],
    ],
  },
  minister_of_education: {
    tier: [
      "Education Focus",
      "Choose between job skills and academic results.",
      [
        "vocational",
        "Vocational",
        "Teach job skills. Workforce skill rises and test results slip slightly.",
        { "education.workforceSkill": 0.03, "education.testPerformance": -0.01 },
      ],
      [
        "academic",
        "Academic",
        "Focus on classroom results. Test results rise and workforce skill slips slightly.",
        { "education.testPerformance": 0.03, "education.workforceSkill": -0.01 },
      ],
    ],
    region: [
      "School Improvement",
      "Send teachers and money to one region to raise results and literacy.",
      { "education.testPerformance": 0.04, "education.literacyRate": 0.03 },
    ],
    emergency: [
      "Emergency School Support",
      "Support schools in one region, raising results and skills for a time.",
      { "education.testPerformance": 0.06, "education.workforceSkill": 0.08 },
    ],
    orders: [
      [
        "shared_teacher_recruitment",
        "Teacher Recruitment",
        "Hire more teachers, for a temporary rise in test results.",
        { "education.testPerformance": 0.04 },
      ],
      [
        "shared_literacy_campaign",
        "Literacy Campaign",
        "Run a national reading campaign, for a temporary rise in literacy.",
        { "education.literacyRate": 0.04 },
      ],
    ],
  },
  minister_of_works_housing: {
    tier: [
      "Public Works Focus",
      "Decide whether crews build roads or homes first.",
      [
        "roads",
        "Roads First",
        "Repair roads first. Roads improve and homelessness rises slightly.",
        { "infrastructure.roadCondition": 0.03, "social.homelessnessRate": 0.01 },
      ],
      [
        "homes",
        "Homes First",
        "Build homes first. Homelessness falls and roads slip slightly.",
        { "social.homelessnessRate": -0.03, "infrastructure.roadCondition": -0.01 },
      ],
    ],
    region: [
      "Regional Works Program",
      "Direct building crews to one region to improve roads and close investment gaps.",
      {
        "infrastructure.roadCondition": 0.05,
        "infrastructure.infrastructureInvestmentGap": -0.03,
      },
    ],
    emergency: [
      "Emergency Repairs",
      "Send repair crews to one region, improving its roads for a time.",
      { "infrastructure.roadCondition": 0.12 },
    ],
    orders: [
      [
        "shared_road_repairs",
        "Road Repair Program",
        "Fix the worst roads, for a temporary rise in road condition.",
        { "infrastructure.roadCondition": 0.04 },
      ],
      [
        "shared_housing_program",
        "Housing Program",
        "Open emergency homes, for a temporary fall in homelessness.",
        { "social.homelessnessRate": -0.04 },
      ],
    ],
  },
  minister_of_power: {
    tier: [
      "Power Supply Policy",
      "Choose between a steadier grid and cleaner power.",
      [
        "grid_first",
        "Grid First",
        "Run the plants that are always available. The grid is steadier and emissions rise.",
        { "infrastructure.powerGridReliability": 0.02, "environment.carbonEmissions": 0.02 },
      ],
      [
        "clean_power",
        "Clean Power",
        "Bring in renewables. Emissions fall and the grid is slightly less steady.",
        {
          "environment.renewableEnergy": 0.03,
          "environment.carbonEmissions": -0.02,
          "infrastructure.powerGridReliability": -0.01,
        },
      ],
    ],
    region: [
      "Regional Grid Upgrade",
      "Upgrade one region's grid to make its power more reliable.",
      { "infrastructure.powerGridReliability": 0.05 },
    ],
    emergency: [
      "Emergency Power",
      "Bring generators to one region, making power more reliable for a time.",
      { "infrastructure.powerGridReliability": 0.1 },
    ],
    orders: [
      [
        "shared_grid_maintenance",
        "Grid Maintenance",
        "Repair the national grid, for a temporary rise in reliability.",
        { "infrastructure.powerGridReliability": 0.04 },
      ],
      [
        "shared_renewable_tender",
        "Renewable Tender",
        "Tender new renewable power, for a temporary rise in renewable energy.",
        { "environment.renewableEnergy": 0.04 },
      ],
    ],
  },
  minister_of_agriculture: {
    tier: [
      "Farm Policy",
      "Decide how much the state supports farmers and food prices.",
      [
        "market",
        "Market Farming",
        "Let the market lead. More small businesses open and food insecurity rises.",
        { "economic.smallBusinessFormation": 0.02, "social.foodInsecurity": 0.02 },
      ],
      [
        "subsidized",
        "Farm Support",
        "Subsidize farms. Food insecurity falls and fewer small businesses open.",
        { "social.foodInsecurity": -0.02, "economic.smallBusinessFormation": -0.01 },
      ],
    ],
    region: [
      "Rural Development",
      "Support farms and villages in one region, cutting hunger and poverty.",
      { "social.foodInsecurity": -0.04, "economic.povertyRate": -0.03 },
    ],
    emergency: [
      "Emergency Food Aid",
      "Send food to one region, cutting hunger and poverty for a time.",
      { "social.foodInsecurity": -0.1, "economic.povertyRate": -0.04 },
    ],
    orders: [
      [
        "shared_food_security",
        "Food Security Drive",
        "Stock up on basic foods, for a temporary fall in food insecurity.",
        { "social.foodInsecurity": -0.04 },
      ],
      [
        "shared_rural_grants",
        "Rural Grants",
        "Pay grants to poor farming areas, for a temporary fall in poverty.",
        { "economic.povertyRate": -0.03 },
      ],
    ],
  },
  minister_of_trade_industry: {
    tier: [
      "Trade Policy",
      "Choose between protecting local firms and opening the market.",
      [
        "protection",
        "Protect Local Firms",
        "Shield local firms. More small businesses open and living costs rise.",
        { "economic.smallBusinessFormation": 0.02, "economic.costOfLiving": 0.02 },
      ],
      [
        "open_market",
        "Open Market",
        "Let more imports in. Living costs fall and fewer small businesses open.",
        { "economic.costOfLiving": -0.02, "economic.smallBusinessFormation": -0.01 },
      ],
    ],
    region: [
      "Industrial Zone",
      "Back an industrial zone in one region to raise growth and new businesses.",
      { "economic.gdpGrowth": 0.04, "economic.smallBusinessFormation": 0.03 },
    ],
    emergency: [
      "Emergency Industry Support",
      "Support firms in one region, raising growth and easing living costs for a time.",
      { "economic.gdpGrowth": 0.06, "economic.costOfLiving": -0.04 },
    ],
    orders: [
      [
        "shared_trade_mission",
        "Trade Mission",
        "Take firms abroad to win orders, for a temporary rise in the trade balance.",
        { "economic.tradeBalance": 0.04 },
      ],
      [
        "shared_small_business",
        "Small Business Program",
        "Help people start firms, for a temporary rise in new small businesses.",
        { "economic.smallBusinessFormation": 0.04 },
      ],
    ],
  },
  minister_of_labour: {
    tier: [
      "Labor Policy",
      "Set the balance between easier hiring and stronger worker rights.",
      [
        "flexible",
        "Flexible Hiring",
        "Make hiring easier. Unemployment falls and income inequality rises.",
        { "economic.unemploymentRate": -0.02, "social.incomeInequality": 0.02 },
      ],
      [
        "worker_rights",
        "Worker Rights",
        "Strengthen worker rights. Income inequality falls and unemployment rises slightly.",
        { "social.incomeInequality": -0.02, "economic.unemploymentRate": 0.01 },
      ],
    ],
    region: [
      "Regional Jobs Program",
      "Fund jobs in one region to cut unemployment there.",
      { "economic.unemploymentRate": -0.05 },
    ],
    emergency: [
      "Emergency Jobs Scheme",
      "Create emergency jobs in one region, cutting unemployment for a time.",
      { "economic.unemploymentRate": -0.1 },
    ],
    orders: [
      [
        "shared_jobs_program",
        "National Jobs Program",
        "Match people with open jobs, for a temporary fall in unemployment.",
        { "economic.unemploymentRate": -0.04 },
      ],
      [
        "shared_return_to_work",
        "Return to Work Drive",
        "Help people back into work, for a temporary rise in labor participation.",
        { "economic.laborParticipation": 0.04 },
      ],
    ],
  },
  minister_of_information: {
    tier: [
      "Media Policy",
      "Decide how much the state shapes the news.",
      [
        "free_press",
        "Free Press",
        "Leave the press alone. Press freedom rises and social cohesion slips slightly.",
        { "mediaInformation.pressFreedom": 0.02, "social.socialCohesion": -0.01 },
      ],
      [
        "state_messaging",
        "State Messaging",
        "Push the government's message. Social cohesion rises and press freedom falls.",
        { "social.socialCohesion": 0.02, "mediaInformation.pressFreedom": -0.02 },
      ],
    ],
    region: [
      "Regional Broadcasting",
      "Fund public broadcasting in one region to raise public trust.",
      { "governance.publicTrust": 0.04 },
    ],
    emergency: [
      "Emergency Broadcast",
      "Give one region clear, constant information in a crisis, raising trust for a time.",
      { "governance.publicTrust": 0.08 },
    ],
    orders: [
      [
        "shared_public_information",
        "Public Information Campaign",
        "Explain government services to the public, for a temporary rise in trust.",
        { "governance.publicTrust": 0.04 },
      ],
      [
        "shared_press_access",
        "Press Access Program",
        "Open more briefings to reporters, for a temporary rise in press freedom.",
        { "mediaInformation.pressFreedom": 0.04 },
      ],
    ],
  },
  minister_of_environment: {
    tier: [
      "Environmental Stance",
      "Choose between faster growth and lower emissions.",
      [
        "growth_priority",
        "Growth Priority",
        "Ease the rules on industry. Growth rises and so do emissions.",
        { "economic.gdpGrowth": 0.02, "environment.carbonEmissions": 0.03 },
      ],
      [
        "green_priority",
        "Green Priority",
        "Tighten the rules on industry. Emissions fall and growth slows slightly.",
        { "environment.carbonEmissions": -0.03, "economic.gdpGrowth": -0.01 },
      ],
    ],
    region: [
      "Clean Air Zone",
      "Cut emissions in one region.",
      { "environment.carbonEmissions": -0.06 },
    ],
    emergency: [
      "Pollution Emergency",
      "Limit the worst polluters in one region, cutting emissions for a time.",
      { "environment.carbonEmissions": -0.15 },
    ],
    orders: [
      [
        "shared_emissions_checks",
        "Emissions Checks",
        "Inspect large polluters, for a temporary fall in emissions.",
        { "environment.carbonEmissions": -0.05 },
      ],
      [
        "shared_clean_energy",
        "Clean Energy Program",
        "Support clean power, for a temporary rise in renewable energy.",
        { "environment.renewableEnergy": 0.04 },
      ],
    ],
  },
};

const stance = ([id, label, description, effects]: Stance): TierOption => ({
  id,
  label,
  description,
  effects,
});

/** Add the shared powers to a seat's own department, metrics and name. */
export function withSharedPowers(
  mechanics: Record<string, CabinetPositionMechanics>
): Record<string, CabinetPositionMechanics> {
  return Object.fromEntries(
    Object.entries(mechanics).map(([id, seat]) => {
      const powers = POWERS[id];
      if (!powers) return [id, seat];
      const [name, description, first, second] = powers.tier;
      // The defense budget reads this seat's stance by id and calls the middle one "standard".
      const neutral = stance(
        id === "minister_of_defence"
          ? ["standard", "Standard", "Keep normal readiness. No extra effects.", {}]
          : ["balanced", "Balanced", "Favor neither side. No extra effects.", {}]
      );
      const [regionName, regionDescription, regionEffects] = powers.region;
      const [emergencyName, emergencyDescription, emergencyEffects] = powers.emergency;
      return [
        id,
        {
          ...seat,
          regionalMetrics:
            seat.regionalMetrics.length > 0 ? seat.regionalMetrics : seat.nationalMetrics,
          tierSetting: {
            name,
            description,
            defaultTier: neutral.id,
            options: [stance(first), neutral, stance(second)],
          },
          regionalTarget: {
            name: regionName,
            description: regionDescription,
            effects: regionEffects,
          },
          emergency: {
            name: emergencyName,
            description: emergencyDescription,
            cost: 1,
            duration: DEFAULT_ORDER_DURATION,
            effects: emergencyEffects,
          },
          ...(powers.bondProfile ? { bondProfile: powers.bondProfile } : {}),
        },
      ];
    })
  );
}

/** Ministerial orders for every shared seat. */
export const SHARED_MINISTERIAL_ORDERS: Record<string, MinisterialOrderConfig[]> =
  Object.fromEntries(
    Object.entries(POWERS).map(([seatId, powers]) => [
      seatId,
      powers.orders.map(([id, name, description, effects]) => ({
        id,
        name,
        description,
        duration: DEFAULT_ORDER_DURATION,
        effects: Object.entries(effects).map(([metric, modifier]) => ({
          metric,
          modifier,
          scope: "national" as const,
        })),
      })),
    ])
  );
