import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Australia's institutions, as pure data (2027-default parliamentary monarchy).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const AU_CONFIG: CountryConfig = {
  id: "AU",
  name: "Australia",
  flagEmoji: "🇦🇺",
  code: "AU",
  exchangeName: "ASX",
  socialAxisBaseline: -1,
  regionLabel: "State or Territory",
  regionLabelPlural: "States and Territories",
  executiveTitle: "Prime Minister",
  headOfStateTitle: "Governor-General",
  executiveRealmPhrase: "Australia",
  governmentType: "parliamentaryMonarchy",
  governmentTypeLabel: "Constitutional Monarchy",
  coalitionThreshold: 76,
  legislature: {
    name: "Parliament of Australia",
    path: "/country/au/legislature",
    bicameral: true,
    upperChamber: {
      key: "auSenate",
      name: "Senate",
      shortName: "Senate",
      seats: 76,
      description:
        "76-member Senate with 12 senators from each of the six states and 2 from each mainland territory.",
      elected: true,
    },
    lowerChamber: {
      key: "houseOfRepresentatives",
      name: "House of Representatives",
      shortName: "House",
      seats: 151,
      description:
        "151-member House of Representatives elected in single-member divisions by preferential instant-runoff voting for three-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 3,
    seatsContested: "all",
    singleMemberConstituencies: true,
    snapElectionsAllowed: true,
  },
  electionSystems: {
    lowerChamber: "irv",
    upperChamber: "pr_hareQuota",
    headOfGovernment: "parliamentary",
    headOfState: "ceremonial",
  },
  officeTypes: [
    {
      key: "primeMinister",
      label: "Prime Minister",
      labelPlural: "Prime Ministers",
      isExecutive: true,
      isSubNational: false,
      termYears: 3,
      actionBonus: 4,
      partyStrengthWeight: 1,
    },
    {
      key: "governorGeneral",
      label: "Governor-General",
      labelPlural: "Governors-General",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      termYears: 0,
      actionBonus: 0,
      partyStrengthWeight: 0,
    },
    {
      key: "mp",
      label: "Member of Parliament",
      labelPlural: "Members of Parliament",
      chamberKey: "houseOfRepresentatives",
      isExecutive: false,
      isSubNational: false,
      termYears: 3,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "senator",
      label: "Senator",
      labelPlural: "Senators",
      chamberKey: "auSenate",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 1,
      partyStrengthWeight: 0.6,
    },
    {
      key: "centralBankChair",
      label: "Governor of the RBA",
      labelPlural: "Governors of the RBA",
      isExecutive: false,
      isSubNational: false,
      termYears: 7,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["au_alp", "au_lnp"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Reserve Bank of Australia",
    abbreviation: "RBA",
    chairTitle: "Governor of the RBA",
    defaultPrimeRate: 3.5,
    heroImage: "/static/heroes/countries/au.webp",
  },
  usdExchangeRate: 1 / 1.52,
  currencyCode: "AUD",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "A resource-rich Indo-Pacific democracy linking mineral exports, AUKUS security commitments, and a competitive Westminster parliament.",
  descriptor:
    "A federal constitutional monarchy with a bicameral Parliament comprising the 151-seat House of Representatives and the 76-seat Senate.",
  heroImage: "/static/heroes/countries/au.webp",
  entryPath: "/country/au",
  overviewPath: "/country/au",
  mapPath: "/country/au/map",
  executivePath: "/country/au/executive",
  executiveLabel: "Canberra",
  centralGovernmentLabel: "Federal Budget",
};

export const AU_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 2 },
  { branchId: "army", type: "Mechanized Brigade", count: 2 },
  { branchId: "army", type: "Artillery Regiment", count: 1 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Guided-Missile Destroyer", count: 1 },
  { branchId: "navy", type: "Frigate Squadron", count: 2 },
  { branchId: "navy", type: "Attack Submarine", count: 2 },
  { branchId: "navy", type: "Amphibious Group", count: 1 },
  { branchId: "airforce", type: "Fighter Wing", count: 3 },
  { branchId: "airforce", type: "Airlift Wing", count: 2 },
  { branchId: "airforce", type: "Air Defense Wing", count: 1 },
];

export const AU_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Australian Army", abbr: "ARMY", domain: "ground" },
  { id: "navy", name: "Royal Australian Navy", abbr: "RAN", domain: "naval" },
  { id: "airforce", name: "Royal Australian Air Force", abbr: "RAAF", domain: "air" },
];

export const AU_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const AU_MILITARY_SCALE = 1.25;
