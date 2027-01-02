import type { QuestionChapterDef } from "@/lib/nationalQuestion/rules/chapters";
import { UNITED_KINGDOM_OPENINGS } from "@/lib/countries/uk/nationalQuestionOpenings";

export const UNITED_KINGDOM_CHAPTERS: readonly QuestionChapterDef[] = [
  {
    id: "uk_commonwealth_or_continent",
    fromYear: 1949,
    title: "Commonwealth or Continent",
    prompt:
      "Should Britain build its trade around the Commonwealth, or around its European neighbors?",
    opening: -20,
    left: {
      name: "Look to the Commonwealth",
      toward: "the Commonwealth",
      effects: { approval: 2, investorConfidence: -2 },
      settlesInto: {
        id: "uk_commonwealth_first",
        name: "Commonwealth First",
        description: "Trade and defense ties to the Commonwealth come before any other.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Look to the continent",
      toward: "the continent",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "uk_a_european_britain",
        name: "A European Britain",
        description: "Industry and trade are tied to the neighbors.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    treatyPull: { coal_steel: "right", economic_community: "right", customs_union: "right" },
    laws: [
      {
        lawId: "uk.sec.colomboPlanDevelopment",
        name: "Commonwealth development law",
        left: { atLeast: 3, text: "Invests in Commonwealth partners" },
        right: { atMost: 1, text: "Spends little beyond Europe" },
      },
      {
        lawId: "uk.sec.nationalityMigration",
        name: "Nationality law",
        left: { atLeast: 3, text: "Welcomes Commonwealth citizens" },
        right: { atMost: 1, text: "Limits Commonwealth arrivals" },
      },
    ],
    ministers: [
      {
        positionId: "foreign_secretary",
        left: { setting: "supply_relief", text: "Is securing Commonwealth supplies" },
        right: { setting: "commercial", text: "Is courting new export markets" },
      },
      {
        positionId: "business_secretary",
        left: { setting: "protectionist", text: "Favors Commonwealth goods" },
        right: { setting: "free_trade", text: "Is lowering trade barriers" },
      },
    ],
    conditions: [
      {
        id: "uk_homes_for_families",
        name: "Homes for Families",
        description: "New council homes replace bombed streets.",
        effects: { approval: 1 },
      },
      {
        id: "uk_the_winter_smog",
        name: "The Winter Smog",
        description: "Coal smoke fills city streets and hospital wards.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "uk.environment.urbanAir.primary",
          atLeast: 2,
          text: "Smokeless zones end this.",
        },
      },
    ],
    events: [
      {
        id: "uk_butter_from_the_far_side_of_the_world",
        title: "Butter from the Far Side of the World",
        description: "Farmers overseas want their sales to Britain guaranteed.",
        left: { label: "Guarantee them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Open to all sellers", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "uk_an_invitation_to_talks",
        title: "An Invitation to Talks",
        description: "The neighbors ask Britain to send a delegate.",
        left: { label: "Send regrets", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Send a minister", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    basis:
      "Britain stayed outside the first European communities and kept Commonwealth preference in trade.",
  },
  {
    id: "uk_growth_or_a_sound_pound",
    fromYear: 1964,
    title: "Growth or a Sound Pound",
    prompt: "Should Britain put faster growth first, or a steady pound?",
    opening: -10,
    left: {
      name: "Grow by plan",
      toward: "planned growth",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "uk_planned_growth",
        name: "Planned Growth",
        description: "Ministries, unions and firms agree targets together.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Defend the pound",
      toward: "a sound pound",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "uk_steady_pound",
        name: "Steady Pound",
        description: "Spending is trimmed to keep the currency strong.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "uk.economy.productivity.primary",
        name: "National planning law",
        left: { atLeast: 3, text: "Sets growth targets with unions and firms" },
        right: { atMost: 1, text: "Leaves investment to firms" },
      },
      {
        lawId: "uk.economy.fiscal.primary",
        name: "Public spending law",
        left: { atMost: 1, text: "Lets the Treasury borrow" },
        right: { atLeast: 4, text: "Keeps spending on a tight leash" },
      },
    ],
    ministers: [
      {
        positionId: "business_secretary",
        left: { setting: "protectionist", text: "Is shielding home industry" },
        right: { setting: "free_trade", text: "Is opening home markets" },
      },
      {
        positionId: "work_secretary",
        left: { setting: "generous", text: "Is raising benefits" },
        right: { setting: "austere", text: "Is holding benefits down" },
      },
    ],
    conditions: [
      {
        id: "uk_new_technology",
        name: "New Technology",
        description: "Jets, computers and universities draw public money.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "uk_fragile_balance",
        name: "Fragile Balance",
        description: "Britain depends on food and materials bought abroad.",
        effects: { investorConfidence: -2 },
        endsWhen: {
          lawId: "uk.sec.exportCreditsEnterprise",
          atLeast: 3,
          text: "Stronger help for exporters ends this.",
        },
      },
    ],
    events: [
      {
        id: "uk_what_is_a_pound_worth",
        title: "What Is a Pound Worth?",
        description: "Exporters want a cheaper pound. Lenders want a stronger one.",
        left: { label: "Side with exporters", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Side with lenders", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "uk_a_new_town_on_the_map",
        title: "A New Town on the Map",
        description: "Planners want to build a city where there are only fields.",
        left: { label: "Build it", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Save the money", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_KINGDOM_OPENINGS.uk_growth_or_a_sound_pound,
    basis:
      "Planning for growth and defending the exchange rate pulled against each other through the 1960s and 1970s.",
  },
  {
    id: "uk_public_or_private",
    fromYear: 1979,
    title: "Public or Private",
    prompt: "Should coal, steel, rail and phones belong to the state, or to private owners?",
    opening: 10,
    left: {
      name: "Public ownership",
      toward: "public ownership",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "uk_common_property",
        name: "Common Property",
        description: "The great industries belong to everyone.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Private ownership",
      toward: "private ownership",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "uk_a_nation_of_owners",
        name: "A Nation of Owners",
        description: "Shares and homes are in private hands.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "uk.infrastructure.publicHousing.primary",
        name: "Council housing law",
        left: { atLeast: 4, text: "Builds homes for rent" },
        right: { atMost: 2, text: "Leaves housing to the market" },
      },
      {
        lawId: "uk.sec.industrialRelations",
        name: "Trade union law",
        left: { atLeast: 3, text: "Gives unions a strong hand" },
        right: { atMost: 1, text: "Limits what unions can do" },
      },
    ],
    ministers: [
      {
        positionId: "business_secretary",
        left: { setting: "protectionist", text: "Is shielding home industry" },
        right: { setting: "free_trade", text: "Is opening industry to buyers" },
      },
      {
        positionId: "work_secretary",
        left: { setting: "generous", text: "Is raising benefits" },
        right: { setting: "austere", text: "Is holding benefits down" },
      },
    ],
    conditions: [
      {
        id: "uk_oil_beneath_the_sea",
        name: "Oil Beneath the Sea",
        description: "Offshore fields bring in a new income.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "uk_pits_running_out",
        name: "Pits Running Out",
        description: "Old coalfields lose money and jobs.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "uk.economy.mobility.primary",
          atLeast: 3,
          text: "Broad help for struggling areas ends this.",
        },
      },
    ],
    events: [
      {
        id: "uk_who_should_run_the_phones",
        title: "Who Should Run the Phones?",
        description: "Investors offer to run the telephone network.",
        left: { label: "Keep it public", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Let them run it", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "uk_tenants_want_to_buy",
        title: "Tenants Want to Buy",
        description: "Council tenants ask to buy the homes they rent.",
        left: { label: "Keep them for rent", effects: { approval: -1 } },
        right: { label: "Let them buy", effects: { approval: 1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_KINGDOM_OPENINGS.uk_public_or_private,
    basis: "Ownership of industry and housing was the central British argument of the 1980s.",
  },
  {
    id: "uk_four_nations_one_state",
    fromYear: 1994,
    title: "Four Nations, One State",
    prompt:
      "Should each nation of the United Kingdom run more of its own affairs, or should London decide?",
    opening: -5,
    left: {
      name: "Hand down power",
      toward: "power for the nations",
      effects: { approval: 2, investorConfidence: -2 },
      settlesInto: {
        id: "uk_a_shared_kingdom",
        name: "A Shared Kingdom",
        description: "Each nation runs its own schools and hospitals.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Hold the center",
      toward: "the center",
      effects: { approval: -2, investorConfidence: 3 },
      settlesInto: {
        id: "uk_one_parliament",
        name: "One Parliament",
        description: "The big decisions are all made in London.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "uk.sec.machineryOfGovernment",
        name: "Machinery of government law",
        left: { atMost: 1, text: "Spreads power out" },
        right: { atLeast: 3, text: "Gathers power in London" },
      },
      {
        lawId: "uk.governance.participation.primary",
        name: "Voting law",
        left: { atLeast: 3, text: "Gives voters more say" },
        right: { atMost: 1, text: "Keeps elections as they were" },
      },
    ],
    ministers: [
      {
        positionId: "deputy_prime_minister",
        left: { setting: "outreach", text: "Is listening to the nations" },
        right: { setting: "efficiency", text: "Is running it all from London" },
      },
      {
        positionId: "first_secretary_of_state",
        left: { setting: "community", text: "Lets communities decide" },
        right: { setting: "skills", text: "Runs one plan for everyone" },
      },
    ],
    conditions: [
      {
        id: "uk_londons_banks",
        name: "London's Banks",
        description: "Banks in London serve customers around the world.",
        effects: { investorConfidence: 2 },
      },
      {
        id: "uk_crowded_classrooms",
        name: "Crowded Classrooms",
        description: "Schools are full and short of teachers.",
        effects: { approval: -1 },
        endsWhen: {
          lawId: "uk.education.teacherCorps.primary",
          atLeast: 3,
          text: "A national teaching service ends this.",
        },
      },
    ],
    events: [
      {
        id: "uk_a_vote_in_cardiff",
        title: "A Vote in Cardiff",
        description: "Campaigners ask for an assembly of their own.",
        left: { label: "Allow the vote", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Refuse it", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "uk_who_pays_for_what",
        title: "Who Pays for What?",
        description: "The nations want to raise some of their own taxes.",
        left: { label: "Let them", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Keep one tax system", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_KINGDOM_OPENINGS.uk_four_nations_one_state,
    basis: "Devolution to the nations was debated and widened in the 1990s and 2000s.",
  },
  {
    id: "uk_terms_with_europe",
    fromYear: 2009,
    title: "Terms with Europe",
    prompt: "Should Britain tie itself closely to its European neighbors, or keep its distance?",
    opening: 0,
    left: {
      name: "Stand close",
      toward: "closer ties",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "uk_a_close_partner",
        name: "A Close Partner",
        description: "Britain shares rules and markets with its neighbors.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    right: {
      name: "Keep a distance",
      toward: "a distance",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "uk_its_own_master",
        name: "Its Own Master",
        description: "Britain writes its own rules and pays for the privilege.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    treatyPull: { single_market: "left", common_currency: "left", federal_constitution: "left" },
    laws: [
      {
        lawId: "uk.economy.competition.primary",
        name: "Competition law",
        left: { atLeast: 3, text: "Matches rules across the Channel" },
        right: { atMost: 0, text: "Goes its own way on rules" },
      },
      {
        lawId: "uk.sec.nationalityMigration",
        name: "Migration law",
        left: { atLeast: 3, text: "Lets workers come and go" },
        right: { atMost: 1, text: "Tightens the border" },
      },
    ],
    ministers: [
      {
        positionId: "foreign_secretary",
        left: { setting: "commercial", text: "Is building ties with neighbors" },
        right: { setting: "supply_relief", text: "Is looking for partners further away" },
      },
      {
        positionId: "home_secretary",
        left: { setting: "relaxed", text: "Is keeping the border open" },
        right: { setting: "strict", text: "Is tightening the border" },
      },
    ],
    conditions: [
      {
        id: "uk_a_world_language",
        name: "A World Language",
        description: "Film, music and universities bring in students and money.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "uk_stretched_services",
        name: "Stretched Services",
        description: "Councils struggle to keep libraries and care homes open.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "uk.economy.mobility.primary",
          atLeast: 3,
          text: "Broad help for struggling areas ends this.",
        },
      },
    ],
    events: [
      {
        id: "uk_fish_and_flags",
        title: "Fish and Flags",
        description: "Foreign boats and local boats want the same waters.",
        left: { label: "Share the waters", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Send patrol boats", effects: { approval: 1, investorConfidence: -1 } },
      },
      {
        id: "uk_one_rulebook_or_two",
        title: "One Rulebook or Two?",
        description: "Exporters ask for the same safety rules as the neighbors.",
        left: { label: "Match them", effects: { approval: -1, investorConfidence: 1 } },
        right: { label: "Write our own", effects: { approval: 1, investorConfidence: -1 } },
      },
    ],
    after: UNITED_KINGDOM_OPENINGS.uk_terms_with_europe,
    basis:
      "Britain's relationship with its neighbors was contested before and after 2016. No outcome is assumed.",
  },
  {
    id: "uk_build_or_save",
    fromYear: 2024,
    title: "Build or Save",
    prompt: "Should Britain borrow to build in every region, or keep borrowing low?",
    opening: -5,
    left: {
      name: "Build everywhere",
      toward: "building everywhere",
      effects: { approval: 2, investorConfidence: -3 },
      settlesInto: {
        id: "uk_national_rebuilding",
        name: "National Rebuilding",
        description: "New homes, lines and clinics reach every region.",
        effects: { approval: 1, investorConfidence: -1 },
      },
    },
    right: {
      name: "Keep borrowing low",
      toward: "low borrowing",
      effects: { approval: -2, investorConfidence: 4 },
      settlesInto: {
        id: "uk_sound_finances",
        name: "Sound Finances",
        description: "The state borrows little, and lenders trust it.",
        effects: { approval: -1, investorConfidence: 2 },
      },
    },
    laws: [
      {
        lawId: "uk.infrastructure.transit.primary",
        name: "Railways law",
        left: { atLeast: 3, text: "Invests in lines across the country" },
        right: { atMost: 1, text: "Keeps rail spending low" },
      },
      {
        lawId: "uk.economy.fiscal.primary",
        name: "Public spending law",
        left: { atMost: 1, text: "Lets the Treasury borrow" },
        right: { atLeast: 4, text: "Keeps spending on a tight leash" },
      },
    ],
    ministers: [
      {
        positionId: "deputy_prime_minister",
        left: { setting: "outreach", text: "Is backing projects in every region" },
        right: { setting: "efficiency", text: "Is cutting what departments spend" },
      },
      {
        positionId: "work_secretary",
        left: { setting: "generous", text: "Is raising benefits" },
        right: { setting: "austere", text: "Is holding benefits down" },
      },
    ],
    conditions: [
      {
        id: "uk_offshore_wind",
        name: "Offshore Wind",
        description: "Turbines off the coast supply a growing share of power.",
        effects: { investorConfidence: 1 },
      },
      {
        id: "uk_long_waiting_lists",
        name: "Long Waiting Lists",
        description: "Hospitals have more patients than they can treat.",
        effects: { approval: -2 },
        endsWhen: {
          lawId: "uk.sec.hospitalBuilding",
          atLeast: 3,
          text: "A regional hospital program ends this.",
        },
      },
    ],
    events: [
      {
        id: "uk_a_railway_for_the_north",
        title: "A Railway for the North",
        description: "Engineers propose a new line between the northern cities.",
        left: { label: "Build it all", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Build a shorter line", effects: { approval: -1, investorConfidence: 1 } },
      },
      {
        id: "uk_empty_shops_on_the_high_street",
        title: "Empty Shops on the High Street",
        description: "Town centers ask for help to fill them.",
        left: { label: "Pay for repairs", effects: { approval: 1, investorConfidence: -1 } },
        right: { label: "Leave it to owners", effects: { approval: -1, investorConfidence: 1 } },
      },
    ],
    after: UNITED_KINGDOM_OPENINGS.uk_build_or_save,
    basis:
      "Regional inequality, public services and debt framed British politics in the 2020s. Later content is invented.",
  },
];
