/**
 * 2027-default registration / organization seed bundle for every country in
 * the 2027 world. The US keeps its curated, state-polling-derived lanes; the
 * remaining countries share organization and registration out by the opening
 * lower chamber (no comparable regional party-registration series exists
 * there). A roster without a seated chamber falls back to equal shares.
 * Independent/unregistered pools still exist so primaries and registration
 * drives have a seeded base in every country.
 */
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { COUNTRY_ORDER } from "@/lib/constants/countriesCoreTables";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { tierFor } from "@/lib/world/eraRoster";
import { REGION_TABLES } from "@/lib/seeds/contract/regionTables";
import { buildUSRegistrationSeeds2027 } from "@/lib/countries/us/data/usRegistrationLanes2027";
import { SEAT_GROUPS_2027 } from "@/lib/constants/historicalSeatsTables";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { SLUG_TO_NAME } from "@/lib/npp/seedHistorical";
import { organizationFromVoteShare } from "@/lib/parties/rules/voteShareOrganization";
import type { StateRegistrationSeed } from "./registrationLanes";

/**
 * Countries whose country seeders already author regional organization and
 * registration from election geography. Seat-share lanes must not overwrite them.
 */
const CURATED_ORG_COUNTRIES = new Set<CountryId>(["UK", "DE", "JP", "BR", "NG", "CN", "CA"]);

const independentShare = 15;
const unregisteredShare = 15;
const unaffiliatedOrgShare = 20;
const partyRegShare = 100 - independentShare - unregisteredShare;
const partyOrgShare = 100 - unaffiliatedOrgShare;

/** Split a pool by weight, in tenths, so the parts add up to it exactly. */
function distribute(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  const exact = weights.map((weight) => (sum > 0 ? weight / sum : 1 / weights.length) * total * 10);
  const tenths = exact.map(Math.floor);
  const left = Math.round(total * 10) - tenths.reduce((acc, part) => acc + part, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - tenths[index]! }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of byRemainder.slice(0, left)) tenths[index]! += 1;
  return tenths.map((part) => part / 10);
}

/** Percent of the opening lower chamber each party name holds, nationally and per region. */
function openingSeatShares(countryId: CountryId): {
  shareIn: (regionId: string, partyName: string) => number;
} | null {
  const lowerOffice = getLowerChamberOfficeType(countryId, "2027-default");
  const seats = (SEAT_GROUPS_2027[countryId] ?? []).filter(
    (seat) => seat.officeType === lowerOffice
  );
  if (seats.length === 0) return null;
  const held = new Map<string, number>();
  const add = (key: string, count: number) => held.set(key, (held.get(key) ?? 0) + count);
  for (const seat of seats) {
    const count = seat.seatsHeld ?? 1;
    const party = SLUG_TO_NAME[seat.party] ?? seat.party;
    add("total", count);
    add(`total|${seat.state}`, count);
    add(`party|${party}`, count);
    add(`party|${seat.state}|${party}`, count);
  }
  const percent = (part: string, whole: string) =>
    (100 * (held.get(part) ?? 0)) / (held.get(whole) ?? 1);
  return {
    // Small regions hold few seats, so half of the strength is the national result.
    shareIn: (regionId, partyName) => {
      const national = percent(`party|${partyName}`, "total");
      if (!held.has(`total|${regionId}`)) return national;
      return (national + percent(`party|${regionId}|${partyName}`, `total|${regionId}`)) / 2;
    },
  };
}

function seatedCountryRows(countryId: CountryId): StateRegistrationSeed[] {
  const regions = REGION_TABLES[countryId]?.table["2027-default"] ?? [];
  const nameByAbbreviation = new Map(
    partySeedsForPreset(countryId, "2027-default").map((party) => [party.abbreviation, party.name])
  );
  if (regions.length === 0 || nameByAbbreviation.size === 0) return [];
  const parties = [...nameByAbbreviation];
  const shares = openingSeatShares(countryId);
  return regions.map((region) => {
    const stateId = String(region._id);
    const weights = parties.map(([, name]) =>
      shares ? organizationFromVoteShare(shares.shareIn(stateId, name)) : 1
    );
    const org = distribute(partyOrgShare, weights);
    const reg = distribute(partyRegShare, weights);
    return {
      countryId,
      stateId,
      parties: parties.map(([abbr], i) => ({ abbr, org: org[i]!, reg: reg[i]! })),
      independent: independentShare,
      unregistered: unregisteredShare,
      unaffiliatedOrg: unaffiliatedOrgShare,
    };
  });
}

export function build2027RegistrationSeeds(): StateRegistrationSeed[] {
  const rows = buildUSRegistrationSeeds2027();
  for (const countryId of COUNTRY_ORDER) {
    if (countryId === COUNTRY_CONFIGS.US.id) continue;
    if (CURATED_ORG_COUNTRIES.has(countryId)) continue;
    if (tierFor("2027-default", countryId) === "absent") continue;
    rows.push(...seatedCountryRows(countryId));
  }
  return rows;
}
