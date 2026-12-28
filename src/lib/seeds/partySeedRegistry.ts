/**
 * The one place that maps a country to its authored party seeds.
 *
 * Exists so `probeParties` need not short-circuit on
 * `COUNTRY_READINESS_EXPECTATIONS`, a country-keyed lookup that ignores the
 * preset and would report e.g. a 2019 Russia as having the CPSU.
 *
 * Static imports, matching `seedDiagnostic/expectations.ts`: the readiness
 * contract is consumed by an admin route, not a player page, so lazy thunks
 * would make every consumer async for no benefit.
 */
import type { CountryId } from "@/lib/constants/countries";
import { politicalParties, type PartySeed } from "@/lib/seeds/reference/politicalParties";
import { ukParties } from "@/lib/countries/uk/data/ukParties";
import { deParties } from "@/lib/countries/de/data/deParties";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { cnParties } from "@/lib/countries/cn/data/cnParties";
import { ruParties } from "@/lib/countries/ru/data/ruParties";
import { ieParties } from "@/lib/countries/ie/data/ieParties";
import { caParties } from "@/lib/countries/ca/data/caParties";
import { brParties } from "@/lib/countries/br/data/brParties";
import { ngParties } from "@/lib/countries/ng/data/ngParties";
import { frParties } from "@/lib/countries/fr/data/frParties";
import { itParties } from "@/lib/countries/it/data/itParties";
import { esParties } from "@/lib/countries/es/data/esParties";
import { seParties } from "@/lib/countries/se/data/seParties";
import { trParties } from "@/lib/countries/tr/data/trParties";
import { grParties } from "@/lib/countries/gr/data/grParties";
import { atParties } from "@/lib/countries/at/data/atParties";
import { fiParties } from "@/lib/countries/fi/data/fiParties";
import { ddParties } from "@/lib/countries/dd/data/ddParties";
import { plParties } from "@/lib/countries/pl/data/plParties";
import { csParties } from "@/lib/countries/cs/data/csParties";
import { huParties } from "@/lib/countries/hu/data/huParties";
import { roParties } from "@/lib/countries/ro/data/roParties";
import { bgParties } from "@/lib/countries/bg/data/bgParties";
import { yuParties } from "@/lib/countries/yu/data/yuParties";
import { uaParties } from "@/lib/countries/ukr/data/uaParties";
import { ukrParties2027 } from "@/lib/countries/ukr/data/ukrParties2027";
import { blrParties } from "@/lib/countries/blr/data/blrParties";
import { balParties } from "@/lib/countries/bal/data/balParties";
import { inParties } from "@/lib/countries/in/data/inParties";
import { auParties } from "@/lib/countries/au/data/auParties";
import { krParties } from "@/lib/countries/kr/data/krParties";
import { twParties } from "@/lib/countries/tw/data/twParties";
import { saParties } from "@/lib/countries/sa/data/saParties";
import { irParties } from "@/lib/countries/ir/data/irParties";
import { mxParties } from "@/lib/countries/mx/data/mxParties";
import { zaParties } from "@/lib/countries/za/data/zaParties";
import { arParties } from "@/lib/countries/ar/data/arParties";
import { PARTY_ROSTERS_2019 } from "@/lib/seeds/partyRosters2019";
import { isShippingPreset, tierFor } from "@/lib/world/eraRoster";
import { SUCCESSOR_PARTIES_1991 } from "@/lib/seeds/reference/successorParties1991";

export const PARTY_SEED_MODULES: Partial<Record<CountryId, readonly PartySeed[]>> = {
  // The US roster lives in the shared reference module rather than a us/ folder.
  US: politicalParties,
  UK: ukParties,
  DE: deParties,
  JP: jpParties,
  CN: cnParties,
  RU: ruParties,
  IE: ieParties,
  // Canada: seeds nothing until the era roster promotes it.
  CA: caParties,
  BR: brParties,
  NG: ngParties,
  FR: frParties,
  IT: itParties,
  ES: esParties,
  SE: seParties,
  TR: trParties,
  GR: grParties,
  AT: atParties,
  FI: fiParties,
  DD: ddParties,
  PL: plParties,
  CS: csParties,
  HU: huParties,
  RO: roParties,
  BG: bgParties,
  YU: yuParties,
  // Latent countries: seeded and drawn on the world map, never in COUNTRY_ORDER.
  UKR: [...uaParties, ...ukrParties2027],
  BLR: blrParties,
  BAL: balParties,
  IN: inParties,
  AU: auParties,
  KR: krParties,
  TW: twParties,
  SA: saParties,
  IR: irParties,
  MX: mxParties,
  ZA: zaParties,
  AR: arParties,
};

/**
 * The parties this country seeds in this preset.
 *
 * A seed with no `validForPresets` is valid in every era (`cnParties` is the
 * only module that relies on this). Returns `[]` for a country with no authored
 * module, which is the honest answer rather than a thrown error: callers
 * distinguish "no parties here" from "country unknown" themselves.
 */
export function partySeedsForPreset(countryId: CountryId, presetId: string): PartySeed[] {
  // Authored reference data can lead runtime availability. An absent country
  // must still seed nothing until the era roster promotes the complete country
  // pack; otherwise party-only content recreates the half-present world the
  // roster contract exists to prevent.
  if (isShippingPreset(presetId) && tierFor(presetId, countryId) === "absent") return [];
  const seeds = [
    ...(PARTY_SEED_MODULES[countryId] ?? []),
    ...(presetId === "1991-default" ? (SUCCESSOR_PARTIES_1991[countryId] ?? []) : []),
    ...(presetId === "2019-default" ? (PARTY_ROSTERS_2019[countryId] ?? []) : []),
  ];
  const seen = new Set<PartySeed>();
  return seeds.filter((seed) => {
    if (seen.has(seed)) return false;
    if (seed.validForPresets && !seed.validForPresets.includes(presetId)) return false;
    seen.add(seed);
    return true;
  });
}

/** Comma-separated abbreviations, for readiness detail strings. */
export function partyRosterLabel(seeds: readonly PartySeed[]): string {
  return seeds.map((p) => p.abbreviation || p.name).join(", ");
}
