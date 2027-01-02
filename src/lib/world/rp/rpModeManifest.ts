/**
 * Static manifest for enableable RP mode (20 active nations, 28 macro-regions).
 * Client-safe leaf module: type-only imports, zero runtime value imports.
 */
import type { CountryId } from "@/lib/constants/countriesCoreTables";

export type RegionMode = "full" | "rp";

export const RP_PRESET_ID = "2027-default";

export const RP_ACTIVE_COUNTRIES = [
  "US",
  "CN",
  "RU",
  "UK",
  "DE",
  "JP",
  "FR",
  "BR",
  "IN",
  "AU",
  "UKR",
  "KR",
  "TW",
  "SA",
  "IR",
  "TR",
  "IT",
  "NG",
  "MX",
  "ZA",
] as const;

export type RpActiveCountryId = (typeof RP_ACTIVE_COUNTRIES)[number];

export const RP_DEMOTED_TO_BACKGROUND = ["CA", "PL", "SE"] as const;

export type RpDemotedCountryId = (typeof RP_DEMOTED_TO_BACKGROUND)[number];

/**
 * Upper chambers, sub-national executives, and sub-national legislatures
 * suppressed across EVERY country in RP mode (national executive + primary
 * legislature only). Shared by seat seeding, election spawning, and routing.
 */
export const RP_SUPPRESSED_SECONDARY_OFFICES = [
  "senate",
  "senat",
  "senato",
  "sangiin",
  "rajyaSabha",
  "mxSenate",
  "auSenate",
  "arSenate",
  "federationCouncilMember",
  "governor",
  "stateSenate",
  "regionalCouncil",
  "landtag",
  "ministerPresident",
  "peoplesCongress",
  "localCouncil",
] as const;

export interface RpMacroRegionDef {
  readonly id: string;
  readonly name: string;
  readonly countryId: string;
  /** Explicit source state/region IDs, or "*" to fold every source region of this country. */
  readonly members: readonly string[] | "*";
  readonly isCapital: boolean;
}

const SINGLE_REGION_NATIONS: readonly {
  readonly countryId: string;
  readonly name: string;
}[] = [
  { countryId: "UK", name: "United Kingdom" },
  { countryId: "DE", name: "Germany" },
  { countryId: "JP", name: "Japan" },
  { countryId: "FR", name: "France" },
  { countryId: "BR", name: "Brazil" },
  { countryId: "IN", name: "India" },
  { countryId: "AU", name: "Australia" },
  { countryId: "UKR", name: "Ukraine" },
  { countryId: "KR", name: "South Korea" },
  { countryId: "TW", name: "Taiwan" },
  { countryId: "SA", name: "Saudi Arabia" },
  { countryId: "IR", name: "Iran" },
  { countryId: "TR", name: "Turkey" },
  { countryId: "IT", name: "Italy" },
  { countryId: "NG", name: "Nigeria" },
  { countryId: "MX", name: "Mexico" },
  { countryId: "ZA", name: "South Africa" },
];

const SINGLE_REGION_ENTRIES: Readonly<Record<string, readonly RpMacroRegionDef[]>> =
  Object.fromEntries(
    SINGLE_REGION_NATIONS.map(({ countryId, name }) => [
      countryId,
      [
        {
          id: `${countryId}_ALL`,
          name,
          countryId,
          members: "*",
          isCapital: true,
        },
      ] as const,
    ])
  );

export const RP_MACRO_REGIONS: Readonly<Record<string, readonly RpMacroRegionDef[]>> = {
  US: [
    {
      id: "US_NE",
      name: "Northeast",
      countryId: "US",
      members: ["ME", "NH", "VT", "MA", "RI", "CT", "NY", "NJ", "PA", "DE", "MD", "DC"],
      isCapital: true,
    },
    {
      id: "US_MW",
      name: "Midwest",
      countryId: "US",
      members: ["OH", "MI", "IN", "IL", "WI", "MN", "IA", "MO", "ND", "SD", "NE", "KS"],
      isCapital: false,
    },
    {
      id: "US_S",
      name: "South",
      countryId: "US",
      members: ["VA", "WV", "NC", "SC", "GA", "FL", "KY", "TN", "AL", "MS", "AR", "LA", "OK", "TX"],
      isCapital: false,
    },
    {
      id: "US_W",
      name: "West",
      countryId: "US",
      members: ["MT", "ID", "WY", "CO", "NM", "AZ", "UT", "NV", "WA", "OR", "CA", "AK", "HI"],
      isCapital: false,
    },
  ],
  CN: [
    {
      id: "CN_NOR",
      name: "North China",
      countryId: "CN",
      members: ["DB", "HB"],
      isCapital: true,
    },
    {
      id: "CN_EAS",
      name: "East China",
      countryId: "CN",
      members: ["HD"],
      isCapital: false,
    },
    {
      id: "CN_SOU",
      name: "South China",
      countryId: "CN",
      members: ["HZ", "HN"],
      isCapital: false,
    },
    {
      id: "CN_WES",
      name: "West China",
      countryId: "CN",
      members: ["XN", "XB"],
      isCapital: false,
    },
  ],
  RU: [
    {
      id: "RU_EUR",
      name: "European Russia",
      countryId: "RU",
      members: ["CEN", "NWR", "NOR", "CBE"],
      isCapital: true,
    },
    {
      id: "RU_VOL",
      name: "Volga & Urals",
      countryId: "RU",
      members: ["VOL", "NCA", "URA"],
      isCapital: false,
    },
    {
      id: "RU_SIB",
      name: "Siberia & Far East",
      countryId: "RU",
      members: ["WSB", "ESB", "FEA"],
      isCapital: false,
    },
  ],
  ...SINGLE_REGION_ENTRIES,
};

export const RP_CAPITAL_STATES: Readonly<Record<string, string>> = {
  US: "US_NE",
  CN: "CN_NOR",
  RU: "RU_EUR",
  UK: "UK_ALL",
  DE: "DE_ALL",
  JP: "JP_ALL",
  FR: "FR_ALL",
  BR: "BR_ALL",
  IN: "IN_ALL",
  AU: "AU_ALL",
  UKR: "UKR_ALL",
  KR: "KR_ALL",
  TW: "TW_ALL",
  SA: "SA_ALL",
  IR: "IR_ALL",
  TR: "TR_ALL",
  IT: "IT_ALL",
  NG: "NG_ALL",
  MX: "MX_ALL",
  ZA: "ZA_ALL",
};

const SINGLE_REGION_ADJACENCY: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  SINGLE_REGION_NATIONS.map(({ countryId }) => [`${countryId}_ALL`, [] as const])
);

export const RP_ADJACENCY_MAP: Readonly<Record<string, readonly string[]>> = {
  US_NE: ["US_MW", "US_S"],
  US_MW: ["US_NE", "US_S", "US_W"],
  US_S: ["US_NE", "US_MW", "US_W"],
  US_W: ["US_MW", "US_S"],
  CN_NOR: ["CN_EAS", "CN_SOU", "CN_WES"],
  CN_EAS: ["CN_NOR", "CN_SOU"],
  CN_SOU: ["CN_NOR", "CN_EAS", "CN_WES"],
  CN_WES: ["CN_NOR", "CN_SOU"],
  RU_EUR: ["RU_VOL"],
  RU_VOL: ["RU_EUR", "RU_SIB"],
  RU_SIB: ["RU_VOL"],
  ...SINGLE_REGION_ADJACENCY,
};

const RP_ACTIVE_SET: ReadonlySet<string> = new Set(RP_ACTIVE_COUNTRIES);
const RP_DEMOTED_SET: ReadonlySet<string> = new Set(RP_DEMOTED_TO_BACKGROUND);
const RP_REGION_ID_SET: ReadonlySet<string> = new Set(
  Object.values(RP_MACRO_REGIONS).flatMap((regions) => regions.map((region) => region.id))
);

/** True when a world explicitly runs in RP macro-region mode. */
export function isRpMode(mode: RegionMode | string | null | undefined): mode is "rp" {
  return mode === "rp";
}

/** True when a country remains a full active nation in RP mode. */
export function isRpActiveCountry(id: CountryId | string | null | undefined): boolean {
  return typeof id === "string" && RP_ACTIVE_SET.has(id);
}

/** True when a country is demoted from full simulation to background economy in RP mode. */
export function isRpDemotedCountry(id: CountryId | string | null | undefined): boolean {
  return typeof id === "string" && RP_DEMOTED_SET.has(id);
}

/** True when a country runs as a background economy in the given preset and region mode. */
export function isRpBackgroundCountry(
  preset: string | null | undefined,
  id: CountryId | string | null | undefined,
  mode: RegionMode | string | null | undefined
): boolean {
  if (!isRpMode(mode) || preset !== RP_PRESET_ID || typeof id !== "string") return false;
  return isRpDemotedCountry(id) || !isRpActiveCountry(id);
}

/** True when an ID is one of the 28 authored RP macro-region IDs. */
export function isRpRegionId(id: string | null | undefined): boolean {
  return typeof id === "string" && RP_REGION_ID_SET.has(id);
}

/** True when a state ID is the sole `*_ALL` macro-region wrapping an entire RP country. */
export function isSingleRegionRpRegionId(
  countryId: string | null | undefined,
  stateId: string | null | undefined
): boolean {
  if (typeof countryId !== "string" || typeof stateId !== "string") return false;
  if (!stateId.endsWith("_ALL")) return false;
  const upper = countryId.toUpperCase();
  const regions = RP_MACRO_REGIONS[upper];
  return Boolean(regions && regions.length === 1 && stateId === `${upper}_ALL`);
}

/** Return the ordered RP macro-region definitions for a country, or empty when not active. */
export function rpRegionsForCountry(
  id: CountryId | string | null | undefined
): readonly RpMacroRegionDef[] {
  if (typeof id !== "string") return [];
  return RP_MACRO_REGIONS[id] ?? [];
}

/** Resolve the RP macro-region ID that owns a given source state/region ID. */
export function rpRegionIdForSource(countryId: string, sourceStateId: string): string | null {
  const regions = RP_MACRO_REGIONS[countryId];
  if (!regions) return null;
  if (isRpRegionId(sourceStateId) && regions.some((region) => region.id === sourceStateId)) {
    return sourceStateId;
  }
  for (const region of regions) {
    if (region.members !== "*" && region.members.includes(sourceStateId)) {
      return region.id;
    }
  }
  for (const region of regions) {
    if (region.members === "*") return region.id;
  }
  return null;
}
