/**
 * Initial 2027 Italian Parliament seat roster (continuity calibration).
 *
 * Chamber totals 630 seats matched per region to `itRegions.houseDistricts`
 * and `IT_CONFIG.legislature.lowerChamber.seats`.
 * Senate totals 315 seats matched per region to `itRegions.stateSenateSeats`
 * and `IT_CONFIG.legislature.upperChamber.seats`.
 * Party balances scale the post-2022 general election result (FdI, PD, M5S,
 * Lega, FI, AVS) to the modeled chamber sizes.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type ItPartySlug = "it_fdi" | "it_pd" | "it_m5s" | "it_lega" | "it_fi" | "it_avs";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ItPartySlug, number>>>>
> = {
  IT_NW: { it_fdi: 55, it_pd: 41, it_lega: 31, it_fi: 19, it_m5s: 12, it_avs: 10 }, // 168
  IT_NE: { it_fdi: 39, it_pd: 32, it_lega: 21, it_fi: 11, it_m5s: 7, it_avs: 6 }, // 116
  IT_TUS: { it_fdi: 20, it_pd: 21, it_m5s: 8, it_lega: 7, it_fi: 5, it_avs: 4 }, // 65
  IT_LAZ: { it_fdi: 20, it_pd: 15, it_m5s: 9, it_lega: 5, it_fi: 4, it_avs: 3 }, // 56
  IT_CAM: { it_m5s: 21, it_fdi: 16, it_pd: 12, it_fi: 6, it_lega: 4, it_avs: 2 }, // 61
  IT_SUD: { it_fdi: 29, it_m5s: 24, it_pd: 17, it_fi: 10, it_lega: 6, it_avs: 3 }, // 89
  IT_SIC: { it_fdi: 16, it_m5s: 15, it_pd: 9, it_fi: 8, it_lega: 5, it_avs: 2 }, // 55
  IT_SAR: { it_fdi: 6, it_m5s: 5, it_pd: 4, it_fi: 2, it_lega: 2, it_avs: 1 }, // 20
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ItPartySlug, number>>>>
> = {
  IT_NW: { it_fdi: 28, it_pd: 21, it_lega: 15, it_fi: 9, it_m5s: 6, it_avs: 5 }, // 84
  IT_NE: { it_fdi: 20, it_pd: 16, it_lega: 10, it_fi: 6, it_m5s: 3, it_avs: 3 }, // 58
  IT_TUS: { it_fdi: 10, it_pd: 11, it_m5s: 4, it_lega: 3, it_fi: 3, it_avs: 2 }, // 33
  IT_LAZ: { it_fdi: 10, it_pd: 7, it_m5s: 5, it_lega: 3, it_fi: 2, it_avs: 1 }, // 28
  IT_CAM: { it_m5s: 11, it_fdi: 8, it_pd: 6, it_fi: 3, it_lega: 2, it_avs: 1 }, // 31
  IT_SUD: { it_fdi: 15, it_m5s: 12, it_pd: 9, it_fi: 5, it_lega: 3, it_avs: 1 }, // 45
  IT_SIC: { it_fdi: 8, it_m5s: 7, it_pd: 4, it_fi: 4, it_lega: 2, it_avs: 1 }, // 26
  IT_SAR: { it_fdi: 3, it_m5s: 3, it_pd: 2, it_fi: 1, it_lega: 1 }, // 10
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<ItPartySlug, number>>>>>,
  officeType: "deputy" | "senator"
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

export const IT_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "IT", officeType: "president", party: "it_pd" },
  { state: "IT", officeType: "primeMinister", party: "it_fdi" },
];

export const IT_DEPUTIES_2027: HistoricalSeat[] = expandChamber(DEPUTIES_BY_REGION_2027, "deputy");

export const IT_SENATORS_2027: HistoricalSeat[] = expandChamber(SENATORS_BY_REGION_2027, "senator");

export const IT_2027_SEATS: HistoricalSeat[] = [
  ...IT_EXECUTIVE_2027,
  ...IT_DEPUTIES_2027,
  ...IT_SENATORS_2027,
];
