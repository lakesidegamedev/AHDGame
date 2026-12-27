/**
 * Initial 2027 Taiwan seat roster (continuity calibration).
 *
 * Unicameral Legislative Yuan totals 113 seats matched per macro-region
 * to `twRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type TwPartySlug = "tw_dpp" | "tw_kmt" | "tw_tpp" | "tw_ind";

const LEGISLATIVE_YUAN_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<TwPartySlug, number>>>>
> = {
  TW_NOR: { tw_dpp: 22, tw_kmt: 25, tw_tpp: 4, tw_ind: 1 }, // 52
  TW_CEN: { tw_dpp: 10, tw_kmt: 16, tw_tpp: 2 }, // 28
  TW_SOU: { tw_dpp: 18, tw_kmt: 6, tw_tpp: 2 }, // 26
  TW_EAS: { tw_dpp: 1, tw_kmt: 4 }, // 5
  TW_OFF: { tw_kmt: 1, tw_ind: 1 }, // 2
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<TwPartySlug, number>>>>>,
  officeType: "legislativeYuanMp"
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

export const TW_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "TW", officeType: "president", party: "tw_dpp" },
  { state: "TW", officeType: "premier", party: "tw_dpp" },
];

export const TW_LEGISLATIVE_YUAN_2027: HistoricalSeat[] = expandChamber(
  LEGISLATIVE_YUAN_BY_REGION_2027,
  "legislativeYuanMp"
);

export const TW_2027_SEATS: HistoricalSeat[] = [...TW_EXECUTIVE_2027, ...TW_LEGISLATIVE_YUAN_2027];
