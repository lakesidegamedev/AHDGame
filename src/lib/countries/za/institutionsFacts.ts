import type { Branch } from "@/lib/constants/military";
import type { CountryConfig } from "@/lib/constants/countries";
import type { OrderOfBattleEntry } from "@/lib/seeds/reference/ordersOfBattle";

/**
 * South Africa's institutions, as pure data (2027-default parliamentary republic).
 * KEEP THIS FILE FREE OF VALUE IMPORTS so client bundles stay lean.
 */
export const ZA_CONFIG: CountryConfig = {
  id: "ZA",
  name: "South Africa",
  flagEmoji: "🇿🇦",
  code: "ZA",
  socialAxisBaseline: 0,
  regionLabel: "Macro-Region",
  regionLabelPlural: "Macro-Regions",
  executiveTitle: "President",
  headOfStateTitle: "President",
  executiveRealmPhrase: "the Republic of South Africa",
  governmentType: "parliamentaryRepublic",
  governmentTypeLabel: "Parliamentary Republic",
  coalitionThreshold: 201,
  legislature: {
    name: "Parliament of South Africa",
    path: "/country/za/legislature",
    bicameral: false,
    lowerChamber: {
      key: "nationalAssembly",
      name: "National Assembly",
      shortName: "Assembly",
      seats: 400,
      description:
        "400-member National Assembly elected by closed-list proportional representation for five-year terms, which also elects the President.",
      elected: true,
    },
  },
  lowerElectionSystem: {
    termYears: 5,
    seatsContested: "all",
    singleMemberConstituencies: false,
    snapElectionsAllowed: true,
  },
  electionSystems: {
    lowerChamber: "pr_hareQuota",
    headOfGovernment: "parliamentary",
    headOfState: "parliamentary",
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
      key: "nationalAssemblyMp",
      label: "Member of the National Assembly",
      labelPlural: "Members of the National Assembly",
      chamberKey: "nationalAssembly",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 1,
      partyStrengthWeight: 0.9,
    },
    {
      key: "centralBankChair",
      label: "Governor of the SARB",
      labelPlural: "Governors of the SARB",
      isExecutive: false,
      isSubNational: false,
      termYears: 5,
      actionBonus: 3,
      partyStrengthWeight: 0,
    },
  ],
  majorPartyIds: ["za_anc", "za_da"],
  partyCreationNPPs: {
    statesRequired: 2,
    lockHomeState: false,
    nppsPerState: 1,
  },
  centralBank: {
    name: "South African Reserve Bank",
    abbreviation: "SARB",
    chairTitle: "Governor of the SARB",
    defaultPrimeRate: 7.75,
    heroImage: "/static/heroes/countries/za.webp",
  },
  exchangeName: "JSE",
  usdExchangeRate: 0.054,
  currencyCode: "ZAR",
  fiscalYearStartTurnInYear: 40,
  financeMinisterCabinetId: "minister_of_finance",
  status: "coming-soon",
  tagline:
    "Africa's most industrialized democracy navigating coalition governance, critical-minerals exports, and power-grid reform.",
  descriptor:
    "A parliamentary republic governed by a President elected by the unicameral 400-seat proportional National Assembly.",
  heroImage: "/static/heroes/countries/za.webp",
  entryPath: "/country/za",
  overviewPath: "/country/za",
  mapPath: "/country/za/map",
  executivePath: "/country/za/executive",
  executiveLabel: "Pretoria",
  centralGovernmentLabel: "National Budget",
};

export const ZA_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  { branchId: "army", type: "Infantry Division", count: 2 },
  { branchId: "army", type: "Mechanized Brigade", count: 2 },
  { branchId: "army", type: "Armored Division", count: 1 },
  { branchId: "army", type: "Artillery Regiment", count: 1 },
  { branchId: "army", type: "Special Forces Group", count: 1 },
  { branchId: "navy", type: "Frigate Squadron", count: 1 },
  { branchId: "navy", type: "Attack Submarine", count: 1 },
  { branchId: "airforce", type: "Fighter Wing", count: 1 },
  { branchId: "airforce", type: "Airlift Wing", count: 1 },
];

export const ZA_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "South African Army", abbr: "SAA", domain: "ground" },
  { id: "navy", name: "South African Navy", abbr: "SAN", domain: "naval" },
  { id: "airforce", name: "South African Air Force", abbr: "SAAF", domain: "air" },
];

export const ZA_CABINET_SEAT_IDS = {
  energy: undefined,
  infrastructure: undefined,
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const ZA_MILITARY_SCALE = 1.05;
