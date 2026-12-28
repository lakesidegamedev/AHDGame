import { ROSTER_BY_KEY, type AlignmentCountryKey } from "@/lib/constants/alignmentRoster";
import { WORLD_COUNTRY_ISO_TO_ID } from "@/lib/worldCountryRegistry";
import type { MapBlocStyle } from "@/app/world/worldBlocs";
import type {
  GoverningStyleId,
  GoverningStyleMapData,
  PostureMapData,
  PostureTier,
} from "@/lib/world/worldOverlayModes";

export const POSTURE_ORDER: readonly PostureTier[] = [
  "peaceful",
  "neutral",
  "assertive",
  "aggressive",
];

export const POSTURE_PALETTE: Record<PostureTier, MapBlocStyle> = {
  peaceful: {
    label: "Peaceful",
    fill: "rgba(20, 184, 166, 0.78)",
    stroke: "rgba(153, 246, 228, 0.55)",
  },
  neutral: {
    label: "Neutral",
    fill: "rgba(100, 116, 139, 0.72)",
    stroke: "rgba(203, 213, 225, 0.50)",
  },
  assertive: {
    label: "Assertive",
    fill: "rgba(245, 158, 11, 0.78)",
    stroke: "rgba(253, 230, 138, 0.55)",
  },
  aggressive: {
    label: "Aggressive",
    fill: "rgba(220, 38, 38, 0.80)",
    stroke: "rgba(254, 202, 202, 0.55)",
  },
};

export const GOVERNING_STYLE_ORDER: readonly GoverningStyleId[] = [
  "parliamentary",
  "presidential",
  "semiPresidential",
  "hybrid",
  "oneParty",
  "authoritarian",
  "absoluteMonarchy",
  "theocracy",
];

export const GOVERNING_STYLE_PALETTE: Record<GoverningStyleId, MapBlocStyle> = {
  parliamentary: {
    label: "Parliamentary",
    fill: "rgba(59, 130, 246, 0.78)",
    stroke: "rgba(191, 219, 254, 0.55)",
  },
  presidential: {
    label: "Presidential",
    fill: "rgba(14, 165, 233, 0.78)",
    stroke: "rgba(186, 230, 253, 0.55)",
  },
  semiPresidential: {
    label: "Semi-Presidential",
    fill: "rgba(99, 102, 241, 0.78)",
    stroke: "rgba(199, 210, 254, 0.55)",
  },
  hybrid: {
    label: "Hybrid / Transitional",
    fill: "rgba(217, 189, 107, 0.74)",
    stroke: "rgba(240, 224, 176, 0.50)",
  },
  oneParty: {
    label: "One-Party State",
    fill: "rgba(220, 38, 38, 0.76)",
    stroke: "rgba(254, 202, 202, 0.50)",
  },
  authoritarian: {
    label: "Authoritarian",
    fill: "rgba(153, 27, 27, 0.80)",
    stroke: "rgba(252, 165, 165, 0.50)",
  },
  absoluteMonarchy: {
    label: "Absolute Monarchy",
    fill: "rgba(168, 85, 247, 0.78)",
    stroke: "rgba(233, 213, 255, 0.55)",
  },
  theocracy: {
    label: "Theocracy",
    fill: "rgba(234, 88, 12, 0.78)",
    stroke: "rgba(254, 215, 170, 0.55)",
  },
};

function buildIsoIndexByCountryId(): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [iso, countryId] of Object.entries(WORLD_COUNTRY_ISO_TO_ID)) {
    const list = index.get(countryId) ?? [];
    list.push(iso);
    index.set(countryId, list);
  }
  return index;
}

const ISO_BY_COUNTRY_ID = buildIsoIndexByCountryId();

function registerCountryKeys<T>(lookup: Map<string, T>, countryId: string, value: T): void {
  lookup.set(`bi:${countryId}`, value);
  for (const iso of ROSTER_BY_KEY[countryId as AlignmentCountryKey]?.iso ?? []) {
    lookup.set(iso, value);
  }
  for (const iso of ISO_BY_COUNTRY_ID.get(countryId) ?? []) {
    lookup.set(iso, value);
  }
}

export function buildPostureLookup(data: PostureMapData | undefined): Map<string, PostureTier> {
  const lookup = new Map<string, PostureTier>();
  if (!data) return lookup;
  for (const [countryId, entry] of Object.entries(data.byCountry)) {
    registerCountryKeys(lookup, countryId, entry.tier);
  }
  return lookup;
}

export function buildGoverningStyleLookup(
  data: GoverningStyleMapData | undefined
): Map<string, GoverningStyleId> {
  const lookup = new Map<string, GoverningStyleId>();
  if (!data) return lookup;
  for (const [countryId, entry] of Object.entries(data.byCountry)) {
    registerCountryKeys(lookup, countryId, entry.style);
  }
  return lookup;
}
