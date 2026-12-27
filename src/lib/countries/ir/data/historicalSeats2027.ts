/**
 * Initial 2027 Islamic Republic of Iran seat roster (continuity calibration).
 *
 * Unicameral Islamic Consultative Assembly (Majlis) totals 290 seats matched
 * per macro-region to `irRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type IrPartySlug = "ir_prin" | "ir_ref" | "ir_mod" | "ir_ind";

const MAJLIS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<IrPartySlug, number>>>>
> = {
  IR_TEH: { ir_prin: 38, ir_ref: 24, ir_mod: 12, ir_ind: 6 }, // 80
  IR_KHU: { ir_prin: 18, ir_ref: 10, ir_mod: 6, ir_ind: 4 }, // 38
  IR_ISF: { ir_prin: 33, ir_ref: 15, ir_mod: 10, ir_ind: 4 }, // 62
  IR_KHO: { ir_prin: 35, ir_ref: 9, ir_mod: 7, ir_ind: 5 }, // 56
  IR_AZE: { ir_prin: 24, ir_ref: 14, ir_mod: 11, ir_ind: 5 }, // 54
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<IrPartySlug, number>>>>>,
  officeType: "majlisMp"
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

export const IR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "IR", officeType: "supremeLeader", party: "ir_prin" },
  { state: "IR", officeType: "president", party: "ir_ref" },
];

export const IR_MAJLIS_2027: HistoricalSeat[] = expandChamber(MAJLIS_BY_REGION_2027, "majlisMp");

export const IR_2027_SEATS: HistoricalSeat[] = [...IR_EXECUTIVE_2027, ...IR_MAJLIS_2027];
