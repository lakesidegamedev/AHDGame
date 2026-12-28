import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * India's institutions, as pure data (2027-default parliamentary republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const IN_CONFIG: CountryConfig = {
  id: "IN",
  name: "India",
  flagEmoji: "🇮🇳",
  code: "IN",
  exchangeName: "NSE",
  socialAxisBaseline: 1,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "Prime Minister",
  headOfStateTitle: "President",
  executiveRealmPhrase: "India",
  governmentType: "parliamentaryRepublic",
  governmentTypeLabel: "Parliamentary Republic",
  coalitionThreshold: 272,
  legislature: {
    name: "Parliament of India",
    path: "/country/in/legislature",
    bicameral: true,
    upperChamber: {
      key: "rajyaSabha",
      name: "Rajya Sabha",
      shortName: "Rajya Sabha",
      seats: 245,
      description:
        "245-member Council of States representing India's states and union territories.",
      elected: true,
    },
    lowerChamber: {
      key: "lokSabha",
      name: "Lok Sabha",
      shortName: "Lok Sabha",
      seats: 543,
      description:
        "543-member House of the People elected in single-member constituencies for five-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 5,
    seatsContested: "all",
    singleMemberConstituencies: true,
    snapElectionsAllowed: true,
  },
  electionSystems: {
    lowerChamber: "fptp",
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
      termYears: 5,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "president",
      label: "President",
      labelPlural: "Presidents",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      termYears: 5,
      actionBonus: 1,
      partyStrengthWeight: 0.2,
    },
    {
      key: "lokSabhaMp",
      label: "Member of Lok Sabha",
      labelPlural: "Members of Lok Sabha",
      chamberKey: "lokSabha",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "rajyaSabhaMp",
      label: "Member of Rajya Sabha",
      labelPlural: "Members of Rajya Sabha",
      chamberKey: "rajyaSabha",
      isExecutive: false,
      isSubNational: false,
      termYears: 6,
      actionBonus: 1,
      partyStrengthWeight: 0.5,
    },
    {
      key: "centralBankChair",
      label: "Governor of the RBI",
      labelPlural: "Governors of the RBI",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["in_bjp", "in_inc"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Reserve Bank of India",
    abbreviation: "RBI",
    chairTitle: "Governor of the RBI",
    defaultPrimeRate: 6.5,
    heroImage: "/static/heroes/countries/in.webp",
  },
  usdExchangeRate: 1 / 83.5,
  currencyCode: "INR",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "The world's most populous democracy balancing rapid industrial growth, federal coalition politics, and strategic autonomy across the Indo-Pacific.",
  descriptor:
    "A federal parliamentary republic with a bicameral Parliament led by the 543-seat Lok Sabha and the 245-seat Rajya Sabha.",
  heroImage: "/static/heroes/countries/in.webp",
  entryPath: "/country/in",
  overviewPath: "/country/in",
  mapPath: "/country/in/map",
  executivePath: "/country/in/executive",
  executiveLabel: "New Delhi",
  centralGovernmentLabel: "Union Budget",
};

export const IN_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 8 },
  { branchId: "army", type: "Armored Division", count: 4 },
  { branchId: "army", type: "Mechanized Brigade", count: 6 },
  { branchId: "army", type: "Artillery Regiment", count: 4 },
  { branchId: "army", type: "Air Defense Battalion", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Carrier Strike Group", count: 2 },
  { branchId: "navy", type: "Guided-Missile Destroyer", count: 3 },
  { branchId: "navy", type: "Frigate Squadron", count: 4 },
  { branchId: "navy", type: "Attack Submarine", count: 4 },
  { branchId: "airforce", type: "Fighter Wing", count: 6 },
  { branchId: "airforce", type: "Airlift Wing", count: 2 },
  { branchId: "airforce", type: "Air Defense Wing", count: 2 },
];

export const IN_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Indian Army", abbr: "IA", domain: "ground" },
  { id: "navy", name: "Indian Navy", abbr: "IN", domain: "naval" },
  { id: "airforce", name: "Indian Air Force", abbr: "IAF", domain: "air" },
];

export const IN_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const IN_MILITARY_SCALE = 1.4;
