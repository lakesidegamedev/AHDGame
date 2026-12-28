/**
 * Initial 2027 Islamic Republic of Iran seat roster (continuity calibration).
 *
 * Unicameral Islamic Consultative Assembly (Majlis) totals 290 seats matched
 * per macro-region to `irRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type IrPartySlug =
  "ir_prin" | "ir_ref" | "ir_mod" | "ir_ind" | "ir_stb" | "ir_ecp" | "ir_icp" | "ir_ujb";

const MAJLIS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<IrPartySlug, number>>>>
> = {
  IR_TEH: {
    ir_prin: 22,
    ir_ref: 16,
    ir_mod: 8,
    ir_ind: 4,
    ir_stb: 11,
    ir_ecp: 7,
    ir_icp: 6,
    ir_ujb: 6,
  }, // 80
  IR_KHU: {
    ir_prin: 11,
    ir_ref: 7,
    ir_mod: 4,
    ir_ind: 3,
    ir_stb: 5,
    ir_ecp: 3,
    ir_icp: 2,
    ir_ujb: 3,
  }, // 38
  IR_ISF: {
    ir_prin: 20,
    ir_ref: 10,
    ir_mod: 7,
    ir_ind: 3,
    ir_stb: 8,
    ir_ecp: 5,
    ir_icp: 5,
    ir_ujb: 4,
  }, // 62
  IR_KHO: {
    ir_prin: 19,
    ir_ref: 6,
    ir_mod: 5,
    ir_ind: 4,
    ir_stb: 10,
    ir_ecp: 3,
    ir_icp: 5,
    ir_ujb: 4,
  }, // 56
  IR_AZE: {
    ir_prin: 14,
    ir_ref: 10,
    ir_mod: 7,
    ir_ind: 4,
    ir_stb: 6,
    ir_ecp: 5,
    ir_icp: 4,
    ir_ujb: 4,
  }, // 54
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
