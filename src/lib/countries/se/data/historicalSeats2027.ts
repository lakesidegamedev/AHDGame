/**
 * Initial 2027 Swedish Riksdag seat roster (continuity calibration).
 *
 * Riksdag totals 349 seats matched per region to `seRegions.houseDistricts`
 * and `SE_CONFIG.legislature.lowerChamber.seats`.
 * Party balances approximate the September 2022 Valmyndigheten result
 * (SAP, M, SD, C, V, KD, MP, L).
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type SePartySlug = "se_sap" | "se_m" | "se_sd" | "se_c" | "se_v" | "se_kd" | "se_mp" | "se_l";

const MEMBERS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<SePartySlug, number>>>>
> = {
  SE_STH: { se_sap: 18, se_m: 14, se_sd: 9, se_c: 5, se_v: 6, se_mp: 4, se_kd: 3, se_l: 4 }, // 63
  SE_GOT: { se_sap: 18, se_m: 12, se_sd: 12, se_c: 4, se_v: 5, se_kd: 3, se_mp: 3, se_l: 2 }, // 59
  SE_SKA: { se_sap: 12, se_m: 8, se_sd: 11, se_c: 3, se_v: 2, se_kd: 2, se_mp: 2, se_l: 2 }, // 42
  SE_EAS: { se_sap: 12, se_m: 8, se_sd: 8, se_c: 3, se_v: 2, se_kd: 2, se_mp: 1, se_l: 2 }, // 38
  SE_SML: { se_sap: 11, se_m: 8, se_sd: 9, se_c: 3, se_v: 2, se_kd: 3, se_mp: 1, se_l: 1 }, // 38
  SE_VML: { se_sap: 12, se_m: 6, se_sd: 8, se_c: 2, se_v: 2, se_kd: 2, se_mp: 1, se_l: 1 }, // 34
  SE_NOR: { se_sap: 20, se_m: 7, se_sd: 9, se_c: 3, se_v: 5, se_kd: 3, se_mp: 2, se_l: 1 }, // 50
  SE_UPP: { se_sap: 7, se_m: 5, se_sd: 5, se_c: 2, se_v: 2, se_kd: 1, se_mp: 2, se_l: 1 }, // 25
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<SePartySlug, number>>>>>
): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(byRegion)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType: "member", party, seatsHeld });
      }
    }
  }
  return rows;
}

export const SE_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "SE", officeType: "primeMinister", party: "se_m" },
];

export const SE_MEMBERS_2027: HistoricalSeat[] = expandChamber(MEMBERS_BY_REGION_2027);

export const SE_2027_SEATS: HistoricalSeat[] = [...SE_EXECUTIVE_2027, ...SE_MEMBERS_2027];
