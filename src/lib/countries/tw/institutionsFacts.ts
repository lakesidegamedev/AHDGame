import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * Taiwan's institutions, as pure data (2027-default semi-presidential republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const TW_CONFIG: CountryConfig = {
  id: "TW",
  name: "Taiwan",
  flagEmoji: "🇹🇼",
  code: "TW",
  exchangeName: "TWSE",
  socialAxisBaseline: -1,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "President",
  executiveRealmPhrase: "Taiwan",
  governmentType: "presidential",
  governmentTypeLabel: "Semi-Presidential Republic",
  coalitionThreshold: 57,
  legislature: {
    name: "Legislative Yuan",
    path: "/country/tw/legislature",
    bicameral: false,
    lowerChamber: {
      key: "legislativeYuan",
      name: "Legislative Yuan",
      shortName: "Yuan",
      seats: 113,
      description:
        "113-member unicameral Legislative Yuan elected via parallel mixed-member voting for four-year terms.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 4,
    seatsContested: "all",
    singleMemberConstituencies: false,
    snapElectionsAllowed: true,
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
      termYears: 4,
      actionBonus: 5,
      partyStrengthWeight: 1,
    },
    {
      key: "premier",
      label: "Premier",
      labelPlural: "Premiers",
      isExecutive: true,
      isSubNational: false,
      termYears: 4,
      actionBonus: 3,
      partyStrengthWeight: 0.6,
    },
    {
      key: "legislativeYuanMp",
      label: "Member of the Legislative Yuan",
      labelPlural: "Members of the Legislative Yuan",
      chamberKey: "legislativeYuan",
      isExecutive: false,
      isSubNational: false,
      termYears: 4,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "centralBankChair",
      label: "Governor of the CBC",
      labelPlural: "Governors of the CBC",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["tw_dpp", "tw_kmt"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "Central Bank of the Republic of China (Taiwan)",
    abbreviation: "CBC",
    chairTitle: "Governor of the CBC",
    defaultPrimeRate: 2.0,
    heroImage: "/static/heroes/countries/tw.webp",
  },
  usdExchangeRate: 1 / 32.0,
  currencyCode: "TWD",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "A vibrant East Asian democracy anchoring the global semiconductor supply chain while sustaining resilient cross-strait deterrence.",
  descriptor:
    "A semi-presidential republic with a directly elected President, an appointed Premier, and the unicameral 113-seat Legislative Yuan.",
  heroImage: "/static/heroes/countries/tw.webp",
  entryPath: "/country/tw",
  overviewPath: "/country/tw",
  mapPath: "/country/tw/map",
  executivePath: "/country/tw/executive",
  executiveLabel: "Presidential Office",
  centralGovernmentLabel: "Central Government Budget",
};

export const TW_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 3 },
  { branchId: "army", type: "Mechanized Brigade", count: 4 },
  { branchId: "army", type: "Armored Division", count: 2 },
  { branchId: "army", type: "Artillery Regiment", count: 3 },
  { branchId: "army", type: "Air Defense Battalion", count: 3 },
  { branchId: "navy", type: "Guided-Missile Destroyer", count: 2 },
  { branchId: "navy", type: "Frigate Squadron", count: 4 },
  { branchId: "navy", type: "Attack Submarine", count: 2 },
  { branchId: "airforce", type: "Fighter Wing", count: 4 },
  { branchId: "airforce", type: "Air Defense Wing", count: 2 },
  { branchId: "airforce", type: "Airlift Wing", count: 1 },
];

export const TW_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Republic of China Army", abbr: "ROCA", domain: "ground" },
  { id: "navy", name: "Republic of China Navy", abbr: "ROCN", domain: "naval" },
  { id: "airforce", name: "Republic of China Air Force", abbr: "ROCAF", domain: "air" },
];

export const TW_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const TW_MILITARY_SCALE = 1.15;
