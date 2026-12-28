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
  glyph: "ZA",
  serif: "mono",
  gov: "#007a4d",
  govSoft: "#fbbf24",
  g0: "#0a2218",
  g1: "#06160f",
  g2: "#030b08",
};

const national: NationalIdentity = {
  glyph: "ZA",
  serif: "mono",
  motif: "starRing",
  name: "South Africa National Corporation",
  native: "Republic of South Africa · Public Asset Registry",
  registry: "Republic of South Africa · Public Asset Registry",
  ministry: "NATIONAL TREASURY · REPUBLIC OF SOUTH AFRICA",
  publicSeal: "PUBLIC · STATE",
  hqCity: "Pretoria",
  palette: ["#0a2218", "#06160f", "#030b08"],
  accent: "#007a4d",
  accentSoft: "#fbbf24",
  accentName: "Republic green",
};

const stats: StatsIdentity = {
  glyph: "SSA",
  serif: "mono",
  office: "Statistics South Africa",
  officeEn: "Statistics South Africa",
  title: "National Statistics",
  titleEn: "National Statistics",
  registry: "Republic of South Africa · Stats SA National Accounts",
  seal: "STATS SA · ZA",
  accent: {
    stat: "#007a4d",
    statSoft: "#fbbf24",
    g0: "#0a2218",
    g1: "#06160f",
    g2: "#030b08",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "ZA",
  serif: "mono",
  budgetTitle: "National Budget",
  budgetTitleEn: "National Budget",
  ministry: "NATIONAL TREASURY · SOUTH AFRICA",
  publicSeal: "PUBLIC · STATE",
  registry: "Republic of South Africa · National Treasury",
  native: "Republic of South Africa · National Treasury",
  nativeEn: "South Africa · National Treasury",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "Economic Outlook",
  titleEn: "Economic Outlook",
  office: "SARB · Stats SA",
  officeEn: "South African Reserve Bank · Stats SA",
  registry: "Republic of South Africa · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "Republic of South Africa · The Presidency",
  title: "Union Buildings",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of South Africa · Act of Parliament",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Term Clock",
    countdownNoun: "next National Assembly election",
  },
  actLabels: {
    signed: "ASSENTED",
    vetoed: "RETURNED",
    onDesk: "AWAITING",
    order: "PROCLAMATION",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Executive Directives",
  rosterTitle: "Cabinet of South Africa",
  heroImage: "/api/images/hero/union-buildings",
  heroAlt: "Union Buildings, Pretoria",
};

const parliamentarySurface: ParliamentaryExecutiveSurface = {
  executiveTitle: "President",
  memberLabel: "MP",
  headPlaque: {
    title: "President",
    sealGlyph: "PR",
    vacancyNote:
      "The leader commanding the confidence of the National Assembly is elected President.",
  },
  deputyPlaque: {
    title: "Deputy President",
    sealGlyph: "DP",
    vacancyNote: "The President appoints a Deputy President from the National Assembly.",
    cabinetPositionId: "minister_of_finance",
  },
  oppositionPlaque: {
    title: "Leader of the Opposition",
    sealGlyph: "LO",
    vacancyNote: "The leader of the largest opposition party in the National Assembly.",
  },
  seatsPanel: {
    title: "National Assembly seats by party",
    emptyText: "No MPs elected yet.",
  },
  hero: {
    image: "/static/heroes/countries/za.webp",
    alt: "Flag of South Africa",
    title: "Government of South Africa",
    tagline: "Union Buildings · Cabinet and the National Assembly",
    breadcrumbLast: "The Presidency",
  },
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
    gauteng_metro: "Gauteng & Urban Core",
    zulu_kzn: "Zulu & KwaZulu-Natal",
    cape_diverse: "Western Cape & Coastal",
    xhosa_eastern: "Xhosa & Eastern Cape",
    northern_interior: "Sotho, Tswana & Northern",
  },
  age: {
    young: "Young (18-29)",
    mid: "Mid (30-44)",
    mature: "Mature (45-64)",
    senior: "Senior (65+)",
  },
  education: {
    primary_or_below: "Primary or below",
    secondary: "Matric / secondary",
    vocational: "Technical / TVET",
    university: "University degree",
  },
  income: {
    low: "Lower income",
    middle: "Middle income",
    high: "Upper income",
  },
  urbanization: {
    urban: "Metropolitan",
    suburban: "Regional town",
    rural: "Rural / traditional",
  },
};

const stateDisplayNames: Record<string, string> = {
  ZA_GAU: "Gauteng",
  ZA_WCP: "Western Cape",
  ZA_KZN: "KwaZulu-Natal",
  ZA_ECP: "Eastern Cape & Karoo",
  ZA_NOR: "Limpopo & Highveld",
};

const historicalNames: readonly string[] = ["Transvaal Commercial Bank", "Cape Mercantile Trust"];
const modernNames: readonly string[] = ["Highveld National Bank", "Table Bay Capital"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "ZA",
  command: "SOUTH AFRICAN NATIONAL DEFENCE FORCE",
  strip: "◆ RESTRICTED",
  acc: "#22c55e",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/f/f0/Coat_of_arms_of_South_Africa_(heraldic).svg/330px-Coat_of_arms_of_South_Africa_(heraldic).svg.png",
  alt: "Coat of Arms of South Africa",
};

export const ZA_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "South Africa",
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
  addressNames: { national: "State of the Nation Address" },
  executiveSeal,
};
