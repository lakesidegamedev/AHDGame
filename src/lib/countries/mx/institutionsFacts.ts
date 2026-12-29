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
    lowerChamber: "ams",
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
  majorPartyIds: ["MORENA", "PAN"],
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
    heroImage: "/static/heroes/countries/mx.webp",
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
  heroImage: "/static/heroes/countries/mx.webp",
  entryPath: "/country/mx",
  overviewPath: "/country/mx",
  mapPath: "/country/mx/map",
  executivePath: "/country/mx/executive",
  executiveLabel: "Palacio Nacional",
  centralGovernmentLabel: "Federal Budget",
};

export const MX_ORDERS_OF_BATTLE: OrderOfBattleEntry[] = [
  {
    branchId: "army",
    type: "Infantry Division",
    count: 4,
    names: [
      "I Military Region Infantry Corps (CDMX)",
      "IV Military Region Division (Monterrey)",
      "V Military Region Division (Guadalajara)",
      "VII Military Region Division (Chiapas)",
    ],
  },
  {
    branchId: "army",
    type: "Mechanized Brigade",
    count: 3,
    names: [
      "1st Motorized Cavalry Brigade",
      "2nd Independent Cavalry Brigade",
      "3rd Paratrooper Rifle Brigade (BFP)",
    ],
  },
  {
    branchId: "army",
    type: "Armored Division",
    count: 1,
    names: ["1st Armored Brigade Group (SEDENA)"],
  },
  {
    branchId: "army",
    type: "Artillery Regiment",
    count: 2,
    names: ["1st Field Artillery Regiment", "2nd Anti-Tank & Howitzer Regiment"],
  },
  {
    branchId: "army",
    type: "Special Forces Group",
    count: 2,
    names: ["Cuerpo de Fuerzas Especiales (1st Battalion)", "Fuerza Especial de Reaccion (FER)"],
  },
  {
    branchId: "gn",
    type: "Infantry Division",
    count: 2,
    names: ["National Guard Central Command", "National Guard Northern Border Command"],
  },
  {
    branchId: "navy",
    type: "Frigate Squadron",
    count: 3,
    names: [
      "Gulf Naval Force Reformador Squadron (SEMAR)",
      "Pacific Naval Force Frigate Group (Manzanillo)",
      "Caribbean Patrol Squadron (Cozumel)",
    ],
  },
  {
    branchId: "navy",
    type: "Amphibious Group",
    count: 2,
    names: ["Infanteria de Marina Gulf Brigade", "Infanteria de Marina Pacific Amphibious Group"],
  },
  {
    branchId: "airforce",
    type: "Fighter Wing",
    count: 2,
    names: ["401st Fighter Squadron (Santa Lucia)", "202nd Air Group (Ixtepec)"],
  },
  {
    branchId: "airforce",
    type: "Airlift Wing",
    count: 2,
    names: ["301st Transport Squadron (FAM)", "302nd Heavy Airlift Group (Santa Lucia)"],
  },
  {
    branchId: "airforce",
    type: "Air Defense Wing",
    count: 1,
    names: ["FAM Airspace Surveillance & Interceptor Wing"],
  },
];

export const MX_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Mexican Army (SEDENA)", abbr: "SEDENA", domain: "ground" },
  {
    id: "gn",
    name: "National Guard of Mexico",
    abbr: "GN",
    domain: "ground",
    establishedYear: 2019,
  },
  { id: "navy", name: "Mexican Navy (SEMAR)", abbr: "SEMAR", domain: "naval" },
  { id: "airforce", name: "Mexican Air Force", abbr: "FAM", domain: "air" },
];

export const MX_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const MX_MILITARY_SCALE = 1.15;
