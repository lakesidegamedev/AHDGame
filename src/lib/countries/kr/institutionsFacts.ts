import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * South Korea's institutions, as pure data (2027-default presidential republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const KR_CONFIG: CountryConfig = {
  id: "KR",
  name: "South Korea",
  flagEmoji: "🇰🇷",
  code: "KR",
  exchangeName: "KRX",
  socialAxisBaseline: 0,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "President",
  executiveRealmPhrase: "South Korea",
  governmentType: "presidential",
  governmentTypeLabel: "Presidential Republic",
  coalitionThreshold: 151,
  legislature: {
    name: "National Assembly",
    path: "/country/kr/legislature",
    bicameral: false,
    lowerChamber: {
      key: "nationalAssembly",
      name: "National Assembly",
      shortName: "Assembly",
      seats: 300,
      description:
        "300-member unicameral National Assembly elected via parallel mixed-member representation for four-year terms.",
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
    lowerChamber: "ams",
    headOfGovernment: "fptp",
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
      termYears: 5,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "primeMinister",
      label: "Prime Minister",
      labelPlural: "Prime Ministers",
      isExecutive: true,
      isSubNational: false,
      termYears: 5,
      actionBonus: 2,
      partyStrengthWeight: 0.4,
    },
    {
      key: "nationalAssemblyMp",
      label: "Member of the National Assembly",
      labelPlural: "Members of the National Assembly",
      chamberKey: "nationalAssembly",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "centralBankChair",
      label: "Governor of the BOK",
      labelPlural: "Governors of the BOK",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["kr_dpk", "kr_ppp"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Bank of Korea",
    abbreviation: "BOK",
    chairTitle: "Governor of the BOK",
    defaultPrimeRate: 3.0,
    heroImage: "/static/heroes/countries/kr.webp",
  },
  usdExchangeRate: 1 / 1380,
  currencyCode: "KRW",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "An East Asian semiconductor and industrial powerhouse navigating demographic aging, peninsula deterrence, and vibrant presidential politics.",
  descriptor:
    "A presidential republic with a directly elected President, an appointed Prime Minister, and the unicameral 300-seat National Assembly.",
  heroImage: "/static/heroes/countries/kr.webp",
  entryPath: "/country/kr",
  overviewPath: "/country/kr",
  mapPath: "/country/kr/map",
  executivePath: "/country/kr/executive",
  executiveLabel: "Yongsan Presidential Office",
  centralGovernmentLabel: "National Budget",
};

export const KR_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 5 },
  { branchId: "army", type: "Mechanized Brigade", count: 5 },
  { branchId: "army", type: "Armored Division", count: 2 },
  { branchId: "army", type: "Artillery Regiment", count: 4 },
  { branchId: "army", type: "Air Defense Battalion", count: 2 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Guided-Missile Destroyer", count: 3 },
  { branchId: "navy", type: "Frigate Squadron", count: 4 },
  { branchId: "navy", type: "Attack Submarine", count: 3 },
  { branchId: "airforce", type: "Fighter Wing", count: 5 },
  { branchId: "airforce", type: "Airlift Wing", count: 1 },
  { branchId: "airforce", type: "Air Defense Wing", count: 2 },
];

export const KR_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Republic of Korea Army", abbr: "ROKA", domain: "ground" },
  { id: "navy", name: "Republic of Korea Navy", abbr: "ROKN", domain: "naval" },
  { id: "airforce", name: "Republic of Korea Air Force", abbr: "ROKAF", domain: "air" },
];

export const KR_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const KR_MILITARY_SCALE = 1.25;
