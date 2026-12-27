import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Iran's institutions, as pure data (2027-default Islamic Republic mapped onto
 * `presidential` with an elected President and unicameral 290-seat Majlis).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const IR_CONFIG: CountryConfig = {
  id: "IR",
  name: "Iran",
  flagEmoji: "🇮🇷",
  code: "IR",
  exchangeName: "TSE",
  socialAxisBaseline: 3,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "Supreme Leader",
  executiveRealmPhrase: "the Islamic Republic of Iran",
  governmentType: "presidential",
  governmentTypeLabel: "Islamic Republic",
  coalitionThreshold: 146,
  legislature: {
    name: "Majlis",
    path: "/country/ir/legislature",
    bicameral: false,
    lowerChamber: {
      key: "majlis",
      name: "Islamic Consultative Assembly",
      shortName: "Majlis",
      seats: 290,
      description:
        "290-member unicameral Islamic Consultative Assembly (Majlis) elected for four-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 4,
    seatsContested: "all",
    singleMemberConstituencies: false,
    snapElectionsAllowed: false,
  },
  electionSystems: {
    lowerChamber: "fptp",
    headOfGovernment: "fptp",
    headOfState: "ceremonial",
  },
  officeTypes: [
    {
      key: "supremeLeader",
      label: "Supreme Leader",
      labelPlural: "Supreme Leaders",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "president",
      label: "President",
      labelPlural: "Presidents",
      isExecutive: true,
      isSubNational: false,
      termYears: 4,
      actionBonus: 4,
      partyStrengthWeight: 1,
    },
    {
      key: "guardianCouncil",
      label: "Guardian Council Member",
      labelPlural: "Guardian Council Members",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 2,
      partyStrengthWeight: 0,
    },
    {
      key: "majlisMp",
      label: "Member of the Majlis",
      labelPlural: "Members of the Majlis",
      chamberKey: "majlis",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 1,
      partyStrengthWeight: 0.85,
    },
    {
      key: "centralBankChair",
      label: "Governor of the CBI",
      labelPlural: "Governors of the CBI",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["ir_prin", "ir_ref"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Central Bank of Iran",
    abbreviation: "CBI",
    chairTitle: "Governor of the CBI",
    defaultPrimeRate: 23.0,
    heroImage: "/static/heroes/countries/ir.webp",
  },
  usdExchangeRate: 1 / 42_000,
  currencyCode: "IRR",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_economic_affairs_and_finance",
  status: "coming-soon",
  tagline:
    "A sanctioned Middle Eastern energy and industrial power balancing factional politics, regional deterrence, and persistent inflation.",
  descriptor:
    "An Islamic Republic where the Supreme Leader serves as head of state alongside the Guardian Council, an elected President and cabinet, and the unicameral 290-seat Majlis (Islamic Consultative Assembly).",
  heroImage: "/static/heroes/countries/ir.webp",
  entryPath: "/country/ir",
  overviewPath: "/country/ir",
  mapPath: "/country/ir/map",
  executivePath: "/country/ir/executive",
  executiveLabel: "Presidential Office",
  centralGovernmentLabel: "National Budget",
};

export const IR_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 4 },
  { branchId: "army", type: "Armored Division", count: 3 },
  { branchId: "army", type: "Mechanized Brigade", count: 4 },
  { branchId: "army", type: "Artillery Regiment", count: 4 },
  { branchId: "army", type: "Air Defense Battalion", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 2 },
  { branchId: "navy", type: "Frigate Squadron", count: 4 },
  { branchId: "navy", type: "Attack Submarine", count: 3 },
  { branchId: "navy", type: "Amphibious Group", count: 1 },
  { branchId: "airforce", type: "Fighter Wing", count: 4 },
  { branchId: "airforce", type: "Bomber Squadron", count: 1 },
  { branchId: "airforce", type: "Airlift Wing", count: 1 },
  { branchId: "airforce", type: "Air Defense Wing", count: 4 },
  { branchId: "airforce", type: "Drone Command", count: 2 },
  { branchId: "airforce", type: "Loitering Munition Wing", count: 2 },
];

export const IR_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Islamic Republic of Iran Army", abbr: "NEZAJA", domain: "ground" },
  { id: "navy", name: "Islamic Republic of Iran Navy", abbr: "NEDAJA", domain: "naval" },
  { id: "airforce", name: "Islamic Republic of Iran Air Force", abbr: "NAHAJA", domain: "air" },
];

export const IR_CABINET_SEAT_IDS = {
  energy: undefined,
  infrastructure: undefined,
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const IR_MILITARY_SCALE = 1.15;
