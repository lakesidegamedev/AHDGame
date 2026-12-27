/**
 * Initial 2027 Turkish Grand National Assembly seat roster (continuity calibration).
 *
 * TBMM totals 600 seats matched per region to `trRegionsModern.houseDistricts`
 * and `TR_2027.config.legislature.lowerChamber.seats`.
 * Party balances approximate the May 2023 YSK parliamentary result (AKP, CHP,
 * DEM, MHP, İYİ, YRP).
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type TrPartySlug = "tr_akp" | "tr_chp" | "tr_mhp" | "tr_iyi" | "tr_dem" | "tr_yrp";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<TrPartySlug, number>>>>
> = {
  TR_IST: { tr_akp: 88, tr_chp: 61, tr_dem: 16, tr_mhp: 15, tr_iyi: 15, tr_yrp: 2 }, // 197
  TR_ANK: { tr_akp: 18, tr_chp: 14, tr_iyi: 4, tr_mhp: 4, tr_dem: 1 }, // 41
  TR_IZM: { tr_chp: 35, tr_akp: 25, tr_iyi: 7, tr_dem: 5, tr_mhp: 5 }, // 77
  TR_MED: { tr_akp: 31, tr_chp: 24, tr_mhp: 9, tr_iyi: 7, tr_dem: 5 }, // 76
  TR_BLA: { tr_akp: 29, tr_chp: 12, tr_mhp: 6, tr_iyi: 4, tr_yrp: 1 }, // 52
  TR_ESA: { tr_akp: 22, tr_dem: 12, tr_mhp: 5, tr_chp: 3, tr_iyi: 1 }, // 43
  TR_SEA: { tr_akp: 28, tr_dem: 26, tr_chp: 6, tr_mhp: 4, tr_yrp: 2 }, // 66
  TR_CEN: { tr_akp: 28, tr_chp: 8, tr_mhp: 7, tr_iyi: 4, tr_yrp: 1 }, // 48
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<TrPartySlug, number>>>>>
): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(byRegion)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType: "deputy", party, seatsHeld });
      }
    }
  }
  return rows;
}

export const TR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "TR", officeType: "president", party: "tr_akp" },
  { state: "TR", officeType: "primeMinister", party: "tr_akp" },
];

export const TR_DEPUTIES_2027: HistoricalSeat[] = expandChamber(DEPUTIES_BY_REGION_2027);

export const TR_2027_SEATS: HistoricalSeat[] = [...TR_EXECUTIVE_2027, ...TR_DEPUTIES_2027];
