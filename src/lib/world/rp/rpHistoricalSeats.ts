/**
 * Pure seat-remapping rules for RP macro-region mode (20 active nations, 28 regions).
 * Zero DB or async imports.
 */
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import {
  RP_MACRO_REGIONS,
  RP_PRESET_ID,
  isRpBackgroundCountry,
  rpRegionIdForSource,
  rpRegionsForCountry,
} from "./rpModeManifest";

const NATIONAL_OFFICE_TYPES: ReadonlySet<HistoricalSeat["officeType"]> = new Set([
  "president",
  "vicePresident",
  "primeMinister",
  "premier",
  "king",
  "governorGeneral",
  "uachtaran",
  "chairmanOfPresidium",
]);

const SINGLE_SEAT_SUBNATIONAL_OFFICES: ReadonlySet<HistoricalSeat["officeType"]> = new Set([
  "governor",
  "ministerPresident",
]);

const US_SUPPRESSED_OFFICES: ReadonlySet<HistoricalSeat["officeType"]> = new Set([
  "senate",
  "governor",
  "stateSenate",
]);

const SINGLE_REGION_SUPPRESSED_OFFICES: ReadonlySet<HistoricalSeat["officeType"]> = new Set([
  "governor",
  "ministerPresident",
  "landtag",
  "regionalCouncil",
  "localCouncil",
  "stateSenate",
]);

const RP_EXPLICIT_STATE_COUNTRY_MAP: ReadonlyMap<string, CountryId> = (() => {
  const map = new Map<string, CountryId>();
  const counts = new Map<string, number>();
  for (const [countryId, defs] of Object.entries(RP_MACRO_REGIONS)) {
    for (const def of defs) {
      map.set(def.id, countryId as CountryId);
      if (def.members === "*") continue;
      for (const member of def.members) {
        counts.set(member, (counts.get(member) ?? 0) + 1);
        map.set(member, countryId as CountryId);
      }
    }
  }
  // Drop ambiguous explicit member codes so callers must disambiguate via sourceStateCountryMap.
  for (const [member, count] of counts) {
    if (count > 1) map.delete(member);
  }
  return map;
})();

function resolveSeatCountry(
  seat: HistoricalSeat,
  sourceStateCountryMap: ReadonlyMap<string, CountryId>
): CountryId | null {
  const mapped = sourceStateCountryMap.get(seat.state);
  if (mapped) return mapped;
  const fromExplicit = RP_EXPLICIT_STATE_COUNTRY_MAP.get(seat.state);
  if (fromExplicit) return fromExplicit;
  if (seat.state in COUNTRY_CONFIGS) {
    return seat.state as CountryId;
  }
  return null;
}

function isSuppressedOfficeForRp(countryId: CountryId, officeType: HistoricalSeat["officeType"]) {
  if (countryHasFeature("usAdmin", countryId)) {
    return US_SUPPRESSED_OFFICES.has(officeType);
  }
  if (rpRegionsForCountry(countryId).length === 1) {
    return SINGLE_REGION_SUPPRESSED_OFFICES.has(officeType);
  }
  return false;
}

function remapSeatList(
  entries: readonly { readonly countryId: CountryId; readonly seat: HistoricalSeat }[]
): { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] {
  const out: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] = [];
  const mergedIndex = new Map<string, number>();
  const seenSubnationalExecs = new Set<string>();

  for (const { countryId, seat } of entries) {
    if (isRpBackgroundCountry(RP_PRESET_ID, countryId, "rp")) continue;
    if (isSuppressedOfficeForRp(countryId, seat.officeType)) continue;

    const isNational = NATIONAL_OFFICE_TYPES.has(seat.officeType);
    const isSingleSeatExecutive =
      isNational || SINGLE_SEAT_SUBNATIONAL_OFFICES.has(seat.officeType);

    let targetState: string;
    if (isNational) {
      targetState = countryId;
    } else if (seat.state === countryId) {
      targetState = seat.state;
    } else {
      const remapped = rpRegionIdForSource(countryId, seat.state);
      if (!remapped) continue;
      targetState = remapped;
    }

    if (isSingleSeatExecutive) {
      if (!isNational) {
        const execKey = `${countryId}|${seat.officeType}|${targetState}`;
        if (seenSubnationalExecs.has(execKey)) continue;
        seenSubnationalExecs.add(execKey);
      }
      out.push({ countryId, seat: { ...seat, state: targetState } });
      continue;
    }

    const key = `${countryId}|${seat.officeType}|${targetState}|${seat.party}|${seat.chamberClass ?? ""}|${seat.senateClass ?? ""}`;
    const existingIdx = mergedIndex.get(key);
    const seatsHeld = seat.seatsHeld ?? 1;
    if (existingIdx !== undefined) {
      const existing = out[existingIdx]!;
      out[existingIdx] = {
        countryId,
        seat: {
          ...existing.seat,
          seatsHeld: (existing.seat.seatsHeld ?? 1) + seatsHeld,
        },
      };
    } else {
      mergedIndex.set(key, out.length);
      out.push({
        countryId,
        seat: {
          ...seat,
          state: targetState,
          seatsHeld,
        },
      });
    }
  }

  return out;
}

/**
 * Remap one country's historical seats into RP macro-region seats with unambiguous
 * ownership. Used by preset-grouped seeders so shared regional codes cannot collide.
 */
export function remapCountrySeatsForRp(
  countryId: CountryId,
  seats: readonly HistoricalSeat[]
): HistoricalSeat[] {
  return remapSeatList(seats.map((seat) => ({ countryId, seat }))).map((entry) => entry.seat);
}

/**
 * Remap historical seats into RP macro-regions, dropping demoted/background nations,
 * suppressed offices, and any seat whose country or target RP region cannot be resolved.
 */
export function remapHistoricalSeatsForRp(
  seats: readonly HistoricalSeat[],
  sourceStateCountryMap: ReadonlyMap<string, CountryId>
): HistoricalSeat[] {
  const resolved: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] = [];
  for (const seat of seats) {
    const countryId = resolveSeatCountry(seat, sourceStateCountryMap);
    if (!countryId) continue;
    resolved.push({ countryId, seat });
  }
  return remapSeatList(resolved).map((entry) => entry.seat);
}

/**
 * Build a source-state-to-country map seeded with explicit RP macro-region members
 * and active country IDs (excluding ambiguous codes shared across countries).
 */
export function buildRpSourceStateCountryMap(): Map<string, CountryId> {
  const map = new Map<string, CountryId>(RP_EXPLICIT_STATE_COUNTRY_MAP);
  for (const id of Object.keys(COUNTRY_CONFIGS)) {
    map.set(id, id as CountryId);
  }
  return map;
}
