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
        "290-member unicameral Islamic Consultative Assembly (Majlis), including 5 seats reserved for recognized religious minorities, elected for four-year terms.",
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
  majorPartyIds: ["PRN", "REF"],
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
  financeMinisterCabinetId: "minister_of_finance",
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
  {
    branchId: "army",
    type: "Infantry Division",
    count: 3,
    names: [
      "21st Hamzeh Seyed-ol-Shohada Division",
      "64th Urmia Infantry Division",
      "77th Samen-ol-Aemmeh Division (Khorasan)",
    ],
  },
  {
    branchId: "army",
    type: "Armored Division",
    count: 2,
    names: ["16th Qazvin Armored Division", "92nd Khuzestan Armored Division"],
  },
  {
    branchId: "army",
    type: "Mechanized Brigade",
    count: 3,
    names: [
      "23rd Takavar Brigade (Parandak)",
      "25th Rapid Reaction Brigade",
      "58th Zolfaghar Commando Brigade",
    ],
  },
  {
    branchId: "army",
    type: "Artillery Regiment",
    count: 3,
    names: [
      "11th Maragheh Artillery Group",
      "33rd Parandak Artillery Group",
      "44th Isfahan Artillery Group",
    ],
  },
  {
    branchId: "army",
    type: "Special Forces Group",
    count: 1,
    names: ["65th NOHED Airborne Special Forces Brigade"],
  },
  {
    branchId: "irgc_ground",
    type: "Infantry Division",
    count: 1,
    names: ["27th Mohammad Rasulullah Division (IRGC)"],
  },
  {
    branchId: "irgc_ground",
    type: "Armored Division",
    count: 1,
    names: ["8th Najaf-e Ashraf Armored Division (IRGC)"],
  },
  {
    branchId: "irgc_ground",
    type: "Mechanized Brigade",
    count: 2,
    names: ["19th Fajr Mechanized Brigade (IRGC)", "31st Ashura Division (IRGC)"],
  },
  {
    branchId: "irgc_ground",
    type: "Special Forces Group",
    count: 1,
    names: ["Sabereen Special Forces Brigade (IRGC)"],
  },
  {
    branchId: "navy",
    type: "Frigate Squadron",
    count: 3,
    names: [
      "1st Naval District Frigate Squadron (Bandar Abbas)",
      "2nd Naval District Escort Squadron (Bushehr)",
      "4th Caspian Fleet Squadron (Bandar Anzali)",
    ],
  },
  {
    branchId: "navy",
    type: "Attack Submarine",
    count: 2,
    names: ["Kilo-Class Submarine Squadron (NEDAJA)", "Fateh Coastal Submarine Flotilla"],
  },
  {
    branchId: "navy",
    type: "Amphibious Group",
    count: 1,
    names: ["3rd Makran Amphibious Group (Konarak)"],
  },
  {
    branchId: "irgc_navy",
    type: "Frigate Squadron",
    count: 2,
    names: ["IRGCN 1st Hormuz Fast Attack District", "IRGCN 2nd Bushehr Coastal Defense District"],
  },
  {
    branchId: "irgc_navy",
    type: "Attack Submarine",
    count: 1,
    names: ["IRGCN Ghadir Midget Submarine Flotilla"],
  },
  {
    branchId: "airforce",
    type: "Fighter Wing",
    count: 4,
    names: [
      "1st Mehrabad Tactical Fighter Base",
      "2nd Tabriz Tactical Fighter Base",
      "8th Isfahan Tactical Fighter Base",
      "9th Bandar Abbas Tactical Fighter Base",
    ],
  },
  {
    branchId: "airforce",
    type: "Bomber Squadron",
    count: 1,
    names: ["3rd Hamadan Strike Squadron (Nojeh)"],
  },
  {
    branchId: "airforce",
    type: "Airlift Wing",
    count: 1,
    names: ["7th Shiraz Transport Wing"],
  },
  {
    branchId: "airforce",
    type: "Air Defense Wing",
    count: 3,
    names: [
      "Khatam-al Anbiya Air Defense Zone (North)",
      "Khatam-al Anbiya Air Defense Zone (South)",
      "Khatam-al Anbiya Air Defense Zone (Central)",
    ],
  },
  {
    branchId: "irgc_aerospace",
    type: "Ballistic Missile Brigade",
    count: 2,
    names: ["IRGC Al-Ghadir Missile Command", "IRGC Kermanshah Missile Brigade"],
  },
  {
    branchId: "irgc_aerospace",
    type: "Cruise Missile Regiment",
    count: 1,
    names: ["IRGC Aerospace Long-Range Cruise Regiment"],
  },
];

export const IR_MILITARY_BRANCHES: Branch[] = [
  { id: "army", name: "Islamic Republic of Iran Army (Artesh)", abbr: "NEZAJA", domain: "ground" },
  {
    id: "irgc_ground",
    name: "IRGC Ground Forces",
    abbr: "NEZSA",
    domain: "ground",
    establishedYear: 1985,
  },
  { id: "navy", name: "Islamic Republic of Iran Navy (Artesh)", abbr: "NEDAJA", domain: "naval" },
  {
    id: "irgc_navy",
    name: "IRGC Navy",
    abbr: "NEDSA",
    domain: "naval",
    establishedYear: 1985,
  },
  {
    id: "airforce",
    name: "Islamic Republic of Iran Air Force (Artesh)",
    abbr: "NAHAJA",
    domain: "air",
  },
  {
    id: "irgc_aerospace",
    name: "IRGC Aerospace Force",
    abbr: "NEHFASA",
    domain: "rocket",
    establishedYear: 1985,
  },
];

export const IR_CABINET_SEAT_IDS = {
  energy: "minister_of_environment",
  infrastructure: "minister_of_works_housing",
  defense: "minister_of_defence",
  foreignAffairs: "minister_of_foreign_affairs",
  tradeMinister: "minister_of_trade_industry",
} as const;

export const IR_MILITARY_SCALE = 1.15;
