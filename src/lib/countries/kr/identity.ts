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
  glyph: "KR",
  serif: "mono",
  gov: "#2563eb",
  govSoft: "#60a5fa",
  g0: "#0b1930",
  g1: "#071020",
  g2: "#040a14",
};

const national: NationalIdentity = {
  glyph: "KR",
  serif: "mono",
  motif: "knot",
  name: "Korea National Corporation",
  native: "한국국영공사",
  registry: "Republic of Korea · Public Asset Registry",
  ministry: "MINISTRY OF ECONOMY & FINANCE · 기획재정부",
  publicSeal: "PUBLIC · 공공",
  hqCity: "Seoul",
  palette: ["#0b1930", "#071020", "#040a14"],
  accent: "#2563eb",
  accentSoft: "#60a5fa",
  accentName: "Taegeuk blue",
};

const stats: StatsIdentity = {
  glyph: "KOSTAT",
  serif: "mono",
  office: "통계청",
  officeEn: "Statistics Korea",
  title: "국가통계포털 (National Statistics)",
  titleEn: "National Statistics",
  registry: "Republic of Korea · KOSTAT National Accounts",
  seal: "KOSTAT · KR",
  accent: {
    stat: "#2563eb",
    statSoft: "#60a5fa",
    g0: "#0b1930",
    g1: "#071020",
    g2: "#040a14",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "KR",
  serif: "mono",
  budgetTitle: "국가예산",
  budgetTitleEn: "National Budget",
  ministry: "MINISTRY OF ECONOMY & FINANCE · 기획재정부",
  publicSeal: "PUBLIC · 공공",
  registry: "Republic of Korea · Budget Office",
  native: "대한민국 · 기획재정부",
  nativeEn: "South Korea · Ministry of Economy & Finance",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "경제동향",
  titleEn: "Economic Outlook",
  office: "Bank of Korea · KOSTAT",
  officeEn: "Bank of Korea · KOSTAT",
  registry: "Republic of Korea · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "Republic of Korea · Office of the President",
  title: "대통령실",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of the Republic of Korea · National Law",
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
    vetoed: "VETOED",
    onDesk: "AWAITING",
    order: "DECREE",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Presidential Decrees",
  rosterTitle: "State Council of the Republic of Korea",
  heroImage: "/api/images/hero/blue-house-seoul",
  heroAlt: "Blue House, Seoul",
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Regional Origin",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    capital_metro: "Capital Region (Sudogwon)",
    yeongnam: "Yeongnam (Southeast)",
    honam: "Honam (Southwest)",
    chungcheong_other: "Chungcheong, Gangwon & Jeju",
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
    vocational: "Technical / junior college",
    university: "University degree",
  },
  income: {
    low: "Lower income",
    middle: "Middle income",
    high: "Upper income",
  },
  urbanization: {
    urban: "Metropolitan",
    suburban: "Satellite / mid-sized city",
    rural: "Provincial / rural",
  },
};

const stateDisplayNames: Record<string, string> = {
  KR_SEO: "Seoul Capital Area",
  KR_GYE: "Gyeonggi",
  KR_BUS: "Yeongnam",
  KR_JEO: "Honam & Jeju",
  KR_CHU: "Chungcheong",
  KR_GAN: "Gangwon",
};

const historicalNames: readonly string[] = ["Joseon Commercial Bank", "Hanyang Industrial Trust"];
const modernNames: readonly string[] = ["Hangang National Bank", "Seoul Capital Financial"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "KR",
  command: "ROK JOINT CHIEFS OF STAFF",
  strip: "◆ CLASSIFIED",
  acc: "#3b82f6",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/9/96/Emblem_of_South_Korea.svg/330px-Emblem_of_South_Korea.svg.png",
  alt: "National Emblem of the Republic of Korea",
};

export const KR_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "South Korea",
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
  addressNames: { national: "President's Address to the National Assembly" },
  executiveSeal,
};
