import type { QuestionChapterDef } from "@/lib/nationalQuestion/rules/chapters";
import { FRANCE_OPENINGS } from "@/lib/countries/fr/nationalQuestionOpenings";

export const FRANCE_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "fr_assembly_or_executive",
    fromYear: 1949,
    title: "Assembly or Executive",
    prompt: "Should parliament have the last word, or should France have a stronger leader?",
    opening: 0,
    left: {
      name: "Parliament rules",
      toward: "parliament",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "fr_sovereign_assembly",
        name: "Sovereign Assembly",
        description: "No minister lasts without the deputies' trust.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "A stronger leader",
      toward: "a stronger leader",
      effects: { approval: -1, investorConfidence: 3 },
      settlesInto: {
        id: "fr_firm_executive",
        name: "Firm Executive",
        description: "Governments last long enough to finish what they start.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    treatyPull: { political_community: "left" },
    laws: [
      {
        lawId: "fr_local_grants",
        name: "Local government law",
        left: { atLeast: 3, text: "Shares money and power widely" },
        right: { atMost: 1, text: "Keeps power in Paris" },
      },
      {
        lawId: "fr_nationalization",
        name: "State industry law",
        left: { atLeast: 4, text: "Puts more firms under public control" },
        right: { atMost: 1, text: "Returns firms to private hands" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_interior",
        left: { setting: "relaxed", text: "Leaves the prefects on a loose rein" },
        right: { setting: "strict", text: "Is ruling through the prefects" },
      },
      {
        positionId: "minister_of_defence",
        left: { setting: "reduced", text: "Is cutting the army's weight" },
        right: { setting: "elevated", text: "Is giving the army more" },
      },
    ],
    conditions: [
      {
        id: "fr_the_plan_at_work",
        name: "The Plan at Work",
        description: "Dams, rail and steel are rebuilt to a national plan.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "fr_a_costly_army",
        name: "A Costly Army",
        description: "Military spending leaves less for homes and schools.",
        effects: { approval: -2, investorConfidence: -1 },
        endsWhen: {
          lawId: "fr_defense_appropriations",
          atMost: 0,
          text: "Cutting defense spending to its lowest level ends this.",
        },
      },
    ],
    events: [
      {
        id: "fr_questions_in_the_assembly",
        title: "Questions in the Assembly",
        description: "Deputies want more power to question ministers.",
        left: { label: "Grant it", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Refuse it", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_who_writes_the_budget",
        title: "Who Writes the Budget?",
        description: "Deputies want to rewrite the government's tax plans.",
        left: { label: "Let them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Decide by decree", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    basis: "Short-lived cabinets marked the 1950s, and constitutional reform was widely debated.",
  },
  {
    id: "fr_rank_or_partnership",
    fromYear: 1964,
    title: "Rank or Partnership",
    prompt:
      "Should France rely on its own army and industry, or work through its allies and neighbors?",
    opening: -10,
    left: {
      name: "Stand alone",
      toward: "standing alone",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "fr_a_power_apart",
        name: "A Power Apart",
        description: "France answers to no alliance.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Share the load",
      toward: "sharing the load",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "fr_a_trusted_partner",
        name: "A Trusted Partner",
        description: "France plans its defense and trade with its friends.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    treatyPull: { economic_community: "right", defence_community: "right" },
    laws: [
      {
        lawId: "fr_defense_appropriations",
        name: "Defense law",
        left: { atLeast: 3, text: "Pays for forces of France's own" },
        right: { atMost: 1, text: "Leans on allies for defense" },
      },
      {
        lawId: "fr_economic_subsidies",
        name: "Industry support law",
        left: { atLeast: 3, text: "Backs French champions" },
        right: { atMost: 1, text: "Lets foreign rivals compete" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_defence",
        left: { setting: "elevated", text: "Is building independent forces" },
        right: { setting: "reduced", text: "Is sharing defense with allies" },
      },
      {
        positionId: "minister_of_trade_industry",
        left: { setting: "protection", text: "Is favoring French firms" },
        right: { setting: "open_market", text: "Is opening the French market" },
      },
    ],
    conditions: [
      {
        id: "fr_new_towns",
        name: "New Towns",
        description: "Apartment blocks and highways are changing the country.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "fr_lectures_standing_up",
        name: "Lectures Standing Up",
        description: "Universities have twice the students they were built for.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "fr_education_funding",
          atLeast: 3,
          text: "Expanding education ends this.",
        },
      },
    ],
    events: [
      {
        id: "fr_foreign_bases",
        title: "Foreign Bases",
        description: "Allies ask to station troops on French soil.",
        left: { label: "Turn them away", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Agree", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_whose_computer",
        title: "Whose Computer?",
        description: "A foreign firm wants to buy the leading French maker.",
        left: { label: "Block the sale", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Allow it", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: FRANCE_OPENINGS.fr_rank_or_partnership,
    basis:
      "Independence in defense and technology, alongside European partnership, defined French policy in the 1960s.",
  },
  {
    id: "fr_the_state_in_business",
    fromYear: 1979,
    title: "The State in Business",
    prompt: "Should the great companies belong to the state, or to private shareholders?",
    opening: -5,
    left: {
      name: "Public ownership",
      toward: "public ownership",
      effects: { approval: 2, investorConfidence: -4 },
      settlesInto: {
        id: "fr_public_champions",
        name: "Public Champions",
        description: "Banks and industry answer to the state.",
        effects: { approval: 1, investorConfidence: -2 },
      },
    },
    right: {
      name: "Private ownership",
      toward: "free enterprise",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "fr_private_champions",
        name: "Private Champions",
        description: "The biggest firms answer to shareholders.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "fr_nationalization",
        name: "State industry law",
        left: { atLeast: 3, text: "Takes more firms into public hands" },
        right: { atMost: 1, text: "Sells state firms" },
      },
      {
        lawId: "fr_economic_subsidies",
        name: "Industry support law",
        left: { atLeast: 3, text: "Keeps struggling plants open" },
        right: { atMost: 1, text: "Lets weak plants close" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is spending to protect jobs" },
        right: { setting: "austerity", text: "Is holding spending down" },
      },
      {
        positionId: "minister_of_trade_industry",
        left: { setting: "protection", text: "Is shielding French firms" },
        right: { setting: "open_market", text: "Is letting rivals in" },
      },
    ],
    conditions: [
      {
        id: "fr_fast_trains_new_power",
        name: "Fast Trains, New Power",
        description: "Engineers link the cities and light them cheaply.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "fr_steel_towns_go_quiet",
        name: "Steel Towns Go Quiet",
        description: "The furnaces of the north and east are closing.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "fr_infrastructure_investment",
          atLeast: 3,
          text: "A faster modernization plan ends this.",
        },
      },
    ],
    events: [
      {
        id: "fr_money_at_the_border",
        title: "Money at the Border",
        description: "Banks want to move money abroad more freely.",
        left: { label: "Keep limits", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let it move", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_one_more_furnace",
        title: "One More Furnace",
        description: "The last steel mill in the valley asks for a lifeline.",
        left: { label: "Pay to keep it", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Retrain the workers", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: FRANCE_OPENINGS.fr_the_state_in_business,
    basis: "Nationalization and privatization both occurred in the 1980s.",
  },
  {
    id: "fr_the_social_model",
    fromYear: 1994,
    title: "The Social Model",
    prompt:
      "Should France keep strong pensions and job protections, or loosen the rules to lower costs?",
    opening: -10,
    left: {
      name: "Guard the protections",
      toward: "the protections",
      effects: { approval: 2, investorConfidence: -4 },
      settlesInto: {
        id: "fr_guarded_model",
        name: "Guarded Model",
        description: "Pensions, hours and contracts stay as they were won.",
        effects: { approval: 1, investorConfidence: -2 },
      },
    },
    right: {
      name: "Rebuild the model",
      toward: "a rebuilt model",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "fr_rebuilt_model",
        name: "Rebuilt Model",
        description: "Lighter rules and longer careers pay for the safety net.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "fr_labor_law",
        name: "Labor law",
        left: { atLeast: 3, text: "Gives workers a strong hand" },
        right: { atMost: 1, text: "Makes hiring and firing easier" },
      },
      {
        lawId: "fr_welfare_state",
        name: "Social security law",
        left: { atLeast: 3, text: "Widens the safety net" },
        right: { atMost: 1, text: "Trims the safety net" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_labour",
        left: { setting: "worker_rights", text: "Is protecting working hours" },
        right: { setting: "flexible", text: "Is loosening working hours" },
      },
      {
        positionId: "minister_of_health",
        left: { setting: "treatment", text: "Is keeping care affordable" },
        right: { setting: "prevention", text: "Is moving money out of hospitals" },
      },
    ],
    conditions: [
      {
        id: "fr_highly_productive_workers",
        name: "Highly Productive Workers",
        description: "Output for each hour worked is among the highest anywhere.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "fr_waiting_for_a_first_job",
        name: "Waiting for a First Job",
        description: "Newcomers struggle to win a permanent contract.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "fr_education_funding",
          atLeast: 3,
          text: "Expanding education and training ends this.",
        },
      },
    ],
    events: [
      {
        id: "fr_the_trains_stop",
        title: "The Trains Stop",
        description: "Rail and metro staff strike for better pensions.",
        left: { label: "Meet their demands", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Hold firm", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_a_shorter_week",
        title: "A Shorter Week",
        description: "Unions propose fewer hours for the same pay.",
        left: { label: "Try it", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Turn it down", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: FRANCE_OPENINGS.fr_the_social_model,
    basis: "Pension and labor reforms met large strikes in the 1990s, including 1995.",
  },
  {
    id: "fr_paris_and_the_rest",
    fromYear: 2009,
    title: "Paris and the Rest",
    prompt: "Should public money go first to small towns, or to the biggest cities?",
    opening: -5,
    left: {
      name: "Spread it out",
      toward: "spreading it out",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "fr_every_town_counts",
        name: "Every Town Counts",
        description: "Clinics, trains and post offices reach small places.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Back the big cities",
      toward: "the big cities",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "fr_cities_in_the_lead",
        name: "Cities in the Lead",
        description: "A few great cities pull the country along.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "fr_local_grants",
        name: "Local government law",
        left: { atLeast: 3, text: "Sends more money to small towns" },
        right: { atMost: 1, text: "Cuts grants to small towns" },
      },
      {
        lawId: "fr_health_insurance",
        name: "Hospitals law",
        left: { atLeast: 3, text: "Keeps local hospitals open" },
        right: { atMost: 1, text: "Merges small hospitals" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_works_housing",
        left: { setting: "roads", text: "Is repairing country roads" },
        right: { setting: "homes", text: "Is building in the big cities" },
      },
      {
        positionId: "minister_of_agriculture",
        left: { setting: "subsidized", text: "Is supporting small farms" },
        right: { setting: "market", text: "Is leaving farms to the market" },
      },
    ],
    conditions: [
      {
        id: "fr_the_world_comes_to_visit",
        name: "The World Comes to Visit",
        description: "Visitors fill hotels, vineyards and museums.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "fr_forgotten_suburbs",
        name: "Forgotten Suburbs",
        description: "Young people in the outer estates see few chances.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "fr_education_funding",
          atLeast: 3,
          text: "Expanding education ends this.",
        },
      },
    ],
    events: [
      {
        id: "fr_roundabouts_blocked",
        title: "Roundabouts Blocked",
        description: "Drivers protest the cost of getting to work.",
        left: { label: "Cut fuel taxes", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Keep the tax", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_the_last_doctor_retires",
        title: "The Last Doctor Retires",
        description: "A valley has lost its only surgery.",
        left: { label: "Pay for a new one", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Fund city hospitals", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: FRANCE_OPENINGS.fr_paris_and_the_rest,
    basis:
      "Gaps between large cities, suburbs and small towns shaped French politics in the 2010s.",
  },
  {
    id: "fr_today_or_tomorrow",
    fromYear: 2024,
    title: "Today or Tomorrow",
    prompt:
      "Should public money help families with their bills now, or build things that pay off in twenty years?",
    opening: 0,
    left: {
      name: "Help people now",
      toward: "help now",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "fr_relief_first",
        name: "Relief First",
        description: "Families feel the help straight away.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Build for tomorrow",
      toward: "building for tomorrow",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "fr_the_long_project",
        name: "The Long Project",
        description: "New power, rail and laboratories are built to last.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "fr_welfare_state",
        name: "Social security law",
        left: { atLeast: 3, text: "Pays out more today" },
        right: { atMost: 1, text: "Holds payments down" },
      },
      {
        lawId: "fr_infrastructure_investment",
        name: "Modernization law",
        left: { atMost: 1, text: "Puts big projects on hold" },
        right: { atLeast: 3, text: "Pays for big projects" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is easing household bills" },
        right: { setting: "austerity", text: "Is saving for the future" },
      },
      {
        positionId: "minister_of_environment",
        left: { setting: "growth_priority", text: "Puts jobs before the climate" },
        right: { setting: "green_priority", text: "Is pushing the green transition" },
      },
    ],
    conditions: [
      {
        id: "fr_steady_power",
        name: "Steady Power",
        description: "Reactors keep the lights on through winter.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "fr_drafty_buildings",
        name: "Drafty Buildings",
        description: "Old homes and schools waste heat and cost a lot to run.",
        effects: { approval: -1, investorConfidence: -1 },
      },
    ],
    events: [
      {
        id: "fr_farmers_at_the_gates",
        title: "Farmers at the Gates",
        description: "Tractors have blocked the roads into the city.",
        left: { label: "Pay them today", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Offer a ten year plan", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "fr_a_reactor_or_a_rebate",
        title: "A Reactor or a Rebate?",
        description: "The same money could build a plant or cut every bill.",
        left: { label: "Cut the bills", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Build the plant", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: FRANCE_OPENINGS.fr_today_or_tomorrow,
    basis:
      "Cost of living, energy and divided parliaments framed French debate in the 2020s. Later content is invented.",
  },
];
