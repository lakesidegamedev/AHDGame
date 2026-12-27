import type { WikiSeedPage } from "../types";
import { usOverviewContent } from "@/lib/countries/us/wiki/overview";
import { ukOverviewContent } from "@/lib/countries/uk/wiki/overview";
import { deOverviewContent } from "@/lib/countries/de/wiki/deOverview";
import { jpOverviewContent } from "@/lib/countries/jp/wiki/overview";
import { ieOverviewContent } from "@/lib/countries/ie/wiki/ieOverview";
import { brOverviewContent } from "@/lib/countries/br/wiki/brOverview";
import { cnOverviewContent } from "@/lib/countries/cn/wiki/cnOverview";
import { ngOverviewContent } from "../content/ngOverview";
import { ruOverviewContent } from "@/lib/countries/ru/wiki/ruOverview";
import { ddOverviewContent } from "../content/ddOverview";
import { backgroundCountriesContent } from "../content/backgroundCountries";
import { caOverviewContent } from "@/lib/countries/ca/wiki/caOverview";

export const countriesPages: readonly WikiSeedPage[] = [
  {
    slug: "us-overview",
    title: "United States",
    description:
      "Federal presidential republic with 50 states and the District of Columbia, a bicameral Congress, and a directly elected President.",
    content: usOverviewContent,
    category: "countries",
    extraTags: ["us"],
    countryId: "US",
    featured: true,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 7,
  },
  {
    slug: "uk-overview",
    title: "United Kingdom",
    description:
      "Westminster parliamentary democracy across four nations: 650 Commons seats, confidence votes, and a Prime Minister.",
    content: ukOverviewContent,
    category: "countries",
    extraTags: ["uk", "westminster"],
    designDocUrl: "design/united-kingdom.html",
    countryId: "UK",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 8,
  },
  {
    slug: "ca-overview",
    title: "Canada",
    description:
      "Federal parliamentary monarchy with 13 provinces and territories, a 343-seat House of Commons, an appointed Senate, and Quebec's sovereignty question.",
    content: caOverviewContent,
    category: "countries",
    extraTags: ["ca", "westminster"],
    countryId: "CA",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 6,
  },
  {
    slug: "de-overview",
    title: "Germany",
    description:
      "Federal parliamentary republic with mixed-member proportional representation and coalition government across the Länder (11 in the 1953 preset, 16 modern).",
    content: deOverviewContent,
    category: "countries",
    extraTags: ["de", "bundestag"],
    countryId: "DE",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 7,
  },
  {
    slug: "jp-overview",
    title: "Japan",
    description:
      "Parliamentary constitutional monarchy with a bicameral elected Diet, snap elections, and the exclusive Cabinet Bills mechanic.",
    content: jpOverviewContent,
    category: "countries",
    extraTags: ["jp", "diet"],
    designDocUrl: "design/japan.html",
    countryId: "JP",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 9,
  },
  {
    slug: "ie-overview",
    title: "Ireland",
    description:
      "Parliamentary republic with Hare-quota multi-seat elections, a 160-seat Dáil, coalition government, and a ceremonial Uachtarán.",
    content: ieOverviewContent,
    category: "countries",
    extraTags: ["ie", "dail"],
    countryId: "IE",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 7,
  },
  {
    slug: "br-overview",
    title: "Brazil",
    description:
      "Federal presidential republic with open-list proportional representation, a bicameral National Congress of 513 deputies and 81 senators, and fragmented multi-party politics.",
    content: brOverviewContent,
    category: "countries",
    extraTags: ["br"],
    countryId: "BR",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 7,
  },
  {
    slug: "cn-overview",
    title: "China",
    description:
      "One-party state governed by the CCP, with a 2,980-seat National People's Congress, an internal-party confidence model, a ceremonial President auto-synced to the CCP chair, and a one-way regime-conversion path.",
    content: cnOverviewContent,
    category: "countries",
    extraTags: ["cn", "ccp"],
    designDocUrl: "design/china.html",
    countryId: "CN",
    featured: false,
    difficulty: "intermediate",
    contentType: "reference",
    estimatedReadTime: 9,
  },
  {
    slug: "ng-overview",
    title: "Nigeria",
    description:
      "Federal presidential republic with FPTP elections, a bicameral National Assembly of 109 senators and 360 representatives, six geopolitical zones, and a high-inflation monetary baseline.",
    content: ngOverviewContent,
    category: "countries",
    extraTags: ["ng"],
    countryId: "NG",
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 7,
  },
  {
    slug: "ru-overview",
    title: "Soviet Union",
    description:
      "One-party socialist union governed by the CPSU: a bill-active bicameral Supreme Soviet, 14 macro-regions, a Gosplan command economy, and permanent command of the Warsaw Pact. Playable in the 1953 and 1979 presets.",
    content: ruOverviewContent,
    category: "countries",
    extraTags: ["ru", "cpsu"],
    countryId: "RU",
    featured: false,
    difficulty: "intermediate",
    contentType: "reference",
    estimatedReadTime: 9,
  },
  {
    slug: "dd-overview",
    title: "East Germany",
    description:
      "SED-led one-party state with a 500-seat Volkskammer elected on the single National Front list, four approved bloc parties, six regions, a planned economy, and Warsaw Pact founding membership. Playable in the 1953 and 1979 presets.",
    content: ddOverviewContent,
    category: "countries",
    extraTags: ["dd", "sed"],
    countryId: "DD",
    featured: false,
    difficulty: "intermediate",
    contentType: "reference",
    estimatedReadTime: 8,
  },
  {
    slug: "background-countries",
    lastUpdated: "2026-11-10",
    title: "Background Countries",
    description:
      "The thirteen countries of a 2027 world that run as whole economies without regions or politicians: their page, briefs, debt, tariffs, sanctions, organization votes and trade.",
    content: backgroundCountriesContent,
    category: "countries",
    extraTags: ["2027", "background", "bonds", "currency"],
    featured: false,
    difficulty: "beginner",
    contentType: "reference",
    estimatedReadTime: 5,
  },
];
