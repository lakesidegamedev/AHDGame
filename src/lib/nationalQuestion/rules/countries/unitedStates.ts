import type { QuestionChapterDef } from "../chapters";

export const UNITED_STATES_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "us_cost_of_peace",
    fromYear: 1950,
    title: "The Cost of Peace",
    prompt:
      "America has taken on the defense of half the world. Pay for it, or bring the budget back into balance?",
    opening: -20,
    left: {
      name: "Lead the alliance",
      argument: "Allies who can count on America are less likely to be tested.",
      effects: { approval: -0.02, productivityGrowth: 0.2 },
      settlesInto: {
        id: "us_arsenal",
        name: "Arsenal of the Alliance",
        description: "Standing forces and foreign aid are a permanent part of the budget.",
        effects: { approval: -0.01, productivityGrowth: 0.1 },
      },
    },
    right: {
      name: "Live within our means",
      argument: "A strong economy at home is the first line of defense.",
      effects: { approval: 0.02, productivityGrowth: -0.2 },
      settlesInto: {
        id: "us_prudent_power",
        name: "Prudent Power",
        description: "Fewer divisions, lower taxes and carefully chosen commitments.",
        effects: { approval: 0.01, investorConfidence: 0.01 },
      },
    },
    conditions: [
      {
        id: "us_postwar_boom",
        name: "Postwar Boom",
        description: "New suburbs, cars and appliances keep factories busy.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "us_loyalty_hearings",
        name: "Loyalty Hearings",
        description: "Public careers can end over old memberships and accusations.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "us_missile_or_school",
        title: "A Bomber or Thirty Schools",
        description: "The budget cannot cover both the air force's request and new schools.",
        choices: [
          {
            label: "Fund the bombers",
            toward: "left",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
          {
            label: "Fund the schools",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
      {
        id: "us_aid_vote",
        title: "Foreign Aid Comes Due",
        description: "Allied governments ask for another year of support.",
        choices: [
          {
            label: "Renew it in full",
            toward: "left",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
          {
            label: "Trim it",
            toward: "right",
            effects: { approval: 0.01, productivityGrowth: -0.1 },
          },
        ],
      },
    ],
    basis:
      "Defense spending rose steeply with the Korean War from 1950; from 1953 the government sought to cut conventional forces and balance the budget.",
  },
  {
    id: "us_great_promise",
    fromYear: 1961,
    title: "The Great Promise",
    prompt: "How much should Washington guarantee to every American?",
    opening: -15,
    legacy: { us_arsenal: -10, us_prudent_power: 10 },
    left: {
      name: "A national guarantee",
      argument: "In a country this rich, no one should grow old or sick in poverty.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "us_national_guarantee",
        name: "National Guarantee",
        description: "Health care for the old and aid to the poor are federal promises.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Local first",
      argument: "Neighbors and states spend help more wisely than a distant office.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "us_local_first",
        name: "Local First",
        description: "Washington shares money, and states run the programs.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "us_barred_from_polls",
        name: "Barred from the Polls",
        description: "Several states still keep Black citizens from voting.",
        effects: { approval: -0.03 },
      },
      {
        id: "us_space_race",
        name: "The Space Race",
        description: "A national effort is pulling science and industry forward.",
        effects: { productivityGrowth: 0.2 },
      },
    ],
    events: [
      {
        id: "us_hospital_bills",
        title: "Hospital Bills After Sixty-Five",
        description: "Half of older Americans have no health insurance.",
        choices: [
          {
            label: "Cover them nationally",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Help states cover the poorest",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "us_model_city",
        title: "Rebuilding Downtown",
        description: "A city asks for federal money to clear and rebuild its center.",
        choices: [
          {
            label: "Fund a federal program",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Leave it to the city",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "Medicare, Medicaid and the Voting Rights Act were all enacted in 1965. Older adults' health insurance coverage was limited before then.",
  },
  {
    id: "us_watching_power",
    fromYear: 1969,
    title: "Who Watches the White House?",
    prompt:
      "A long war and secret decisions have shaken trust. How much should Congress hold the president to account?",
    opening: 0,
    legacy: { us_national_guarantee: 10, us_local_first: -10 },
    left: {
      name: "Congress takes back its powers",
      argument: "No president should make war or spend money alone.",
      effects: { approval: 0.03, investorConfidence: -0.02 },
      settlesInto: {
        id: "us_watchful_congress",
        name: "Watchful Congress",
        description: "War, spending and secrets all face votes and hearings.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "A free hand for the president",
      argument: "In a crisis, one person has to be able to act.",
      effects: { approval: -0.03, investorConfidence: 0.02 },
      settlesInto: {
        id: "us_strong_presidency",
        name: "Strong Presidency",
        description: "The White House acts first and reports later.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "us_credibility_gap",
        name: "Credibility Gap",
        description: "Fewer citizens believe what officials tell them.",
        effects: { approval: -0.02 },
      },
      {
        id: "us_stagflation",
        name: "Prices and Layoffs Together",
        description: "Inflation and unemployment are rising at the same time.",
        effects: { investorConfidence: -0.02 },
      },
    ],
    events: [
      {
        id: "us_secret_papers",
        title: "Secret Papers Reach the Press",
        description: "A newspaper holds classified files on how the war was run.",
        choices: [
          {
            label: "Let them publish",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Go to court",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "us_gas_lines",
        title: "Lines at the Gas Pump",
        description: "Drivers wait for hours, and the president asks for powers to ration fuel.",
        choices: [
          {
            label: "Make Congress vote on it",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: -0.01 },
          },
          {
            label: "Grant the powers",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "Classified war papers were published in 1971. Congress passed the War Powers Resolution in 1973 and a budget control act in 1974; an oil embargo began in October 1973.",
  },
  {
    id: "us_size_of_government",
    fromYear: 1981,
    title: "The Size of Government",
    prompt: "Is Washington the answer or the obstacle?",
    opening: 20,
    legacy: { us_watchful_congress: -10, us_strong_presidency: 10 },
    left: {
      name: "Protect the programs",
      argument: "Markets do not feed children or inspect factories.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "us_protected_programs",
        name: "Protected Programs",
        description: "Benefits and safety rules survive the budget knife.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Shrink the government",
      argument: "Money left with families and firms is spent better.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "us_lighter_government",
        name: "Lighter Government",
        description: "Taxes and regulations are lower, and the deficit is larger.",
        effects: { investorConfidence: 0.02, approval: -0.01 },
      },
    },
    conditions: [
      {
        id: "us_rust_belt",
        name: "Shuttered Mills",
        description: "Steel and car towns lose plants faster than new work arrives.",
        effects: { approval: -0.02 },
      },
      {
        id: "us_home_computers",
        name: "Garage Computers",
        description: "Small firms are building machines for desks and homes.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "us_controllers_strike",
        title: "Air Traffic Controllers Walk Out",
        description: "Federal controllers strike, although the law forbids it.",
        choices: [
          {
            label: "Keep talking",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
          {
            label: "Dismiss the strikers",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "us_savings_banks",
        title: "Savings Banks in Trouble",
        description: "Small lenders want looser rules so they can earn their way out.",
        choices: [
          {
            label: "Keep the rules",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Loosen the rules",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Large tax cuts passed in 1981, the year striking air traffic controllers were dismissed. Savings institutions were deregulated in 1980 and 1982 and later failed in large numbers.",
  },
  {
    id: "us_open_economy",
    fromYear: 1993,
    title: "The Open Economy",
    prompt: "Trade is remaking American work. Open further, or protect what is here?",
    opening: 20,
    legacy: { us_protected_programs: -10, us_lighter_government: 10 },
    left: {
      name: "Protect home industry",
      argument: "A cheaper shirt is a poor trade for a closed town.",
      effects: { approval: 0.03, productivityGrowth: -0.2 },
      settlesInto: {
        id: "us_guarded_market",
        name: "Guarded Market",
        description: "Trade deals must protect jobs and standards at home.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "Open the markets",
      argument: "Trade lowers prices and lets the best firms grow.",
      effects: { approval: -0.03, productivityGrowth: 0.2 },
      settlesInto: {
        id: "us_trading_nation",
        name: "Trading Nation",
        description: "American firms build supply lines across the world.",
        effects: { approval: -0.01, productivityGrowth: 0.1 },
      },
    },
    conditions: [
      {
        id: "us_internet_boom",
        name: "The Internet Boom",
        description: "New companies raise fortunes on an idea and a web address.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "us_plants_moving",
        name: "Plants Moving Abroad",
        description: "Textile and furniture towns lose their largest employers.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "us_furniture_town",
        title: "The Last Furniture Plant",
        description: "Its owners say imports have made the plant hopeless.",
        choices: [
          {
            label: "Set a duty on imports",
            toward: "left",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
          {
            label: "Pay for retraining",
            toward: "right",
            effects: { approval: -0.01, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "us_trade_summit",
        title: "Protest at the Trade Talks",
        description: "Unions and students fill the streets outside a world trade meeting.",
        choices: [
          {
            label: "Add labor standards",
            toward: "left",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
          {
            label: "Finish the deal",
            toward: "right",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
        ],
      },
    ],
    basis:
      "A free trade agreement with Canada and Mexico took effect in 1994. A world trade meeting in Seattle met large protests in 1999.",
  },
  {
    id: "us_shared_risk",
    fromYear: 2008,
    title: "Who Carries the Risk?",
    prompt:
      "Losing a job or falling ill can cost a family everything. Should the nation share that risk?",
    opening: -10,
    legacy: { us_guarded_market: -10, us_trading_nation: 10 },
    left: {
      name: "Share the risk",
      argument: "No one chooses to get sick, and anyone can be laid off.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "us_shared_cover",
        name: "Shared Cover",
        description: "Health coverage and bank rules reach nearly everyone.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Let people choose",
      argument: "Families know better than agencies what cover they need.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "us_own_choices",
        name: "Private Choices",
        description: "Cover is bought, not guaranteed, and firms carry fewer rules.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "us_lost_homes",
        name: "Underwater Mortgages",
        description: "Many families owe more than their homes are worth.",
        effects: { approval: -0.02 },
      },
      {
        id: "us_shale",
        name: "Shale Boom",
        description: "New drilling is turning importers of energy into exporters.",
        effects: { productivityGrowth: 0.2 },
      },
    ],
    events: [
      {
        id: "us_big_bank",
        title: "Too Big to Fail?",
        description: "A major bank says it will collapse within days.",
        choices: [
          {
            label: "Rescue it with conditions",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: -0.01 },
          },
          {
            label: "Let the courts wind it up",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "us_insurance_rules",
        title: "Turned Away for Being Sick",
        description: "Insurers can refuse people with existing conditions.",
        choices: [
          {
            label: "Ban the practice",
            toward: "left",
            effects: { approval: 0.03, investorConfidence: -0.02 },
          },
          {
            label: "Set up state risk pools",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "A financial crisis peaked in September 2008. Health insurance and bank regulation laws were enacted in 2010.",
  },
  {
    id: "us_fifty_answers",
    fromYear: 2020,
    title: "One Rule or Fifty?",
    prompt:
      "States are writing very different rules. Set one national standard, or let each state decide?",
    opening: 10,
    legacy: { us_shared_cover: -10, us_own_choices: 10 },
    left: {
      name: "One national standard",
      argument: "Basic rules should not change at a state line.",
      effects: { approval: 0.02, investorConfidence: -0.02 },
      settlesInto: {
        id: "us_one_standard",
        name: "One Standard",
        description: "Federal law sets the floor in every state.",
        effects: { approval: 0.01, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Let states decide",
      argument: "Fifty states can try fifty answers, and people can compare.",
      effects: { approval: -0.02, investorConfidence: 0.02 },
      settlesInto: {
        id: "us_fifty_laboratories",
        name: "Fifty Laboratories",
        description: "States set most rules on work, energy and health.",
        effects: { approval: -0.01, investorConfidence: 0.01 },
      },
    },
    conditions: [
      {
        id: "us_deep_divide",
        name: "A Deep Divide",
        description: "Few voters now switch sides between elections.",
        effects: { approval: -0.02 },
      },
      {
        id: "us_chip_plants",
        name: "New Chip Plants",
        description: "Public money is bringing advanced factories back.",
        effects: { productivityGrowth: 0.2 },
      },
    ],
    events: [
      {
        id: "us_ai_rules",
        title: "Who Regulates AI?",
        description: "Three states have passed conflicting laws on automated decisions.",
        choices: [
          {
            label: "Write one federal law",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Leave it to the states",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "us_power_lines",
        title: "A Power Line Across Four States",
        description: "One state is blocking a line that would serve three others.",
        choices: [
          {
            label: "Overrule the state",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
          {
            label: "Let the states negotiate",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "States diverged widely on public health, energy and technology rules after 2020. Federal support for semiconductor plants was enacted in 2022.",
  },
];
