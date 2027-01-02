/**
 * Opening 2027 Irish parliament. The November 2024 election returned 174 Deputies;
 * party totals are scaled to the game's 160-seat model. The Seanad follows the
 * January 2025 election, nominees included. The President is a non-party
 * office holder in a first term from November 2025.
 *
 * The regional split is a modeled apportionment that matches every region's seat
 * count, not a published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

const DAIL_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  DUB: {
    ie_ff: 11,
    ie_sf: 11,
    ie_fg: 10,
    ie_labour: 5,
    ie_sd: 5,
    ie_pbps: 3,
    ie_green: 1,
    ie_ind: 3,
  }, // 49
  KIL: { ie_ff: 6, ie_sf: 4, ie_fg: 5, ie_labour: 1, ie_sd: 2, ie_aontu: 1, ie_ind: 2 }, // 21
  MID: { ie_ff: 4, ie_sf: 3, ie_fg: 3, ie_ind: 1 }, // 11
  WEX: { ie_ff: 4, ie_sf: 3, ie_fg: 3, ie_labour: 1, ie_sd: 1, ie_ind: 1 }, // 13
  LIM: { ie_ff: 4, ie_sf: 3, ie_fg: 3, ie_labour: 1, ie_sd: 1, ie_ii: 1, ie_ind: 2 }, // 15
  COR: { ie_ff: 7, ie_sf: 4, ie_fg: 5, ie_labour: 1, ie_sd: 1, ie_ii: 1, ie_ind: 1 }, // 20
  GAL: { ie_ff: 4, ie_sf: 3, ie_fg: 3, ie_labour: 1, ie_ii: 1, ie_ind: 3 }, // 15
  DON: { ie_ff: 4, ie_sf: 5, ie_fg: 3, ie_ii: 1, ie_aontu: 1, ie_ind: 2 }, // 16
};

const SEANAD_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  DUB: { ie_ff: 2, ie_fg: 2, ie_sf: 1, ie_labour: 1, ie_sd: 1, ie_ind: 2 }, // 9
  KIL: { ie_ff: 2, ie_fg: 3, ie_sf: 1, ie_aontu: 1, ie_ind: 1 }, // 8
  MID: { ie_ff: 3, ie_fg: 2, ie_ind: 2 }, // 7
  WEX: { ie_ff: 2, ie_fg: 2, ie_sf: 1, ie_labour: 1, ie_ind: 1 }, // 7
  LIM: { ie_ff: 2, ie_fg: 3, ie_ind: 2 }, // 7
  COR: { ie_ff: 3, ie_fg: 2, ie_sf: 1, ie_green: 1, ie_ind: 1 }, // 8
  GAL: { ie_ff: 2, ie_fg: 2, ie_sf: 1, ie_ind: 2 }, // 7
  DON: { ie_ff: 3, ie_fg: 2, ie_sf: 1, ie_ind: 1 }, // 7
};

export const IE_ROSTER_2027: OpeningRoster = {
  national: [{ state: "IE", officeType: "uachtaran", party: "ie_ind" }],
  byRegion: { dail: DAIL_BY_REGION_2027, seanad: SEANAD_BY_REGION_2027 },
};
