/**
 * Opening 2027 Austrian National Council from the September 2024 election: 183
 * seats.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

const DEPUTIES_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  AT_VIE: { at_fpo: 8, at_ovp: 7, at_spo: 12, at_neos: 5, at_grune: 5 }, // 37
  AT_NOE: { at_fpo: 13, at_ovp: 13, at_spo: 9, at_neos: 3, at_grune: 3 }, // 41
  AT_OOE: { at_fpo: 13, at_ovp: 13, at_spo: 8, at_neos: 4, at_grune: 3 }, // 41
  AT_STK: { at_fpo: 16, at_ovp: 11, at_spo: 9, at_neos: 3, at_grune: 3 }, // 42
  AT_TYR: { at_fpo: 7, at_ovp: 7, at_spo: 3, at_neos: 3, at_grune: 2 }, // 22
};

export const AT_ROSTER_2027: OpeningRoster = {
  byRegion: { deputy: DEPUTIES_BY_REGION_2027 },
};
