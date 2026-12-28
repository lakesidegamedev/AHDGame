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
  glyph: "IN",
  serif: "mono",
  gov: "#d97706",
  govSoft: "#fbbf24",
  g0: "#2a1b08",
  g1: "#1d1205",
  g2: "#120b03",
};

const national: NationalIdentity = {
  glyph: "IN",
  serif: "mono",
  motif: "knot",
  name: "India National Corporation",
  native: "भारत राष्ट्रीय निगम",
  registry: "India · Union Asset Registry",
  ministry: "MINISTRY OF FINANCE · वित्त मंत्रालय",
  publicSeal: "PUBLIC · सार्वजनिक",
  hqCity: "New Delhi",
  palette: ["#2a1b08", "#1d1205", "#120b03"],
  accent: "#d97706",
  accentSoft: "#fbbf24",
  accentName: "Saffron gold",
};

const stats: StatsIdentity = {
  glyph: "MSPI",
  serif: "mono",
  office: "सांख्यिकी एवं कार्यक्रम कार्यान्वयन मंत्रालय",
  officeEn: "Ministry of Statistics and Programme Implementation",
  title: "राष्ट्रीय सांख्यिकी (National Statistics)",
  titleEn: "National Statistics",
  registry: "India · MoSPI National Accounts",
  seal: "MOSPI · IN",
  accent: {
    stat: "#d97706",
    statSoft: "#fbbf24",
    g0: "#2a1b08",
    g1: "#1d1205",
    g2: "#120b03",
  },
};

const treasuryText: Omit<TreasuryIdentity, "palette" | "accent" | "accentSoft"> = {
  glyph: "IN",
  serif: "mono",
  budgetTitle: "केन्द्रीय बजट",
  budgetTitleEn: "Union Budget",
  ministry: "MINISTRY OF FINANCE · वित्त मंत्रालय",
  publicSeal: "PUBLIC · सार्वजनिक",
  registry: "India · Department of Economic Affairs",
  native: "भारत · वित्त मंत्रालय",
  nativeEn: "India · Ministry of Finance",
};

const economyText: Omit<EconomyIdentity, "accent"> = {
  glyph: "EC",
  serif: "mono",
  title: "आर्थिक सर्वेक्षण",
  titleEn: "Economic Outlook",
  office: "MoSPI · National Statistical Office",
  officeEn: "MoSPI · National Statistical Office",
  registry: "India · National Accounts Registry",
};

const executiveText: IdentityText = {
  glyph: "PM",
  serif: "mono",
  registry: "India · Government of India",
  title: "प्रधानमंत्री कार्यालय",
  titleEn: "Prime Minister's Office",
};

const policyText: IdentityText = {
  glyph: "§",
  serif: "mono",
  registry: "Constitution of India · Union Law",
  title: "National Policy",
};

const executiveSurface: ExecutiveSurfaceConfig = {
  clock: {
    kind: "election",
    label: "Term Clock",
    countdownNoun: "next Lok Sabha election",
  },
  actLabels: {
    signed: "ASSENTED",
    vetoed: "RETURNED",
    onDesk: "AWAITING",
    order: "ORDINANCE",
    confirmed: "APPOINTED",
    nominated: "NOMINATED",
    acting: "ACTING",
  },
  deskKind: "orders",
  deskLabel: "Executive Orders",
  rosterTitle: "Union Council of Ministers",
  heroImage: "/api/images/hero/rashtrapati-bhavan",
  heroAlt: "Rashtrapati Bhavan, New Delhi",
};

const parliamentarySurface: ParliamentaryExecutiveSurface = {
  executiveTitle: "Prime Minister",
  memberLabel: "MP",
  headPlaque: {
    title: "Prime Minister",
    sealGlyph: "PM",
    vacancyNote:
      "The leader commanding the confidence of the Lok Sabha forms the Union government.",
  },
  deputyPlaque: {
    title: "Deputy Prime Minister",
    sealGlyph: "DPM",
    vacancyNote: "The Prime Minister may designate a senior cabinet minister as deputy.",
    cabinetPositionId: "minister_of_home_affairs",
  },
  oppositionPlaque: {
    title: "Leader of the Opposition",
    sealGlyph: "LO",
    vacancyNote: "The leader of the largest opposition party in the Lok Sabha.",
  },
  seatsPanel: {
    title: "Lok Sabha seats by party",
    emptyText: "No MPs elected yet.",
  },
  hero: {
    image: "/static/heroes/countries/in.webp",
    alt: "Flag of India",
    title: "Government of India",
    tagline: "Prime Minister's Office · Union Council of Ministers and the Lok Sabha",
    breadcrumbLast: "Prime Minister's Office",
  },
};

const regionCensusLabels: CensusLabelSet = {
  cardTitles: {
    ethnicity: "Regional Background",
    age: "Age Distribution",
    education: "Education (Highest)",
    income: "Household Income",
    urbanization: "Urbanization",
  },
  ethnicity: {
    indo_aryan: "Indo-Aryan",
    dravidian: "Dravidian",
    tibeto_burman: "Tibeto-Burman & Northeast",
    austroasiatic_other: "Adivasi & Other",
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
    urban: "Urban",
    suburban: "Semi-urban",
    rural: "Rural",
  },
};

const stateDisplayNames: Record<string, string> = {
  IN_NOR: "North India",
  IN_WES: "West India",
  IN_SOU: "South India",
  IN_EAS: "East India",
  IN_CEN: "Central India",
  IN_NE: "Northeast India",
};

const historicalNames: readonly string[] = ["Imperial Bank of India", "Bombay Commercial Trust"];
const modernNames: readonly string[] = ["Bharat National Bank", "Mumbai Capital Financial"];

const commandFlavor: CountryCommandFlavor = {
  glyph: "IN",
  command: "INDIAN ARMED FORCES HQ",
  strip: "◆ RESTRICTED",
  acc: "#f59e0b",
};

const executiveSeal: ExecutiveSeal = {
  src: "https://upload.wikimedia.org/wikipedia/commons/thumb/5/55/Emblem_of_India.svg/330px-Emblem_of_India.svg.png",
  alt: "State Emblem of India",
};

export const IN_IDENTITY: CountryIdentity = {
  commandFlavor,
  displayName: "India",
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
  addressNames: { national: "President's Address to Parliament" },
  executiveSeal,
};
