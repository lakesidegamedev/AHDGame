/**
 * 2027-default registration / organization seed bundle for every country in
 * the 2027 world. The US keeps its curated, state-polling-derived lanes; the
 * remaining countries use a neutral allocation across their authored party
 * roster (no comparable state-level party-registration series exists there).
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
import type { StateRegistrationSeed } from "./registrationLanes";

/**
 * Countries whose country seeders already author regional organization and
 * registration from election geography. Neutral lanes must not overwrite them.
 */
const CURATED_ORG_COUNTRIES = new Set<CountryId>(["UK", "DE", "JP", "IE", "BR", "NG", "CN", "CA"]);

const independentShare = 15;
const unregisteredShare = 15;
const unaffiliatedOrgShare = 20;
const partyRegShare = 100 - independentShare - unregisteredShare;
const partyOrgShare = 100 - unaffiliatedOrgShare;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Build neutral party shares that sum exactly to the available pool. */
function distribute(total: number, count: number): number[] {
  if (count <= 0) return [];
  const each = round1(total / count);
  const shares = Array.from({ length: count }, () => each);
  const remainder = round1(total - each * count);
  shares[0] = round1(shares[0]! + remainder);
  return shares;
}

function neutralCountryRows(countryId: CountryId): StateRegistrationSeed[] {
  const regions = REGION_TABLES[countryId]?.table["2027-default"] ?? [];
  const parties = partySeedsForPreset(countryId, "2027-default");
  const abbreviations = [...new Set(parties.map((party) => party.abbreviation))];
  if (regions.length === 0 || abbreviations.length === 0) return [];
  const orgShares = distribute(partyOrgShare, abbreviations.length);
  const regShares = distribute(partyRegShare, abbreviations.length);
  return regions.map((region) => ({
    countryId,
    stateId: String(region._id),
    parties: abbreviations.map((abbr, i) => ({
      abbr,
      org: orgShares[i]!,
      reg: regShares[i]!,
    })),
    independent: independentShare,
    unregistered: unregisteredShare,
    unaffiliatedOrg: unaffiliatedOrgShare,
  }));
}

export function build2027RegistrationSeeds(): StateRegistrationSeed[] {
  const rows = buildUSRegistrationSeeds2027();
  for (const countryId of COUNTRY_ORDER) {
    if (countryId === COUNTRY_CONFIGS.US.id) continue;
    if (CURATED_ORG_COUNTRIES.has(countryId)) continue;
    if (tierFor("2027-default", countryId) === "absent") continue;
    rows.push(...neutralCountryRows(countryId));
  }
  return rows;
}
