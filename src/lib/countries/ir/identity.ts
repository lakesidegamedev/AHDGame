import type { CountryCommandFlavor } from "@/lib/military/theaters";
import type { ExecutiveSeal } from "@/lib/constants/executiveSeals";
import type { CabinetIdentity } from "@/lib/constants/cabinetIdentity";
import type { EconomyIdentity } from "@/lib/constants/economyIdentity";
import type { ExecutiveSurfaceConfig } from "@/lib/constants/executiveSurface";
import type { IdentityText } from "@/lib/constants/institutionIdentity";
import type { NationalIdentity } from "@/lib/constants/nationalIdentity";
import type { StatsIdentity } from "@/lib/constants/nationalStatsIdentity";
import type { CensusLabelSet } from "@/lib/constants/regionCensusLabels";
import type { TreasuryIdentity } from "@/lib/constants/treasuryIdentity";
import type { CountryIdentity } from "../contract";

const cabinet: CabinetIdentity = {
  glyph: "IR",
  serif: "mono",
  gov: "#0f766e",
  govSoft: "#2dd4bf",
  g0: "#0a2022",
  g1: "#061517",
  g2: "#030b0c",
};

const national: NationalIdentity = {
  glyph: "IR",
  serif: "mono",
  motif: "knot",
  name: "National Development Fund of Iran",
  native: "صندوق توسعه ملی ایران",
  registry: "Islamic Republic of Iran · Public Asset Registry",
  ministry: "MINISTRY OF ECONOMIC AFFAIRS & FINANCE · وزارت اقتصاد",
  publicSeal: "PUBLIC · دولتی",
  hqCity: "Tehran",
  palette: ["#0a2022", "#061517", "#030b0c"],
  accent: "#0f766e",
  accentSoft: "#2dd4bf",
  accentName: "Isfahan teal",
};

const stats: StatsIdentity = {
  glyph: "SCI",
  serif: "mono",
  office: "مرکز آمار ایران",
  officeEn: "Statistical Centre of Iran",
  title: "آمار ملی (National Statistics)",
  titleEn: "National Statistics",
  registry: "Islamic Republic of Iran · SCI National Accounts",
  seal: "SCI · IR",
  accent: {
    stat: "#0f766e",
    statSoft: "#2dd4bf",
    g0: "#0a2022",
    g1: "#061517",
    g2: "#030b0c",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "IR",
  serif: "mono",
  budgetTitle: "بودجه ملی",
  budgetTitleEn: "National Budget",
  ministry: "MINISTRY OF ECONOMIC AFFAIRS & FINANCE · وزارت اقتصاد",
  publicSeal: "PUBLIC · دولتی",
  registry: "Islamic Republic of Iran · Plan & Budget Organization",
  native: "جمهوری اسلامی ایران · سازمان برنامه و بودجه",
  nativeEn: "Iran · Plan & Budget Organization",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "چشم‌انداز اقتصادی",
  titleEn: "Economic Outlook",
  office: "Central Bank of Iran · SCI",
  officeEn: "Central Bank of Iran · SCI",
  registry: "Islamic Republic of Iran · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "Islamic Republic of Iran · Office of the President",
  title: "نهاد ریاست‌جمهوری",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of the Islamic Republic of Iran · Statute",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Term Clock",
    countdownNoun: "next presidential election",
  },
  actLabels: {
    signed: "ENACTED",
    vetoed: "RETURNED",
    onDesk: "AWAITING",
    order: "DECREE",
    confirmed: "APPROVED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Executive Decrees",
  rosterTitle: "Cabinet of the Islamic Republic of Iran",
  heroImage: "/api/images/hero/saadabad-palace",
  heroAlt: "Sa'dabad Palace Complex, Tehran",
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Ethno-Regional Identity",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    persian_central: "Persian & Central Plateau",
    azeri_northwestern: "Azeri & Caspian North",
    khuzestani_gulf: "Khuzestani & Gulf",
    khorasan_eastern: "Khorasan & Eastern",
  },
  age: {
    young: "Young (18-29)",
    mid: "Mid (30-44)",
    mature: "Mature (45-64)",
    senior: "Senior (65+)",
  },
  education: {
    primary_or_below: "Primary or below",
    secondary: "Secondary",
    vocational: "Technical / vocational",
    university: "University degree",
  },
  income: {
    low: "Lower income",
    middle: "Middle income",
    high: "Upper income",
  },
  urbanization: {
    urban: "Metropolitan",
    suburban: "Provincial city",
    rural: "Rural / village",
  },
};

const stateDisplayNames: Record<string, string> = {
  IR_TEH: "Tehran & Alborz",
  IR_KHU: "Khuzestan & Gulf",
  IR_ISF: "Isfahan & Fars",
  IR_KHO: "Khorasan & East",
  IR_AZE: "Azerbaijan & Caspian",
};

const historicalNames: readonly string[] = ["Imperial Bank of Persia", "Alborz Mercantile House"];
const modernNames: readonly string[] = ["Tehran National Bank", "Zagros Development Finance"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "IR",
  command: "ARMED FORCES GENERAL STAFF",
  strip: "◆ CLASSIFIED",
  acc: "#14b8a6",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/4/4e/Emblem_of_Iran.svg/330px-Emblem_of_Iran.svg.png",
  alt: "Emblem of the Islamic Republic of Iran",
};

export const IR_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Iran",
  cabinet,
  national,
  stats,
  treasuryText,
  economyText,
  executiveText,
  policyText,
  executiveSurface,
  regionCensusLabels,
  stateDisplayNames,
  historicalNames,
  modernNames,
  addressNames: { national: "President's Address to the Majlis" },
  executiveSeal,
};
