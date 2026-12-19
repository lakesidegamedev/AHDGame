/**
 * Regions that carry a separation mood and may hold an independence or
 * reunification referendum. Request, decision, drift and office surfaces ask
 * this registry instead of naming a country, so a new region is one entry.
 */
import type { CountryId } from "@/lib/constants/countriesCore";

export type SovereigntyReferendumKind = "independence" | "reunification";

export interface SovereigntyRegion {
  readonly countryId: CountryId;
  readonly regionId: string;
  readonly kind: SovereigntyReferendumKind;
  /** The country a reunifying region joins; null for independence. */
  readonly targetCountryId: CountryId | null;
  /** The latent country an independent region becomes; null until one is built. */
  readonly successorCountryId: CountryId | null;
  /** Who asks for the referendum, as written in wire copy. */
  readonly executiveTitle: string;
  /** How copy names the national government the region would leave. */
  readonly nationalGovernmentName: string;
  /** The parent country as written mid-sentence ("the United Kingdom"). */
  readonly parentName: string;
  readonly nationalAdjective: string;
  /** Who decides whether the referendum goes ahead: "Prime Minister" or "President". */
  readonly decisionMakerTitle: string;
  /** The parent legislature that votes on consent, mid-sentence ("the House of Commons"). */
  readonly consentBodyName: string;
  /** Who sponsors the parent legislature's consent bill. */
  readonly consentSponsor: string;
  /**
   * Party slugs the region's mood moves votes between at elections: toward
   * the separatist parties and away from their main unionist rivals.
   */
  readonly electionParties: {
    readonly separatist: readonly string[];
    readonly rivals: readonly string[];
  };
  /**
   * Whether a passed referendum can be carried out. A region whose successor
   * country is not built yet keeps its mood but cannot open a referendum, so
   * nothing can pass into a country that does not exist.
   */
  readonly actuates: boolean;
  /**
   * How the office surfaces name the region's mood and policy: "sovereignty"
   * (a Sovereignty tab and desire) or the UK's "devolution".
   */
  readonly wording: "sovereignty" | "devolution";
  /**
   * Seats the parent's upper chamber loses when the region leaves, for a
   * parent whose upper chamber is not apportioned by region (the US Senate
   * seats two senators per state). Absent when the chamber follows its regions.
   */
  readonly parentUpperChamberSeats?: number;
  /**
   * States that leave together when `regionId` is a bloc id rather than a
   * state. One referendum, one pooled result; the member states keep their ids
   * and move to the successor country.
   */
  readonly memberRegionIds?: readonly string[];
  /** How copy names a bloc, where no single region name exists. */
  readonly displayName?: string;
}

export const SOVEREIGNTY_REGIONS: readonly SovereigntyRegion[] = [
  {
    countryId: "UK",
    regionId: "SCO",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "SCO",
    executiveTitle: "First Minister",
    nationalGovernmentName: "Westminster",
    parentName: "the United Kingdom",
    nationalAdjective: "UK",
    decisionMakerTitle: "Prime Minister",
    consentBodyName: "the House of Commons",
    consentSponsor: "His Majesty's Government",
    electionParties: { separatist: ["uk_snp"], rivals: ["uk_conservative"] },
    actuates: true,
    wording: "devolution",
  },
  {
    countryId: "UK",
    regionId: "WAL",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "WAL",
    executiveTitle: "First Minister",
    nationalGovernmentName: "Westminster",
    parentName: "the United Kingdom",
    nationalAdjective: "UK",
    decisionMakerTitle: "Prime Minister",
    consentBodyName: "the House of Commons",
    consentSponsor: "His Majesty's Government",
    electionParties: { separatist: ["uk_plaid"], rivals: ["uk_conservative"] },
    actuates: true,
    wording: "devolution",
  },
  {
    countryId: "UK",
    regionId: "NIR",
    kind: "reunification",
    targetCountryId: "IE",
    successorCountryId: null,
    executiveTitle: "First Minister",
    nationalGovernmentName: "Westminster",
    parentName: "the United Kingdom",
    nationalAdjective: "UK",
    decisionMakerTitle: "Prime Minister",
    consentBodyName: "the House of Commons",
    consentSponsor: "His Majesty's Government",
    electionParties: { separatist: ["uk_sf"], rivals: ["uk_dup", "uk_uup"] },
    actuates: true,
    wording: "devolution",
  },
  {
    countryId: "CA",
    regionId: "CA_QC",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "QC",
    executiveTitle: "Premier",
    nationalGovernmentName: "Ottawa",
    parentName: "Canada",
    nationalAdjective: "Canadian",
    decisionMakerTitle: "Prime Minister",
    consentBodyName: "the House of Commons",
    consentSponsor: "Government of Canada",
    electionParties: {
      separatist: ["ca_laurentian"],
      rivals: ["ca_federal_unity", "ca_national_prosperity"],
    },
    actuates: true,
    wording: "sovereignty",
  },
  {
    countryId: "CA",
    regionId: "CA_AB",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "AB",
    executiveTitle: "Premier",
    nationalGovernmentName: "Ottawa",
    parentName: "Canada",
    nationalAdjective: "Canadian",
    decisionMakerTitle: "Prime Minister",
    consentBodyName: "the House of Commons",
    consentSponsor: "Government of Canada",
    electionParties: {
      separatist: ["ca_alberta_sovereignty"],
      rivals: ["ca_federal_unity", "ca_national_prosperity"],
    },
    actuates: true,
    wording: "sovereignty",
  },
  {
    countryId: "US",
    regionId: "TX",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "RTX",
    executiveTitle: "Governor",
    nationalGovernmentName: "Washington",
    parentName: "the United States",
    nationalAdjective: "U.S.",
    decisionMakerTitle: "President",
    consentBodyName: "Congress",
    consentSponsor: "The Administration",
    electionParties: {
      separatist: ["us_lone_star"],
      rivals: ["us_republican", "us_democratic"],
    },
    actuates: true,
    wording: "sovereignty",
    displayName: "Texas",
    parentUpperChamberSeats: 2,
  },
  {
    countryId: "US",
    regionId: "CA",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "RCA",
    executiveTitle: "Governor",
    nationalGovernmentName: "Washington",
    parentName: "the United States",
    nationalAdjective: "U.S.",
    decisionMakerTitle: "President",
    consentBodyName: "Congress",
    consentSponsor: "The Administration",
    electionParties: {
      separatist: ["us_bear_flag"],
      rivals: ["us_republican", "us_democratic"],
    },
    actuates: true,
    wording: "sovereignty",
    displayName: "California",
    parentUpperChamberSeats: 2,
  },
  {
    countryId: "US",
    regionId: "NE_BLOC",
    kind: "independence",
    targetCountryId: null,
    successorCountryId: "NEN",
    executiveTitle: "Governor",
    nationalGovernmentName: "Washington",
    parentName: "the United States",
    nationalAdjective: "U.S.",
    decisionMakerTitle: "President",
    consentBodyName: "Congress",
    consentSponsor: "The Administration",
    electionParties: {
      separatist: ["us_new_england"],
      rivals: ["us_republican", "us_democratic"],
    },
    actuates: true,
    wording: "sovereignty",
    parentUpperChamberSeats: 12,
    memberRegionIds: ["ME", "NH", "VT", "MA", "RI", "CT"],
    displayName: "New England",
  },
];

/** A bloc id and each of its member states all resolve to the bloc's entry. */
/** Bids a country can hold (independence or reunification), in registry order; a bloc appears once. */
export function sovereigntyBidEntries(countryId: string): SovereigntyRegion[] {
  return SOVEREIGNTY_REGIONS.filter((entry) => entry.countryId === countryId);
}

const BY_REGION = new Map<string, SovereigntyRegion>(
  SOVEREIGNTY_REGIONS.flatMap((entry) => [
    [entry.regionId, entry] as const,
    ...(entry.memberRegionIds ?? []).map((member) => [member, entry] as const),
  ])
);

/** The registry entry for a region, matched case-insensitively. */
export function sovereigntyRegion(regionId: string): SovereigntyRegion | null {
  return BY_REGION.get(regionId.toUpperCase()) ?? null;
}

/** The entry only when the region belongs to the given country. */
export function sovereigntyRegionIn(countryId: string, regionId: string): SovereigntyRegion | null {
  const entry = sovereigntyRegion(regionId);
  return entry?.countryId === countryId ? entry : null;
}

export function isSovereigntyRegion(regionId: string): boolean {
  return BY_REGION.has(regionId.toUpperCase());
}

/** True when the region's office names its mood as sovereignty rather than devolution. */
export function usesSovereigntyWording(regionId: string): boolean {
  return sovereigntyRegion(regionId)?.wording === "sovereignty";
}

/** The state ids an entry covers: its members for a bloc, else its own region. */
export function entryRegionIds(entry: SovereigntyRegion): readonly string[] {
  return entry.memberRegionIds ?? [entry.regionId];
}

/** True when the entry is a bloc of several states rather than one region. */
export function isSovereigntyBloc(entry: SovereigntyRegion): boolean {
  return (entry.memberRegionIds?.length ?? 0) > 1;
}

/**
 * The state ids a region or bloc id stands for. A single region is a bloc of
 * one, so callers iterate the same way for both.
 */
export function sovereigntyMemberRegionIds(regionId: string): string[] {
  const entry = sovereigntyRegion(regionId);
  return entry ? [...entryRegionIds(entry)] : [regionId.toUpperCase()];
}

/** The id a referendum for this region is filed under (the bloc id for a member state). */
export function sovereigntyReferendumKey(regionId: string): string {
  return sovereigntyRegion(regionId)?.regionId ?? regionId.toUpperCase();
}

/** A region's name in event copy: the bloc name, else the id itself. */
export function sovereigntyRegionLabel(regionId: string): string {
  const entry = sovereigntyRegion(regionId);
  return entry?.displayName ?? regionId;
}

/** State ids for one country, in registry order, with each bloc expanded to its members. */
export function sovereigntyRegionIds(countryId: string): string[] {
  return SOVEREIGNTY_REGIONS.filter((entry) => entry.countryId === countryId).flatMap((entry) => [
    ...entryRegionIds(entry),
  ]);
}

/** Countries with at least one sovereignty region, in registry order. */
export function sovereigntyCountryIds(): CountryId[] {
  return [...new Set(SOVEREIGNTY_REGIONS.map((entry) => entry.countryId))];
}

/** True when the country hosts the referendum process at all. */
export function hostsSovereigntyReferendums(countryId: string | null | undefined): boolean {
  return SOVEREIGNTY_REGIONS.some((entry) => entry.countryId === countryId);
}

/** Copy for a region's independence: its successor name and its parent's. */
export function independenceCopy(
  regionId: string,
  successorName: (countryId: string) => string | undefined
): {
  region: string;
  parent: string;
  national: string;
  sponsor: string;
  decisionMaker: string;
  body: string;
} {
  const entry = sovereigntyRegion(regionId);
  const successor = entry?.successorCountryId ?? regionId;
  return {
    region: successorName(successor) ?? regionId,
    parent: entry?.parentName ?? "the United Kingdom",
    national: entry?.nationalGovernmentName ?? "Westminster",
    sponsor: entry?.consentSponsor ?? "His Majesty's Government",
    decisionMaker: entry?.decisionMakerTitle ?? "Prime Minister",
    body: entry?.consentBodyName ?? "the House of Commons",
  };
}

/** Names for the two governments in a region's devolution copy. */
export function getSovereigntyGovernmentNames(stateId: string): {
  regional: string;
  national: string;
  decisionMaker: string;
} {
  const region = sovereigntyRegion(stateId);
  return {
    regional: region?.executiveTitle ?? "First Minister",
    national: region?.nationalGovernmentName ?? "Westminster",
    decisionMaker: region?.decisionMakerTitle ?? "Prime Minister",
  };
}

/** The registry entry whose independence produces the given successor country. */
export function sovereigntyRegionForSuccessor(successorId: string): SovereigntyRegion | null {
  return SOVEREIGNTY_REGIONS.find((entry) => entry.successorCountryId === successorId) ?? null;
}

/** Title of whoever decides a region's referendum request, as written in copy. */
export function referendumDecisionMakerTitle(regionId: string): string {
  return sovereigntyRegion(regionId)?.decisionMakerTitle ?? "Prime Minister";
}

/** The decision maker's title for a country's referendums. */
export function decisionMakerTitleForCountry(countryId: string): string {
  return (
    SOVEREIGNTY_REGIONS.find((entry) => entry.countryId === countryId)?.decisionMakerTitle ??
    "Prime Minister"
  );
}
