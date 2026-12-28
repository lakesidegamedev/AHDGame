import {
  type CountryId,
  type ElectionMethod,
  type ElectionPosition,
} from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

/**
 * Canonical electionType → position map. Snap variants share their base type's
 * position. Single source of truth for "which configurable slot does this
 * election type fill". Keep in sync with ELECTION_TYPE_LABEL_MAP coverage
 * (asserted by electionMethod.test.ts position-coverage test).
 */
export const POSITION_BY_ELECTION_TYPE: Readonly<Record<string, ElectionPosition>> = {
  // lower chambers
  holyrood: "lowerChamber",
  snap_holyrood: "lowerChamber",
  senedd: "lowerChamber",
  snap_senedd: "lowerChamber",
  qcAssembly: "lowerChamber",
  abAssembly: "lowerChamber",
  rtxAssembly: "lowerChamber",
  nenAssembly: "lowerChamber",
  rcaAssembly: "lowerChamber",
  snap_qcAssembly: "lowerChamber",
  snap_abAssembly: "lowerChamber",
  snap_rtxAssembly: "lowerChamber",
  snap_nenAssembly: "lowerChamber",
  snap_rcaAssembly: "lowerChamber",
  house: "lowerChamber",
  commons: "lowerChamber",
  snap_commons: "lowerChamber",
  special_commons: "lowerChamber", // Commons by-election — same seat as `commons`
  bundestag: "lowerChamber",
  snap_bundestag: "lowerChamber",
  shugiin: "lowerChamber",
  snap_shugiin: "lowerChamber",
  npcDelegate: "lowerChamber",
  supremeSovietDeputy: "lowerChamber",
  // RU 1991 Soviet Congress of People's Deputies.
  unionCongressDeputy: "lowerChamber",
  // Union-republic Supreme Soviets (UKR/BLR/BAL): same slot as the RU chambers.
  supremeSoviet: "lowerChamber",
  volkskammerDeputy: "lowerChamber",
  // Eastern bloc Tier-1 unicameral assemblies (DD pattern).
  sejm: "lowerChamber",
  chamberOfThePeople: "lowerChamber",
  chamberOfNations: "upperChamber",
  nationalAssembly: "lowerChamber",
  grandNationalAssembly: "lowerChamber",
  chamberOfDeputies: "lowerChamber",
  federalAssembly: "lowerChamber",
  dail: "lowerChamber",
  // Beta-country parliamentary lower chambers (FR/IT/ES/SE/TR): resolve with
  // the country's configured lowerChamber method (pr_hareQuota for all five).
  assembleeNationale: "lowerChamber",
  cameraDeputati: "lowerChamber",
  congresoDiputados: "lowerChamber",
  riksdag: "lowerChamber",
  caCommons: "lowerChamber",
  snap_caCommons: "lowerChamber",
  special_caCommons: "lowerChamber",
  milletMeclisi: "lowerChamber",
  nationalrat: "lowerChamber",
  eduskunta: "lowerChamber",
  vouli: "lowerChamber",
  // BR Chamber of Deputies.
  chamber: "lowerChamber",
  dumaDeputy: "lowerChamber",
  radaDeputy: "lowerChamber",
  mxDeputies: "lowerChamber",
  zaNationalAssembly: "lowerChamber",
  arDeputies: "lowerChamber",
  lokSabha: "lowerChamber",
  auHouse: "lowerChamber",
  krNationalAssembly: "lowerChamber",
  legislativeYuan: "lowerChamber",
  majlisAlShura: "lowerChamber",
  irMajlis: "lowerChamber",
  // upper chambers
  senate: "upperChamber",
  senat: "upperChamber",
  sangiin: "upperChamber",
  seanad: "upperChamber",
  senato: "upperChamber",
  senado: "upperChamber",
  nationalitiesDeputy: "upperChamber",
  mxSenate: "upperChamber",
  arSenate: "upperChamber",
  rajyaSabha: "upperChamber",
  auSenate: "upperChamber",
  // sub-national chambers
  stateSenate: "subNationalChamber",
  regionalCouncil: "subNationalChamber",
  landtag: "subNationalChamber",
  provincialLegislature: "subNationalChamber",
  landAssembly: "subNationalChamber",
  peoplesCongress: "subNationalChamber",
  republicSupremeSoviet: "subNationalChamber",
  localCouncil: "subNationalChamber",
  // sub-national executives
  governor: "subNationalExecutive",
  special_governor: "subNationalExecutive", // governor by-election — same seat as `governor`
  ministerPresident: "subNationalExecutive",
  // national executives
  primeMinister: "headOfGovernment",
  chancellor: "headOfGovernment", // DE Bundeskanzler — selected via parliamentary formation
  president: "headOfState",
  uachtaran: "headOfState",
  special_president: "headOfState", // presidential vacancy fill, same seat as `president`
};

export function positionForElectionType(electionType: string): ElectionPosition | undefined {
  return POSITION_BY_ELECTION_TYPE[electionType];
}

/** Methods that allocate multiple seats across a multi-member constituency. */
export function isMultiSeatMethod(m: ElectionMethod): boolean {
  return (
    m === "pr_dhondt" ||
    m === "pr_hareQuota" ||
    m === "pr_sainteLague" ||
    m === "ams" ||
    m === "sntv"
  );
}

/** Methods that carry a separate party-list tier NOT captured by region
 *  `houseDistricts` (AMS only — the list seats live outside constituencies). */
export function isListTierMethod(m: ElectionMethod | undefined): boolean {
  return m === "ams";
}

/**
 * The configured election method for a (country, electionType). Returns the
 * preset config when supplied, or the base country config when omitted.
 * A future in-game layer can consult per-game state. Returns undefined when the country
 * does not configure that position (caller decides the fallback).
 *
 * `countryId` is intentionally widened to accept `null | undefined`: legacy US
 * election documents predate the `countryId` field and carry it as undefined at
 * runtime (see the `election.countryId ?? "US"` fallbacks in generalResolution).
 * The resolver's method-dispatch intercepts call this for EVERY election before
 * those fallbacks, so an undefined here must return undefined (intercept skips)
 * rather than throwing on `getCountryClientConfig(undefined).electionSystems`.
 */
export function getElectionMethod(
  countryId: CountryId | null | undefined,
  electionType: string,
  preset?: string,
  cycle?: number
): ElectionMethod | undefined {
  if (!countryId) return undefined;
  const position = positionForElectionType(electionType);
  if (!position) return undefined;
  // Both post-communist Romanian eras use regional proportional elections for
  // these chamber keys. The Cold War chamber has a different key, so this
  // country/type route is safe for callers that lack a preset argument.
  if (
    countryHasFeature("roElections", countryId) &&
    (electionType === "chamberOfDeputies" || electionType === "senat")
  ) {
    return "pr_hareQuota";
  }
  if (
    countryHasFeature("bgElections", countryId) &&
    preset === "1991-default" &&
    electionType === "nationalAssembly" &&
    cycle != null &&
    cycle >= 1
  )
    return "pr_dhondt";
  return getCountryClientConfig(countryId, preset).electionSystems[position];
}
