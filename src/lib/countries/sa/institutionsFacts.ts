import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Saudi Arabia's institutions, as pure data (2027-default absolute monarchy
 * mapped onto `onePartyState` with a single ruling Royal Council bloc and
 * appointed 150-seat Consultative Assembly / Majlis al-Shura).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const SA_CONFIG: CountryConfig = {
  id: "SA",
  name: "Saudi Arabia",
  flagEmoji: "🇸🇦",
  code: "SA",
  exchangeName: "Tadawul",
  socialAxisBaseline: 3,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "Crown Prince",
  headOfStateTitle: "King",
  executiveRealmPhrase: "the Kingdom of Saudi Arabia",
  governmentType: "onePartyState",
  confidenceVoteMechanism: false,
  governmentTypeLabel: "Absolute Monarchy",
  hasLeaderConfidenceModel: true,
  popularMoodProfile: {
    economicProsperity: 0.9,
    civilLiberties: 0.3,
    anticorruption: 0.7,
    publicServices: 0.7,
    nationalism: 0.5,
    culturalTradition: 0.9,
    internationalStanding: 0.6,
    environmentalProtection: 0.2,
    lawAndOrder: 0.8,
  },
  collapseTargetSystem: "parliamentaryMonarchy",
  collapseTargetAllowlist: ["parliamentaryMonarchy", "parliamentaryRepublic", "presidential"],
  legacyReservationDefault: 0.15,
  electionDelayDefault: 12,
  rulingPartyId: 1,
  coalitionThreshold: 76,
  legislature: {
    name: "Majlis al-Shura",
    path: "/country/sa/legislature",
    bicameral: false,
    lowerChamber: {
      key: "majlisAlShura",
      name: "Majlis al-Shura",
      shortName: "Shura",
      seats: 150,
      description:
        "150-member Consultative Assembly appointed by royal decree to advise the King and Council of Ministers.",
      elected: false,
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
    headOfGovernment: "parliamentary",
    headOfState: "ceremonial",
  },
  officeTypes: [
    {
      key: "king",
      label: "King",
      labelPlural: "Kings",
      isExecutive: true,
      isHeadOfState: true,
      isSubNational: false,
      termYears: 0,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "primeMinister",
      label: "Crown Prince",
      labelPlural: "Crown Princes",
      isExecutive: true,
      isSubNational: false,
      termYears: 0,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "majlisAlShuraMember",
      label: "Member of the Majlis al-Shura",
      labelPlural: "Members of the Majlis al-Shura",
      chamberKey: "majlisAlShura",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 1,
      partyStrengthWeight: 0.7,
    },
    {
      key: "centralBankChair",
      label: "Governor of SAMA",
      labelPlural: "Governors of SAMA",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["sa_royal", "sa_tech"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Saudi Central Bank",
    abbreviation: "SAMA",
    chairTitle: "Governor of SAMA",
    defaultPrimeRate: 5.0,
    heroImage: "/static/heroes/countries/sa.webp",
  },
  usdExchangeRate: 1 / 3.75,
  currencyCode: "SAR",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "The world's swing hydrocarbon exporter driving Vision 2030 industrial diversification across the Arabian Peninsula.",
  descriptor:
    "An absolute monarchy governed by the King and Crown Prince through the Council of Ministers, advised by the 150-seat Majlis al-Shura.",
  heroImage: "/static/heroes/countries/sa.webp",
  entryPath: "/country/sa",
  overviewPath: "/country/sa",
  mapPath: "/country/sa/map",
  executivePath: "/country/sa/executive",
  executiveLabel: "Riyadh",
  centralGovernmentLabel: "National Budget",
};

export const SA_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Armored Division", count: 2 },
  { branchId: "army", type: "Mechanized Brigade", count: 4 },
  { branchId: "army", type: "Infantry Division", count: 2 },
  { branchId: "army", type: "Artillery Regiment", count: 3 },
  { branchId: "army", type: "Air Defense Battalion", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Guided-Missile Destroyer", count: 1 },
  { branchId: "navy", type: "Frigate Squadron", count: 4 },
  { branchId: "navy", type: "Amphibious Group", count: 1 },
  { branchId: "airforce", type: "Fighter Wing", count: 5 },
  { branchId: "airforce", type: "Airlift Wing", count: 2 },
  { branchId: "airforce", type: "Air Defense Wing", count: 3 },
  { branchId: "airforce", type: "Drone Command", count: 1 },
];

export const SA_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Royal Saudi Land Forces", abbr: "RSLF", domain: "ground" },
  { id: "navy", name: "Royal Saudi Naval Forces", abbr: "RSNF", domain: "naval" },
  { id: "airforce", name: "Royal Saudi Air Force", abbr: "RSAF", domain: "air" },
];

export const SA_CABINET_SEAT_IDS = {
  energy: undefined,
  infrastructure: undefined,
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const SA_MILITARY_SCALE = 1.25;
