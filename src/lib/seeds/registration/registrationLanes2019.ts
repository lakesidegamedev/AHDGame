/**
 * 2019-default registration / organization seed bundle for every country in
 * the 2019 world. The US/UK/JP/DE keep the original curated lanes; other
 * countries receive neutral allocation across their authored party roster
 * (no comparable 2019 state-level registration series exists for all states).
 * Independent/unregistered pools are seeded everywhere so primaries and
 * registration drives have a base in every 2019-enabled country.
 */
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_ORDER } from "@/lib/constants/countriesCoreTables";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { REGION_TABLES } from "@/lib/seeds/contract/regionTables";
import {
  modernRegions2019,
  type Modern2019CountryId,
} from "@/lib/seeds/reference/modernRegions2019";
import { buildAllRegistrationSeeds, type StateRegistrationSeed } from "./registrationLanes";

const CURATED_LANE_COUNTRIES = new Set<CountryId>(["US", "UK", "JP", "DE"]);
const MODERN_2019_COUNTRIES = new Set<CountryId>(["HU", "PL", "RO", "BG", "RU"]);

const independentShare = 15;
const unregisteredShare = 15;
const unaffiliatedOrgShare = 20;
const partyRegShare = 100 - independentShare - unregisteredShare;
const partyOrgShare = 100 - unaffiliatedOrgShare;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function distribute(total: number, count: number): number[] {
  if (count <= 0) return [];
  const each = round1(total / count);
  const shares = Array.from({ length: count }, () => each);
  const remainder = round1(total - each * count);
  shares[0] = round1(shares[0]! + remainder);
  return shares;
}

function regionIdsFor(countryId: CountryId): string[] {
  if (MODERN_2019_COUNTRIES.has(countryId)) {
    return modernRegions2019(countryId as Modern2019CountryId).map((region) => String(region._id));
  }
  const table = REGION_TABLES[countryId]?.table["2019-default"] ?? [];
  return table.map((region) => String(region._id));
}

function neutralCountryRows(countryId: CountryId): StateRegistrationSeed[] {
  const regions = regionIdsFor(countryId);
  const parties = partySeedsForPreset(countryId, "2019-default");
  const abbreviations = [...new Set(parties.map((party) => party.abbreviation))];
  if (regions.length === 0 || abbreviations.length === 0) return [];
  const orgShares = distribute(partyOrgShare, abbreviations.length);
  const regShares = distribute(partyRegShare, abbreviations.length);
  return regions.map((stateId) => ({
    countryId,
    stateId,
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

export function build2019RegistrationSeeds(): StateRegistrationSeed[] {
  const rows = buildAllRegistrationSeeds();
  for (const countryId of COUNTRY_ORDER) {
    if (CURATED_LANE_COUNTRIES.has(countryId)) continue;
    rows.push(...neutralCountryRows(countryId));
  }
  return rows;
}
