/**
 * Initial 2027 Italian Parliament seat roster (continuity calibration).
 *
 * Chamber totals 400 seats matched per region to `itRegions2027.houseDistricts`
 * and `IT_2027.config.legislature.lowerChamber.seats`.
 * Senate totals 200 seats matched per region to `itRegions2027.stateSenateSeats`
 * and `IT_2027.config.legislature.upperChamber.seats`.
 * Party balances scale the post-2022 general election result (FdI, PD, M5S,
 * Lega, FI, AVS) to the 2020-reform chamber sizes.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type ItPartySlug = "it_fdi" | "it_pd" | "it_m5s" | "it_lega" | "it_fi" | "it_avs";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ItPartySlug, number>>>>
> = {
  IT_NW: { it_fdi: 35, it_pd: 26, it_lega: 20, it_fi: 12, it_m5s: 8, it_avs: 6 }, // 107
  IT_NE: { it_fdi: 25, it_pd: 20, it_lega: 13, it_fi: 7, it_m5s: 5, it_avs: 4 }, // 74
  IT_TUS: { it_fdi: 13, it_pd: 13, it_m5s: 5, it_lega: 4, it_fi: 3, it_avs: 3 }, // 41
  IT_LAZ: { it_fdi: 13, it_pd: 10, it_m5s: 6, it_lega: 3, it_fi: 2, it_avs: 2 }, // 36
  IT_CAM: { it_m5s: 13, it_fdi: 10, it_pd: 8, it_fi: 4, it_lega: 3, it_avs: 1 }, // 39
  IT_SUD: { it_fdi: 18, it_m5s: 15, it_pd: 11, it_fi: 6, it_lega: 4, it_avs: 2 }, // 56
  IT_SIC: { it_fdi: 10, it_m5s: 10, it_pd: 6, it_fi: 5, it_lega: 3, it_avs: 1 }, // 35
  IT_SAR: { it_fdi: 4, it_m5s: 3, it_pd: 2, it_fi: 1, it_lega: 1, it_avs: 1 }, // 12
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ItPartySlug, number>>>>
> = {
  IT_NW: { it_fdi: 18, it_pd: 13, it_lega: 10, it_fi: 6, it_m5s: 4, it_avs: 2 }, // 53
  IT_NE: { it_fdi: 13, it_pd: 10, it_lega: 6, it_fi: 4, it_m5s: 2, it_avs: 2 }, // 37
  IT_TUS: { it_fdi: 6, it_pd: 7, it_m5s: 3, it_lega: 2, it_fi: 2, it_avs: 1 }, // 21
  IT_LAZ: { it_fdi: 6, it_pd: 5, it_m5s: 3, it_lega: 2, it_fi: 1, it_avs: 1 }, // 18
  IT_CAM: { it_m5s: 7, it_fdi: 5, it_pd: 4, it_fi: 2, it_lega: 1, it_avs: 1 }, // 20
  IT_SUD: { it_fdi: 10, it_m5s: 8, it_pd: 5, it_fi: 3, it_lega: 2, it_avs: 1 }, // 29
  IT_SIC: { it_fdi: 5, it_m5s: 4, it_pd: 3, it_fi: 2, it_lega: 1, it_avs: 1 }, // 16
  IT_SAR: { it_fdi: 2, it_m5s: 2, it_pd: 1, it_fi: 1 }, // 6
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
