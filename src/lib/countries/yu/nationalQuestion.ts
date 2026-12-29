import type { QuestionChapterDef } from "@/lib/nationalQuestion/rules/chapters";

export const YUGOSLAVIA_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "yu_between_two_giants",
    fromYear: 1949,
    title: "Between Two Giants",
    prompt: "Should Yugoslavia work with the West, or mend its quarrel with Moscow?",
    opening: -15,
    left: {
      name: "Work with the West",
      toward: "the West",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "yu_western_lifeline",
        name: "Western Lifeline",
        description: "Aid and trade from the West keep factories supplied.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Mend with Moscow",
      toward: "Moscow",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_mended_quarrel",
        name: "Mended Quarrel",
        description: "Eastern trade returns, on terms both sides signed.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "yu_defense_appropriations",
        name: "Defense law",
        left: { atLeast: 3, text: "Keeps the army ready in the east" },
        right: { atMost: 1, text: "Stands the army down" },
      },
      {
        lawId: "yu_economic_system",
        name: "Economic order law",
        left: { atMost: 2, text: "Lets firms run themselves" },
        right: { atLeast: 4, text: "Returns to the full plan" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_foreign_trade",
        left: { setting: "export_drive", text: "Is selling to the West" },
        right: { setting: "autarky", text: "Is waiting for eastern trade" },
      },
      {
        positionId: "minister_of_foreign_affairs",
        left: { setting: "confrontation", text: "Is standing up to Moscow" },
        right: { setting: "detente", text: "Is talking to Moscow" },
      },
    ],
    conditions: [
      {
        id: "yu_workers_councils",
        name: "Workers' Councils",
        description: "Employees elect the bodies that oversee their firms.",
        effects: { approval: 2 },
      },
      {
        id: "yu_troops_on_the_border",
        name: "Troops on the Border",
        description: "The army stays on alert in the east.",
        effects: { approval: -1, investorConfidence: -1 },
        endsWhen: {
          lawId: "yu_defense_appropriations",
          atMost: 1,
          text: "Standing the army down ends this.",
        },
      },
    ],
    events: [
      {
        id: "yu_old_rivals_offer_a_pact",
        title: "Old Rivals Offer a Pact",
        description: "Greece and Turkey propose closer cooperation on defense.",
        left: { label: "Deepen the pact", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Keep it to friendship", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "yu_a_letter_from_moscow",
        title: "A Letter from Moscow",
        description: "The tone is warmer than it has been in years.",
        left: { label: "Leave it unanswered", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Reply kindly", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis:
      "The split came in 1948; the Balkan Pact was signed in February 1953 and relations with Moscow improved from 1955.",
  },
  {
    id: "yu_plan_or_market",
    fromYear: 1964,
    title: "Plan or Market",
    prompt: "Should the state plan the economy, or should the market decide?",
    opening: 5,
    left: {
      name: "Keep the plan",
      toward: "the plan",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_planned_balance",
        name: "Planned Balance",
        description: "Investment is shared out so poorer republics keep up.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Trust the market",
      toward: "the market",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "yu_market_socialism",
        name: "Market Socialism",
        description: "Worker run firms compete for customers.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "yu_economic_system",
        name: "Economic order law",
        left: { atLeast: 4, text: "Tightens the plan" },
        right: { atMost: 2, text: "Frees firms to compete" },
      },
      {
        lawId: "yu_price_controls",
        name: "Price law",
        left: { atLeast: 3, text: "Fixes prices" },
        right: { atMost: 1, text: "Lets prices move" },
      },
    ],
    ministers: [
      {
        positionId: "chairman_of_gosplan",
        left: { setting: "group_a", text: "Is steering money to heavy industry" },
        right: { setting: "group_b", text: "Is letting shops set the pace" },
      },
      {
        positionId: "minister_of_foreign_trade",
        left: { setting: "autarky", text: "Is guarding home firms" },
        right: { setting: "export_drive", text: "Is opening up to foreign buyers" },
      },
    ],
    conditions: [
      {
        id: "yu_the_coast_opens",
        name: "The Coast Opens",
        description: "Foreign visitors fill new hotels by the sea.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "yu_work_in_other_countries",
        name: "Work in Other Countries",
        description: "Hundreds of thousands leave for jobs abroad.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "yu_infrastructure_investment",
          atLeast: 3,
          text: "A faster building plan ends this.",
        },
      },
    ],
    events: [
      {
        id: "yu_a_firm_that_cannot_pay",
        title: "A Firm That Cannot Pay",
        description: "Its workers' council asks the state to cover wages.",
        left: { label: "Cover them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let it fail", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "yu_jeans_across_the_border",
        title: "Jeans Across the Border",
        description: "Shoppers return with suitcases full.",
        left: { label: "Tax them", effects: { approval: -1 } },
        right: { label: "Wave them through", effects: { approval: 1, investorConfidence: 1 } },
      },
    ],
    basis: "Economic reform in 1965 widened the role of the market.",
  },
  {
    id: "yu_center_and_republics",
    fromYear: 1979,
    title: "Center and Republics",
    prompt: "Should Belgrade have the last word, or the republics?",
    opening: 5,
    left: {
      name: "Belgrade decides",
      toward: "Belgrade",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "yu_a_firm_center",
        name: "A Firm Center",
        description: "Belgrade settles what the republics cannot.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "The republics decide",
      toward: "the republics",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_a_loose_league",
        name: "A Loose League",
        description: "Each republic runs its own economy.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "yu_state_administration",
        name: "Ministries law",
        left: { atLeast: 3, text: "Gathers power in Belgrade" },
        right: { atMost: 1, text: "Hands power to the republics" },
      },
      {
        lawId: "yu_regional_investment_grants",
        name: "Regional fund law",
        left: { atMost: 1, text: "Holds back money for the regions" },
        right: { atLeast: 3, text: "Sends more to the regions" },
      },
    ],
    ministers: [
      {
        positionId: "president",
        left: { setting: "centralization", text: "Is gathering power in Belgrade" },
        right: { setting: "devolution", text: "Is giving the republics room" },
      },
      {
        positionId: "minister_of_finance",
        left: { setting: "retrenchment", text: "Is holding the purse tightly" },
        right: { setting: "expansion", text: "Lets each republic borrow" },
      },
    ],
    conditions: [
      {
        id: "yu_a_name_in_the_world",
        name: "A Name in the World",
        description: "Both camps invite Yugoslav diplomats and engineers.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "yu_costly_projects",
        name: "Costly Projects",
        description: "Big building projects rely on foreign loans.",
        effects: { investorConfidence: -2 },
        endsWhen: {
          lawId: "yu_infrastructure_investment",
          atMost: 1,
          text: "Building less ends this.",
        },
      },
    ],
    events: [
      {
        id: "yu_power_cuts_by_rota",
        title: "Power Cuts by Rota",
        description: "One republic has electricity to spare and will not share it.",
        left: { label: "Order it to share", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Broker a price", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "yu_two_factories_one_market",
        title: "Two Factories, One Market",
        description: "Each republic wants its own refinery.",
        left: { label: "Build only one", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Build both", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "The 1974 constitution strengthened the republics; debt grew in the 1980s.",
  },
  {
    id: "yu_terms_of_union",
    fromYear: 1994,
    title: "Terms of Union",
    prompt:
      "Should the republics bind themselves closer together, or run more of their own affairs?",
    opening: 0,
    left: {
      name: "A closer union",
      toward: "a closer union",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "yu_a_federal_bargain",
        name: "A Federal Bargain",
        description: "Common money, common roads and one foreign policy.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "A looser union",
      toward: "a looser union",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_friends_under_one_roof",
        name: "Friends Under One Roof",
        description: "The republics share a passport and little else.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "yu_political_system",
        name: "Political system law",
        left: { atLeast: 3, text: "Keeps one party across the union" },
        right: { atMost: 1, text: "Lets every republic choose freely" },
      },
      {
        lawId: "yu_state_administration",
        name: "Ministries law",
        left: { atLeast: 3, text: "Gathers power in Belgrade" },
        right: { atMost: 1, text: "Hands power to the republics" },
      },
    ],
    ministers: [
      {
        positionId: "president",
        left: { setting: "centralization", text: "Is gathering power in Belgrade" },
        right: { setting: "devolution", text: "Is giving the republics room" },
      },
      {
        positionId: "minister_of_internal_affairs",
        left: { setting: "crackdown", text: "Is silencing local leaders" },
        right: { setting: "thaw", text: "Is letting local leaders speak" },
      },
    ],
    conditions: [
      {
        id: "yu_many_languages_one_team",
        name: "Many Languages, One Team",
        description: "Sports and music still draw the whole country together.",
        effects: { approval: 2 },
      },
      {
        id: "yu_different_price_tags",
        name: "Different Price Tags",
        description: "The same goods cost far more in some republics than in others.",
        effects: { approval: -1, investorConfidence: -2 },
        endsWhen: { lawId: "yu_price_controls", atLeast: 3, text: "Fixed prices end this." },
      },
    ],
    events: [
      {
        id: "yu_a_republic_writes_its_own_law",
        title: "A Republic Writes Its Own Law",
        description: "It clashes with the federal one.",
        left: { label: "Strike it down", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Let it stand", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "yu_whose_soldiers",
        title: "Whose Soldiers?",
        description: "A republic wants its recruits to serve at home.",
        left: { label: "One army", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Agree", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "Invented: a Yugoslavia that stayed together. No conflict is assumed.",
  },
  {
    id: "yu_the_road_to_europe",
    fromYear: 2009,
    title: "The Road to Europe",
    prompt: "Should Yugoslavia join its European neighbors in one market, or stay outside?",
    opening: -5,
    left: {
      name: "Join the neighbors",
      toward: "joining the neighbors",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "yu_on_the_european_road",
        name: "On the European Road",
        description: "Laws and markets match the neighbors'.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Stay between",
      toward: "staying between",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_friend_to_all",
        name: "Friend to All",
        description: "The country trades with every side and joins none.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    treatyPull: { single_market: "left", common_currency: "left" },
    laws: [
      {
        lawId: "yu_economic_system",
        name: "Economic order law",
        left: { atMost: 1, text: "Opens the economy" },
        right: { atLeast: 3, text: "Keeps the state in charge" },
      },
      {
        lawId: "yu_price_controls",
        name: "Price law",
        left: { atMost: 1, text: "Lets prices move" },
        right: { atLeast: 3, text: "Fixes prices" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_foreign_affairs",
        left: { setting: "detente", text: "Is negotiating entry" },
        right: { setting: "confrontation", text: "Is keeping the neighbors at arm's length" },
      },
      {
        positionId: "minister_of_foreign_trade",
        left: { setting: "export_drive", text: "Is meeting foreign standards" },
        right: { setting: "autarky", text: "Is favoring home firms" },
      },
    ],
    conditions: [
      {
        id: "yu_film_and_football",
        name: "Film and Football",
        description: "Young stars are known across the world.",
        effects: { approval: 1 },
      },
      {
        id: "yu_old_trains_slow_roads",
        name: "Old Trains, Slow Roads",
        description: "A journey between capitals takes all day.",
        effects: { investorConfidence: -1 },
        endsWhen: {
          lawId: "yu_infrastructure_investment",
          atLeast: 3,
          text: "A faster building plan ends this.",
        },
      },
    ],
    events: [
      {
        id: "yu_a_list_of_conditions",
        title: "A List of Conditions",
        description: "The neighbors want forty laws changed first.",
        left: { label: "Start changing them", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Send it back", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "yu_a_pipeline_from_the_east",
        title: "A Pipeline from the East",
        description: "Cheap gas is on offer, with a long contract.",
        left: { label: "Turn it down", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Sign it", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "Invented: a united Yugoslavia weighing European membership.",
  },
  {
    id: "yu_coast_and_interior",
    fromYear: 2024,
    title: "Coast and Interior",
    prompt:
      "Should money from the coast pay for roads and schools inland, or stay where it is earned?",
    opening: -5,
    left: {
      name: "Share it inland",
      toward: "sharing inland",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "yu_one_country_one_chance",
        name: "One Country, One Chance",
        description: "Coastal money pays for inland schools and rail.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Let the coast run",
      toward: "the coast",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "yu_golden_coast",
        name: "Golden Coast",
        description: "Ports and hotels pull the whole economy.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "yu_regional_investment_grants",
        name: "Regional fund law",
        left: { atLeast: 3, text: "Sends more money inland" },
        right: { atMost: 1, text: "Leaves inland towns to themselves" },
      },
      {
        lawId: "yu_infrastructure_investment",
        name: "Public works law",
        left: { atLeast: 3, text: "Builds rail and roads inland" },
        right: { atMost: 1, text: "Puts inland works on hold" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_railways",
        left: { setting: "passenger_priority", text: "Is reopening inland lines" },
        right: { setting: "freight_priority", text: "Is serving the ports first" },
      },
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is spending in the interior" },
        right: { setting: "retrenchment", text: "Is keeping taxes low on the coast" },
      },
    ],
    conditions: [
      {
        id: "yu_remote_workers_arrive",
        name: "Remote Workers Arrive",
        description: "Laptops and sea views bring new residents.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "yu_empty_villages",
        name: "Empty Villages",
        description: "Inland schools close one by one.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "yu_regional_investment_grants",
          atLeast: 3,
          text: "More money for the regions ends this.",
        },
      },
    ],
    events: [
      {
        id: "yu_too_many_cruise_ships",
        title: "Too Many Cruise Ships",
        description: "Residents of an old port want a daily limit.",
        left: { label: "Limit them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let them dock", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "yu_a_tunnel_through_the_mountains",
        title: "A Tunnel Through the Mountains",
        description: "It would cut the trip inland to two hours.",
        left: { label: "Dig it", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Widen the coast road", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    basis: "Invented: a united Yugoslavia in the 2020s and after.",
  },
];
