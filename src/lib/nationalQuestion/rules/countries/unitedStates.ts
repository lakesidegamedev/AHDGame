import type { QuestionChapterDef } from "@/lib/nationalQuestion/rules/chapters";
import { UNITED_STATES_OPENINGS } from "@/lib/countries/us/nationalQuestionOpenings";

export const UNITED_STATES_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "us_guns_or_butter",
    fromYear: 1949,
    title: "Guns or Butter",
    prompt: "Should America spend more on defending its allies, or on life at home?",
    opening: -10,
    left: {
      name: "Lead the alliance",
      toward: "the alliance",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "us_arsenal_of_the_alliance",
        name: "Arsenal of the Alliance",
        description: "Standing forces and foreign aid are a permanent part of the budget.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Prosper at home",
      toward: "prosperity at home",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "us_prudent_power",
        name: "Prudent Power",
        description: "Fewer divisions, lower taxes and carefully chosen commitments.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "us.defense.institutions.primary",
        name: "Foreign aid law",
        left: { atLeast: 3, text: "Commits America to paying for its allies" },
        right: { atMost: 1, text: "Keeps commitments abroad small" },
      },
      {
        lawId: "us.infrastructure.ownership.primary",
        name: "Home loan law",
        right: { atLeast: 3, text: "Puts public money behind new homes" },
      },
    ],
    ministers: [
      {
        positionId: "secretary_of_defense",
        left: { setting: "elevated", text: "Is building up the armed forces" },
        right: { setting: "reduced", text: "Is cutting military readiness" },
      },
      {
        positionId: "secretary_of_state",
        left: { setting: "multilateral", text: "Works closely with allies" },
        right: { setting: "isolationist", text: "Keeps other countries at a distance" },
      },
    ],
    conditions: [
      {
        id: "us_suburbs_spread",
        name: "Suburbs Spread",
        description: "New suburbs and cars are changing daily life.",
        effects: { approval: 1, investorConfidence: 1 },
      },
      {
        id: "us_barred_from_the_polls",
        name: "Barred from the Polls",
        description: "Several states keep Black citizens from voting.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "us.sec.votingRightsStandards",
          atLeast: 3,
          text: "An enforced voting rights law ends this.",
        },
      },
    ],
    events: [
      {
        id: "us_one_bomber_or_thirty_schools",
        title: "One Bomber or Thirty Schools?",
        description: "The budget cannot cover both the air force's request and new classrooms.",
        left: { label: "Buy the bombers", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Build the schools", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "us_allies_ask_for_help",
        title: "Allies Ask for Help",
        description: "Friendly governments ask for American support.",
        left: { label: "Give it in full", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Offer less", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    basis:
      "Defense spending rose steeply from 1950; from 1953 Washington sought to cut conventional forces and balance the budget.",
  },
  {
    id: "us_the_great_promise",
    fromYear: 1964,
    title: "The Great Promise",
    prompt:
      "Should Washington guarantee health care and schooling to everyone, or leave them to the states?",
    opening: -15,
    left: {
      name: "Guarantee more",
      toward: "a national guarantee",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "us_national_guarantee",
        name: "National Guarantee",
        description: "Health care and schooling are promised from Washington.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Leave it to the states",
      toward: "the states",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "us_states_in_the_lead",
        name: "States in the Lead",
        description: "Washington helps, and the states decide.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "us.health.universalCare.primary",
        name: "Public health coverage law",
        left: { atLeast: 2, text: "Pays medical bills for more Americans" },
        right: { atMost: 0, text: "Leaves medical bills to families" },
      },
      {
        lawId: "us.governance.localAutonomy.primary",
        name: "Grants to states law",
        left: { atMost: 1, text: "Ties state money to federal programs" },
        right: { atLeast: 3, text: "Lets states choose how to spend" },
      },
    ],
    ministers: [
      {
        positionId: "secretary_of_health",
        left: { setting: "public_expansion", text: "Is expanding public health care" },
        right: { setting: "market_based", text: "Leaves health care to private plans" },
      },
      {
        positionId: "secretary_of_labor",
        left: { setting: "pro_worker", text: "Is enforcing worker protections" },
        right: { setting: "deregulated", text: "Is easing rules on employers" },
      },
    ],
    conditions: [
      {
        id: "us_young_and_growing",
        name: "Young and Growing",
        description: "A large generation is entering school and work.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "us_smog_and_rivers",
        name: "Smog and Rivers",
        description: "Dirty air and water anger people near the factories.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "us.environment.conservation.primary",
          atLeast: 3,
          text: "Strict pollution limits end this.",
        },
      },
    ],
    events: [
      {
        id: "us_a_clinic_in_every_county",
        title: "A Clinic in Every County",
        description: "Rural counties ask Washington to pay for their first clinics.",
        left: { label: "Build them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let states decide", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "us_city_halls_need_cash",
        title: "City Halls Need Cash",
        description: "Mayors say they cannot keep up with growing cities.",
        left: { label: "Send federal money", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Tell them to raise it", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_STATES_OPENINGS.us_the_great_promise,
    basis:
      "Federal health, education and anti-poverty programs grew quickly in the 1960s and drew lasting debate over the role of the states.",
  },
  {
    id: "us_the_size_of_government",
    fromYear: 1979,
    title: "The Size of Government",
    prompt: "Should Washington do more for people, or cut taxes and do less?",
    opening: 10,
    left: {
      name: "Protect the programs",
      toward: "the programs",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "us_protected_programs",
        name: "Protected Programs",
        description: "Benefits and safety rules survived the budget knife.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Shrink the government",
      toward: "smaller government",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "us_lighter_government",
        name: "Lighter Government",
        description: "Lower taxes and fewer rules.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "us.economy.workerSecurity.primary",
        name: "Worker benefits law",
        left: { atLeast: 3, text: "Protects pay and jobs" },
        right: { atMost: 1, text: "Trims support for people out of work" },
      },
      {
        lawId: "us.health.responsibility.primary",
        name: "Benefit rules law",
        left: { atMost: 0, text: "Asks little of people on benefits" },
        right: { atLeast: 3, text: "Ties benefits to work" },
      },
    ],
    ministers: [
      {
        positionId: "secretary_of_labor",
        left: { setting: "pro_worker", text: "Is enforcing worker protections" },
        right: { setting: "deregulated", text: "Is easing rules on employers" },
      },
      {
        positionId: "secretary_of_interior",
        left: { setting: "preservation", text: "Is protecting public land" },
        right: { setting: "extraction", text: "Is opening public land to business" },
      },
    ],
    conditions: [
      {
        id: "us_aging_mills",
        name: "Aging Mills",
        description: "Older plants struggle against newer rivals abroad.",
        effects: { approval: -1, investorConfidence: -1 },
        endsWhen: {
          lawId: "us.economy.productivity.primary",
          atLeast: 3,
          text: "Modernizing industry ends this.",
        },
      },
      {
        id: "us_garage_computers",
        name: "Garage Computers",
        description: "Small firms build machines for desks and homes.",
        effects: { investorConfidence: 2 },
      },
    ],
    events: [
      {
        id: "us_federal_workers_walk_out",
        title: "Federal Workers Walk Out",
        description: "Key services have stopped while staff strike for better pay.",
        left: { label: "Keep talking", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Dismiss the strikers", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "us_a_factory_town_asks_for_help",
        title: "A Factory Town Asks for Help",
        description: "The town's biggest employer is about to close.",
        left: { label: "Lend it money", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let it close", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_STATES_OPENINGS.us_the_size_of_government,
    basis:
      "Taxes, regulation and spending were the center of American politics from the late 1970s through the 1980s.",
  },
  {
    id: "us_the_open_economy",
    fromYear: 1994,
    title: "The Open Economy",
    prompt: "Should America open its markets to foreign goods, or shield workers at home?",
    opening: -10,
    left: {
      name: "Open the markets",
      toward: "open markets",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "us_trading_nation",
        name: "Trading Nation",
        description: "Trade deals reach every continent.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Shield the workers",
      toward: "protection for workers",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "us_made_at_home",
        name: "Made at Home",
        description: "Rules favor goods made by American workers.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "us.economy.competition.primary",
        name: "Fair commerce law",
        left: { atLeast: 4, text: "Opens every market to rivals" },
        right: { atMost: 0, text: "Leaves home industries undisturbed" },
      },
      {
        lawId: "us.economy.workerSecurity.primary",
        name: "Worker benefits law",
        left: { atMost: 0, text: "Keeps hiring cheap" },
        right: { atLeast: 3, text: "Protects pay and jobs" },
      },
    ],
    ministers: [
      {
        positionId: "secretary_of_commerce",
        left: { setting: "free_trade", text: "Is signing trade deals" },
        right: { setting: "protectionist", text: "Is guarding home industries" },
      },
      {
        positionId: "secretary_of_labor",
        left: { setting: "deregulated", text: "Is easing rules on employers" },
        right: { setting: "pro_worker", text: "Is enforcing worker protections" },
      },
    ],
    conditions: [
      {
        id: "us_the_internet_arrives",
        name: "The Internet Arrives",
        description: "New companies appear faster than anyone can count them.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "us_left_behind",
        name: "Left Behind",
        description: "Old factory towns see little of the new money.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "us.economy.mobility.primary",
          atLeast: 3,
          text: "Broad help for struggling places ends this.",
        },
      },
    ],
    events: [
      {
        id: "us_a_trade_pact_on_the_desk",
        title: "A Trade Pact on the Desk",
        description: "Exporters want it signed. Unions want it torn up.",
        left: { label: "Sign it", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Send it back", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "us_cheap_steel_at_the_docks",
        title: "Cheap Steel at the Docks",
        description: "Imported steel is selling below the cost of making it here.",
        left: { label: "Let it in", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Tax it", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    after: UNITED_STATES_OPENINGS.us_the_open_economy,
    basis:
      "Trade agreements, imports and the technology boom shaped American economic debate in the 1990s and 2000s.",
  },
  {
    id: "us_who_carries_the_risk",
    fromYear: 2009,
    title: "Who Carries the Risk?",
    prompt:
      "When people lose a job, a home or their health, should the public help pay, or should they rely on themselves?",
    opening: -5,
    left: {
      name: "Share the risk",
      toward: "shared risk",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "us_common_safety_net",
        name: "Common Safety Net",
        description: "No one loses health care with a job.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Stand on your own",
      toward: "self-reliance",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "us_own_two_feet",
        name: "Own Two Feet",
        description: "People plan and pay for their own futures.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "us.health.universalCare.primary",
        name: "Public health coverage law",
        left: { atLeast: 3, text: "Covers most Americans" },
        right: { atMost: 0, text: "Leaves medical bills to families" },
      },
      {
        lawId: "us.economy.householdIncome.primary",
        name: "Wage support law",
        left: { atLeast: 3, text: "Tops up low pay" },
        right: { atMost: 0, text: "Leaves pay to employers" },
      },
    ],
    ministers: [
      {
        positionId: "secretary_of_health",
        left: { setting: "public_expansion", text: "Is expanding public health care" },
        right: { setting: "market_based", text: "Leaves health care to private plans" },
      },
      {
        positionId: "secretary_of_treasury",
        left: { setting: "expansionary", text: "Is spending to support families" },
        right: { setting: "austerity", text: "Is cutting public spending" },
      },
    ],
    conditions: [
      {
        id: "us_phones_in_every_pocket",
        name: "Phones in Every Pocket",
        description: "New services reach everyone at once.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "us_priced_out",
        name: "Priced Out",
        description: "Homes cost more than young families can pay.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "us.infrastructure.ownership.primary",
          atLeast: 3,
          text: "Stronger help for home buyers ends this.",
        },
      },
    ],
    events: [
      {
        id: "us_a_big_employer_wobbles",
        title: "A Big Employer Wobbles",
        description: "Thousands of jobs hang on one struggling company.",
        left: { label: "Step in", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Stay out", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "us_student_debts_pile_up",
        title: "Student Debts Pile Up",
        description: "Graduates ask the public to forgive part of what they owe.",
        left: { label: "Forgive some", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Hold them to it", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_STATES_OPENINGS.us_who_carries_the_risk,
    basis: "Health coverage, housing and household security dominated the period after 2009.",
  },
  {
    id: "us_one_rule_or_fifty",
    fromYear: 2024,
    title: "One Rule or Fifty?",
    prompt: "Should Washington set one rule for the whole country, or let each state choose?",
    opening: 0,
    left: {
      name: "One national rule",
      toward: "one national rule",
      effects: { approval: -1, investorConfidence: 3 },
      settlesInto: {
        id: "us_one_standard",
        name: "One Standard",
        description: "The same rules apply from coast to coast.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Let states choose",
      toward: "choice for the states",
      effects: { approval: 2, investorConfidence: -2 },
      settlesInto: {
        id: "us_fifty_laboratories",
        name: "Fifty Laboratories",
        description: "Each state goes its own way.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "us.governance.centralAuthority.primary",
        name: "Federal authority law",
        left: { atLeast: 3, text: "Puts Washington in charge" },
        right: { atMost: 1, text: "Leaves most decisions to states" },
      },
      {
        lawId: "us.governance.localAutonomy.primary",
        name: "Grants to states law",
        left: { atMost: 1, text: "Ties state money to federal programs" },
        right: { atLeast: 3, text: "Lets states choose how to spend" },
      },
    ],
    ministers: [
      {
        positionId: "attorney_general",
        left: { setting: "tough_on_crime", text: "Is enforcing federal law everywhere" },
        right: { setting: "rehabilitation", text: "Leaves enforcement to local courts" },
      },
      {
        positionId: "secretary_of_health",
        left: {
          setting: "public_expansion",
          text: "Is running one health program for every state",
        },
        right: { setting: "market_based", text: "Is leaving health care to states and markets" },
      },
    ],
    conditions: [
      {
        id: "us_thinking_machines",
        name: "Thinking Machines",
        description: "Software now does work that people used to do.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "us_storm_seasons",
        name: "Storm Seasons",
        description: "Floods and fires cost more every year.",
        effects: { approval: -1, investorConfidence: -1 },
        endsWhen: {
          lawId: "us.infrastructure.condition.primary",
          atLeast: 3,
          text: "Stronger public works end this.",
        },
      },
    ],
    events: [
      {
        id: "us_two_states_two_laws",
        title: "Two States, Two Laws",
        description: "What is legal on one side of the river is a crime on the other.",
        left: { label: "Set one rule", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Leave it alone", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "us_who_owns_the_power_lines",
        title: "Who Owns the Power Lines?",
        description: "A new line must cross three states, and one refuses.",
        left: { label: "Overrule it", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Respect its answer", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    after: UNITED_STATES_OPENINGS.us_one_rule_or_fifty,
    basis:
      "Differences between state laws were a central theme of the 2020s. Later content is invented.",
  },
];
