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
  glyph: "TW",
  serif: "mono",
  gov: "#16a34a",
  govSoft: "#4ade80",
  g0: "#0a2216",
  g1: "#06170f",
  g2: "#030d08",
};

const national: NationalIdentity = {
  glyph: "TW",
  serif: "mono",
  motif: "knot",
  name: "Taiwan National Corporation",
  native: "台灣國營公司",
  registry: "Taiwan · State Asset Registry",
  ministry: "MINISTRY OF FINANCE · 財政部",
  publicSeal: "PUBLIC · 公營",
  hqCity: "Taipei",
  palette: ["#0a2216", "#06170f", "#030d08"],
  accent: "#16a34a",
  accentSoft: "#4ade80",
  accentName: "Jade green",
};

const stats: StatsIdentity = {
  glyph: "DGBAS",
  serif: "mono",
  office: "行政院主計總處",
  officeEn: "Directorate-General of Budget, Accounting and Statistics",
  title: "國家統計 (National Statistics)",
  titleEn: "National Statistics",
  registry: "Taiwan · DGBAS National Accounts",
  seal: "DGBAS · TW",
  accent: {
    stat: "#16a34a",
    statSoft: "#4ade80",
    g0: "#0a2216",
    g1: "#06170f",
    g2: "#030d08",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "TW",
  serif: "mono",
  budgetTitle: "中央政府總預算",
  budgetTitleEn: "Central Government Budget",
  ministry: "MINISTRY OF FINANCE · 財政部",
  publicSeal: "PUBLIC · 公營",
  registry: "Taiwan · National Treasury Administration",
  native: "台灣 · 財政部",
  nativeEn: "Taiwan · Ministry of Finance",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "經濟展望",
  titleEn: "Economic Outlook",
  office: "CBC · DGBAS",
  officeEn: "CBC · DGBAS",
  registry: "Taiwan · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "Taiwan · Office of the President",
  title: "總統府",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of the Republic of China · National Law",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Term Clock",
    countdownNoun: "next presidential election",
  },
  actLabels: {
    signed: "PROMULGATED",
    vetoed: "RETURNED",
    onDesk: "AWAITING",
    order: "DECREE",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Executive Orders",
  rosterTitle: "Executive Yuan Cabinet",
  heroImage: "/api/images/hero/presidential-office-taipei",
  heroAlt: "Presidential Office Building, Taipei",
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Cultural Background",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    hoklo: "Hoklo",
    hakka: "Hakka",
    mainland_origin: "Mainland origin (Waishengren)",
    indigenous_other: "Indigenous & Other",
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
    suburban: "Suburban / township",
    rural: "Rural / coastal",
  },
};

const stateDisplayNames: Record<string, string> = {
  TW_NOR: "Northern Taiwan",
  TW_CEN: "Central Taiwan",
  TW_SOU: "Southern Taiwan",
  TW_EAS: "Eastern Taiwan",
  TW_OFF: "Offshore Islands",
};

const historicalNames: readonly string[] = ["Formosa Commercial Bank", "Taipei Development Trust"];
const modernNames: readonly string[] = ["Jade Mountain National Bank", "Hsinchu Capital Financial"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "TW",
  command: "MINISTRY OF NATIONAL DEFENSE",
  strip: "◆ CLASSIFIED",
  acc: "#22c55e",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/8/8b/National_Emblem_of_the_Republic_of_China.svg/330px-National_Emblem_of_the_Republic_of_China.svg.png",
  alt: "National Emblem of the Republic of China",
};

export const TW_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Taiwan",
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
  addressNames: { national: "President's Address to the Legislative Yuan" },
  executiveSeal,
};
