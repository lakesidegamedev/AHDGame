/**
 * Initial 2027 French Fifth Republic seat roster (continuity calibration).
 *
 * National Assembly totals 491 seats matched per region to
 * `frRegions2027.houseDistricts` and `FR_CONFIG.legislature.lowerChamber.seats`.
 * Senate totals 305 seats matched per region to
 * `frRegions2027.stateSenateSeats` and `FR_CONFIG.legislature.upperChamber.seats`.
 * Party balances approximate the post-2024 fragmented Assembly and LR-led
 * Senate scaled to the modeled chamber sizes. Executive seats provide the
 * seated President and Prime Minister so cabinet formation and foreign policy
 * run from turn 1.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type FrPartySlug = "fr_rn" | "fr_re" | "fr_lfi" | "fr_lr" | "fr_eelv" | "fr_ps" | "fr_pcf";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<FrPartySlug, number>>>>
> = {
  FR_IDF: { fr_re: 24, fr_lfi: 19, fr_ps: 14, fr_rn: 11, fr_lr: 10, fr_eelv: 10, fr_pcf: 5 }, // 93
  FR_NOR: { fr_rn: 18, fr_re: 8, fr_lfi: 7, fr_ps: 6, fr_lr: 5, fr_eelv: 4, fr_pcf: 4 }, // 52
  FR_EST: { fr_rn: 21, fr_re: 10, fr_lr: 8, fr_ps: 6, fr_lfi: 5, fr_eelv: 3, fr_pcf: 2 }, // 55
  FR_OUE: { fr_re: 21, fr_rn: 14, fr_ps: 13, fr_lfi: 10, fr_lr: 9, fr_eelv: 8, fr_pcf: 4 }, // 79
  FR_SOU: { fr_rn: 16, fr_ps: 12, fr_re: 10, fr_lfi: 8, fr_lr: 5, fr_eelv: 5, fr_pcf: 3 }, // 59
  FR_ARA: { fr_rn: 15, fr_re: 12, fr_lr: 9, fr_lfi: 8, fr_ps: 6, fr_eelv: 5, fr_pcf: 3 }, // 58
  FR_MED: { fr_rn: 20, fr_re: 8, fr_lfi: 7, fr_lr: 7, fr_ps: 5, fr_eelv: 3, fr_pcf: 3 }, // 53
  FR_CEN: { fr_rn: 15, fr_re: 8, fr_lr: 6, fr_ps: 5, fr_lfi: 4, fr_eelv: 2, fr_pcf: 2 }, // 42
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<FrPartySlug, number>>>>
> = {
  FR_IDF: { fr_lr: 18, fr_ps: 13, fr_re: 11, fr_eelv: 6, fr_pcf: 5, fr_lfi: 3, fr_rn: 3 }, // 59
  FR_NOR: { fr_lr: 11, fr_ps: 8, fr_re: 6, fr_pcf: 3, fr_rn: 2, fr_eelv: 2 }, // 32
  FR_EST: { fr_lr: 15, fr_re: 8, fr_ps: 6, fr_rn: 3, fr_eelv: 2 }, // 34
  FR_OUE: { fr_lr: 18, fr_ps: 13, fr_re: 10, fr_eelv: 4, fr_pcf: 2, fr_rn: 2 }, // 49
  FR_SOU: { fr_ps: 13, fr_lr: 10, fr_re: 7, fr_pcf: 3, fr_eelv: 2, fr_rn: 1 }, // 36
  FR_ARA: { fr_lr: 15, fr_ps: 8, fr_re: 7, fr_eelv: 3, fr_pcf: 2, fr_rn: 1 }, // 36
  FR_MED: { fr_lr: 12, fr_ps: 8, fr_re: 6, fr_rn: 3, fr_pcf: 2, fr_eelv: 2 }, // 33
  FR_CEN: { fr_lr: 11, fr_ps: 7, fr_re: 5, fr_pcf: 2, fr_rn: 1 }, // 26
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<FrPartySlug, number>>>>>,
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

export const FR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "FR", officeType: "president", party: "fr_re" },
  { state: "FR", officeType: "primeMinister", party: "fr_re" },
];

export const FR_DEPUTIES_2027: HistoricalSeat[] = expandChamber(DEPUTIES_BY_REGION_2027, "deputy");

export const FR_SENATORS_2027: HistoricalSeat[] = expandChamber(SENATORS_BY_REGION_2027, "senator");

export const FR_2027_SEATS: HistoricalSeat[] = [
  ...FR_EXECUTIVE_2027,
  ...FR_DEPUTIES_2027,
  ...FR_SENATORS_2027,
];
