/**
 * Initial 2027 United Mexican States seat roster (continuity calibration).
 *
 * Chamber of Deputies totals 500 seats matched per macro-region to
 * `mxRegions2027.houseDistricts`.
 * Senate of the Republic totals 128 seats matched per macro-region to
 * `mxRegions2027.stateSenateSeats`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type MxPartySlug = "mx_morena" | "mx_pan" | "mx_pri" | "mx_mc" | "mx_pvem" | "mx_pt";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<MxPartySlug, number>>>>
> = {
  MX_CEN: { mx_morena: 78, mx_pvem: 16, mx_pt: 14, mx_pan: 18, mx_pri: 9, mx_mc: 7 }, // 142
  MX_NOR: { mx_morena: 42, mx_pvem: 10, mx_pt: 8, mx_pan: 18, mx_pri: 9, mx_mc: 7 }, // 94
  MX_OCC: { mx_morena: 48, mx_pvem: 14, mx_pt: 10, mx_pan: 22, mx_pri: 8, mx_mc: 10 }, // 112
  MX_SUR: { mx_morena: 50, mx_pvem: 12, mx_pt: 9, mx_pan: 6, mx_pri: 5, mx_mc: 2 }, // 84
  MX_PEN: { mx_morena: 39, mx_pvem: 8, mx_pt: 6, mx_pan: 7, mx_pri: 5, mx_mc: 3 }, // 68
};

const SENATE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<MxPartySlug, number>>>>
> = {
  MX_CEN: { mx_morena: 18, mx_pvem: 3, mx_pt: 2, mx_pan: 5, mx_pri: 3, mx_mc: 1 }, // 32
  MX_NOR: { mx_morena: 10, mx_pvem: 2, mx_pt: 2, mx_pan: 5, mx_pri: 3, mx_mc: 2 }, // 24
  MX_OCC: { mx_morena: 12, mx_pvem: 3, mx_pt: 2, mx_pan: 7, mx_pri: 3, mx_mc: 1 }, // 28
  MX_SUR: { mx_morena: 14, mx_pvem: 4, mx_pt: 2, mx_pan: 2, mx_pri: 2 }, // 24
  MX_PEN: { mx_morena: 12, mx_pvem: 2, mx_pt: 1, mx_pan: 2, mx_pri: 2, mx_mc: 1 }, // 20
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<MxPartySlug, number>>>>>,
  officeType: "deputy" | "mxSenate"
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

export const MX_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "MX", officeType: "president", party: "mx_morena" },
];

export const MX_DEPUTIES_2027: HistoricalSeat[] = expandChamber(DEPUTIES_BY_REGION_2027, "deputy");

export const MX_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_REGION_2027, "mxSenate");

export const MX_2027_SEATS: HistoricalSeat[] = [
  ...MX_EXECUTIVE_2027,
  ...MX_DEPUTIES_2027,
  ...MX_SENATE_2027,
];
