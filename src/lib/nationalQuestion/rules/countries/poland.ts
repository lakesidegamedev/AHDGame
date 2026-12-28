import type { QuestionChapterDef } from "../chapters";

export const POLAND_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "pl_steel_bread",
    fromYear: 1950,
    government: "one_party",
    title: "Steel or Bread",
    prompt: "The plan is filling mills and emptying shops. Which comes first?",
    opening: -60,
    left: {
      name: "Steel first",
      argument: "Heavy industry is the foundation for everything the country will need.",
      effects: { approval: -0.04, productivityGrowth: 0.2 },
      settlesInto: {
        id: "pl_heavy_industry",
        name: "Built on Steel",
        description: "The plan puts mills, mines and shipyards first.",
        effects: { approval: -0.02, productivityGrowth: 0.1 },
      },
    },
    right: {
      name: "Bread first",
      argument: "Workers who can feed their families will build better mills.",
      effects: { approval: 0.04, productivityGrowth: -0.2 },
      settlesInto: {
        id: "pl_new_course",
        name: "New Course",
        description: "More of the plan goes to food, clothing and homes.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    conditions: [
      {
        id: "pl_rebuilding",
        name: "Rebuilding from Ruins",
        description: "Warsaw and the western cities are still being rebuilt after the war.",
        effects: { productivityGrowth: 0.1 },
      },
      {
        id: "pl_church_and_state",
        name: "Church and State at Odds",
        description: "The Church keeps wide public loyalty and the state restricts it.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "pl_grain_quotas",
        title: "Farmers Miss the Grain Quota",
        description: "Villages say compulsory deliveries leave them too little to live on.",
        choices: [
          {
            label: "Enforce the quota",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Lower the quota",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
      {
        id: "pl_work_norms",
        title: "Longer Lines, Higher Norms",
        description: "Mill workers complain that targets rise while the shops stay empty.",
        choices: [
          {
            label: "Raise the norms",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Ship in more food",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
    ],
    basis:
      "The 1950 to 1955 plan favored heavy industry while living standards fell. In October 1953 the leadership announced a course giving more to farming, consumer goods and housing.",
  },
  {
    id: "pl_own_road",
    fromYear: 1956,
    government: "one_party",
    title: "The Polish Road",
    prompt: "Should Poland follow Moscow's model closely, or find its own way?",
    opening: 15,
    legacy: { pl_heavy_industry: -20, pl_new_course: 15 },
    left: {
      name: "Moscow's line",
      argument: "The alliance guarantees the western border and supplies the factories.",
      effects: { approval: -0.04, productivityGrowth: 0.2 },
      settlesInto: {
        id: "pl_fraternal_state",
        name: "Closest Ally",
        description: "Moscow's firmest partner, with its credits and its orders.",
        effects: { approval: -0.02, productivityGrowth: 0.1 },
      },
    },
    right: {
      name: "National road",
      argument: "Socialism will only last if it respects farmers, the Church and Polish needs.",
      effects: { approval: 0.04, productivityGrowth: -0.2 },
      settlesInto: {
        id: "pl_road_of_its_own",
        name: "A Road of Its Own",
        description: "Private farms stay, and the Church has room to work.",
        effects: { approval: 0.02 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    conditions: [
      {
        id: "pl_family_farms",
        name: "Family Farms",
        description: "Most land is still worked by private smallholders.",
        effects: { approval: 0.01, productivityGrowth: -0.1 },
      },
      {
        id: "pl_young_country",
        name: "A Young Country",
        description: "The postwar generation is filling schools and looking for homes.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "pl_parish_schools",
        title: "Parents Petition for Religious Lessons",
        description: "Thousands have signed letters asking for religion classes in schools.",
        choices: [
          {
            label: "Refuse the petitions",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Allow the lessons",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
      {
        id: "pl_leave_collectives",
        title: "Villages Leave the Collectives",
        description: "Farmers are dividing up the cooperative's land and livestock.",
        choices: [
          {
            label: "Order them back",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Let them go",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
    ],
    basis:
      "Most collective farms broke up after October 1956, and private farms remained the majority. Religion classes returned to schools that winter and were removed in 1961.",
  },
  {
    id: "pl_credit",
    fromYear: 1970,
    government: "one_party",
    title: "Borrowed Prosperity",
    prompt: "Foreign credit can fill the shops and build new plants. How far should it go?",
    opening: 20,
    legacy: { pl_fraternal_state: -15, pl_road_of_its_own: 15 },
    left: {
      name: "Live within the plan",
      argument: "Loans in foreign money must be repaid in goods the country needs.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "pl_careful_planner",
        name: "Careful Planner",
        description: "Imports grow only as fast as exports can pay.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Borrow and build",
      argument: "Modern machines will earn back what they cost.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "pl_leap_forward",
        name: "Built on Credit",
        description: "New plants, new flats and a long list of creditors.",
        effects: { approval: 0.02, investorConfidence: -0.02 },
      },
    },
    conditions: [
      {
        id: "pl_fixed_prices",
        name: "Frozen Food Prices",
        description: "Meat sells for less than it costs, and nobody dares change it.",
        effects: { investorConfidence: -0.01, approval: 0.01 },
      },
      {
        id: "pl_coal_exports",
        name: "Coal for Hard Money",
        description: "Mines earn most of the country's Western currency.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "pl_meat_prices",
        title: "The Price of Meat",
        description:
          "Subsidies are swallowing the budget, and the last price rise ended in strikes.",
        choices: [
          {
            label: "Raise prices",
            toward: "left",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
          {
            label: "Keep them frozen",
            toward: "right",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
        ],
      },
      {
        id: "pl_small_car",
        title: "A Car for Every Family",
        description: "A licensed foreign design could put small cars within ordinary reach.",
        choices: [
          {
            label: "Build tractors instead",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Buy the license",
            toward: "right",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Strikes over food prices in December 1970 and June 1976 were followed by retreats on prices. Western loans financed the decade's investment, including a licensed small car from 1973.",
  },
  {
    id: "pl_party_union",
    fromYear: 1980,
    government: "one_party",
    title: "The Party and the Unions",
    prompt:
      "Shipyard workers have formed a union of their own. Can the party share the country with it?",
    opening: 30,
    legacy: { pl_careful_planner: -10, pl_leap_forward: 10 },
    left: {
      name: "The party decides",
      argument: "Two powers in one state will end with neither able to govern.",
      effects: { approval: -0.04, investorConfidence: 0.02 },
      settlesInto: {
        id: "pl_party_rule",
        name: "Party in Control",
        description: "Independent unions have no legal standing.",
        effects: { approval: -0.02, investorConfidence: 0.01 },
      },
    },
    right: {
      name: "Share the country",
      argument: "No plan can work against the people who carry it out.",
      effects: { approval: 0.04, productivityGrowth: -0.2 },
      settlesInto: {
        id: "pl_round_table",
        name: "Seats at the Table",
        description: "Party, union and Church settle disputes by talking.",
        effects: { approval: 0.02 },
      },
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    conditions: [
      {
        id: "pl_foreign_debt",
        name: "Debts to the West",
        description: "Repayments take the money that once bought imports.",
        effects: { investorConfidence: -0.02 },
      },
      {
        id: "pl_ration_cards",
        name: "Ration Cards",
        description: "Meat, sugar and fuel are sold by coupon.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "pl_union_paper",
        title: "A Union Newspaper",
        description: "The free union wants to print its own weekly.",
        choices: [
          {
            label: "Refuse the paper",
            toward: "left",
            effects: { approval: -0.02, investorConfidence: 0.01 },
          },
          {
            label: "Approve it",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
      {
        id: "pl_free_saturdays",
        title: "Free Saturdays",
        description: "Miners and shipbuilders want a five-day week.",
        choices: [
          {
            label: "Keep Saturday shifts",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Grant the day off",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
    ],
    basis:
      "Strikes in August 1980 won legal recognition for an independent union. Martial law followed in December 1981, and negotiations in 1989 led to partly free elections.",
  },
  {
    id: "pl_market_road",
    fromYear: 1950,
    government: "elected",
    title: "Out of the Plan",
    prompt: "An elected government inherits a planned economy. How fast should it change?",
    opening: 20,
    legacy: { pl_party_rule: 10, pl_round_table: -10 },
    left: {
      name: "Step by step",
      argument: "Towns built around one factory need time to find other work.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "pl_gradual_change",
        name: "Gradual Change",
        description: "State firms are sold slowly, with their workers' agreement.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "All at once",
      argument: "A half-finished reform has the pain of change and none of the reward.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "pl_rapid_change",
        name: "Rapid Change",
        description: "Prices are free and most firms are private.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "pl_street_traders",
        name: "Traders on Every Corner",
        description: "Thousands of small businesses open from stalls and garages.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "pl_factory_towns",
        name: "One-Factory Towns",
        description: "Whole districts depend on a single state plant.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "pl_shipyard_future",
        title: "What Becomes of the Shipyard?",
        description: "The yard has orders but no money to fill them.",
        choices: [
          {
            label: "Give it state credit",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Find a private buyer",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "pl_state_farms",
        title: "State Farms Close Their Gates",
        description: "Farm workers have lost their jobs and live in company housing.",
        choices: [
          {
            label: "Keep the farms running",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Sell the land",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Price controls and subsidies were largely ended in January 1990. State farms were dissolved from 1991, leaving lasting unemployment in the districts that had relied on them.",
  },
  {
    id: "pl_warsaw_brussels",
    fromYear: 2004,
    government: "elected",
    title: "Whose Rules?",
    prompt: "How much should be decided with Europe, and how much in Warsaw?",
    opening: 10,
    legacy: { pl_gradual_change: 10, pl_rapid_change: -10 },
    left: {
      name: "Decide together",
      argument: "Shared rules bring investment and a voice in every neighbor's affairs.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "pl_shared_rules",
        name: "Shared Rules",
        description: "Courts and markets follow common European standards.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Decide in Warsaw",
      argument: "Voters can only hold to account the people they elect.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "pl_warsaw_decides",
        name: "Warsaw Decides",
        description: "National law has the last word at home.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    treatyPull: { single_market: "left", common_currency: "left", federal_constitution: "left" },
    conditions: [
      {
        id: "pl_catching_up",
        name: "Catching Up",
        description: "Incomes are closing the distance to Western Europe.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "pl_work_abroad",
        name: "Working Abroad",
        description: "Many families have someone earning in another country.",
        effects: { approval: -0.01 },
      },
    ],
    events: [
      {
        id: "pl_coal_rules",
        title: "Coal and Clean Air",
        description: "New emission rules would close mines that heat whole towns.",
        choices: [
          {
            label: "Accept the rules",
            toward: "left",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
          {
            label: "Protect the mines",
            toward: "right",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
        ],
      },
      {
        id: "pl_judges",
        title: "Who Appoints the Judges?",
        description: "A court reform has drawn objections at home and abroad.",
        choices: [
          {
            label: "Seek outside advice",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
          {
            label: "Settle it in parliament",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
        ],
      },
    ],
    basis:
      "Poland joined the European Union in 2004 and avoided recession in 2009. Changes to judicial appointments from 2015 led to long disputes with European institutions.",
  },
];
