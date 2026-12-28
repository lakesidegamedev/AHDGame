import type { QuestionChapterDef } from "../chapters";

export const ITALY_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "it_center",
    fromYear: 1950,
    title: "The Shrinking Center",
    prompt:
      "The center parties are short of a safe majority. Reform with their small partners, or lean on the monarchists?",
    opening: 5,
    left: {
      name: "Center and reform",
      argument: "Land, housing and jobs are what keep voters loyal to the republic.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "it_reform_center",
        name: "Reforming Center",
        description: "The center parties govern together on a program of land and housing.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Center and order",
      argument: "Monarchist votes give a steady majority without changing the cabinet's course.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_order_center",
        name: "Center of Order",
        description: "Conservative votes keep the cabinet safe, and the unions outside.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "it_divided_south",
        name: "Divided South",
        description: "Industry, roads and schools are concentrated in the north.",
        effects: { productivityGrowth: -0.2 },
      },
      {
        id: "it_fragile_majorities",
        name: "Fragile Majorities",
        description: "Cabinets depend on small partners who can each walk out.",
        effects: { investorConfidence: -0.01 },
      },
    ],
    events: [
      {
        id: "it_land_occupations",
        title: "Farmhands Occupy Idle Estates",
        description: "Laborers in the south have begun farming land its owners left empty.",
        choices: [
          {
            label: "Speed up land reform",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Protect the owners",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "it_cave_dwellings",
        title: "Families Still Living in Caves",
        description:
          "Inspectors report thousands of families in Matera's cave dwellings without water or light.",
        choices: [
          {
            label: "Build new quarters now",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Wait for a balanced budget",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "In June 1953 the center coalition won 49.9 percent, just short of its majority bonus; the cabinet formed that August relied on outside support that included the monarchists. Land reform and the southern fund date from 1950, the Matera rehousing law from 1952.",
  },
  {
    id: "it_opening",
    fromYear: 1958,
    title: "The Opening",
    prompt:
      "Factories are booming and the center needs partners. Should it open to the socialists?",
    opening: 0,
    legacy: { it_reform_center: -15, it_order_center: 15 },
    left: {
      name: "Opening to the left",
      argument: "Bringing in the socialists gives workers a stake in the boom they built.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "it_reform_coalition",
        name: "Center-Left Coalition",
        description: "A majority with a mandate for schools, public power and planning.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Keep the center closed",
      argument: "The boom rests on confidence, and new partners will want to spend it.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_closed_center",
        name: "Closed Center",
        description: "The old majority holds, and business knows what to expect.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "it_economic_miracle",
        name: "Economic Miracle",
        description: "Cars, refrigerators and scooters pour out of northern plants.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "it_trains_north",
        name: "The Trains North",
        description: "Southern families leave for northern cities faster than homes can be built.",
        effects: { approval: -0.01 },
      },
    ],
    events: [
      {
        id: "it_public_power",
        title: "Who Should Own the Power Stations?",
        description:
          "Private electric companies charge rural districts more, and reformers want one public grid.",
        choices: [
          {
            label: "Take power into public hands",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Regulate the companies",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "it_middle_school",
        title: "One School for Every Child",
        description:
          "A bill would end the split between academic and vocational schooling at eleven.",
        choices: [
          {
            label: "Create a single middle school",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Keep the two tracks",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "The boom ran from about 1958 to 1963. Electricity was nationalized and the single middle school created in 1962; socialists entered the cabinet in 1963.",
  },
  {
    id: "it_strain",
    fromYear: 1968,
    title: "Years of Strain",
    prompt:
      "Strikes, protest and political violence test the state. Answer with reform or with emergency powers?",
    opening: -5,
    legacy: { it_reform_coalition: -15, it_closed_center: 15 },
    left: {
      name: "Answer with reform",
      argument: "Rights at work and in the family give people reasons to defend the state.",
      effects: { approval: 0.03, productivityGrowth: -0.2 },
      settlesInto: {
        id: "it_rights_settlement",
        name: "Rights Settlement",
        description: "New rights at work and at home have the force of law.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Answer with order",
      argument: "No reform can take root while citizens are afraid to go out.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_emergency_laws",
        name: "Emergency Laws",
        description: "Police and courts hold wider powers than in ordinary times.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "it_hot_factories",
        name: "Restless Factories",
        description: "Strikes break out plant by plant, often ahead of the unions.",
        effects: { productivityGrowth: -0.2 },
      },
      {
        id: "it_political_violence",
        name: "Political Violence",
        description: "Armed groups of rival extremes attack public life.",
        effects: { investorConfidence: -0.01, approval: -0.01 },
      },
    ],
    events: [
      {
        id: "it_factory_councils",
        title: "Factory Councils Ask for a Voice",
        description: "Elected delegates in the northern plants want a say over pace and layoffs.",
        choices: [
          {
            label: "Recognize the councils",
            toward: "left",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
          {
            label: "Leave it to the employers",
            toward: "right",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "it_family_law",
        title: "A Vote on Family Law",
        description:
          "Campaigners on both sides fill the squares over whether divorce should be legal.",
        choices: [
          {
            label: "Defend the right to divorce",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Back repeal",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "Factory councils replaced the older internal commissions after the 1969 strikes; the workers' statute dates from 1970, the divorce referendum from 1974, and special public-order laws from 1975.",
  },
  {
    id: "it_wages",
    fromYear: 1980,
    title: "The Price of Growth",
    prompt: "Pay rises with prices and debt rises with both. Protect wages or break the spiral?",
    opening: -20,
    legacy: { it_rights_settlement: -10, it_emergency_laws: 10 },
    left: {
      name: "Protect the pay packet",
      argument: "Workers did not cause inflation and should not pay for ending it.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "it_indexed_wages",
        name: "Indexed Wages",
        description: "Pay still follows prices by right.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Break the spiral",
      argument: "Every automatic raise feeds the next price rise.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_wage_restraint",
        name: "Wage Restraint",
        description: "Unions and employers settle pay ahead of inflation.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "it_third_italy",
        name: "Workshop Districts",
        description: "Small family firms in the center and northeast sell to the world.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "it_party_patronage",
        name: "Jobs for the Parties",
        description: "Posts in state firms and broadcasting are shared out between parties.",
        effects: { investorConfidence: -0.02 },
      },
    ],
    events: [
      {
        id: "it_wage_points",
        title: "Cutting the Cost-of-Living Raise",
        description: "The treasury proposes trimming this year's automatic pay increase.",
        choices: [
          {
            label: "Leave it whole",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Trim it by decree",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "it_managers_march",
        title: "Office Staff March to End a Strike",
        description: "Thousands of supervisors demand that a long car plant strike end.",
        choices: [
          {
            label: "Back the strikers",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Call for a return to work",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "A car plant dispute in Turin ended after a march by supervisors in October 1980. The wage index was cut by decree in February 1984, and voters upheld the cut in June 1985.",
  },
  {
    id: "it_regions",
    fromYear: 1992,
    title: "Rome and the Regions",
    prompt:
      "Old loyalties are breaking up. Should Rome hold the money, or the regions that raise it?",
    opening: 0,
    legacy: { it_indexed_wages: -10, it_wage_restraint: 10 },
    left: {
      name: "One national purse",
      argument: "A child in Calabria deserves the same school as one in Lombardy.",
      effects: { approval: 0.02, investorConfidence: -0.02 },
      settlesInto: {
        id: "it_solidarity_republic",
        name: "Shared Purse",
        description: "Rome evens out services between rich and poor regions.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Fiscal federalism",
      argument: "Regions that spend their own taxes spend them with more care.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_federal_republic",
        name: "Federal Turn",
        description: "Regions raise and spend much more of their own money.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "it_clean_hands",
        name: "Trials in Public Life",
        description: "Corruption cases have emptied the front rows of the old parties.",
        effects: { approval: -0.01, investorConfidence: -0.01 },
      },
      {
        id: "it_heavy_debt",
        name: "Heavy Public Debt",
        description: "Interest takes a large bite of every budget.",
        effects: { investorConfidence: -0.01 },
      },
    ],
    events: [
      {
        id: "it_hospital_money",
        title: "Hospitals Run Out by November",
        description: "Southern health authorities ask Rome to cover another shortfall.",
        choices: [
          {
            label: "Cover it",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Make regions balance",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "it_northern_taxes",
        title: "Northern Mayors Withhold a Transfer",
        description: "Town halls say too little of what they send to Rome comes back.",
        choices: [
          {
            label: "Insist on the transfer",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: -0.01 },
          },
          {
            label: "Let them keep a share",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "Corruption inquiries from 1992 broke the governing parties. A 2001 constitutional reform widened regional powers, and fiscal federalism was enacted in 2009.",
  },
  {
    id: "it_budget_rules",
    fromYear: 2010,
    title: "Room to Spend",
    prompt: "Debt is high and growth is slow. Spend to grow, or save to be trusted?",
    opening: 5,
    legacy: { it_solidarity_republic: -10, it_federal_republic: 10 },
    left: {
      name: "Spend to grow",
      argument: "An economy that shrinks can never pay down its debt.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "it_growth_first",
        name: "Growth First",
        description: "Public investment comes before the deficit target.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Save to be trusted",
      argument: "Lower borrowing costs free more money than any deficit can.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "it_trusted_borrower",
        name: "Trusted Borrower",
        description: "Lenders ask for less because budgets hold.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    treatyPull: { common_currency: "right" },
    conditions: [
      {
        id: "it_ageing",
        name: "An Ageing Country",
        description: "Fewer workers support more pensions each year.",
        effects: { productivityGrowth: -0.1 },
      },
      {
        id: "it_young_leave",
        name: "Graduates Leave",
        description: "Many young people build careers abroad.",
        effects: { productivityGrowth: -0.1 },
      },
    ],
    events: [
      {
        id: "it_pension_age",
        title: "The Pension Age Again",
        description: "A plan to raise the retirement age has filled the squares.",
        choices: [
          {
            label: "Leave it alone",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Raise it",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "it_old_bridges",
        title: "Bridges Past Their Years",
        description: "Engineers list hundreds of road bridges that need urgent work.",
        choices: [
          {
            label: "Borrow and rebuild",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Repair within the budget",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "The 2011 debt crisis brought a major pension reform and, in 2012, a balanced-budget clause in the constitution. A motorway bridge collapse in 2018 put maintenance at the center of debate.",
  },
];
