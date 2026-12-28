import type { QuestionChapterDef } from "../chapters";

export const YUGOSLAVIA_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "yu_after_break",
    fromYear: 1950,
    title: "After the Break",
    prompt: "Moscow cast Yugoslavia out in 1948. Rely on Western aid, or mend the quarrel?",
    opening: -25,
    left: {
      name: "Work with the West",
      argument: "Grain, loans and arms are arriving now, when they are needed.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "yu_western_aid",
        name: "Western Lifeline",
        description: "Aid and trade from the West keep factories supplied.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Mend with Moscow",
      argument: "Normal relations would calm the eastern border and reopen old markets.",
      effects: { approval: 0.02, investorConfidence: -0.03 },
      settlesInto: {
        id: "yu_mended_quarrel",
        name: "Mended Quarrel",
        description: "Eastern trade returns, on terms both sides signed.",
        effects: { approval: 0.01, investorConfidence: -0.01 },
      },
    },
    treatyPull: {
      defence_community: "left",
      mutual_assistance: "right",
      joint_planning: "right",
      economic_union: "right",
      socialist_commonwealth: "right",
    },
    conditions: [
      {
        id: "yu_workers_councils",
        name: "Workers' Councils",
        description: "Employees elect the bodies that oversee their enterprises.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
      {
        id: "yu_border_alert",
        name: "Troops on the Border",
        description: "The army stays on alert along the eastern frontiers.",
        effects: { investorConfidence: -0.01 },
      },
    ],
    events: [
      {
        id: "yu_balkan_pact",
        title: "A Pact with Old Rivals",
        description: "Greece and Turkey offer closer cooperation on defense.",
        choices: [
          {
            label: "Deepen the pact",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
          {
            label: "Keep it to friendship",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "yu_leave_farms",
        title: "Peasants Leave the Collectives",
        description: "Farmers may now withdraw their land and animals, and most are doing so.",
        choices: [
          {
            label: "Let private farms trade freely",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
          {
            label: "Rebuild the cooperatives",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Expelled from the Soviet-led bloc in 1948; workers' councils began in 1950. A pact with Greece and Turkey was signed in February 1953, farmers left collectives from that March, and relations with Moscow were repaired in June 1955.",
  },
  {
    id: "yu_plan_market",
    fromYear: 1961,
    title: "Plan or Market",
    prompt:
      "Should Belgrade direct investment, or should enterprises keep and spend what they earn?",
    opening: 0,
    legacy: { yu_western_aid: 15, yu_mended_quarrel: -15 },
    left: {
      name: "Direct the investment",
      argument: "Without a plan, money flows to the places that already have it.",
      effects: { approval: 0.02, productivityGrowth: -0.2 },
      settlesInto: {
        id: "yu_planned_growth",
        name: "Planned Growth",
        description: "Federal funds decide where new factories go.",
        effects: { approval: 0.01, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "Let enterprises decide",
      argument: "Councils that keep their earnings have a reason to earn.",
      effects: { approval: -0.02, productivityGrowth: 0.2 },
      settlesInto: {
        id: "yu_market_socialism",
        name: "Market Socialism",
        description: "Worker-run firms compete for customers and credit.",
        effects: { approval: -0.01, productivityGrowth: 0.1 },
      },
    },
    conditions: [
      {
        id: "yu_non_aligned",
        name: "Between the Blocs",
        description: "A founder of the movement of states that join neither alliance.",
        effects: { investorConfidence: 0.01 },
      },
      {
        id: "yu_guest_workers",
        name: "Workers Abroad",
        description: "Hundreds of thousands earn in West European factories and send money home.",
        effects: { approval: -0.01, investorConfidence: 0.01 },
      },
    ],
    events: [
      {
        id: "yu_political_factory",
        title: "A Factory with No Customers",
        description: "A new plant was built where officials wanted it, and its goods pile up.",
        choices: [
          {
            label: "Cover its losses",
            toward: "left",
            effects: { approval: 0.01, productivityGrowth: -0.1 },
          },
          {
            label: "Let it fail or adapt",
            toward: "right",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "yu_open_border",
        title: "Open the Coast to Tourists",
        description: "Dropping visas would fill Adriatic hotels with foreign visitors.",
        choices: [
          {
            label: "Limit the numbers",
            toward: "left",
            effects: { approval: -0.01, productivityGrowth: -0.1 },
          },
          {
            label: "Open the border",
            toward: "right",
            effects: { approval: 0.01, productivityGrowth: 0.1 },
          },
        ],
      },
    ],
    basis:
      "The first non-aligned conference met in Belgrade in 1961. The 1965 reform cut back central planning in favor of enterprises, banks and local authorities.",
  },
  {
    id: "yu_center_republics",
    fromYear: 1971,
    title: "Center and Republics",
    prompt: "How much should Belgrade decide, and how much the six republics?",
    opening: 20,
    legacy: { yu_planned_growth: -15, yu_market_socialism: 15 },
    left: {
      name: "Federal center",
      argument: "One plan can move money from richer republics to poorer ones.",
      effects: { approval: -0.02, investorConfidence: 0.02 },
      settlesInto: {
        id: "yu_strong_federation",
        name: "Strong Federation",
        description: "Federal funds and federal plans take priority.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "The republics",
      argument: "Decisions made close to home are better informed and more widely accepted.",
      effects: { approval: 0.02, investorConfidence: -0.02 },
      settlesInto: {
        id: "yu_league_of_republics",
        name: "League of Republics",
        description: "The republics hold most powers and settle disputes between them.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    conditions: [
      {
        id: "yu_consensus",
        name: "Rule by Agreement",
        description: "Major federal decisions need every republic's consent.",
        effects: { approval: 0.01, investorConfidence: -0.01 },
      },
      {
        id: "yu_uneven_republics",
        name: "Uneven Republics",
        description: "Incomes in the north are several times those in the south.",
        effects: { productivityGrowth: -0.1 },
      },
    ],
    events: [
      {
        id: "yu_development_fund",
        title: "Who Pays for the South?",
        description:
          "Northern republics object to how much they pay into the federal development fund.",
        choices: [
          {
            label: "Keep the fund as it is",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let republics keep more",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "yu_foreign_earnings",
        title: "Whose Tourist Money?",
        description: "Coastal republics want to keep more of the foreign currency they earn.",
        choices: [
          {
            label: "Pool it in Belgrade",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let them keep it",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Constitutional amendments in 1971 and the 1974 constitution passed wide powers to the republics and required their agreement on many federal decisions. The federal fund for less developed areas dates from 1965.",
  },
  {
    id: "yu_union_terms",
    fromYear: 1986,
    title: "Terms of Union",
    prompt:
      "Debt and prices are straining the federation. Bind it closer, or agree on a looser one?",
    opening: 15,
    legacy: { yu_strong_federation: -15, yu_league_of_republics: 15 },
    left: {
      name: "Bind it closer",
      argument: "One market and one central bank cannot run on six separate policies.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "yu_common_institutions",
        name: "Common Institutions",
        description: "Federal courts, taxes and the bank work across all republics.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Agree on a looser union",
      argument: "A union each republic freely accepts will outlast one that is imposed.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "yu_union_by_consent",
        name: "Union by Consent",
        description: "Republics cooperate by treaty, with equal rights for all who live in them.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    conditions: [
      {
        id: "yu_runaway_prices",
        name: "Runaway Prices",
        description: "Wages are spent the day they are paid.",
        effects: { investorConfidence: -0.02, approval: -0.02 },
      },
      {
        id: "yu_foreign_debt",
        name: "Foreign Creditors",
        description: "Lenders want one federal answer on repayment.",
        effects: { investorConfidence: -0.01 },
      },
    ],
    events: [
      {
        id: "yu_new_dinar",
        title: "A New Dinar",
        description: "Economists propose a new currency and a freeze on wages.",
        choices: [
          {
            label: "Impose it everywhere",
            toward: "left",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
          {
            label: "Let republics adapt it",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
        ],
      },
      {
        id: "yu_rights_guarantee",
        title: "Guarantees for Every Community",
        description: "Citizens living outside their home republic ask for firm legal protection.",
        choices: [
          {
            label: "Protect them in federal law",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
          {
            label: "Write it into each republic's law",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Inflation reached four figures in 1989, and a stabilization program followed in December. The federation failed to agree on new terms and broke up in war from 1991; this chapter lets players seek a peaceful settlement.",
  },
  {
    id: "yu_european_road",
    fromYear: 2004,
    title: "The Road to Europe",
    prompt:
      "Should the federation enter Europe with one voice, or let each republic go at its own pace?",
    opening: 0,
    legacy: { yu_common_institutions: -15, yu_union_by_consent: 15 },
    left: {
      name: "One voice",
      argument: "Together the republics are large enough to be heard.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "yu_single_seat",
        name: "Single Voice",
        description: "One delegation speaks for every republic.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Each at its own pace",
      argument: "No republic should wait for the slowest or hurry for the fastest.",
      effects: { approval: 0.03, investorConfidence: -0.02 },
      settlesInto: {
        id: "yu_own_pace",
        name: "Many Speeds",
        description: "Republics choose which common rules to adopt first.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    conditions: [
      {
        id: "yu_adriatic_tourism",
        name: "Adriatic Summers",
        description: "Visitors fill the coast and the islands each year.",
        effects: { productivityGrowth: 0.1 },
      },
      {
        id: "yu_shrinking_towns",
        name: "Shrinking Towns",
        description: "Young people leave inland districts for larger cities and other countries.",
        effects: { productivityGrowth: -0.1 },
      },
    ],
    events: [
      {
        id: "yu_motorway",
        title: "One Motorway, Two Routes",
        description: "Two republics each want the new motorway to run through their own towns.",
        choices: [
          {
            label: "Decide it in Belgrade",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let the republics agree",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "yu_food_standards",
        title: "New Rules for Small Farms",
        description: "European food standards would shut many village dairies.",
        choices: [
          {
            label: "Apply them everywhere",
            toward: "left",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
          {
            label: "Let each republic phase them in",
            toward: "right",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "An imagined chapter: no Yugoslav federation existed after 2003. It draws on the successor states' separate and unequal progress toward European membership from 2004.",
  },
];
