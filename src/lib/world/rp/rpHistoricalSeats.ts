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
  RP_SUPPRESSED_SECONDARY_OFFICES,
  isRpBackgroundCountry,
  rpRegionIdForSource,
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

const RP_SUPPRESSED_OFFICE_SET: ReadonlySet<string> = new Set(RP_SUPPRESSED_SECONDARY_OFFICES);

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

function isSuppressedOfficeForRp(officeType: HistoricalSeat["officeType"]) {
  return RP_SUPPRESSED_OFFICE_SET.has(officeType);
}

/** Largest-remainder integer allocation matching an exact target total. */
function allocateByShare(shares: readonly [string, number][], total: number): Map<string, number> {
  const safeTotal = Math.max(0, Math.round(total));
  const raw = shares.map(([key, share]) => {
    const exact = share * safeTotal;
    const base = Math.floor(exact);
    return { key, base, frac: exact - base };
  });
  let remaining = safeTotal - raw.reduce((sum, r) => sum + r.base, 0);
  raw.sort((a, b) => b.frac - a.frac || a.key.localeCompare(b.key));
  for (let i = 0; i < raw.length && remaining > 0; i++, remaining--) {
    raw[i]!.base += 1;
  }
  const out = new Map<string, number>();
  for (const r of raw) {
    if (r.base > 0) out.set(r.key, r.base);
  }
  return out;
}

/**
 * Blend US House + Senate party shares 50/50 onto each macro-region's House
 * seat total so RP mode reflects both chambers in one national legislature.
 */
function blendUsHouseAndSenateSeats(
  entries: readonly { readonly countryId: CountryId; readonly seat: HistoricalSeat }[],
  mappedHouse: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[]
): { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] {
  const senateByRegionParty = new Map<string, number>();
  const houseByRegionParty = new Map<string, number>();
  const regionHouseTotal = new Map<string, number>();
  let totalHouse = 0;
  let totalSenate = 0;
  const parties = new Set<string>();

  for (const { countryId, seat } of entries) {
    if (!countryHasFeature("usAdmin", countryId)) continue;
    const targetRegion = rpRegionIdForSource(countryId, seat.state);
    if (!targetRegion) continue;
    const count = seat.seatsHeld ?? 1;
    if (seat.officeType === "house") {
      const k = `${targetRegion}|${seat.party}`;
      houseByRegionParty.set(k, (houseByRegionParty.get(k) ?? 0) + count);
      regionHouseTotal.set(targetRegion, (regionHouseTotal.get(targetRegion) ?? 0) + count);
      totalHouse += count;
      parties.add(seat.party);
    } else if (seat.officeType === "senate") {
      const k = `${targetRegion}|${seat.party}`;
      senateByRegionParty.set(k, (senateByRegionParty.get(k) ?? 0) + count);
      totalSenate += count;
      parties.add(seat.party);
    }
  }
  if (totalHouse <= 0 || totalSenate <= 0) {
    // Merge raw House seats by (region, party) so multiple states in one macro-region collapse cleanly.
    const merged = new Map<string, { readonly countryId: CountryId; seat: HistoricalSeat }>();
    for (const entry of mappedHouse) {
      const k = `${entry.countryId}|${entry.seat.state}|${entry.seat.party}`;
      const existing = merged.get(k);
      const count = entry.seat.seatsHeld ?? 1;
      if (existing) {
        existing.seat = { ...existing.seat, seatsHeld: (existing.seat.seatsHeld ?? 1) + count };
      } else {
        merged.set(k, { countryId: entry.countryId, seat: { ...entry.seat, seatsHeld: count } });
      }
    }
    return [...merged.values()];
  }

  const partyTotalSenate = new Map<string, number>();
  const partyTotalHouse = new Map<string, number>();
  for (const party of parties) {
    let h = 0;
    let s = 0;
    for (const regionId of regionHouseTotal.keys()) {
      h += houseByRegionParty.get(`${regionId}|${party}`) ?? 0;
      s += senateByRegionParty.get(`${regionId}|${party}`) ?? 0;
    }
    partyTotalHouse.set(party, h);
    partyTotalSenate.set(party, s);
  }

  const out: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] = [];
  for (const [regionId, regTotal] of [...regionHouseTotal.entries()].sort((a, b) =>
    a[0].localeCompare(b[0])
  )) {
    const regionSenateTotal = [...parties].reduce(
      (sum, party) => sum + (senateByRegionParty.get(`${regionId}|${party}`) ?? 0),
      0
    );
    const shares: [string, number][] = [];
    for (const party of [...parties].sort()) {
      const hShare = (houseByRegionParty.get(`${regionId}|${party}`) ?? 0) / regTotal;
      const sShare =
        regionSenateTotal > 0
          ? (senateByRegionParty.get(`${regionId}|${party}`) ?? 0) / regionSenateTotal
          : (partyTotalSenate.get(party) ?? 0) / totalSenate;
      shares.push([party, (hShare + sShare) / 2]);
    }
    const shareSum = shares.reduce((sum, [, v]) => sum + v, 0);
    const norm =
      shareSum > 0 ? shares.map(([p, v]): [string, number] => [p, v / shareSum]) : shares;
    const alloc = allocateByShare(norm, regTotal);
    for (const [party, seatsHeld] of alloc) {
      out.push({
        countryId: "US" as CountryId,
        seat: { state: regionId, officeType: "house", party, seatsHeld },
      });
    }
  }
  return out;
}

function remapSeatList(
  entries: readonly { readonly countryId: CountryId; readonly seat: HistoricalSeat }[]
): { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] {
  const out: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] = [];
  const usHouseOut: { readonly countryId: CountryId; readonly seat: HistoricalSeat }[] = [];
  const mergedIndex = new Map<string, number>();

  for (const { countryId, seat } of entries) {
    if (isRpBackgroundCountry(RP_PRESET_ID, countryId, "rp")) continue;
    if (isSuppressedOfficeForRp(seat.officeType)) continue;

    const isNational = NATIONAL_OFFICE_TYPES.has(seat.officeType);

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

    if (isNational) {
      out.push({ countryId, seat: { ...seat, state: targetState } });
      continue;
    }

    if (countryHasFeature("usAdmin", countryId) && seat.officeType === "house") {
      usHouseOut.push({ countryId, seat: { ...seat, state: targetState } });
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

  if (usHouseOut.length > 0) {
    out.push(...blendUsHouseAndSenateSeats(entries, usHouseOut));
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
