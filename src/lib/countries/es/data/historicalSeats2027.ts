/**
 * Opening 2027 Spanish Cortes from the July 2023 election: 350 deputies and the
 * 208 directly elected senators. Smaller regional parties sit as independents.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

const DEPUTIES_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  ES_MAD: { es_pp: 21, es_psoe: 13, es_vox: 5, es_sumar: 5 }, // 44
  ES_CAT: { es_pp: 9, es_psoe: 23, es_vox: 4, es_sumar: 6, es_erc: 7, es_junts: 7 }, // 56
  ES_AND: { es_pp: 27, es_psoe: 22, es_vox: 7, es_sumar: 5 }, // 61
  ES_VAL: { es_pp: 19, es_psoe: 15, es_vox: 5, es_sumar: 4 }, // 43
  ES_PVB: { es_pp: 5, es_psoe: 7, es_sumar: 2, independent: 11 }, // 25
  ES_GAL: { es_pp: 14, es_psoe: 8, es_vox: 1, es_sumar: 2, independent: 2 }, // 27
  ES_NOR: { es_pp: 14, es_psoe: 11, es_vox: 3, es_sumar: 3 }, // 31
  ES_CEN: { es_pp: 28, es_psoe: 22, es_vox: 8, es_sumar: 4, independent: 1 }, // 63
};

const SENATORS_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  ES_MAD: { es_pp: 19, es_psoe: 7 }, // 26
  ES_CAT: { es_pp: 4, es_psoe: 24, es_erc: 3, es_junts: 1 }, // 32
  ES_AND: { es_pp: 29, es_psoe: 11 }, // 40
  ES_VAL: { es_pp: 17, es_psoe: 7 }, // 24
  ES_PVB: { es_pp: 3, es_psoe: 4, independent: 9 }, // 16
  ES_GAL: { es_pp: 14, es_psoe: 4 }, // 18
  ES_NOR: { es_pp: 16, es_psoe: 6 }, // 22
  ES_CEN: { es_pp: 18, es_psoe: 9, independent: 3 }, // 30
};

export const ES_ROSTER_2027: OpeningRoster = {
  byRegion: { deputy: DEPUTIES_BY_REGION_2027, senator: SENATORS_BY_REGION_2027 },
};
