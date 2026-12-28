/**
 * Initial 2027 Nigerian Federal Republic seat roster (continuity calibration).
 *
 * House totals 360 seats matched per zone to `ngRegions2023.houseDistricts`
 * and `NG_CONFIG.legislature.lowerChamber.seats`.
 * Senate totals 109 seats matched per zone to `ngRegions2023.stateSenateSeats`
 * and `NG_CONFIG.legislature.upperChamber.seats`.
 * Party balances approximate the post-2023 INEC National Assembly result
 * (APC, PDP, LP, NNPP, APGA).
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { NG_GOVERNORS_2019 } from "./historicalSeats2019";

type NgPartySlug = "ng_apc" | "ng_pdp" | "ng_lp" | "ng_nnpp" | "ng_apga";

const HOUSE_BY_ZONE_2027: Readonly<Record<string, Readonly<Partial<Record<NgPartySlug, number>>>>> =
  {
    NORTH_WEST: { ng_apc: 52, ng_pdp: 24, ng_nnpp: 17, ng_lp: 2 }, // 95
    NORTH_EAST: { ng_apc: 30, ng_pdp: 18, ng_lp: 1, ng_nnpp: 1 }, // 50
    NORTH_CENTRAL: { ng_apc: 32, ng_pdp: 14, ng_lp: 6, ng_nnpp: 1 }, // 53
    SOUTH_WEST: { ng_apc: 49, ng_pdp: 15, ng_lp: 8 }, // 72
    SOUTH_SOUTH: { ng_pdp: 25, ng_apc: 15, ng_lp: 7 }, // 47
    SOUTH_EAST: { ng_lp: 18, ng_pdp: 12, ng_apga: 7, ng_apc: 6 }, // 43
  };

const SENATE_BY_ZONE_2027: Readonly<
  Record<string, Readonly<Partial<Record<NgPartySlug, number>>>>
> = {
  NORTH_WEST: { ng_apc: 11, ng_pdp: 7, ng_nnpp: 3 }, // 21
  NORTH_EAST: { ng_apc: 10, ng_pdp: 8 }, // 18
  NORTH_CENTRAL: { ng_apc: 12, ng_pdp: 5, ng_lp: 1 }, // 18
  SOUTH_WEST: { ng_apc: 13, ng_pdp: 5 }, // 18
  SOUTH_SOUTH: { ng_pdp: 11, ng_apc: 6, ng_lp: 1 }, // 18
  SOUTH_EAST: { ng_apc: 6, ng_lp: 5, ng_pdp: 4, ng_apga: 1 }, // 16
};

function expandChamber(
  byZone: Readonly<Record<string, Readonly<Partial<Record<NgPartySlug, number>>>>>,
  officeType: "house" | "senate"
): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(byZone)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType, party, seatsHeld });
      }
    }
  }
  return rows;
}

export const NG_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "NG", officeType: "president", party: "ng_apc" },
  { state: "NG", officeType: "vicePresident", party: "ng_apc" },
];

export const NG_HOUSE_2027: HistoricalSeat[] = expandChamber(HOUSE_BY_ZONE_2027, "house");

export const NG_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_ZONE_2027, "senate");

export const NG_2027_SEATS: HistoricalSeat[] = [
  ...NG_EXECUTIVE_2027,
  ...NG_HOUSE_2027,
  ...NG_SENATE_2027,
  ...NG_GOVERNORS_2019,
];
