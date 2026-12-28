import type { CountryCommandFlavor } from "@/lib/military/theaters";
import type { ExecutiveSeal } from "@/lib/constants/executiveSeals";
import type { CabinetIdentity } from "@/lib/constants/cabinetIdentity";
import type { EconomyIdentity } from "@/lib/constants/economyIdentity";
import type { ExecutiveSurfaceConfig } from "@/lib/constants/executiveSurface";
import type { IdentityText } from "@/lib/constants/institutionIdentity";
import type { NationalIdentity } from "@/lib/constants/nationalIdentity";
import type { StatsIdentity } from "@/lib/constants/nationalStatsIdentity";
import type { ParliamentaryExecutiveSurface } from "@/lib/constants/parliamentaryExecutiveSurface";
import type { CensusLabelSet } from "@/lib/constants/regionCensusLabels";
import type { TreasuryIdentity } from "@/lib/constants/treasuryIdentity";
import type { CountryIdentity } from "../contract";

const cabinet: CabinetIdentity = {
  glyph: "AU",
  serif: "mono",
  gov: "#0f766e",
  govSoft: "#2dd4bf",
  g0: "#082522",
  g1: "#051917",
  g2: "#030f0e",
};

const national: NationalIdentity = {
  glyph: "AU",
  serif: "mono",
  motif: "knot",
  name: "Australia National Corporation",
  native: "Commonwealth Asset Corporation",
  registry: "Australia · Commonwealth Asset Registry",
  ministry: "THE TREASURY · AUSTRALIA",
  publicSeal: "PUBLIC · COMMONWEALTH",
  hqCity: "Canberra",
  palette: ["#082522", "#051917", "#030f0e"],
  accent: "#0f766e",
  accentSoft: "#2dd4bf",
  accentName: "Wattle teal",
};

const stats: StatsIdentity = {
  glyph: "ABS",
  serif: "mono",
  office: "Australian Bureau of Statistics",
  officeEn: "Australian Bureau of Statistics",
  title: "National Statistics",
  titleEn: "National Statistics",
  registry: "Australia · ABS National Accounts",
  seal: "ABS · AU",
  accent: {
    stat: "#0f766e",
    statSoft: "#2dd4bf",
    g0: "#082522",
    g1: "#051917",
    g2: "#030f0e",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "AU",
  serif: "mono",
  budgetTitle: "Federal Budget",
  budgetTitleEn: "Federal Budget",
  ministry: "THE TREASURY · AUSTRALIA",
  publicSeal: "PUBLIC · COMMONWEALTH",
  registry: "Australia · Department of the Treasury",
  native: "Australia · The Treasury",
  nativeEn: "Australia · The Treasury",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "Economic Outlook",
  titleEn: "Economic Outlook",
  office: "ABS · National Accounts",
  officeEn: "ABS · National Accounts",
  registry: "Australia · National Accounts Registry",
};

const executiveText: IdentityText = {
  glyph: "PM",
  serif: "mono",
  registry: "Australia · Australian Government",
  title: "Office of the Prime Minister",
  titleEn: "Office of the Prime Minister",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Commonwealth of Australia · Federal Law",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Term Clock",
    countdownNoun: "next federal election",
  },
  actLabels: {
    signed: "ASSENTED",
    vetoed: "REJECTED",
    onDesk: "AWAITING",
    order: "INSTRUMENT",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Executive Instruments",
  rosterTitle: "Federal Cabinet",
  heroImage: "/api/images/hero/parliament-house-canberra",
  heroAlt: "Parliament House, Canberra",
};

const parliamentarySurface: ParliamentaryExecutiveSurface = {
  executiveTitle: "Prime Minister",
  memberLabel: "MP",
  headPlaque: {
    title: "Prime Minister",
    sealGlyph: "PM",
    vacancyNote:
      "The leader who commands the confidence of the House of Representatives forms government.",
  },
  deputyPlaque: {
    title: "Deputy Prime Minister",
    sealGlyph: "DPM",
    vacancyNote: "The Prime Minister appoints a Deputy Prime Minister from cabinet.",
    cabinetPositionId: "deputy_prime_minister",
  },
  oppositionPlaque: {
    title: "Leader of the Opposition",
    sealGlyph: "LO",
    vacancyNote: "The leader of the largest opposition party in the House of Representatives.",
  },
  seatsPanel: {
    title: "House seats by party",
    emptyText: "No MPs elected yet.",
  },
  hero: {
    image: "/static/heroes/countries/au.webp",
    alt: "Flag of Australia",
    title: "Australian Government",
    tagline: "Office of the Prime Minister · Cabinet and the House of Representatives",
    breadcrumbLast: "Office of the Prime Minister",
  },
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Background",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    anglo_celtic: "Anglo-Celtic & European",
    asian_australian: "Asian Australian",
    indigenous: "Aboriginal & Torres Strait Islander",
    other_background: "Other background",
  },
  age: {
    young: "Young (18-29)",
    mid: "Mid (30-44)",
    mature: "Mature (45-64)",
    senior: "Senior (65+)",
  },
  education: {
    no_certificate: "No certificate",
    high_school: "High school",
    vocational: "TAFE / trades",
    university: "University degree",
  },
  income: {
    low: "Lower income",
    middle: "Middle income",
    high: "Upper income",
  },
  urbanization: {
    urban: "Metropolitan",
    suburban: "Suburban",
    rural: "Regional / rural",
  },
};

const stateDisplayNames: Record<string, string> = {
  AU_NSW: "New South Wales",
  AU_VIC: "Victoria",
  AU_QLD: "Queensland",
  AU_WA: "Western Australia",
  AU_SA: "South Australia",
  AU_TAS: "Tasmania",
  AU_ACT: "Australian Capital Territory",
  AU_NT: "Northern Territory",
};

const historicalNames: readonly string[] = ["Bank of Australasia", "Sydney Colonial Trust"];
const modernNames: readonly string[] = ["Commonwealth Pacific Bank", "Southern Cross Financial"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "AU",
  command: "AUSTRALIAN DEFENCE FORCE HQ",
  strip: "◆ RESTRICTED",
  acc: "#14b8a6",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/e/e2/Coat_of_arms_of_Australia.svg/330px-Coat_of_arms_of_Australia.svg.png",
  alt: "Commonwealth Coat of Arms of Australia",
};

export const AU_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Australia",
  cabinet,
  national,
  stats,
  treasuryText,
  economyText,
  executiveText,
  policyText,
  executiveSurface,
  parliamentarySurface,
  regionCensusLabels,
  stateDisplayNames,
  historicalNames,
  modernNames,
  addressNames: { national: "Governor-General's Speech" },
  executiveSeal,
};
