/**
 * Shared election-type label utilities.
 *
 * Centralises all "election type → display string" mappings so they don't
 * drift across the server-side lib/ modules and the API routes.
 *
 * Import `formatElectionTypeLabel` from here rather than duplicating the map.
 * The same map is exported as a plain Record for callers that need to do a
 * direct lookup without a function call overhead.
 */

import type { CountryId } from "@/lib/constants/countries";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { SPECIAL_COMMONS_TYPES } from "@/lib/elections/rules/commonsByElectionChambers";

/** Human-readable label for each election type. Fallback to the raw string. */
export const ELECTION_TYPE_LABEL_MAP: Record<string, string> = {
  // US offices
  senate: "Senate",
  house: "House",
  stateSenate: "State Senate",
  governor: "Governor",
  special_governor: "Governor By-Election",
  special_president: "Special Presidential Election",
  president: "President",
  // UK offices
  commons: "Parliamentary",
  snap_commons: "Snap Commons",
  special_commons: "Commons By-Election",
  primeMinister: "Prime Minister",
  regionalCouncil: "Regional Council",
  holyrood: "Scottish Parliament",
  snap_holyrood: "Snap Scottish Parliament",
  senedd: "Senedd",
  snap_senedd: "Snap Senedd",
  qcAssembly: "National Assembly",
  abAssembly: "Legislative Assembly",
  rtxAssembly: "Legislative Assembly",
  nenAssembly: "Legislative Assembly",
  rcaAssembly: "Legislative Assembly",
  snap_qcAssembly: "Snap National Assembly",
  snap_abAssembly: "Snap Legislative Assembly",
  snap_rtxAssembly: "Snap Legislative Assembly",
  snap_nenAssembly: "Snap Legislative Assembly",
  snap_rcaAssembly: "Snap Legislative Assembly",
  // DE offices
  bundestag: "Bundestag",
  snap_bundestag: "Snap Bundestag",
  landtag: "Landtag",
  ministerPresident: "Minister-President",
  chancellor: "Chancellor",
  // JP offices
  shugiin: "Shūgiin",
  sangiin: "Sangiin",
  snap_shugiin: "Snap Shūgiin",
  // CN offices
  npcDelegate: "NPC Delegate",
  peoplesCongress: "People's Congress",
  // RU (Soviet Union) offices
  supremeSovietDeputy: "Supreme Soviet",
  supremeSoviet: "Supreme Soviet",
  nationalitiesDeputy: "Soviet of Nationalities",
  unionCongressDeputy: "Congress of People's Deputies",
  republicSupremeSoviet: "Republic Supreme Soviet",
  // DD (East Germany) offices
  volkskammerDeputy: "Volkskammer",
  landAssembly: "Landtag",
  // Eastern bloc Tier-1 unicameral assemblies
  sejm: "Sejm",
  senat: "Senate",
  chamberOfThePeople: "Chamber of the People",
  chamberOfNations: "Chamber of Nations",
  nationalAssembly: "National Assembly",
  grandNationalAssembly: "Grand National Assembly",
  chamberOfDeputies: "Assembly of Deputies",
  federalAssembly: "Federal Assembly",
  // IE offices
  dail: "Dáil Éireann",
  seanad: "Seanad Éireann",
  uachtaran: "Uachtarán na hÉireann",
  localCouncil: "Local Council",
  // Beta-country parliamentary lower chambers (FR/IT/ES/SE/TR)
  assembleeNationale: "National Assembly",
  cameraDeputati: "Chamber of Deputies",
  congresoDiputados: "Congress of Deputies",
  riksdag: "Riksdag",
  milletMeclisi: "Grand National Assembly",
  caCommons: "House of Commons",
  snap_caCommons: "Snap House of Commons",
  special_caCommons: "Commons By-Election",
  provincialLegislature: "Provincial Legislature",
  mxDeputies: "Chamber of Deputies",
  mxSenate: "Senate of the Republic",
  zaNationalAssembly: "National Assembly",
  arDeputies: "Chamber of Deputies",
  arSenate: "Senate of the Nation",
  lokSabha: "Lok Sabha",
  rajyaSabha: "Rajya Sabha",
  auHouse: "House of Representatives",
  auSenate: "Senate",
  krNationalAssembly: "National Assembly",
  legislativeYuan: "Legislative Yuan",
  majlisAlShura: "Majlis al-Shura",
  irMajlis: "Islamic Consultative Assembly",
};

/** Short labels used in win/loss notifications (space-constrained contexts). */
export const ELECTION_TYPE_SHORT_LABEL: Record<string, string> = {
  senate: "Senate",
  house: "House",
  stateSenate: "State Senate",
  governor: "Governor",
  special_governor: "Gov. By-Election",
  special_president: "Special Pres. Election",
  president: "President",
  commons: "Parliamentary",
  snap_commons: "Snap Commons",
  special_commons: "Commons By-Election",
  primeMinister: "Prime Minister",
  regionalCouncil: "Regional Council",
  bundestag: "Bundestag",
  snap_bundestag: "Snap Bundestag",
  landtag: "Landtag",
  ministerPresident: "MP",
  // JP offices
  shugiin: "Shūgiin",
  sangiin: "Sangiin",
  snap_shugiin: "Snap Shūgiin",
  // CN offices
  npcDelegate: "NPC Delegate",
  npc: "National People's Congress",
  peoplesCongress: "People's Congress",
  // RU (Soviet Union) offices
  supremeSovietDeputy: "Supreme Soviet",
  supremeSoviet: "Supreme Soviet",
  nationalitiesDeputy: "Nationalities",
  unionCongressDeputy: "Union Congress",
  // DD (East Germany) offices
  volkskammerDeputy: "Volkskammer",
  landAssembly: "Landtag",
  republicSupremeSoviet: "Republic Soviet",
  // Eastern bloc Tier-1 unicameral assemblies
  sejm: "Sejm",
  senat: "Senate",
  chamberOfThePeople: "Chamber of the People",
  chamberOfNations: "Chamber of Nations",
  nationalAssembly: "National Assembly",
  grandNationalAssembly: "Grand National Assembly",
  chamberOfDeputies: "Deputies",
  federalAssembly: "Federal Assembly",
  // IE offices
  dail: "Dáil",
  seanad: "Seanad",
  uachtaran: "Uachtarán",
  localCouncil: "Local Council",
  // Beta-country parliamentary lower chambers (FR/IT/ES/SE/TR)
  assembleeNationale: "Assemblée",
  cameraDeputati: "Camera",
  congresoDiputados: "Congreso",
  riksdag: "Riksdag",
  milletMeclisi: "Meclis",
  caCommons: "Commons",
  snap_caCommons: "Snap Commons",
  special_caCommons: "Commons By-Election",
  provincialLegislature: "Provincial",
  qcAssembly: "Assembly",
  abAssembly: "Assembly",
  rtxAssembly: "Assembly",
  nenAssembly: "Assembly",
  rcaAssembly: "Assembly",
  mxDeputies: "Deputies",
  mxSenate: "Senate",
  zaNationalAssembly: "Assembly",
  arDeputies: "Deputies",
  arSenate: "Senate",
  lokSabha: "Lok Sabha",
  rajyaSabha: "Rajya Sabha",
  auHouse: "House",
  auSenate: "Senate",
  krNationalAssembly: "Assembly",
  legislativeYuan: "Yuan",
  majlisAlShura: "Shura",
  irMajlis: "Majlis",
};

/**
 * Per-country label overrides for shared/generic election types. Consulted
 * before ELECTION_TYPE_LABEL_MAP so a country can rename a generic type
 * (e.g. NG "house" → "House of Representatives") without a new election type.
 */
const COUNTRY_ELECTION_TYPE_LABELS: Partial<Record<CountryId, Record<string, string>>> = {
  NG: {
    house: "House of Representatives",
    regionalCouncil: "State House of Assembly",
    // senate override omitted — equals the canonical "Senate".
  },
};

/**
 * Display-only labels for office keys that appear on election records without
 * an entry in `ELECTION_TYPE_LABEL_MAP` (which `electionMethod.test.ts` pins to
 * `POSITION_BY_ELECTION_TYPE`). Keeping them here avoids changing election
 * method resolution while ensuring players never see raw keys like
 * `radaDeputy`, `dumaDeputy`, or `federationCouncilMember`.
 */
const DISPLAY_ONLY_ELECTION_TYPE_LABELS: Readonly<Record<string, string>> = {
  radaDeputy: "Verkhovna Rada",
  dumaDeputy: "State Duma",
  federationCouncilMember: "Federation Council",
};

/**
 * Last-resort presentation for an election type with no entry in either map.
 * Several live chambers sit in that gap (FR `senat`, IT/TR `senato`, ES
 * `senado`, BR `chamber`, AT `nationalrat`, FI `eduskunta`, GR `vouli`), and
 * echoing the key showed players raw internal strings like "Running: senat".
 *
 * They are deliberately NOT added to ELECTION_TYPE_LABEL_MAP: that map is a
 * registry, and `electionMethod.test.ts` asserts every key in it also has a
 * POSITION_BY_ELECTION_TYPE entry. Giving these types a position would change
 * which method `getElectionMethod` returns for live elections in eight
 * countries, which is a gameplay change that needs its own issue rather than a
 * display fix. Capitalising the key is presentation only and changes no
 * resolution behaviour.
 */
function humanizeElectionType(electionType: string): string {
  if (!electionType) return electionType;
  return electionType
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

/**
 * Returns a display label for an election type. Falls back to a capitalised
 * form of the key rather than the raw key, so no surface shows players an
 * internal string.
 */
export function formatElectionTypeLabel(electionType: string, countryId?: CountryId): string {
  const override = countryId ? COUNTRY_ELECTION_TYPE_LABELS[countryId]?.[electionType] : undefined;
  return (
    override ??
    ELECTION_TYPE_LABEL_MAP[electionType] ??
    DISPLAY_ONLY_ELECTION_TYPE_LABELS[electionType] ??
    humanizeElectionType(electionType)
  );
}

/**
 * Election types that allocate multiple seats proportionally (Largest Remainder).
 * Used by: electionEngine, electionResolution, elections API route,
 *          updatePoliticianPageOnElection, admin backfill.
 */
export const MULTI_SEAT_TYPES: ReadonlySet<string> = new Set([
  "house",
  "stateSenate",
  "commons",
  "snap_commons",
  "holyrood",
  "snap_holyrood",
  "senedd",
  "snap_senedd",
  "qcAssembly",
  "abAssembly",
  "rtxAssembly",
  "nenAssembly",
  "rcaAssembly",
  "snap_qcAssembly",
  "snap_abAssembly",
  "snap_rtxAssembly",
  "snap_nenAssembly",
  "snap_rcaAssembly",
  // Commons by-elections: multi-seat proportional like a regular
  // Commons race, but resolved ADDITIVELY (see generalResolution) — the sweep
  // that clears a region's delegation never runs for this type.
  "special_commons",
  "regionalCouncil",
  "bundestag",
  "snap_bundestag",
  "shugiin",
  "snap_shugiin",
  "sangiin",
  "landtag",
  "npcDelegate",
  "peoplesCongress",
  // IE multi-seat (PR-STV) chambers: Dáil and Seanad per region, plus
  // Local Council per region. Uachtarán is single-seat nationwide so it
  // stays out of this set.
  "dail",
  "seanad",
  "localCouncil",
  // Beta-country parliamentary lower chambers (FR/IT/ES/SE/TR): multi-seat
  // regional PR (Largest Remainder), seats per region = the region doc's
  // `houseDistricts`.
  "assembleeNationale",
  "cameraDeputati",
  "congresoDiputados",
  "riksdag",
  "milletMeclisi",
  "caCommons",
  "snap_caCommons",
  // Resolved additively, like `special_commons`.
  "special_caCommons",
  // CA provincial and territorial legislatures: one multi-seat race per region.
  "provincialLegislature",
  // AT/FI/GR lower chambers: multi-seat regional PR like their FR/IT/ES
  // siblings. Without this their first resolved election runs the
  // single-winner path, which deletes the whole seeded delegation.
  "nationalrat",
  "eduskunta",
  "vouli",
  // Office-type keys for the same chambers (after officeKeyForElectionType).
  "deputy",
  "senator",
  "member",
  "procurador",
  // Upper-chamber election types for beta parliaments.
  "senat",
  "senato",
  "senado",
  // BR/NG lower chamber ("Chamber of Deputies" / "House of Representatives"):
  // multi-member proportional constituencies. Without this it resolved
  // single-seat, collapsing the whole chamber to one winner.
  "chamber",
  // RU Supreme Soviet chambers + republic soviets: multi-seat regional PR
  // (Largest Remainder). Without this they'd resolve single-seat, collapsing
  // each delegation to one winner (the BR failure mode).
  "supremeSovietDeputy",
  "nationalitiesDeputy",
  "republicSupremeSoviet",
  // RU 1991 Soviet Congress of People's Deputies: the same per-region delegate
  // shape. Without it each region's delegation would seat a single deputy.
  "unionCongressDeputy",
  // Union-republic Supreme Soviets (UKR/BLR/BAL, electionType "supremeSoviet",
  // office key "sovietDeputy"): the same one-list-per-region PR shape as the
  // RU chambers above. Without both keys every republic delegation collapsed
  // to a single deputy (one winner of an 85-129 seat chamber).
  "supremeSoviet",
  "sovietDeputy",
  // Eastern bloc Tier-1 unicameral assemblies (DD multi-seat regional pattern).
  "sejm",
  "chamberOfThePeople",
  "chamberOfNations",
  "nationalAssembly",
  "grandNationalAssembly",
  "chamberOfDeputies",
  "federalAssembly",
  "sejmDeputy",
  "nationsDeputy",
  "assemblyDeputy",
  "assemblyDelegate",
  // DD Volkskammer regional races (5 bloc parties): multi-seat regional PR
  // like the Sejm/People's Chamber family above. Without this, `allocateSeats`
  // fell through to the single-winner branch and seated one deputy per region
  // regardless of `totalSeats`.
  "volkskammerDeputy",
  // DD Land assemblies — same multi-seat PR shape; without this each Land
  // would collapse to a single Landtag deputy.
  "landAssembly",
  // RU State Duma and UKR Verkhovna Rada regional delegations. The 1991 Duma
  // rounds are counted by their own resolver and never reach this path.
  "dumaDeputy",
  "radaDeputy",
  "mxDeputies",
  "mxSenate",
  "zaNationalAssembly",
  "arDeputies",
  "arSenate",
  "lokSabha",
  "rajyaSabha",
  "auHouse",
  "auSenate",
  "krNationalAssembly",
  "legislativeYuan",
  "majlisAlShura",
  "irMajlis",
]);

/**
 * Map a snap-election type to its regular counterpart for office-type use.
 *
 * Winners of `snap_commons` become regular Commons MPs — they hold
 * `officeType: "commons"`, not `"snap_commons"`. The snap designation lives
 * on the ELECTION record only; the resulting SEAT is identical to a
 * regular-cycle seat. Same for JP snap_shugiin → shugiin.
 *
 * Used by: generalResolution (winner assignment + stale-office sweep),
 * NPP electionEntry (incumbent detection).
 */
const SNAP_TO_REGULAR: Readonly<Record<string, string>> = {
  snap_commons: "commons",
  snap_holyrood: "holyrood",
  snap_senedd: "senedd",
  snap_qcAssembly: "qcAssembly",
  snap_abAssembly: "abAssembly",
  snap_rtxAssembly: "rtxAssembly",
  snap_nenAssembly: "nenAssembly",
  snap_rcaAssembly: "rcaAssembly",
  snap_caCommons: "caCommons",
  snap_bundestag: "bundestag",
  snap_shugiin: "shugiin",
};

/**
 * By-election types seat as their regular counterpart: a `special_commons`
 * winner holds `officeType: "commons"`, exactly like `special_governor`
 * winners seat as `governor`. The special designation lives on the ELECTION
 * record only (plus the stored `byElectionCarve` fraction).
 */
const SPECIAL_TO_REGULAR: Readonly<Record<string, string>> = {
  special_commons: "commons",
  special_caCommons: "caCommons",
  special_president: "president",
};

/** By-election types that fill seats of `regularType` (e.g. `commons`). */
export function byElectionTypesFor(regularType: string): string[] {
  return Object.entries(SPECIAL_TO_REGULAR)
    .filter(([, regular]) => regular === regularType)
    .map(([special]) => special);
}

/**
 * Beta-parliament chamber keys → default (modern) office-type keys.
 *
 * FR/IT/ES/SE/TR elections are keyed by the legislature chamber key
 * (`cameraDeputati`, `riksdag`, …) but seated officials must use the
 * `officeTypes[].key` (`deputy` / `member` / `senator`). Econ-tier seeding
 * and `backfillMissingSeats` already write the office-type key via
 * `getLowerChamberOfficeType`; elections that stored the chamber key left
 * BOTH sets of officials in place (IT audit: deputy 630 + senato 315 = 945
 * vs Camera totalSeats 630).
 *
 * Prefer {@link officeKeyForElectionType} with `countryId` (+ optional preset)
 * so era overlays (ES 1953 `procurador`) resolve correctly.
 */
const CHAMBER_KEY_TO_OFFICE_TYPE: Readonly<Record<string, string>> = {
  assembleeNationale: "deputy",
  cameraDeputati: "deputy",
  congresoDiputados: "deputy",
  riksdag: "member",
  milletMeclisi: "deputy",
  senat: "senator",
  senato: "senator",
  senado: "senator",
  // Eastern bloc — prefer getOfficeTypeForChamber when countryId is known;
  // these are fallbacks for chamber-key election types.
  sejm: "sejmDeputy",
  chamberOfThePeople: "assemblyDeputy",
  chamberOfNations: "nationsDeputy",
  nationalAssembly: "assemblyDelegate",
  grandNationalAssembly: "assemblyDeputy",
  chamberOfDeputies: "deputy",
  federalAssembly: "assemblyDelegate",
  mxDeputies: "deputy",
  mxSenate: "mxSenate",
  zaNationalAssembly: "nationalAssemblyMp",
  arDeputies: "arDeputy",
  arSenate: "arSenate",
  lokSabha: "lokSabhaMp",
  rajyaSabha: "rajyaSabhaMp",
  auHouse: "mp",
  auSenate: "senator",
  krNationalAssembly: "nationalAssemblyMp",
  legislativeYuan: "legislativeYuanMp",
  majlisAlShura: "majlisAlShuraMember",
  irMajlis: "majlisMp",
};

/**
 * True for full Commons general elections, whether regularly scheduled or
 * called early. Commons by-elections are deliberately excluded because they
 * fill only claimed vacancies and must not replace or reschedule the chamber.
 */
export function isCommonsGeneralElection(electionType: string): boolean {
  return electionType === "commons" || electionType === "snap_commons";
}

/**
 * A by-election: a mid-term race for seats left vacant (`special_commons`,
 * `special_governor`). Lists that show it beside the region's regular race need
 * this to tell the two apart, since both carry the same office and region.
 */
export function isByElectionType(electionType: string): boolean {
  return electionType.startsWith("special_");
}

/**
 * True for Commons by-election races. These resolve ADDITIVELY: they fill only
 * the vacated seats they claim and must never run the regional delegation sweep
 * that regular multi-seat races use.
 */
export function isSpecialCommonsElection(electionType: string): boolean {
  return SPECIAL_COMMONS_TYPES.includes(electionType);
}

/**
 * Map an electionType to the officeType key stored on electedOfficials.
 * Snap types collapse to their regular counterpart; beta chamber keys map to
 * office-type keys. When `countryId` is known, prefer the country/era office
 * table (ES 1953 Cortes → procurador, not deputy).
 */
export function officeKeyForElectionType(
  electionType: string,
  countryId?: CountryId,
  preset?: string
): string {
  if (SNAP_TO_REGULAR[electionType]) return SNAP_TO_REGULAR[electionType];
  if (SPECIAL_TO_REGULAR[electionType]) return SPECIAL_TO_REGULAR[electionType];
  if (countryId) {
    const resolved = getOfficeTypeForChamber(countryId, electionType, preset);
    if (resolved !== electionType) return resolved;
  }
  return CHAMBER_KEY_TO_OFFICE_TYPE[electionType] ?? electionType;
}

/**
 * MongoDB filter that matches US-only state documents.
 *
 * Includes both documents explicitly tagged `countryId: "US"` and legacy
 * documents that predate the `countryId` field (which are implicitly US).
 *
 * Usage:
 *   db.collection("states").find(US_STATE_FILTER)
 */
export const US_STATE_FILTER: { $or: [{ countryId: "US" }, { countryId: { $exists: false } }] } = {
  $or: [{ countryId: "US" }, { countryId: { $exists: false } }],
};
