import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Argentina's institutions, as pure data (2027-default presidential federal republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const AR_CONFIG: CountryConfig = {
  id: "AR",
  name: "Argentina",
  flagEmoji: "🇦🇷",
  code: "AR",
  socialAxisBaseline: 0,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "President",
  executiveRealmPhrase: "the Argentine Republic",
  governmentType: "presidential",
  governmentTypeLabel: "Presidential Federal Republic",
  coalitionThreshold: 129,
  legislature: {
    name: "National Congress of Argentina",
    path: "/country/ar/legislature",
    bicameral: true,
    upperChamber: {
      key: "arSenate",
      name: "Senate of the Nation",
      shortName: "Senate",
      seats: 72,
      description:
        "72-member Senate giving three senators to each province and Buenos Aires City for six-year terms.",
      elected: true,
    },
    lowerChamber: {
      key: "arDeputy",
      name: "Chamber of Deputies",
      shortName: "Deputies",
      seats: 257,
      description:
        "257-member Chamber of Deputies elected by proportional representation across the provinces for four-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 4,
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
    lowerChamber: "pr_dhondt",
    upperChamber: "pr_hareQuota",
    headOfState: "twoRound",
  },
  officeTypes: [
    {
      key: "president",
      label: "President",
      labelPlural: "Presidents",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      termYears: 4,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "arDeputy",
      label: "National Deputy",
      labelPlural: "National Deputies",
      chamberKey: "arDeputy",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "arSenate",
      label: "Senator",
      labelPlural: "Senators",
      chamberKey: "arSenate",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 2,
      partyStrengthWeight: 0.8,
    },
    {
      key: "centralBankChair",
      label: "President of the BCRA",
      labelPlural: "Presidents of the BCRA",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["ar_lla", "ar_uxp"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  executiveTermLimit: {
    officeKey: "president",
    maxTermsPerCharacter: 2,
    blocksRunningMateSelection: false,
  },
  centralBank: {
    name: "Central Bank of the Argentine Republic",
    abbreviation: "BCRA",
    chairTitle: "President of the BCRA",
    defaultPrimeRate: 28.0,
    heroImage: "/static/heroes/countries/ar.webp",
  },
  exchangeName: "BYMA",
  usdExchangeRate: 0.00087,
  currencyCode: "ARS",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "South America's agricultural, shale-energy, and lithium powerhouse navigating fiscal stabilization and open-market reform.",
  descriptor:
    "A presidential federal republic led by a directly elected President serving four-year terms alongside a bicameral Congress of 257 deputies and 72 senators.",
  heroImage: "/static/heroes/countries/ar.webp",
  entryPath: "/country/ar",
  overviewPath: "/country/ar",
  mapPath: "/country/ar/map",
  executivePath: "/country/ar/executive",
  executiveLabel: "Casa Rosada",
  centralGovernmentLabel: "National Budget",
};

export const AR_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 3 },
  { branchId: "army", type: "Mechanized Brigade", count: 2 },
  { branchId: "army", type: "Armored Division", count: 1 },
  { branchId: "army", type: "Artillery Regiment", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Frigate Squadron", count: 2 },
  { branchId: "navy", type: "Attack Submarine", count: 1 },
  { branchId: "airforce", type: "Fighter Wing", count: 1 },
  { branchId: "airforce", type: "Airlift Wing", count: 1 },
];

export const AR_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Argentine Army", abbr: "EA", domain: "ground" },
  { id: "navy", name: "Argentine Navy", abbr: "ARA", domain: "naval" },
  { id: "airforce", name: "Argentine Air Force", abbr: "FAA", domain: "air" },
];

export const AR_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const AR_MILITARY_SCALE = 1.05;
