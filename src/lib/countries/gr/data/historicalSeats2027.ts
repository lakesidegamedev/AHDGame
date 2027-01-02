/**
 * Opening 2027 Hellenic Parliament from the June 2023 election: 300 seats.
 * Spartans, Niki and Course of Freedom sit as independents.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

const DEPUTIES_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  GR_ATT: { gr_nd: 56, gr_syriza: 19, gr_pasok: 9, gr_kke: 9, gr_el: 3, independent: 11 }, // 107
  GR_MAC: { gr_nd: 40, gr_syriza: 11, gr_pasok: 7, gr_kke: 4, gr_el: 5, independent: 9 }, // 76
  GR_THE: { gr_nd: 12, gr_syriza: 3, gr_pasok: 2, gr_kke: 2, gr_el: 1, independent: 2 }, // 22
  GR_EPC: { gr_nd: 17, gr_syriza: 5, gr_pasok: 4, gr_kke: 2, gr_el: 1, independent: 3 }, // 32
  GR_PEL: { gr_nd: 17, gr_syriza: 5, gr_pasok: 4, gr_kke: 1, gr_el: 1, independent: 3 }, // 31
  GR_ISL: { gr_nd: 16, gr_syriza: 5, gr_pasok: 6, gr_kke: 2, gr_el: 1, independent: 2 }, // 32
};

export const GR_ROSTER_2027: OpeningRoster = {
  byRegion: { deputy: DEPUTIES_BY_REGION_2027 },
};
