/**
 * Initial 2027 Argentine Republic seat roster (continuity calibration).
 *
 * Chamber of Deputies totals 257 seats matched per macro-region to
 * `arRegions2027.houseDistricts`.
 * Senate of the Nation totals 72 seats matched per macro-region to
 * `arRegions2027.stateSenateSeats`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type ArPartySlug = "ar_lla" | "ar_uxp" | "ar_pro" | "ar_ucr";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ArPartySlug, number>>>>
> = {
  AR_BA: { ar_lla: 38, ar_uxp: 36, ar_pro: 16, ar_ucr: 10 }, // 100
  AR_COR: { ar_lla: 9, ar_uxp: 3, ar_pro: 3, ar_ucr: 3 }, // 18
  AR_SFE: { ar_lla: 11, ar_uxp: 9, ar_pro: 4, ar_ucr: 4 }, // 28
  AR_CUY: { ar_lla: 9, ar_uxp: 5, ar_pro: 3, ar_ucr: 4 }, // 21
  AR_NOA: { ar_lla: 14, ar_uxp: 16, ar_pro: 4, ar_ucr: 5 }, // 39
  AR_NEA: { ar_lla: 9, ar_uxp: 11, ar_pro: 2, ar_ucr: 4 }, // 26
  AR_PAT: { ar_lla: 10, ar_uxp: 9, ar_pro: 3, ar_ucr: 3 }, // 25
};

const SENATE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ArPartySlug, number>>>>
> = {
  AR_BA: { ar_lla: 4, ar_uxp: 3, ar_pro: 2 }, // 9
  AR_COR: { ar_lla: 2, ar_ucr: 1 }, // 3
  AR_SFE: { ar_lla: 2, ar_uxp: 2, ar_ucr: 2 }, // 6
  AR_CUY: { ar_lla: 4, ar_uxp: 2, ar_ucr: 3 }, // 9
  AR_NOA: { ar_lla: 5, ar_uxp: 9, ar_ucr: 4 }, // 18
  AR_NEA: { ar_lla: 3, ar_uxp: 6, ar_ucr: 3 }, // 12
  AR_PAT: { ar_lla: 5, ar_uxp: 7, ar_pro: 3 }, // 15
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<ArPartySlug, number>>>>>,
  officeType: "arDeputy" | "arSenate"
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

export const AR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "AR", officeType: "president", party: "ar_lla" },
];

export const AR_DEPUTIES_2027: HistoricalSeat[] = expandChamber(
  DEPUTIES_BY_REGION_2027,
  "arDeputy"
);

export const AR_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_REGION_2027, "arSenate");

export const AR_2027_SEATS: HistoricalSeat[] = [
  ...AR_EXECUTIVE_2027,
  ...AR_DEPUTIES_2027,
  ...AR_SENATE_2027,
];
