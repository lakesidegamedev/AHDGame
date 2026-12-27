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
  glyph: "SA",
  serif: "mono",
  gov: "#15803d",
  govSoft: "#4ade80",
  g0: "#0a2415",
  g1: "#06170d",
  g2: "#030c07",
};

const national: NationalIdentity = {
  glyph: "SA",
  serif: "mono",
  motif: "knot",
  name: "Public Investment Fund (PIF)",
  native: "صندوق الاستثمارات العامة",
  registry: "Kingdom of Saudi Arabia · Public Asset Registry",
  ministry: "MINISTRY OF FINANCE · وزارة المالية",
  publicSeal: "PUBLIC · عام",
  hqCity: "Riyadh",
  palette: ["#0a2415", "#06170d", "#030c07"],
  accent: "#15803d",
  accentSoft: "#4ade80",
  accentName: "Kingdom green",
};

const stats: StatsIdentity = {
  glyph: "GASTAT",
  serif: "mono",
  office: "الهيئة العامة للإحصاء",
  officeEn: "General Authority for Statistics",
  title: "الإحصاءات الوطنية (National Statistics)",
  titleEn: "National Statistics",
  registry: "Kingdom of Saudi Arabia · GASTAT National Accounts",
  seal: "GASTAT · SA",
  accent: {
    stat: "#15803d",
    statSoft: "#4ade80",
    g0: "#0a2415",
    g1: "#06170d",
    g2: "#030c07",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "SA",
  serif: "mono",
  budgetTitle: "الميزانية العامة",
  budgetTitleEn: "National Budget",
  ministry: "MINISTRY OF FINANCE · وزارة المالية",
  publicSeal: "PUBLIC · عام",
  registry: "Kingdom of Saudi Arabia · Ministry of Finance",
  native: "المملكة العربية السعودية · وزارة المالية",
  nativeEn: "Saudi Arabia · Ministry of Finance",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "الآفاق الاقتصادية",
  titleEn: "Economic Outlook",
  office: "SAMA · GASTAT",
  officeEn: "Saudi Central Bank · GASTAT",
  registry: "Kingdom of Saudi Arabia · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "RC",
  serif: "mono",
  registry: "Kingdom of Saudi Arabia · Royal Court",
  title: "الديوان الملكي",
  titleEn: "Royal Court & Council of Ministers",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Basic Law of Governance · Royal Decree",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Council Cycle",
    countdownNoun: "next council review",
  },
  actLabels: {
    signed: "DECREED",
    vetoed: "RETURNED",
    onDesk: "AWAITING",
    order: "ROYAL DECREE",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Royal Decrees",
  rosterTitle: "Council of Ministers of Saudi Arabia",
  heroImage: "/api/images/hero/al-yamamah-palace",
  heroAlt: "Al-Yamamah Palace, Riyadh",
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Regional Heritage",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    najdi_central: "Najdi & Central",
    hejazi_west: "Hejazi & Western",
    eastern_gulf: "Eastern & Gulf",
    southern_northern: "Southern & Northern Tribes",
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
    vocational: "Technical / diploma",
    university: "University degree",
  },
  income: {
    low: "Lower income",
    middle: "Middle income",
    high: "Upper income",
  },
  urbanization: {
    urban: "Metropolitan",
    suburban: "Regional city",
    rural: "Town / desert rural",
  },
};

const stateDisplayNames: Record<string, string> = {
  SA_RIY: "Riyadh Region",
  SA_MEK: "Makkah & Western",
  SA_EAS: "Eastern Province",
  SA_MAD: "Madinah & Hejaz",
  SA_NOR: "Northern Provinces",
};

const historicalNames: readonly string[] = ["Najd Commercial Bank", "Jeddah Trade House"];
const modernNames: readonly string[] = ["Diriyah National Bank", "Red Sea Financial Group"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "SA",
  command: "ROYAL SAUDI ARMED FORCES JOINT COMMAND",
  strip: "◆ CLASSIFIED",
  acc: "#22c55e",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/9/99/Emblem_of_Saudi_Arabia.svg/330px-Emblem_of_Saudi_Arabia.svg.png",
  alt: "Emblem of Saudi Arabia",
};

export const SA_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Saudi Arabia",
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
  addressNames: { national: "Royal Address to the Majlis al-Shura" },
  executiveSeal,
};
