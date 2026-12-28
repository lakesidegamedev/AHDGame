/**
 * Initial 2027 Republic of India seat roster (continuity calibration).
 *
 * Lok Sabha totals 543 seats matched per macro-region to `inRegions2027.houseDistricts`.
 * Rajya Sabha totals 245 seats matched per macro-region to `inRegions2027.stateSenateSeats`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type InPartySlug =
  | "in_bjp"
  | "in_inc"
  | "in_sp"
  | "in_aitc"
  | "in_dmk"
  | "in_tdp"
  | "in_jdu"
  | "in_aap"
  | "in_cpim"
  | "in_other";

const LOK_SABHA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<InPartySlug, number>>>>
> = {
  IN_NOR: { in_bjp: 76, in_inc: 28, in_sp: 37, in_aap: 3, in_other: 7 }, // 151
  IN_WES: { in_bjp: 40, in_inc: 15, in_other: 21 }, // 76
  IN_SOU: { in_bjp: 28, in_inc: 35, in_dmk: 22, in_tdp: 16, in_cpim: 3, in_other: 25 }, // 129
  IN_EAS: { in_bjp: 47, in_inc: 8, in_aitc: 29, in_jdu: 12, in_cpim: 1, in_other: 25 }, // 122
  IN_CEN: { in_bjp: 37, in_inc: 3 }, // 40
  IN_NE: { in_bjp: 12, in_inc: 10, in_other: 3 }, // 25
};

const RAJYA_SABHA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<InPartySlug, number>>>>
> = {
  IN_NOR: { in_bjp: 38, in_inc: 8, in_sp: 4, in_aap: 10, in_other: 8 }, // 68
  IN_WES: { in_bjp: 17, in_inc: 5, in_other: 12 }, // 34
  IN_SOU: { in_bjp: 9, in_inc: 7, in_dmk: 10, in_tdp: 2, in_cpim: 2, in_other: 28 }, // 58
  IN_EAS: { in_bjp: 16, in_inc: 3, in_aitc: 13, in_jdu: 4, in_cpim: 2, in_other: 15 }, // 53
  IN_CEN: { in_bjp: 12, in_inc: 4, in_other: 2 }, // 18
  IN_NE: { in_bjp: 6, in_inc: 1, in_other: 7 }, // 14
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<InPartySlug, number>>>>>,
  officeType: "lokSabhaMp" | "rajyaSabhaMp"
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

export const IN_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "IN", officeType: "president", party: "in_bjp" },
  { state: "IN", officeType: "primeMinister", party: "in_bjp" },
];

export const IN_LOK_SABHA_2027: HistoricalSeat[] = expandChamber(
  LOK_SABHA_BY_REGION_2027,
  "lokSabhaMp"
);

export const IN_RAJYA_SABHA_2027: HistoricalSeat[] = expandChamber(
  RAJYA_SABHA_BY_REGION_2027,
  "rajyaSabhaMp"
);

export const IN_2027_SEATS: HistoricalSeat[] = [
  ...IN_EXECUTIVE_2027,
  ...IN_LOK_SABHA_2027,
  ...IN_RAJYA_SABHA_2027,
];
