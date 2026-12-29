import type { QuestionChapterDef } from "../chapters";

export const POLAND_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "pl_steel_or_bread",
    fromYear: 1949,
    government: "one_party",
    title: "Steel or Bread",
    prompt:
      "The plan puts steel mills first. Should families get more bread, shoes and meat instead?",
    opening: -15,
    left: {
      name: "Steel first",
      toward: "steel",
      effects: { approval: -3, investorConfidence: 3 },
      settlesInto: {
        id: "pl_foundry_state",
        name: "Foundry State",
        description: "Heavy industry has first call on everything.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Bread first",
      toward: "bread",
      effects: { approval: 3, investorConfidence: -2 },
      settlesInto: {
        id: "pl_fuller_shelves",
        name: "Fuller Shelves",
        description: "Shops and farms get a larger share of the plan.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    laws: [
      {
        lawId: "pl_infrastructure_investment",
        name: "State investment law",
        left: { atLeast: 3, text: "Speeds up heavy building" },
        right: { atMost: 1, text: "Slows heavy building" },
      },
      {
        lawId: "pl_price_controls",
        name: "Price law",
        left: { atLeast: 3, text: "Rations goods at fixed prices" },
        right: { atMost: 1, text: "Lets farmers earn more" },
      },
    ],
    ministers: [
      {
        positionId: "chairman_of_gosplan",
        left: { setting: "group_a", text: "Is putting steel first" },
        right: { setting: "group_b", text: "Is putting shops first" },
      },
      {
        positionId: "minister_of_agriculture",
        left: { setting: "heavy_quotas", text: "Is taking more from the farms" },
        right: { setting: "light_quotas", text: "Is taking less from the farms" },
      },
    ],
    conditions: [
      {
        id: "pl_a_capital_rebuilt",
        name: "A Capital Rebuilt",
        description: "Volunteers raise streets from rubble.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "pl_fear_of_a_knock",
        name: "Fear of a Knock",
        description: "The security police watch homes and offices.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "pl_political_system",
          atMost: 2,
          text: "Opening up politics ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_queues_before_dawn",
        title: "Queues Before Dawn",
        description: "Meat has run out in three cities.",
        left: { label: "Hold to the plan", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Send food", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_the_new_steelworks",
        title: "The New Steelworks",
        description: "Builders need workers who are bringing in the harvest.",
        left: { label: "Take them", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Leave them", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis:
      "The six year plan favored heavy industry; a change of emphasis was announced in October 1953.",
  },
  {
    id: "pl_moscows_line_or_our_own",
    fromYear: 1964,
    government: "one_party",
    title: "Moscow's Line or Our Own",
    prompt: "Should Poland follow Moscow, or choose its own policies inside the eastern bloc?",
    opening: -10,
    left: {
      name: "Keep to the line",
      toward: "Moscow's line",
      effects: { approval: -3, investorConfidence: 3 },
      settlesInto: {
        id: "pl_loyal_ally",
        name: "Loyal Ally",
        description: "Trade and security follow the bloc.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Find our own way",
      toward: "our own way",
      effects: { approval: 3, investorConfidence: -3 },
      settlesInto: {
        id: "pl_polish_road",
        name: "Polish Road",
        description: "Farms, faith and culture are given more room.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    laws: [
      {
        lawId: "pl_economic_system",
        name: "Economic order law",
        left: { atLeast: 4, text: "Runs the economy to the common plan" },
        right: { atMost: 2, text: "Allows some market reform" },
      },
      {
        lawId: "pl_state_administration",
        name: "Ministries law",
        left: { atLeast: 3, text: "Strengthens central control" },
        right: { atMost: 1, text: "Loosens central control" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_foreign_affairs",
        left: { setting: "confrontation", text: "Is backing the bloc against the West" },
        right: { setting: "detente", text: "Is talking to the West" },
      },
      {
        positionId: "minister_of_culture",
        left: { setting: "orthodox", text: "Is keeping writers in line" },
        right: { setting: "liberal", text: "Is letting writers speak" },
      },
    ],
    conditions: [
      {
        id: "pl_schools_for_everyone",
        name: "Schools for Everyone",
        description: "A generation is the first in its family to study.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "pl_small_flats_long_waits",
        name: "Small Flats, Long Waits",
        description: "Families wait years for a home.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "pl_regional_investment_grants",
          atLeast: 3,
          text: "More money for the regions ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_a_play_is_closed",
        title: "A Play Is Closed",
        description: "The audience left the theater singing.",
        left: { label: "Keep it closed", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Let it run", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_coal_for_the_east",
        title: "Coal for the East",
        description: "Moscow asks for more coal at the old price.",
        left: { label: "Send it", effects: { approval: -1, investorConfidence: 1 } },
        right: {
          label: "Ask for a better price",
          effects: { approval: 1, investorConfidence: -1 },
        },
      },
    ],
    basis: "Poland kept private farming and an active Church while remaining in the eastern bloc.",
  },
  {
    id: "pl_the_party_and_the_workers",
    fromYear: 1979,
    government: "one_party",
    title: "The Party and the Workers",
    prompt: "Workers want a voice outside the party. Refuse them, or share power?",
    opening: -5,
    left: {
      name: "The party decides",
      toward: "the party",
      effects: { approval: -3, investorConfidence: 3 },
      settlesInto: {
        id: "pl_party_in_control",
        name: "Party in Control",
        description: "Independent unions have no legal standing.",
        effects: { approval: -2, investorConfidence: 2 },
      },
    },
    right: {
      name: "Share the country",
      toward: "sharing power",
      effects: { approval: 3, investorConfidence: -3 },
      settlesInto: {
        id: "pl_seats_at_the_table",
        name: "Seats at the Table",
        description: "Party, workers and Church settle disputes by talking.",
        effects: { approval: 2, investorConfidence: -1 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    laws: [
      {
        lawId: "pl_political_system",
        name: "Leading role law",
        left: { atLeast: 4, text: "Gives the party the last word" },
        right: { atMost: 2, text: "Allows other voices" },
      },
      {
        lawId: "pl_price_controls",
        name: "Price law",
        left: { atLeast: 3, text: "Rations goods at fixed prices" },
        right: { atMost: 1, text: "Lets prices move" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_internal_affairs",
        left: { setting: "crackdown", text: "Is arresting organizers" },
        right: { setting: "thaw", text: "Is letting workers meet" },
      },
      {
        positionId: "minister_of_internal_trade",
        left: { setting: "producer_priority", text: "Sends goods to factories first" },
        right: { setting: "consumer_priority", text: "Is filling the shops" },
      },
    ],
    conditions: [
      {
        id: "pl_a_skilled_generation",
        name: "A Skilled Generation",
        description: "Young workers are better trained than their parents.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "pl_queues_at_dawn",
        name: "Queues at Dawn",
        description: "Meat sells for less than it costs and runs out early.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "pl_price_controls",
          atMost: 1,
          text: "Easing price controls ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_workers_print_their_own_weekly",
        title: "Workers Print Their Own Weekly",
        description: "A shipyard committee asks for permission to publish.",
        left: { label: "Refuse the paper", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Approve it", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_the_debt_to_western_banks",
        title: "The Debt to Western Banks",
        description: "Interest is due and the shops are half empty.",
        left: { label: "Export the food", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Keep the food home", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "Shortages, foreign debt and independent unions defined Poland around 1980.",
  },
  {
    id: "pl_out_of_the_plan",
    fromYear: 1949,
    government: "elected",
    title: "Out of the Plan",
    prompt: "The command economy is over. Leap to the market, or step down slowly?",
    opening: 5,
    left: {
      name: "Step down slowly",
      toward: "a slower change",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "pl_gentle_landing",
        name: "Gentle Landing",
        description: "State firms had time to adjust.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Leap to the market",
      toward: "the market",
      effects: { approval: -3, investorConfidence: 5 },
      settlesInto: {
        id: "pl_the_great_leap",
        name: "The Great Leap",
        description: "Private business fills the gap the plan left.",
        effects: { approval: -1, investorConfidence: 3 },
      },
    },
    laws: [
      {
        lawId: "pl_economic_system",
        name: "Economic order law",
        left: { atLeast: 3, text: "Keeps the state in charge" },
        right: { atMost: 1, text: "Frees private business" },
      },
      {
        lawId: "pl_social_security_fund",
        name: "Pensions law",
        left: { atLeast: 3, text: "Cushions people who lose out" },
        right: { atMost: 1, text: "Keeps payments small" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is spending to soften the blow" },
        right: { setting: "retrenchment", text: "Is balancing the books fast" },
      },
      {
        positionId: "minister_of_foreign_trade",
        left: { setting: "autarky", text: "Is shielding home firms" },
        right: { setting: "export_drive", text: "Is opening up to foreign buyers" },
      },
    ],
    conditions: [
      {
        id: "pl_stalls_on_every_corner",
        name: "Stalls on Every Corner",
        description: "Anyone with a folding table can start a business.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "pl_the_mine_closes",
        name: "The Mine Closes",
        description: "Whole towns lose the only employer they had.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "pl_regional_investment_grants",
          atLeast: 3,
          text: "More money for the regions ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_a_buyer_for_the_shipyard",
        title: "A Buyer for the Shipyard",
        description: "A foreign firm will take it, with half the workers.",
        left: { label: "Refuse", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Sell", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "pl_who_owned_this_house",
        title: "Who Owned This House?",
        description: "Families want back what the state once took.",
        left: { label: "Go case by case", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Return it all", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    basis:
      "Written for any year in which Poland leaves one party rule. Price liberalization and privatization followed 1989.",
  },
  {
    id: "pl_one_party_many_voices",
    fromYear: 1994,
    government: "one_party",
    title: "One Party, Many Voices",
    prompt:
      "The party still rules, but shops, faith and foreign news are everywhere. Clamp down, or loosen up?",
    opening: 0,
    left: {
      name: "Close ranks",
      toward: "closing ranks",
      effects: { approval: -3, investorConfidence: 3 },
      settlesInto: {
        id: "pl_iron_discipline",
        name: "Iron Discipline",
        description: "The party speaks with one voice, and so must everyone.",
        effects: { approval: -2, investorConfidence: 2 },
      },
    },
    right: {
      name: "Let voices in",
      toward: "letting voices in",
      effects: { approval: 3, investorConfidence: -3 },
      settlesInto: {
        id: "pl_licensed_opposition",
        name: "Licensed Opposition",
        description: "Small parties and papers may exist, within limits.",
        effects: { approval: 2, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "pl_political_system",
        name: "Leading role law",
        left: { atLeast: 4, text: "Gives the party the last word" },
        right: { atMost: 2, text: "Allows other voices" },
      },
      {
        lawId: "pl_economic_system",
        name: "Economic order law",
        left: { atLeast: 4, text: "Tightens the plan" },
        right: { atMost: 2, text: "Allows some private business" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_internal_affairs",
        left: { setting: "crackdown", text: "Is arresting critics" },
        right: { setting: "thaw", text: "Is easing off" },
      },
      {
        positionId: "minister_of_culture",
        left: { setting: "orthodox", text: "Is keeping writers in line" },
        right: { setting: "liberal", text: "Is letting writers speak" },
      },
    ],
    conditions: [
      {
        id: "pl_factory_gate_markets",
        name: "Factory Gate Markets",
        description: "Private stalls sell what the shops cannot.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "pl_dishes_on_the_balcony",
        name: "Dishes on the Balcony",
        description: "Foreign channels show how others live.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "pl_political_system",
          atMost: 2,
          text: "Opening up politics ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_a_rival_list_of_candidates",
        title: "A Rival List of Candidates",
        description: "A group of teachers wants to stand for the assembly.",
        left: { label: "Strike them off", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Let them stand", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_the_pilgrimage",
        title: "The Pilgrimage",
        description: "A million people plan to walk to the shrine.",
        left: { label: "Limit it", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Welcome it", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "Invented: a Poland that never left one party rule.",
  },
  {
    id: "pl_whose_rules",
    fromYear: 2009,
    government: "elected",
    title: "Whose Rules?",
    prompt: "Money and rules flow in from Europe. Follow them, or write our own?",
    opening: -5,
    left: {
      name: "Follow the common rules",
      toward: "common rules",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "pl_model_member",
        name: "Model Member",
        description: "New roads and steady courts bring investors.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Write our own",
      toward: "our own rules",
      effects: { approval: 3, investorConfidence: -3 },
      settlesInto: {
        id: "pl_home_rules",
        name: "Home Rules",
        description: "Decisions are made in Warsaw, whatever others think.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    treatyPull: { single_market: "left", common_currency: "left", federal_constitution: "left" },
    laws: [
      {
        lawId: "pl_economic_system",
        name: "Economic order law",
        left: { atMost: 1, text: "Keeps markets open" },
        right: { atLeast: 3, text: "Gives the state a bigger hand" },
      },
      {
        lawId: "pl_state_administration",
        name: "Ministries law",
        left: { atMost: 1, text: "Keeps ministries small" },
        right: { atLeast: 3, text: "Gathers power in the ministries" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_foreign_affairs",
        left: { setting: "detente", text: "Is working with the neighbors" },
        right: { setting: "confrontation", text: "Is standing up to the neighbors" },
      },
      {
        positionId: "minister_of_foreign_trade",
        left: { setting: "export_drive", text: "Is chasing foreign buyers" },
        right: { setting: "autarky", text: "Is favoring Polish firms" },
      },
    ],
    conditions: [
      {
        id: "pl_catching_up",
        name: "Catching Up",
        description: "Wages and roads improve every year.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "pl_workers_abroad",
        name: "Workers Abroad",
        description: "Young people send money home from other countries.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "pl_universal_education",
          atLeast: 3,
          text: "Expanding education ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_a_judge_objects",
        title: "A Judge Objects",
        description: "A foreign court says a new law must change.",
        left: { label: "Change it", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Keep it", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_coal_smoke_in_winter",
        title: "Coal Smoke in Winter",
        description: "Outside money would replace old stoves, with conditions.",
        left: { label: "Take the deal", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Do it our way", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis: "European funds and disputes over common rules marked the 2000s and 2010s.",
  },
  {
    id: "pl_shield_or_paycheck",
    fromYear: 2024,
    title: "Shield or Paycheck",
    prompt: "The army and people's wages both need money. Which comes first?",
    opening: -10,
    left: {
      name: "Build the shield",
      toward: "the shield",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "pl_fortress_east",
        name: "Fortress East",
        description: "The army is among the largest in Europe.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Raise the paycheck",
      toward: "the paycheck",
      effects: { approval: 3, investorConfidence: -3 },
      settlesInto: {
        id: "pl_family_budget",
        name: "Family Budget",
        description: "Pensions and family payments grow each year.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "pl_defense_appropriations",
        name: "Defense law",
        left: { atLeast: 3, text: "Pays for a larger army" },
        right: { atMost: 1, text: "Holds the army down" },
      },
      {
        lawId: "pl_social_security_fund",
        name: "Pensions law",
        left: { atMost: 1, text: "Keeps payments small" },
        right: { atLeast: 3, text: "Raises pensions and benefits" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_defence",
        left: { setting: "mobilization", text: "Is calling up reserves" },
        right: { setting: "demobilization", text: "Is sending soldiers home" },
      },
      {
        positionId: "minister_of_finance",
        left: { setting: "retrenchment", text: "Is saving for defense" },
        right: { setting: "expansion", text: "Is raising public pay" },
      },
    ],
    conditions: [
      {
        id: "pl_batteries_and_code",
        name: "Batteries and Code",
        description: "New plants build for customers across the continent.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "pl_an_uneasy_border",
        name: "An Uneasy Border",
        description: "Trouble next door keeps people awake.",
        effects: { approval: -1, investorConfidence: -1 },
        endsWhen: {
          lawId: "pl_defense_appropriations",
          atLeast: 3,
          text: "A stronger army ends this.",
        },
      },
    ],
    events: [
      {
        id: "pl_tanks_or_teachers",
        title: "Tanks or Teachers?",
        description: "Both want their raise in the same budget.",
        left: { label: "Buy the tanks", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Pay the teachers", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "pl_a_factory_for_shells",
        title: "A Factory for Shells",
        description: "The site is next to a village that does not want it.",
        left: { label: "Build it there", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Find another place", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis:
      "Defense spending and family benefits both grew in the 2020s. Later content is invented.",
  },
];
