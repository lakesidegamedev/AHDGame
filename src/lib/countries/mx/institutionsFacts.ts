import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Mexico's institutions, as pure data (2027-default presidential federal republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const MX_CONFIG: CountryConfig = {
  id: "MX",
  name: "Mexico",
  flagEmoji: "🇲🇽",
  code: "MX",
  socialAxisBaseline: 0,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "President",
  executiveRealmPhrase: "the United Mexican States",
  governmentType: "presidential",
  governmentTypeLabel: "Presidential Federal Republic",
  coalitionThreshold: 251,
  legislature: {
    name: "Congress of the Union",
    path: "/country/mx/legislature",
    bicameral: true,
    upperChamber: {
      key: "mxSenate",
      name: "Senate of the Republic",
      shortName: "Senate",
      seats: 128,
      description:
        "128-member Senate representing Mexico's states and proportional national lists for six-year terms.",
      elected: true,
    },
    lowerChamber: {
      key: "chamberOfDeputies",
      name: "Chamber of Deputies",
      shortName: "Deputies",
      seats: 500,
      description:
        "500-member Chamber of Deputies combining 300 single-member districts and 200 proportional seats for three-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 3,
    seatsContested: "all",
    singleMemberConstituencies: false,
    snapElectionsAllowed: false,
  },
  upperElectionSystem: {
    termYears: 6,
    seatsContested: "all",
    singleMemberConstituencies: false,
    snapElectionsAllowed: false,
  },
  electionSystems: {
    lowerChamber: "pr_hareQuota",
    upperChamber: "pr_hareQuota",
    headOfState: "fptp",
  },
  officeTypes: [
    {
      key: "president",
      label: "President",
      labelPlural: "Presidents",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      termYears: 6,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "deputy",
      label: "Federal Deputy",
      labelPlural: "Federal Deputies",
      chamberKey: "chamberOfDeputies",
      isExecutive: false,
      isSubNational: false,
      termYears: 3,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "mxSenate",
      label: "Senator",
      labelPlural: "Senators",
      chamberKey: "mxSenate",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 2,
      partyStrengthWeight: 0.8,
    },
    {
      key: "centralBankChair",
      label: "Governor of Banxico",
      labelPlural: "Governors of Banxico",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["mx_morena", "mx_pan"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  executiveTermLimit: {
    officeKey: "president",
    maxTermsPerCharacter: 1,
    blocksRunningMateSelection: false,
  },
  centralBank: {
    name: "Banco de Mexico",
    abbreviation: "Banxico",
    chairTitle: "Governor of Banxico",
    defaultPrimeRate: 9.0,
    heroImage: "https://flagcdn.com/w640/mx.png",
  },
  exchangeName: "BMV",
  usdExchangeRate: 0.05,
  currencyCode: "MXN",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "North America's industrial nearshoring hub balancing USMCA trade ties, energy sovereignty, and welfare-state politics.",
  descriptor:
    "A federal presidential republic led by a President serving a single six-year sexenio alongside a bicameral Congress of 500 deputies and 128 senators.",
  heroImage: "https://flagcdn.com/w640/mx.png",
  entryPath: "/country/mx",
  overviewPath: "/country/mx",
  mapPath: "/country/mx/map",
  executivePath: "/country/mx/executive",
  executiveLabel: "Mexico City",
  centralGovernmentLabel: "Federal Budget",
};

export const MX_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 5 },
  { branchId: "army", type: "Mechanized Brigade", count: 3 },
  { branchId: "army", type: "Armored Division", count: 1 },
  { branchId: "army", type: "Artillery Regiment", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 2 },
  { branchId: "navy", type: "Frigate Squadron", count: 3 },
  { branchId: "navy", type: "Amphibious Group", count: 2 },
  { branchId: "airforce", type: "Fighter Wing", count: 2 },
  { branchId: "airforce", type: "Airlift Wing", count: 2 },
  { branchId: "airforce", type: "Air Defense Wing", count: 1 },
];

export const MX_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Mexican Army", abbr: "EM", domain: "ground" },
  { id: "navy", name: "Mexican Navy", abbr: "ARM", domain: "naval" },
  { id: "airforce", name: "Mexican Air Force", abbr: "FAM", domain: "air" },
];

export const MX_CABINET_SEAT_IDS = {
  energy: undefined,
  infrastructure: undefined,
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const MX_MILITARY_SCALE = 1.15;
