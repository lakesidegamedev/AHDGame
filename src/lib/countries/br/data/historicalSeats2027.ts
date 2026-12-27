/**
 * Initial 2027 Brazilian Federal Republic seat roster (continuity calibration).
 *
 * Chamber of Deputies totals 513 seats matched per macro-region to
 * `brRegions2027.houseDistricts`. Federal Senate totals 81 seats matched per
 * macro-region to `brRegions2027.stateSenateSeats`. Executive seats provide
 * the seated President and Vice President so cabinet formation and foreign
 * policy run from turn 1. Modeled macro-region governors are appended in
 * `historicalSeatsTables.ts` to keep this module dependency-free.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type BrPartySlug = "br_pt" | "br_pl" | "br_mdb" | "br_uniao" | "br_psd";

const CHAMBER_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>
> = {
  NORTE: { br_pl: 18, br_pt: 17, br_mdb: 15, br_uniao: 14, br_psd: 11 }, // 75
  NORDESTE: { br_pt: 49, br_uniao: 28, br_psd: 26, br_pl: 22, br_mdb: 19 }, // 144
  CENTRO_OESTE: { br_pl: 14, br_uniao: 9, br_mdb: 8, br_psd: 6, br_pt: 5 }, // 42
  SUDESTE: { br_pl: 48, br_pt: 39, br_uniao: 32, br_psd: 32, br_mdb: 28 }, // 179
  SUL: { br_pl: 23, br_pt: 15, br_uniao: 13, br_psd: 12, br_mdb: 10 }, // 73
};

const SENATE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>
> = {
  NORTE: { br_pl: 6, br_mdb: 5, br_uniao: 4, br_psd: 4, br_pt: 2 }, // 21
  NORDESTE: { br_pt: 9, br_psd: 6, br_mdb: 5, br_uniao: 4, br_pl: 3 }, // 27
  CENTRO_OESTE: { br_pl: 4, br_uniao: 3, br_mdb: 2, br_psd: 2, br_pt: 1 }, // 12
  SUDESTE: { br_pl: 3, br_psd: 3, br_uniao: 2, br_mdb: 2, br_pt: 2 }, // 12
  SUL: { br_pl: 3, br_psd: 2, br_uniao: 2, br_mdb: 1, br_pt: 1 }, // 9
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>>,
  officeType: "chamber" | "senate"
): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(byRegion)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType, party, seatsHeld });
      }
    }
  }
  return rows;
}

export const BR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "BR", officeType: "president", party: "br_pt" },
  { state: "BR", officeType: "vicePresident", party: "br_psd" },
];

export const BR_CHAMBER_2027: HistoricalSeat[] = expandChamber(CHAMBER_BY_REGION_2027, "chamber");

export const BR_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_REGION_2027, "senate");

export const BR_2027_NATIONAL_SEATS: HistoricalSeat[] = [
  ...BR_EXECUTIVE_2027,
  ...BR_CHAMBER_2027,
  ...BR_SENATE_2027,
];
