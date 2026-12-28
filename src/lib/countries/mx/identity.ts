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
  glyph: "MX",
  serif: "mono",
  gov: "#006847",
  govSoft: "#34d399",
  g0: "#0a2219",
  g1: "#061610",
  g2: "#030b08",
};

const national: NationalIdentity = {
  glyph: "MX",
  serif: "mono",
  motif: "starRing",
  name: "Nacional Financiera (NAFIN)",
  native: "Nacional Financiera, S.N.C.",
  registry: "United Mexican States · Public Asset Registry",
  ministry: "SECRETARIA DE HACIENDA Y CREDITO PUBLICO",
  publicSeal: "PUBLIC · PUBLICO",
  hqCity: "Mexico City",
  palette: ["#0a2219", "#061610", "#030b08"],
  accent: "#006847",
  accentSoft: "#34d399",
  accentName: "Republic green",
};

const stats: StatsIdentity = {
  glyph: "INEGI",
  serif: "mono",
  office: "Instituto Nacional de Estadistica y Geografia",
  officeEn: "National Institute of Statistics and Geography",
  title: "Estadisticas Nacionales (National Statistics)",
  titleEn: "National Statistics",
  registry: "United Mexican States · INEGI National Accounts",
  seal: "INEGI · MX",
  accent: {
    stat: "#006847",
    statSoft: "#34d399",
    g0: "#0a2219",
    g1: "#061610",
    g2: "#030b08",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "MX",
  serif: "mono",
  budgetTitle: "Presupuesto Federal",
  budgetTitleEn: "Federal Budget",
  ministry: "SHCP · SECRETARIA DE HACIENDA",
  publicSeal: "PUBLIC · PUBLICO",
  registry: "United Mexican States · Federal Treasury",
  native: "Estados Unidos Mexicanos · SHCP",
  nativeEn: "United Mexican States · Ministry of Finance",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "Panorama Economico",
  titleEn: "Economic Outlook",
  office: "Banxico · INEGI",
  officeEn: "Bank of Mexico · INEGI",
  registry: "United Mexican States · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "United Mexican States · Presidency of the Republic",
  title: "Palacio Nacional",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of 1917 · Federal Statute",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Sexenio Clock",
    countdownNoun: "next presidential election",
  },
  actLabels: {
    signed: "SIGNED",
    vetoed: "VETOED",
    onDesk: "ON DESK",
    order: "DECREE",
    confirmed: "CONFIRMED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "bills",
  deskLabel: "The Desk",
  rosterTitle: "Federal Cabinet of Mexico",
  heroImage: "/api/images/hero/national-palace-mexico",
  heroAlt: "National Palace, Mexico City",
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
    central_mestizo: "Central Mestizo & Urban",
    northern_border: "Northern Border & Industrial",
    bajio_western: "Bajio & Western",
    indigenous_southern: "Indigenous & Southern",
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
    suburban: "Regional city",
    rural: "Rural / town",
  },
};

const stateDisplayNames: Record<string, string> = {
  MX_CEN: "Central & CDMX",
  MX_NOR: "Northern Border",
  MX_OCC: "Bajio & West",
  MX_SUR: "South & Pacific",
  MX_PEN: "Gulf & Yucatan",
};

const historicalNames: readonly string[] = ["Banco de Comercio Central", "Banco del Norte"];
const modernNames: readonly string[] = ["Banco Azteca Nacional", "Grupo Financiero Anahuac"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "MX",
  command: "SECRETARIA DE LA DEFENSA NACIONAL",
  strip: "◆ RESTRICTED",
  acc: "#10b981",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/2/2a/Coat_of_arms_of_Mexico.svg/330px-Coat_of_arms_of_Mexico.svg.png",
  alt: "Coat of Arms of Mexico",
};

export const MX_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Mexico",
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
  addressNames: { national: "Informe Presidencial" },
  executiveSeal,
};
