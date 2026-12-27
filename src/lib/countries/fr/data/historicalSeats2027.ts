/**
 * Initial 2027 French National Assembly (577) and Senate (348) seat roster.
 *
 * CONTINUITY CALIBRATION after the 2024 legislative election. All 577 deputy
 * seats are matched per macro-region to `frRegions2027.houseDistricts`; all 348
 * Senate seats match `frRegions2027.stateSenateSeats`. The seven modeled 2027
 * parties (the five 2027 rosters plus the continuing PS/PCF entries) absorb the
 * seats so every `party` slug resolves to a seeded 2027 party. The executive rows seat the directly-elected
 * President and the Prime Minister so cabinet formation and foreign policy run
 * from turn 1 (matching the RU 2027 seed structure).
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type FrPartySlug = "fr_rn" | "fr_re" | "fr_lfi" | "fr_ps" | "fr_lr" | "fr_eelv" | "fr_pcf";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<FrPartySlug, number>>>>
> = {
  FR_IDF: { fr_rn: 24, fr_re: 29, fr_lfi: 23, fr_ps: 13, fr_lr: 9, fr_eelv: 7, fr_pcf: 2 }, // 107
  FR_NOR: { fr_rn: 22, fr_re: 11, fr_lfi: 12, fr_ps: 7, fr_lr: 4, fr_eelv: 3, fr_pcf: 3 }, // 62
  FR_EST: { fr_rn: 22, fr_re: 12, fr_lfi: 11, fr_ps: 8, fr_lr: 7, fr_eelv: 3, fr_pcf: 2 }, // 65
  FR_OUE: { fr_rn: 23, fr_re: 21, fr_lfi: 17, fr_ps: 13, fr_lr: 9, fr_eelv: 8, fr_pcf: 2 }, // 93
  FR_SOU: { fr_rn: 22, fr_re: 13, fr_lfi: 13, fr_ps: 9, fr_lr: 6, fr_eelv: 4, fr_pcf: 2 }, // 69
  FR_ARA: { fr_rn: 21, fr_re: 14, fr_lfi: 13, fr_ps: 9, fr_lr: 6, fr_eelv: 4, fr_pcf: 1 }, // 68
  FR_MED: { fr_rn: 24, fr_re: 11, fr_lfi: 11, fr_ps: 7, fr_lr: 4, fr_eelv: 3, fr_pcf: 3 }, // 63
  FR_CEN: { fr_rn: 17, fr_re: 10, fr_lfi: 8, fr_ps: 7, fr_lr: 5, fr_eelv: 2, fr_pcf: 1 }, // 50
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<FrPartySlug, number>>>>
> = {
  FR_IDF: { fr_rn: 14, fr_re: 18, fr_lfi: 14, fr_ps: 8, fr_lr: 5, fr_eelv: 5, fr_pcf: 1 }, // 65
  FR_NOR: { fr_rn: 13, fr_re: 6, fr_lfi: 7, fr_ps: 4, fr_lr: 3, fr_eelv: 2, fr_pcf: 2 }, // 37
  FR_EST: { fr_rn: 13, fr_re: 7, fr_lfi: 7, fr_ps: 5, fr_lr: 4, fr_eelv: 2, fr_pcf: 1 }, // 39
  FR_OUE: { fr_rn: 14, fr_re: 12, fr_lfi: 10, fr_ps: 8, fr_lr: 6, fr_eelv: 5, fr_pcf: 1 }, // 56
  FR_SOU: { fr_rn: 13, fr_re: 8, fr_lfi: 8, fr_ps: 6, fr_lr: 3, fr_eelv: 3, fr_pcf: 1 }, // 42
  FR_ARA: { fr_rn: 12, fr_re: 9, fr_lfi: 8, fr_ps: 5, fr_lr: 4, fr_eelv: 2, fr_pcf: 1 }, // 41
  FR_MED: { fr_rn: 14, fr_re: 6, fr_lfi: 7, fr_ps: 4, fr_lr: 3, fr_eelv: 2, fr_pcf: 2 }, // 38
  FR_CEN: { fr_rn: 10, fr_re: 6, fr_lfi: 5, fr_ps: 4, fr_lr: 3, fr_eelv: 1, fr_pcf: 1 }, // 30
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
