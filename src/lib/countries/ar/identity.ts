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
  glyph: "AR",
  serif: "mono",
  gov: "#2563eb",
  govSoft: "#7dd3fc",
  g0: "#0c1d33",
  g1: "#071321",
  g2: "#030911",
};

const national: NationalIdentity = {
  glyph: "AR",
  serif: "mono",
  motif: "starRing",
  name: "Argentina National Corporation",
  native: "Empresa Nacional de Argentina",
  registry: "Argentine Republic · Public Asset Registry",
  ministry: "MINISTERIO DE ECONOMIA · REPUBLICA ARGENTINA",
  publicSeal: "PUBLIC · PUBLICO",
  hqCity: "Buenos Aires",
  palette: ["#0c1d33", "#071321", "#030911"],
  accent: "#2563eb",
  accentSoft: "#7dd3fc",
  accentName: "Albiceleste blue",
};

const stats: StatsIdentity = {
  glyph: "INDEC",
  serif: "mono",
  office: "Instituto Nacional de Estadistica y Censos",
  officeEn: "National Institute of Statistics and Censuses",
  title: "Estadisticas Nacionales (National Statistics)",
  titleEn: "National Statistics",
  registry: "Argentine Republic · INDEC National Accounts",
  seal: "INDEC · AR",
  accent: {
    stat: "#2563eb",
    statSoft: "#7dd3fc",
    g0: "#0c1d33",
    g1: "#071321",
    g2: "#030911",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "AR",
  serif: "mono",
  budgetTitle: "Presupuesto Nacional",
  budgetTitleEn: "National Budget",
  ministry: "MINISTERIO DE ECONOMIA · ARGENTINA",
  publicSeal: "PUBLIC · PUBLICO",
  registry: "Argentine Republic · National Treasury",
  native: "Republica Argentina · Tesoro Nacional",
  nativeEn: "Argentine Republic · Ministry of Economy",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "Panorama Economico",
  titleEn: "Economic Outlook",
  office: "BCRA · INDEC",
  officeEn: "Central Bank of Argentina · INDEC",
  registry: "Argentine Republic · National Accounts",
};

const executiveText: IdentityText = {
  glyph: "PR",
  serif: "mono",
  registry: "Argentine Republic · Presidency of the Nation",
  title: "Casa Rosada",
  titleEn: "Office of the President",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "National Constitution of Argentina · Federal Statute",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Presidential Term Clock",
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
  rosterTitle: "Cabinet of Argentina",
  heroImage: "/api/images/hero/casa-rosada",
  heroAlt: "Casa Rosada, Buenos Aires",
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
    pampa_rioplatense: "Pampa & Rioplatense",
    interior_criollo: "Central Interior & Criollo",
    andean_northwest: "Andean & Northwest",
    guarani_northeast: "Guarani & Northeast",
    patagonian_southern: "Patagonian & Migrant",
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
  AR_BA: "Buenos Aires & Pampa",
  AR_COR: "Cordoba",
  AR_SFE: "Santa Fe & Litoral",
  AR_CUY: "Cuyo",
  AR_NOA: "Northwest",
  AR_NEA: "Northeast",
  AR_PAT: "Patagonia",
};

const historicalNames: readonly string[] = ["Banco de la Nacion Mercantil", "Banco del Plata"];
const modernNames: readonly string[] = ["Banco Pampa Federal", "Grupo Financiero Rio Plata"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "AR",
  command: "ESTADO MAYOR CONJUNTO DE LAS FFAA",
  strip: "◆ RESTRICTED",
  acc: "#38bdf8",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/f/ff/Coat_of_arms_of_Argentina.svg/330px-Coat_of_arms_of_Argentina.svg.png",
  alt: "Coat of Arms of Argentina",
};

export const AR_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "Argentina",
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
  addressNames: { national: "Apertura de Sesiones Ordinarias" },
  executiveSeal,
};
