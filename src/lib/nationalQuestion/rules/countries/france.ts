import type { QuestionChapterDef } from "../chapters";

export const FRANCE_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "fr_assembly",
    fromYear: 1950,
    title: "The Republic's Center of Gravity",
    prompt: "Should the Assembly make and break governments, or should the executive lead?",
    opening: -45,
    left: {
      name: "Rule of the Assembly",
      argument: "Deputies answer to the voters, so no single leader can override them.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "fr_assembly_republic",
        name: "Assembly Republic",
        description: "Parties have agreed rules that let coalitions last.",
        effects: { approval: 0.02 },
      },
    },
    right: {
      name: "Strong executive",
      argument: "A government that lasts can finish what it starts.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "fr_executive_republic",
        name: "Executive Republic",
        description: "The initiative now rests with the executive.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "fr_revolving_governments",
        name: "Revolving Governments",
        description: "Cabinets rarely survive long enough to see their programs through.",
        effects: { investorConfidence: -0.02 },
      },
      {
        id: "fr_national_planning",
        name: "National Planning",
        description: "A small planning office steers investment into key industries.",
        effects: { productivityGrowth: 0.2 },
      },
    ],
    events: [
      {
        id: "fr_cabinet_falls",
        title: "Another Budget, Another Crisis",
        description:
          "The Assembly has rejected the finance bill, and the cabinet asks for special powers.",
        choices: [
          {
            label: "Let the Assembly rewrite it",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
          {
            label: "Grant special powers",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "fr_decree_strike",
        title: "Post and Rail Walk Out",
        description: "Public workers are on strike over pension changes made by decree.",
        choices: [
          {
            label: "Reopen the debate in parliament",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Stand by the decrees",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Cabinets lasted months on average; the 1953 presidential vote took thirteen ballots; public workers struck in August 1953 over decrees. The 1958 constitution moved power to the executive. The planning office dates from 1946.",
  },
  {
    id: "fr_rank",
    fromYear: 1962,
    title: "Rank or Partnership",
    prompt: "Should France stand on its own, or build its strength with partners?",
    opening: -20,
    legacy: { fr_assembly_republic: 15, fr_executive_republic: -15 },
    left: {
      name: "Independent rank",
      argument: "A nation that relies on others for defense borrows its foreign policy too.",
      effects: { approval: 0.03, investorConfidence: -0.02 },
      settlesInto: {
        id: "fr_independent_rank",
        name: "Independent Rank",
        description: "France keeps its own forces, industries and counsel.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Shared strength",
      argument: "Partners share the cost of defense and open their markets.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: {
        id: "fr_trusted_partner",
        name: "Trusted Partner",
        description: "Allies and neighbors count on French commitments.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    treatyPull: {
      political_community: "right",
      defence_community: "right",
      economic_community: "right",
    },
    conditions: [
      {
        id: "fr_long_boom",
        name: "The Long Boom",
        description: "Factories, motorways and new towns rise year after year.",
        effects: { productivityGrowth: 0.2 },
      },
      {
        id: "fr_empty_farms",
        name: "Leaving the Land",
        description: "Young people quit small farms for the cities.",
        effects: { approval: -0.01 },
      },
    ],
    events: [
      {
        id: "fr_supersonic",
        title: "A Supersonic Bill",
        description: "The joint airliner project costs far more than planned.",
        choices: [
          {
            label: "Pay for the prestige",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
          {
            label: "Ask partners to share more",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "fr_farm_prices",
        title: "Farmers Block the Roads",
        description:
          "Tractors close the highways over farm prices agreed with neighboring countries.",
        choices: [
          {
            label: "Defend French prices",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Keep the agreement",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "France boycotted European councils in 1965 and left NATO's integrated command in 1966. The supersonic airliner treaty with Britain dates from 1962.",
  },
  {
    id: "fr_say",
    fromYear: 1968,
    title: "Who Has a Say?",
    prompt: "Students and workers want a voice in decisions. Share authority or restore it?",
    opening: 5,
    legacy: { fr_independent_rank: 10, fr_trusted_partner: -10 },
    left: {
      name: "Share authority",
      argument: "People work and study better in places they help run.",
      effects: { approval: 0.03, productivityGrowth: -0.2 },
      settlesInto: {
        id: "fr_participation",
        name: "Participation",
        description: "Campuses and firms must consult the people in them.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
      },
    },
    right: {
      name: "Restore authority",
      argument: "Someone has to be answerable for getting things done.",
      effects: { approval: -0.03, productivityGrowth: 0.2 },
      settlesInto: {
        id: "fr_steady_hand",
        name: "Steady Hand",
        description: "Ministries and managers decide, and services run on time.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "fr_crowded_campuses",
        name: "Crowded Campuses",
        description: "Student numbers have outgrown lecture halls and rules alike.",
        effects: { approval: -0.01 },
      },
      {
        id: "fr_industrial_champions",
        name: "National Champions",
        description: "The state backs large firms in trains, power and telephones.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "fr_campus_rules",
        title: "Students Occupy the Faculty",
        description: "They want a vote in how the university is run.",
        choices: [
          {
            label: "Give them seats on the council",
            toward: "left",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
          {
            label: "Clear the building",
            toward: "right",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
        ],
      },
      {
        id: "fr_watch_factory",
        title: "Workers Run a Factory Themselves",
        description:
          "Staff at a watchmaker facing closure have restarted the line without managers.",
        choices: [
          {
            label: "Help them keep it open",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Let the courts decide",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "The protests of May 1968 were followed by a university reform law that November. Workers ran the Lip watch factory in Besancon in 1973.",
  },
  {
    id: "fr_state_business",
    fromYear: 1981,
    title: "The State in Business",
    prompt: "Should the state own the commanding firms, or set them free?",
    opening: -15,
    legacy: { fr_participation: -15, fr_steady_hand: 15 },
    left: {
      name: "Public ownership",
      argument: "Banks and great industries should serve the whole country's plans.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "fr_public_sector",
        name: "Public Sector State",
        description: "The largest banks and industries answer to ministers.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Private initiative",
      argument: "Firms that must win customers waste less than firms that must please ministries.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "fr_private_initiative",
        name: "Shareholder Capitalism",
        description: "Former state firms trade on the exchange.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    treatyPull: { single_market: "right" },
    conditions: [
      {
        id: "fr_steel_decline",
        name: "Closing Steel Towns",
        description: "Mills in Lorraine and the north shed jobs every year.",
        effects: { approval: -0.02 },
      },
      {
        id: "fr_high_speed",
        name: "High-Speed Lines",
        description: "New trains put distant cities within a morning's reach.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "fr_steel_plan",
        title: "A Plan for the Steel Towns",
        description: "Two mills lose money every day, and the towns around them have little else.",
        choices: [
          {
            label: "Keep them open",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Close them and retrain",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "fr_share_sale",
        title: "A Bank Goes on Sale",
        description: "Ministers could sell a state bank to small savers.",
        choices: [
          {
            label: "Keep it public",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
          {
            label: "Sell the shares",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Major banks and industrial groups were nationalized in 1982, and a privatization program began in 1986. The first high-speed line opened in 1981.",
  },
  {
    id: "fr_social_model",
    fromYear: 1995,
    title: "The Social Model",
    prompt: "Protections are prized and expensive. Guard them or rebuild them?",
    opening: -20,
    legacy: { fr_public_sector: -10, fr_private_initiative: 10 },
    left: {
      name: "Guard the protections",
      argument: "Security is what lets people take chances and raise families.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: {
        id: "fr_guarded_model",
        name: "Guarded Model",
        description: "Pensions, hours and contracts stay as they were won.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "Rebuild the model",
      argument: "Rules that protect those with jobs keep others out of them.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "fr_rebuilt_model",
        name: "Rebuilt Model",
        description: "Lighter rules and longer careers pay for the safety net.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "fr_skilled_workforce",
        name: "Highly Productive Workforce",
        description: "Output for each hour worked is among the highest anywhere.",
        effects: { productivityGrowth: 0.1 },
      },
      {
        id: "fr_youth_jobless",
        name: "Young and Out of Work",
        description: "Newcomers struggle to win a permanent contract.",
        effects: { approval: -0.02 },
      },
    ],
    events: [
      {
        id: "fr_pension_strike",
        title: "The Trains Stop",
        description: "Rail and metro staff strike against changes to their pensions.",
        choices: [
          {
            label: "Withdraw the plan",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.02 },
          },
          {
            label: "Hold firm",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "fr_first_contract",
        title: "A Contract for First Jobs",
        description: "A bill would make it easier to hire, and dismiss, young workers.",
        choices: [
          {
            label: "Drop the bill",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Pass it",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Strikes from October to December 1995 forced withdrawal of a pension plan. The 35-hour week was legislated from 1998, and a first-job contract was withdrawn after protests in 2006.",
  },
  {
    id: "fr_territories",
    fromYear: 2017,
    title: "Paris and the Rest",
    prompt: "Should decisions and money stay in Paris, or move to the towns?",
    opening: 15,
    legacy: { fr_guarded_model: -10, fr_rebuilt_model: 10 },
    left: {
      name: "Power to the towns",
      argument: "Mayors know which bus line and which clinic people cannot do without.",
      effects: { approval: 0.03, investorConfidence: -0.02 },
      settlesInto: {
        id: "fr_local_republic",
        name: "Republic of the Towns",
        description: "Local councils control more of what people use daily.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
      },
    },
    right: {
      name: "One national direction",
      argument: "Large changes in energy and industry need one plan and one budget.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: {
        id: "fr_central_direction",
        name: "Central Direction",
        description: "National plans set the pace for every region.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
      },
    },
    conditions: [
      {
        id: "fr_long_drives",
        name: "Long Drives, Few Services",
        description: "Outside the big cities the station, clinic and post office are often gone.",
        effects: { approval: -0.02 },
      },
      {
        id: "fr_nuclear_fleet",
        name: "Nuclear Fleet",
        description: "Reactors supply most of the country's electricity.",
        effects: { productivityGrowth: 0.1 },
      },
    ],
    events: [
      {
        id: "fr_fuel_duty",
        title: "Roundabouts Occupied Over Fuel Duty",
        description: "Drivers who cannot do without a car are protesting a planned fuel tax rise.",
        choices: [
          {
            label: "Cancel the rise",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Keep it for the energy plan",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.01 },
          },
        ],
      },
      {
        id: "fr_village_doctor",
        title: "The Last Doctor Retires",
        description: "A rural district asks who will replace its only practice.",
        choices: [
          {
            label: "Fund a local clinic",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Plan it nationally",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "Protests over a fuel duty rise began in November 2018 on roundabouts across small-town France, and the rise was cancelled that December.",
  },
];
