import type { QuestionChapterDef } from "../chapters";

export const UNITED_KINGDOM_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "uk_circles",
    fromYear: 1950,
    title: "Commonwealth or Continent",
    prompt: "Britain trades with the Commonwealth and borders Europe. Which way should it face?",
    opening: -45,
    left: {
      name: "Commonwealth and sterling",
      argument: "Old ties bring food, markets and a voice on every continent.",
      effects: { approval: 0.03, productivityGrowth: -0.2 },
      settlesInto: {
        id: "uk_commonwealth_first",
        name: "Commonwealth First",
        description: "Sterling and preference bind trade across the oceans.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "Join with Europe",
      argument: "The fastest growing customers are now a day's drive away.",
      effects: { approval: -0.03, productivityGrowth: 0.2 },
      settlesInto: {
        id: "uk_european_turn",
        name: "European Turn",
        description: "Ministers sit at the table where Europe's rules are made.",
        effects: { approval: -0.01, productivityGrowth: 0.1 },
      },
    },
    treatyPull: { coal_steel: "right", economic_community: "right", customs_union: "right" },
    conditions: [
      {
        id: "uk_rationing",
        name: "The Last of Rationing",
        description: "Families still need coupons for some foods.",
        effects: { approval: -0.02 },
      },
      {
        id: "uk_sterling_area",
        name: "The Sterling Area",
        description: "Dozens of countries hold their reserves in London.",
        effects: { investorConfidence: 0.02 },
      },
    ],
    events: [
      {
        id: "uk_wheat_or_market",
        title: "Wheat from Across the World",
        description: "Dominion farmers ask that their place in the British market be guaranteed.",
        choices: [
          {
            label: "Renew the guarantee",
            toward: "left",
            effects: { approval: 0.01, productivityGrowth: -0.1 },
          },
          {
            label: "Keep options open",
            toward: "right",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "uk_steel_pool",
        title: "An Invitation to Pool Coal and Steel",
        description: "Six neighbors would welcome Britain into their common authority.",
        choices: [
          {
            label: "Decline politely",
            toward: "left",
            effects: { approval: 0.01, productivityGrowth: -0.1 },
          },
          {
            label: "Send negotiators",
            toward: "right",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
        ],
      },
    ],
    basis:
      "Food rationing ended in July 1954. Britain stayed out of the coal and steel community in 1951 and first applied to join the European Economic Community in 1961.",
  },
  {
    id: "uk_pound_plan",
    fromYear: 1963,
    title: "The Pound or the Plan",
    prompt: "Britain wants faster growth and a steady pound. Which gives way?",
    opening: 10,
    legacy: { uk_commonwealth_first: 10, uk_european_turn: -10 },
    left: {
      name: "Grow by plan",
      argument: "New industries will earn more than any defense of the exchange rate.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "uk_planned_growth",
        name: "Planned Growth",
        description: "Ministries, unions and firms agree targets for each industry.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Defend the pound",
      argument: "Every price in the shops depends on what sterling is worth.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "uk_steady_pound",
        name: "Steady Pound",
        description: "The rate holds, and spending is trimmed to keep it there.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "uk_white_heat",
        name: "New Technology",
        description: "Universities, computers and jet aircraft draw public money.",
        effects: { productivityGrowth: 0.1 },
      },
      {
        id: "uk_stop_go",
        name: "Stop and Go",
        description: "Each boom ends in a squeeze to protect the balance of payments.",
        effects: { investorConfidence: -0.02 },
      },
    ],
    events: [
      {
        id: "uk_run_on_pound",
        title: "Pressure on Sterling",
        description: "Foreign holders are selling pounds by the hour.",
        choices: [
          {
            label: "Lower the rate",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: -0.02 },
          },
          {
            label: "Raise interest rates",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "uk_branch_lines",
        title: "Closing the Branch Lines",
        description: "A report proposes shutting thousands of small railway stations.",
        choices: [
          {
            label: "Keep rural lines",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Close them",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "A report recommending closure of over two thousand stations appeared in 1963. A National Plan was published in 1965, and the pound was devalued in November 1967.",
  },
  {
    id: "uk_workplace",
    fromYear: 1970,
    title: "Who Runs the Workplace?",
    prompt: "Strikes are stopping the country. Govern with the unions, or limit them by law?",
    opening: -20,
    legacy: { uk_planned_growth: -10, uk_steady_pound: 10 },
    left: {
      name: "Govern by agreement",
      argument: "Pay restraint only lasts when the people restrained have agreed to it.",
      effects: { approval: 0.03, productivityGrowth: -0.2 },
      settlesInto: {
        id: "uk_social_contract",
        name: "Social Contract",
        description: "Unions hold back pay in return for a say in policy.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "Limit strikes by law",
      argument: "No single dispute should be able to switch off the lights.",
      effects: { approval: -0.03, productivityGrowth: 0.2 },
      settlesInto: {
        id: "uk_strike_law",
        name: "Strike Law",
        description: "Ballots and courts stand between a grievance and a walkout.",
        effects: { approval: -0.01, productivityGrowth: 0.1 },
      },
    },
    conditions: [
      {
        id: "uk_high_inflation",
        name: "Runaway Prices",
        description: "Wages and prices chase each other upward.",
        effects: { investorConfidence: -0.02, approval: -0.01 },
      },
      {
        id: "uk_the_troubles",
        name: "Violence in Northern Ireland",
        description: "Bombings and shootings cost lives, and talks have yet to end them.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "uk_three_day_week",
        title: "A Three-Day Week",
        description: "Coal is running short, and ministers may ration electricity.",
        choices: [
          {
            label: "Settle with the miners",
            toward: "left",
            effects: { approval: 0.01, productivityGrowth: -0.1 },
          },
          {
            label: "Ration power and hold out",
            toward: "right",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "uk_pit_closures",
        title: "Pits Marked for Closure",
        description: "The Coal Board names pits that cost more than they earn.",
        choices: [
          {
            label: "Keep them working",
            toward: "left",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
          {
            label: "Close them",
            toward: "right",
            effects: { approval: -0.03, productivityGrowth: 0.1 },
          },
        ],
      },
    ],
    basis:
      "Electricity shortages brought a three-day week in early 1974, followed by the social contract. New laws from 1980 limited strikes, and the miners' strike ran from March 1984 to March 1985.",
  },
  {
    id: "uk_market",
    fromYear: 1986,
    title: "Public or Private?",
    prompt: "State industries are for sale. How far should the market reach?",
    opening: 25,
    legacy: { uk_social_contract: -10, uk_strike_law: 10 },
    left: {
      name: "Keep it public",
      argument: "Water, rail and hospitals are services before they are businesses.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "uk_public_realm",
        name: "Public Realm",
        description: "Essential services stay in public hands.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Extend the market",
      argument: "Owners and customers demand more than ministers ever did.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "uk_share_owners",
        name: "Share-Owning Country",
        description: "Former state industries trade in London.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    treatyPull: { single_market: "right" },
    conditions: [
      {
        id: "uk_big_bang",
        name: "The City Opens Up",
        description: "Trading floors go electronic, and foreign banks move in.",
        effects: { investorConfidence: 0.02 },
      },
      {
        id: "uk_north_south",
        name: "North and South",
        description: "Old industrial towns lag far behind the southeast.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "uk_water_sale",
        title: "Selling the Water",
        description: "Regional water companies could be floated next year.",
        choices: [
          {
            label: "Keep them public",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Sell them",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "uk_local_charge",
        title: "A Flat Charge for Local Services",
        description: "A new local tax would bill every adult the same amount.",
        choices: [
          {
            label: "Tax by property instead",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Bring in the charge",
            toward: "right",
            effects: { approval: -0.03, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "London's markets were deregulated in October 1986. Water in England and Wales was privatized in 1989, and a flat community charge began there in 1990 and was replaced in 1993.",
  },
  {
    id: "uk_four_nations",
    fromYear: 1997,
    title: "Four Nations, One State",
    prompt:
      "Scotland, Wales and Northern Ireland want more power over their own affairs. How much should Westminster give?",
    opening: 15,
    legacy: { uk_public_realm: 5, uk_share_owners: 5 },
    left: {
      name: "Westminster leads",
      argument: "Equal citizens should have equal services from one Parliament.",
      effects: { approval: -0.02, investorConfidence: 0.02 },
      settlesInto: {
        id: "uk_unitary",
        name: "One Parliament",
        description: "Westminster sets most policy for the whole kingdom.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Power to the nations",
      argument: "A union lasts when each nation can govern itself at home.",
      effects: { approval: 0.02, investorConfidence: -0.02 },
      settlesInto: {
        id: "uk_devolved",
        name: "Devolved Kingdom",
        description: "National assemblies run schools, health and more.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    conditions: [
      {
        id: "uk_long_growth",
        name: "Steady Growth",
        description: "Jobs and services have grown for years without a break.",
        effects: { productivityGrowth: 0.1 },
      },
      {
        id: "uk_peace_process",
        name: "Peace Talks",
        description: "Rival parties in Northern Ireland are seeking shared government.",
        effects: { approval: 0.01 },
      },
    ],
    events: [
      {
        id: "uk_scottish_fees",
        title: "Different Rules on Tuition",
        description: "Edinburgh wants to drop student fees that England keeps.",
        choices: [
          {
            label: "Keep one system",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let Scotland choose",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "uk_welsh_powers",
        title: "Cardiff Asks for Lawmaking Powers",
        description: "The Welsh Assembly wants to pass its own laws.",
        choices: [
          {
            label: "Hold at current powers",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Grant them",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Referendums in Scotland and Wales were held in September 1997 and the Belfast Agreement was signed in April 1998. Devolved bodies began work in 1999, and Wales gained wider powers from 2006.",
  },
  {
    id: "uk_europe_terms",
    fromYear: 2010,
    title: "Britain's Terms with Europe",
    prompt: "Work more closely with Europe, or set more rules at home?",
    opening: 10,
    legacy: { uk_unitary: 10, uk_devolved: -5 },
    left: {
      name: "Closer to Europe",
      argument: "Shared rules open the largest market next door.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "uk_close_partner",
        name: "Close Partner",
        description: "Trade with Europe flows with few checks.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    right: {
      name: "Rules made at home",
      argument: "Laws should be made by people British voters can remove.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "uk_own_rules",
        name: "Own Rules",
        description: "Parliament sets trade, border and product rules alone.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    treatyPull: { single_market: "left", customs_union: "left", common_currency: "left" },
    conditions: [
      {
        id: "uk_spending_squeeze",
        name: "The Long Squeeze",
        description: "Councils and services work with smaller budgets each year.",
        effects: { approval: -0.02 },
      },
      {
        id: "uk_service_exports",
        name: "Services to the World",
        description: "Law, finance and design earn money abroad.",
        effects: { investorConfidence: 0.01 },
      },
    ],
    events: [
      {
        id: "uk_fishing_waters",
        title: "Who Fishes Here?",
        description: "Coastal towns want foreign boats kept farther out.",
        choices: [
          {
            label: "Keep shared quotas",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Claim the waters",
            toward: "right",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "uk_lorry_queues",
        title: "Lorries Queue at Dover",
        description: "New paperwork could slow every crossing.",
        choices: [
          {
            label: "Align the rules",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
          {
            label: "Hire more inspectors",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Voters chose in June 2016 to leave the European Union by 52 to 48 percent. Britain left in January 2020.",
  },
  {
    id: "uk_fair_growth",
    fromYear: 2020,
    title: "Growth for Whom?",
    prompt:
      "London prospers and services are stretched. Build everywhere, or repair the public finances first?",
    opening: 0,
    legacy: { uk_close_partner: 5, uk_own_rules: -5 },
    left: {
      name: "Build everywhere",
      argument: "Towns left behind for decades cannot wait for another review.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "uk_rebuilding",
        name: "National Rebuilding",
        description: "New homes, lines and clinics reach every region.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Repair the finances",
      argument: "Interest paid to lenders is money no hospital sees.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "uk_sound_finances",
        name: "Sound Finances",
        description: "Borrowing falls, and lenders ask for less.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "uk_waiting_lists",
        name: "Long Waiting Lists",
        description: "Millions are waiting for hospital treatment.",
        effects: { approval: -0.03 },
      },
      {
        id: "uk_offshore_wind",
        name: "Offshore Wind",
        description: "Turbines off the coast supply a growing share of power.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "uk_northern_line",
        title: "A Railway for the North",
        description: "A new line between northern cities costs more than promised.",
        choices: [
          {
            label: "Build it all",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Build a shorter line",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "uk_green_belt",
        title: "Homes on the Edge of Town",
        description: "Developers want to build on protected fields near a growing city.",
        choices: [
          {
            label: "Approve with public homes",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Approve market homes only",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Hospital waiting lists in England passed seven million in 2022. High-speed rail plans for the north were cut back in 2021 and 2023.",
  },
];
