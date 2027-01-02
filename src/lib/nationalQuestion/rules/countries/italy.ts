import type { QuestionChapterDef } from "@/lib/nationalQuestion/rules/chapters";
import { ITALY_OPENINGS } from "@/lib/countries/it/nationalQuestionOpenings";

export const ITALY_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "it_reform_or_tight_money",
    fromYear: 1949,
    title: "Reform or Tight Money",
    prompt:
      "Should Italy spend more on land reform and the poor south, or put steady money and public order first?",
    opening: 0,
    left: {
      name: "Open to reform",
      toward: "reform",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "it_land_and_homes",
        name: "Land and Homes",
        description: "Land and housing reform reaches the poorest regions.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Hold for order",
      toward: "order",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "it_order_first",
        name: "Order First",
        description: "Steady money and firm policing come first.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "it_infrastructure_investment",
        name: "Southern development law",
        left: { atLeast: 3, text: "Pays for roads and farms in the south" },
        right: { atMost: 1, text: "Spends little on the south" },
      },
      {
        lawId: "it_welfare_state",
        name: "Welfare law",
        left: { atLeast: 3, text: "Widens help for poor families" },
        right: { atMost: 1, text: "Keeps welfare small" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_interior",
        left: { setting: "relaxed", text: "Is easing police controls" },
        right: { setting: "strict", text: "Is keeping a firm hand on protests" },
      },
      {
        positionId: "minister_of_works_housing",
        left: { setting: "homes", text: "Is building homes for workers" },
        right: { setting: "roads", text: "Is putting roads before homes" },
      },
    ],
    conditions: [
      {
        id: "it_rebuilding",
        name: "Rebuilding",
        description: "Workshops and rail yards are coming back to life.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "it_two_italies",
        name: "Two Italies",
        description: "Southern villages lack water, roads and work.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "it_infrastructure_investment",
          atLeast: 3,
          text: "Larger southern investment ends this.",
        },
      },
    ],
    events: [
      {
        id: "it_idle_land_idle_hands",
        title: "Idle Land, Idle Hands",
        description: "Farm workers have moved onto unused estates.",
        left: { label: "Divide the land", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Clear the estates", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "it_a_road_to_the_village",
        title: "A Road to the Village",
        description: "A southern mayor asks for a paved road and clean water.",
        left: { label: "Pay for both", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Hold the money back", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    basis:
      "Coalition arithmetic, land reform and southern development dominated the early 1950s. The 1953 election left no secure majority.",
  },
  {
    id: "it_reform_or_order",
    fromYear: 1964,
    title: "Reform or Order",
    prompt: "Should workers and students get more say, or should order and production come first?",
    opening: -5,
    left: {
      name: "Reform now",
      toward: "reform",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "it_rights_at_work",
        name: "Rights at Work",
        description: "New protections reach the factory floor.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Keep order",
      toward: "order",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "it_calm_restored",
        name: "Calm Restored",
        description: "Production comes first and protest is contained.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "it_labor_law",
        name: "Labor law",
        left: { atLeast: 3, text: "Strengthens workers' rights" },
        right: { atMost: 1, text: "Leaves employers a free hand" },
      },
      {
        lawId: "it_education_funding",
        name: "Schools law",
        left: { atLeast: 3, text: "Opens universities to many more" },
        right: { atMost: 1, text: "Holds education spending down" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_labour",
        left: { setting: "worker_rights", text: "Is siding with the unions" },
        right: { setting: "flexible", text: "Is siding with employers" },
      },
      {
        positionId: "minister_of_interior",
        left: { setting: "relaxed", text: "Is policing protests lightly" },
        right: { setting: "strict", text: "Is policing protests firmly" },
      },
    ],
    conditions: [
      {
        id: "it_scooters_and_fridges",
        name: "Scooters and Fridges",
        description: "New goods are changing daily life.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "it_trains_going_north",
        name: "Trains Going North",
        description: "Whole villages leave for factory cities with no homes for them.",
        effects: { approval: -1 },
        endsWhen: { lawId: "it_welfare_state", atLeast: 3, text: "Wider welfare ends this." },
      },
    ],
    events: [
      {
        id: "it_the_assembly_line_stops",
        title: "The Assembly Line Stops",
        description: "Workers want a say in the speed of the line.",
        left: { label: "Back the workers", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Back the managers", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "it_students_hold_the_faculty",
        title: "Students Hold the Faculty",
        description: "Lecture halls are occupied, and exams are in doubt.",
        left: { label: "Negotiate", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Clear the halls", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: ITALY_OPENINGS.it_reform_or_order,
    basis:
      "Industrial growth, migration to the north and labor and student protest marked the 1960s and early 1970s.",
  },
  {
    id: "it_pay_and_prices",
    fromYear: 1979,
    title: "Pay and Prices",
    prompt: "Should pay rise whenever prices do, or be held back to keep prices steady?",
    opening: -5,
    left: {
      name: "Protect pay",
      toward: "protecting pay",
      effects: { approval: 2, investorConfidence: -4 },
      settlesInto: {
        id: "it_wages_keep_pace",
        name: "Wages Keep Pace",
        description: "Pay rises whenever prices do.",
        effects: { approval: 1, investorConfidence: -2 },
      },
    },
    right: {
      name: "Keep prices steady",
      toward: "steady prices",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "it_steady_prices",
        name: "Steady Prices",
        description: "Pay deals look ahead, and prices hold.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "it_labor_law",
        name: "Labor law",
        left: { atLeast: 3, text: "Strengthens workers' rights" },
        right: { atMost: 1, text: "Leaves employers a free hand" },
      },
      {
        lawId: "it_state_holdings",
        name: "State companies law",
        left: { atLeast: 3, text: "Keeps jobs safe in state firms" },
        right: { atMost: 1, text: "Sells state firms" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_labour",
        left: { setting: "worker_rights", text: "Is backing higher pay" },
        right: { setting: "flexible", text: "Is loosening pay deals" },
      },
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is spending freely" },
        right: { setting: "austerity", text: "Is holding spending down" },
      },
    ],
    conditions: [
      {
        id: "it_small_workshops_big_exports",
        name: "Small Workshops, Big Exports",
        description: "Family firms sell shoes, tiles and machines abroad.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "it_costly_subsidies",
        name: "Costly Subsidies",
        description: "Old subsidies use money that could go elsewhere.",
        effects: { investorConfidence: -2 },
        endsWhen: {
          lawId: "it_economic_subsidies",
          atMost: 0,
          text: "Ending most subsidies ends this.",
        },
      },
    ],
    events: [
      {
        id: "it_the_march_of_the_white_collars",
        title: "The March of the White Collars",
        description: "Office staff march against the strikers.",
        left: {
          label: "Stand with the strikers",
          effects: { approval: 1, investorConfidence: -1 },
        },
        right: { label: "Hear them out", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "it_the_price_of_bread",
        title: "The Price of Bread",
        description: "Bakers want to charge more, and shoppers want help.",
        left: { label: "Raise pay to match", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Hold pay steady", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: ITALY_OPENINGS.it_pay_and_prices,
    basis:
      "Wage indexation and inflation were central disputes from the late 1970s to the mid 1980s.",
  },
  {
    id: "it_rome_and_the_regions",
    fromYear: 1994,
    title: "Rome and the Regions",
    prompt: "Should Rome control public money, or should the regions?",
    opening: 5,
    left: {
      name: "Hold it in Rome",
      toward: "Rome",
      effects: { approval: -1, investorConfidence: 3 },
      settlesInto: {
        id: "it_one_purse",
        name: "One Purse",
        description: "Rome shares the money out so no region falls behind.",
        effects: { approval: -1, investorConfidence: 1 },
      },
    },
    right: {
      name: "Give it to the regions",
      toward: "the regions",
      effects: { approval: 2, investorConfidence: -2 },
      settlesInto: {
        id: "it_regions_in_charge",
        name: "Regions in Charge",
        description: "Each region raises and spends its own money.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "it_local_grants",
        name: "Local finance law",
        left: { atMost: 1, text: "Keeps money in Rome" },
        right: { atLeast: 3, text: "Sends more money to the regions" },
      },
      {
        lawId: "it_infrastructure_investment",
        name: "Southern development law",
        left: { atLeast: 3, text: "Pays for works in the south" },
        right: { atMost: 1, text: "Spends little on the south" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_interior",
        left: { setting: "strict", text: "Is keeping local councils in line" },
        right: { setting: "relaxed", text: "Is giving councils room" },
      },
      {
        positionId: "minister_of_health",
        left: { setting: "treatment", text: "Runs hospitals to one standard" },
        right: { setting: "prevention", text: "Lets each region run its clinics" },
      },
    ],
    conditions: [
      {
        id: "it_made_in_italy",
        name: "Made in Italy",
        description: "Fashion, food and design sell everywhere.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "it_offices_that_take_bribes",
        name: "Offices That Take Bribes",
        description: "Contracts often go to friends of the people signing them.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "it_local_grants",
          atMost: 0,
          text: "Cutting the money officials hand out ends this.",
        },
      },
    ],
    events: [
      {
        id: "it_the_north_withholds",
        title: "The North Withholds",
        description: "Northern mayors threaten to keep their taxes at home.",
        left: { label: "Remind them of the law", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Offer them more", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "it_a_bridge_to_the_island",
        title: "A Bridge to the Island",
        description: "Engineers say it can be built. Accountants say it cannot.",
        left: { label: "Rome will build it", effects: { approval: 1, investorConfidence: -1 } },
        right: {
          label: "Let the regions decide",
          effects: { approval: -1, investorConfidence: 1 },
        },
      },
    ],
    after: ITALY_OPENINGS.it_rome_and_the_regions,
    basis:
      "Regional autonomy and public corruption reshaped Italian politics in the 1990s and 2000s.",
  },
  {
    id: "it_room_to_spend",
    fromYear: 2009,
    title: "Room to Spend",
    prompt: "Should Italy borrow and spend to grow, or save to keep the trust of lenders?",
    opening: 10,
    left: {
      name: "Spend to grow",
      toward: "spending to grow",
      effects: { approval: 2, investorConfidence: -4 },
      settlesInto: {
        id: "it_growth_first",
        name: "Growth First",
        description: "Public works come before the deficit target.",
        effects: { approval: 1, investorConfidence: -2 },
      },
    },
    right: {
      name: "Save to be trusted",
      toward: "saving to be trusted",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "it_trusted_borrower",
        name: "Trusted Borrower",
        description: "Lenders ask for less because budgets hold.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    treatyPull: { common_currency: "right", federal_constitution: "left" },
    laws: [
      {
        lawId: "it_infrastructure_investment",
        name: "Public works law",
        left: { atLeast: 3, text: "Pays for roads, rail and schools" },
        right: { atMost: 1, text: "Puts new works on hold" },
      },
      {
        lawId: "it_welfare_state",
        name: "Welfare law",
        left: { atLeast: 3, text: "Widens help for families" },
        right: { atMost: 1, text: "Trims pensions and benefits" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_finance",
        left: { setting: "expansion", text: "Is spending to grow" },
        right: { setting: "austerity", text: "Is holding spending down" },
      },
      {
        positionId: "minister_of_works_housing",
        left: { setting: "homes", text: "Is starting new projects" },
        right: { setting: "roads", text: "Is only repairing what exists" },
      },
    ],
    conditions: [
      {
        id: "it_an_aging_country",
        name: "An Aging Country",
        description: "Fewer workers support more pensions each year.",
        effects: { investorConfidence: -1 },
      },
      {
        id: "it_graduates_leave",
        name: "Graduates Leave",
        description: "Many young people build careers abroad.",
        effects: { approval: -1, investorConfidence: -1 },
        endsWhen: {
          lawId: "it_education_funding",
          atLeast: 3,
          text: "Investing in schools and universities ends this.",
        },
      },
    ],
    events: [
      {
        id: "it_bridges_past_their_years",
        title: "Bridges Past Their Years",
        description: "Hundreds of road bridges need urgent work.",
        left: { label: "Borrow and rebuild", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Stay in budget", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "it_lenders_ask_for_a_plan",
        title: "Lenders Ask for a Plan",
        description: "Buyers of government bonds want to know what comes next.",
        left: { label: "Promise growth", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Promise cuts", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: ITALY_OPENINGS.it_room_to_spend,
    basis: "Debt, low growth and infrastructure framed Italian politics after 2009.",
  },
  {
    id: "it_who_will_do_the_work",
    fromYear: 2024,
    title: "Who Will Do the Work?",
    prompt: "Should Italy welcome more workers from abroad, or help families have more children?",
    opening: 5,
    left: {
      name: "Welcome newcomers",
      toward: "welcoming newcomers",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "it_a_country_of_arrivals",
        name: "A Country of Arrivals",
        description: "New workers keep farms, wards and factories open.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Back families",
      toward: "backing families",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "it_room_for_children",
        name: "Room for Children",
        description: "Parents get time, money and nursery places.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    laws: [
      {
        lawId: "it_labor_law",
        name: "Labor law",
        left: { atMost: 1, text: "Makes hiring simple" },
        right: { atLeast: 3, text: "Makes jobs secure for parents" },
      },
      {
        lawId: "it_welfare_state",
        name: "Welfare law",
        left: { atMost: 1, text: "Keeps family payments low" },
        right: { atLeast: 3, text: "Pays families generously" },
      },
    ],
    ministers: [
      {
        positionId: "minister_of_labour",
        left: { setting: "flexible", text: "Is making it easy to hire" },
        right: { setting: "worker_rights", text: "Is protecting working parents" },
      },
      {
        positionId: "minister_of_interior",
        left: { setting: "relaxed", text: "Is granting work permits" },
        right: { setting: "strict", text: "Is tightening the border" },
      },
    ],
    conditions: [
      {
        id: "it_sun_and_wind",
        name: "Sun and Wind",
        description: "The south sells clean power to the north.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "it_villages_without_children",
        name: "Villages Without Children",
        description: "Schools close for lack of pupils.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "it_education_funding",
          atLeast: 3,
          text: "Investing in schools ends this.",
        },
      },
    ],
    events: [
      {
        id: "it_empty_houses_for_one_euro",
        title: "Empty Houses for One Euro",
        description: "A mountain town offers homes to anyone who will stay.",
        left: { label: "Invite the world", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Local couples first", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "it_no_one_to_pick_the_fruit",
        title: "No One to Pick the Fruit",
        description: "Growers need hands by the end of the month.",
        left: { label: "Issue permits", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Raise farm wages", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    after: ITALY_OPENINGS.it_who_will_do_the_work,
    basis:
      "Population aging and migration framed Italian debate in the 2020s. Later content is invented.",
  },
];
